// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ArticleDetail, PushItem } from '../shared/types';
import {
  applyRecentlyPushedArticle,
  formatOptimisticArticleDate,
  preserveSyncedPushesOnRefresh,
  RECENTLY_PUSHED_TTL_MS,
  resolvePolledPushDelta,
  stripOptimisticTailPushes,
  type RecentlyPushedRecord,
} from './App';

function makePush(
  floor: number,
  userId: string,
  content: string,
  ipDatetime: string,
  extra: Partial<PushItem> = {},
): PushItem {
  return {
    floor,
    tag: '推',
    userId,
    content,
    segments: [{ type: 'text', text: content }],
    ipDatetime,
    isOp: false,
    media: [],
    ...extra,
  };
}

function makeDetail(pushes: PushItem[]): ArticleDetail {
  const push = pushes.filter((p) => p.tag === '推').length;
  const boo = pushes.filter((p) => p.tag === '噓').length;
  const arrow = pushes.filter((p) => p.tag === '→').length;
  return {
    id: 'M.1798372886.A.FE7',
    board: 'MobileComm',
    aid: '#1hC00FE7',
    author: 'opAuthor (原PO)',
    authorId: 'opAuthor',
    title: '[心得] MinPtt 測試文章',
    category: '心得',
    cleanTitle: 'MinPtt 測試文章',
    date: 'Mon Dec 28 07:00:00 2026',
    url: 'https://www.ptt.cc/bbs/MobileComm/M.1798372886.A.FE7.html',
    lines: [{ segments: [{ type: 'text', text: '內文' }] }],
    pushes,
    media: [],
    stats: {
      total: pushes.length,
      push,
      boo,
      arrow,
      score: push - boo,
    },
  };
}

describe('App push reconciliation & duplicate prevention', () => {
  it('never duplicates a just-sent push across 3 consecutive refreshes on an article with OP inline replies and an edited earlier push', () => {
    const now = 1_700_000_000_000;

    // Build a 40-push article (like MobileComm M.1798372886.A.FE7) with OP inline replies on floor 5
    const basePushes: PushItem[] = [];
    for (let i = 1; i <= 39; i++) {
      const mm = String(Math.floor(i / 2)).padStart(2, '0');
      basePushes.push(
        makePush(i, `user${i}`, `推文內容 ${i}`, `1.2.3.${i} 12/28 07:${mm}`, {
          ...(i === 5
            ? {
                inlineReplies: [
                  { segments: [{ type: 'text', text: '  原PO插行回覆 5F' }] },
                ],
              }
            : {}),
        }),
      );
    }

    // User pushes at 07:47 (40F)
    const userPushRecord: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-40',
          tag: '推',
          userId: 'x740552',
          content: '測試推文不會重複三次',
          ipDatetime: '12/28 07:47',
          baseCount: 39,
        },
      ],
    };

    // Initial UI state right after push commit (39 real + 1 optimistic)
    let currentUi = applyRecentlyPushedArticle(makeDetail(basePushes), userPushRecord, now).detail;
    expect(currentUi.pushes).toHaveLength(40);
    expect(currentUi.pushes[39].isOptimistic).toBe(true);

    // Server HTML after OP edited an earlier push (floor 10 changed) and real 40F landed at 07:47
    const serverPushes = basePushes.map((p) =>
      p.floor === 10 ? { ...p, content: '推文內容 10 (已被原PO編輯)' } : p,
    );
    serverPushes.push(
      makePush(40, 'x740552', '測試推文不會重複三次', '114.34.1.2 12/28 07:47'),
    );
    const fetchedFromServer = makeDetail(serverPushes);

    // Simulate 3 consecutive refreshes (t1=650ms, t2=2400ms, manual pull-to-refresh)
    for (let refreshRound = 1; refreshRound <= 3; refreshRound++) {
      const t = now + refreshRound * 1_000;
      const cleanPrev = stripOptimisticTailPushes(currentUi, userPushRecord, t);
      const preserved = preserveSyncedPushesOnRefresh(cleanPrev, fetchedFromServer);
      const nextUi = applyRecentlyPushedArticle(preserved.detail, userPushRecord, t).detail;

      expect(nextUi.pushes).toHaveLength(40);
      expect(nextUi.pushes.filter((p) => p.userId === 'x740552')).toHaveLength(1);
      expect(nextUi.pushes[39].isOptimistic).toBeUndefined();
      currentUi = nextUi;
    }
  });

  it('copies missing OP inlineReplies when prev.pushes.length <= fetched.pushes.length without ever appending pushes, and slices tail when prev is newer', () => {
    const prevPushes: PushItem[] = [];
    for (let i = 1; i <= 35; i++) {
      prevPushes.push(
        makePush(i, `u${i}`, `msg ${i}`, `12/28 07:${String(i).padStart(2, '0')}`, {
          ...(i === 35
            ? {
                inlineReplies: [
                  { segments: [{ type: 'text', text: '  BBS 同步到的原PO回覆' }] },
                ],
              }
            : {}),
        }),
      );
    }

    // Fetched has 35 pushes, floor 2 edited, and missing floor 35's OP inlineReply
    const fetchedSameLen = makeDetail(
      prevPushes.map((p) => {
        if (p.floor === 2) return { ...p, content: 'msg 2 edited' };
        if (p.floor === 35) return { ...p, inlineReplies: undefined };
        return p;
      }),
    );

    const resSame = preserveSyncedPushesOnRefresh(makeDetail(prevPushes), fetchedSameLen);
    expect(resSame.preserved).toBe(true);
    expect(resSame.detail.pushes).toHaveLength(35);
    expect(resSame.detail.pushes[34].inlineReplies).toHaveLength(1);

    // When prev has a newer tail (37 pushes) AND floor 2 differed, tail-slicing preserves ONLY 36F & 37F cleanly
    const prevNewer = makeDetail([
      ...prevPushes,
      makePush(36, 'u36', 'newer 36', '12/28 07:40'),
      makePush(37, 'u37', 'newer 37', '12/28 07:41'),
      makePush(38, 'me', 'optimistic should be stripped', '12/28 07:42', { isOptimistic: true }),
    ]);

    const resNewer = preserveSyncedPushesOnRefresh(prevNewer, fetchedSameLen);
    expect(resNewer.preserved).toBe(true);
    expect(resNewer.detail.pushes).toHaveLength(37);
    expect(resNewer.detail.pushes.slice(-2).map((p) => p.userId)).toEqual(['u36', 'u37']);
    expect(resNewer.detail.pushes.some((p) => p.isOptimistic)).toBe(false);
  });

  it('strips all isOptimistic pushes past RECENTLY_PUSHED_TTL_MS regardless of tail position or missing record', () => {
    const now = 1_700_000_000_000;
    const record: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-1',
          tag: '推',
          userId: 'myuser',
          content: '會過期的樂觀推文',
          ipDatetime: '12/28 07:47',
          baseCount: 1,
        },
      ],
    };

    const withOpt = applyRecentlyPushedArticle(
      makeDetail([makePush(1, 'alice', '頭推', '12/28 07:40')]),
      record,
      now,
    ).detail;
    expect(withOpt.pushes[1].isOptimistic).toBe(true);

    // Suppose a real push later landed after the optimistic item (so optimistic is no longer at the tail)
    const withRealAfterOpt = makeDetail([
      withOpt.pushes[0],
      withOpt.pushes[1],
      makePush(3, 'bob', '後續實推', '12/28 07:50'),
    ]);

    // Even past TTL (or with record === undefined), stripOptimisticTailPushes strips the flagged item!
    const strippedPastTtl = stripOptimisticTailPushes(
      withRealAfterOpt,
      record,
      now + RECENTLY_PUSHED_TTL_MS + 60_000,
    );
    expect(strippedPastTtl.pushes.map((p) => p.userId)).toEqual(['alice', 'bob']);
    expect(strippedPastTtl.stats).toEqual({ total: 2, push: 2, boo: 0, arrow: 0, score: 2 });

    const strippedNoRecord = stripOptimisticTailPushes(withRealAfterOpt, undefined);
    expect(strippedNoRecord.pushes.map((p) => p.userId)).toEqual(['alice', 'bob']);
  });

  it('matches optimistic pushes across OP deletion lookback, PTT truncation, Big5 ? substitution, and placeholder userId 你', () => {
    const now = 1_700_000_000_000;

    // 1. Two-way inclusion (PTT truncated long push) + OP deleted 1 earlier push (real landed at index < baseCount)
    const truncRecord: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-trunc',
          tag: '推',
          userId: 'myuser',
          content: '這是一段很長會被PTT截斷的推文內容測試尾巴',
          ipDatetime: '12/28 07:47',
          baseCount: 3, // Before OP deleted 1 push
        },
      ],
    };
    const truncatedReal = makeDetail([
      makePush(1, 'alice', '頭推', '12/28 07:40'),
      makePush(2, 'myuser', '這是一段很長會被PTT截斷的推文內容', '114.34.1.2 12/28 07:47'),
    ]);
    const truncRes = applyRecentlyPushedArticle(truncatedReal, truncRecord, now + 5_000);
    expect(truncRes.applied).toBe(false);
    expect(truncRes.remainingEntries).toHaveLength(0);
    expect(truncRes.detail.pushes).toHaveLength(2);

    // 2. Big5 `?` substitution for non-Big5 emoji
    const emojiRecord: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-emoji',
          tag: '推',
          userId: 'myuser',
          content: '這篇超讚👍感謝分享',
          ipDatetime: '12/28 07:47',
          baseCount: 1,
        },
      ],
    };
    const big5Real = makeDetail([
      makePush(1, 'alice', '頭推', '12/28 07:40'),
      makePush(2, 'myuser', '這篇超讚?感謝分享', '114.34.1.2 12/28 07:47'),
    ]);
    const big5Res = applyRecentlyPushedArticle(big5Real, emojiRecord, now + 5_000);
    expect(big5Res.applied).toBe(false);
    expect(big5Res.detail.pushes).toHaveLength(2);

    // 3. Placeholder userId === '你' matches by content near tail without duplicating
    const placeholderRecord: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-you',
          tag: '推',
          userId: '你',
          content: '匿名佔位符推文測試',
          ipDatetime: '12/28 07:47',
          baseCount: 1,
        },
      ],
    };
    const realWithActualId = makeDetail([
      makePush(1, 'alice', '頭推', '12/28 07:40'),
      makePush(2, 'realPttId', '匿名佔位符推文測試', '114.34.1.2 12/28 07:47'),
    ]);
    const placeholderRes = applyRecentlyPushedArticle(realWithActualId, placeholderRecord, now + 5_000);
    expect(placeholderRes.applied).toBe(false);
    expect(placeholderRes.detail.pushes).toHaveLength(2);

    // 4. -5 lookback rejects 20-minute-old identical "推" (does not drop new optimistic push on stale refresh)
    const staleOldPushRecord: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-stale',
          tag: '推',
          userId: 'myuser',
          content: '推',
          ipDatetime: '12/28 07:47',
          baseCount: 2,
        },
      ],
    };
    const staleArticleWithOldPush = makeDetail([
      makePush(1, 'myuser', '推', '114.34.1.2 12/28 07:27'),
      makePush(2, 'bob', '中間推文', '114.34.1.3 12/28 07:45'),
    ]);
    const staleRes = applyRecentlyPushedArticle(staleArticleWithOldPush, staleOldPushRecord, now + 1_000);
    expect(staleRes.applied).toBe(true);
    expect(staleRes.detail.pushes).toHaveLength(3);
    expect(staleRes.detail.pushes[2].isOptimistic).toBe(true);

    // 5. Anchored Big5 `?` does NOT false-match unrelated suffix "這是真的嗎?" against "前面一大堆字這是真的嗎"
    const unrelatedQuestionRecord: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-q',
          tag: '推',
          userId: 'myuser',
          content: '前面一大堆字這是真的嗎',
          ipDatetime: '12/28 07:47',
          baseCount: 1,
        },
      ],
    };
    const articleWithShortQuestion = makeDetail([
      makePush(1, 'alice', '頭推', '12/28 07:40'),
      makePush(2, 'myuser', '這是真的嗎?', '114.34.1.2 12/28 07:47'),
    ]);
    const qRes = applyRecentlyPushedArticle(articleWithShortQuestion, unrelatedQuestionRecord, now + 1_000);
    expect(qRes.applied).toBe(true);
    expect(qRes.detail.pushes).toHaveLength(3);
  });

  it('never strips real confirmed pushes on no-IP boards even when ipDatetime matches the active RecentlyPushedRecord', () => {
    const now = 1_700_000_000_000;
    const record: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-noip',
          tag: '推',
          userId: 'myuser',
          content: '無IP板推文',
          ipDatetime: '12/28 07:47',
          baseCount: 1,
        },
      ],
    };

    // Real confirmed push on a no-IP board has identical ipDatetime ('12/28 07:47') and NO isOptimistic flag
    const realNoIpDetail = makeDetail([
      makePush(1, 'alice', '頭推', '12/28 07:40'),
      makePush(2, 'myuser', '無IP板推文', '12/28 07:47'),
    ]);

    const afterStrip = stripOptimisticTailPushes(realNoIpDetail, record, now + 2_000);
    expect(afterStrip).toBe(realNoIpDetail);
    expect(afterStrip.pushes).toHaveLength(2);
    expect(afterStrip.pushes[1].userId).toBe('myuser');
  });

  it('advances minMatchIdx monotonically so a 2nd identical same-minute push never false-matches an earlier push before baseCount', () => {
    const now = 1_700_000_000_000;
    // User already had an identical "推" at floor 1 (within 5 floors & ±2 min before baseCount=2),
    // then submitted 2 more identical "推" pushes in the same minute. Only the 1st new push (floor 3) has landed.
    const record: RecentlyPushedRecord = {
      updatedAt: now,
      entries: [
        {
          id: 'opt-1',
          tag: '推',
          userId: 'myuser',
          content: '推',
          ipDatetime: '12/28 07:47',
          baseCount: 2,
        },
        {
          id: 'opt-2',
          tag: '→',
          userId: 'myuser',
          content: '推',
          ipDatetime: '12/28 07:47',
          baseCount: 2,
        },
      ],
    };

    const partiallyLanded = makeDetail([
      makePush(1, 'myuser', '推', '114.34.1.2 12/28 07:46'),
      makePush(2, 'bob', '插話', '114.34.1.3 12/28 07:46'),
      makePush(3, 'myuser', '推', '114.34.1.2 12/28 07:47'),
    ]);

    const res = applyRecentlyPushedArticle(partiallyLanded, record, now + 1_000);
    expect(res.applied).toBe(true);
    expect(res.remainingEntries.map((e) => e.id)).toEqual(['opt-2']);
    expect(res.detail.pushes).toHaveLength(4);
    expect(res.detail.pushes[3]).toMatchObject({
      floor: 4,
      tag: '→',
      userId: 'myuser',
      content: '推',
      isOptimistic: true,
    });
  });

  it('refuses to append across a gap in resolvePolledPushDelta and preserves duplicate same-minute pushes when aligned', () => {
    const base = makeDetail([
      makePush(1, 'alice', '+1', '12/28 07:47', { tag: '→' }),
    ]);

    // Gap: cur has 1 push, delta starts at basePushCount=2 -> must NOT append across gap!
    const gapDelta = {
      status: 'updated' as const,
      basePushCount: 2,
      pushes: [makePush(3, 'bob', '3F', '12/28 07:48')],
      media: [],
      totalPushes: 3,
    };
    const resolvedGap = resolvePolledPushDelta(base, gapDelta);
    expect(resolvedGap.needsRefetch).toBe(true);
    expect(resolvedGap.detail).toBe(base);

    // Aligned: cur has 1 push, delta starts at basePushCount=1 with identical same-minute `+1` -> preserved!
    const aligned = resolvePolledPushDelta(base, {
      status: 'updated',
      basePushCount: 1,
      pushes: [makePush(2, 'alice', '+1', '12/28 07:47', { tag: '→' })],
      media: [],
      totalPushes: 2,
    }).detail;
    expect(aligned.pushes).toHaveLength(2);
    expect(aligned.pushes.map((p) => p.content)).toEqual(['+1', '+1']);
  });

  it('deduplicates CONFIG_NEST polled deltas by floor and formats optimistic article date in UTC+8', () => {
    const nestBase: ArticleDetail = {
      ...makeDetail([
        makePush(1, 'alice', '+1', '12/28/2026 07:47', { tag: '→', mode: 'nest' }),
        makePush(2, 'bob', 'hi', '12/28/2026 07:47', { tag: '→', mode: 'nest' }),
      ]),
      commentMode: 'nest',
    };
    const merged = resolvePolledPushDelta(nestBase, {
      status: 'updated',
      basePushCount: 1,
      pushes: [
        makePush(2, 'bob', 'hi', '12/28/2026 07:47', { tag: '→', mode: 'nest' }),
        makePush(4, 'alice', '+1', '12/28/2026 07:47', { tag: '→', mode: 'nest' }),
      ],
      media: [],
    }).detail;
    expect(merged.pushes.map((p) => p.floor)).toEqual([1, 2, 4]);

    // Fixed UTC+8 across midnight boundary
    expect(formatOptimisticArticleDate(new Date('2026-04-04T16:00:00.000Z'))).toBe('4/05');
    expect(formatOptimisticArticleDate(new Date('2026-04-04T15:59:59.000Z'))).toBe('4/04');
  });
});

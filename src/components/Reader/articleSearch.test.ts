import { describe, expect, it } from 'vitest';
import type { ArticleLine, PushItem } from '../../../shared/types';
import {
  buildArticleSearchIndex,
  collectMatchingPushUserIds,
  EMPTY_ARTICLE_SEARCH_INDEX,
  findCaseInsensitiveRanges,
  MAX_ARTICLE_SEARCH_MATCHES,
  resolveCanonicalPushUserId,
} from './articleSearch';

function makePush(floor: number, overrides?: Partial<PushItem>): PushItem {
  const content = overrides?.content ?? `push ${floor}`;
  return {
    floor,
    tag: '推',
    userId: `user${floor}`,
    content,
    segments: overrides?.segments ?? [{ type: 'text', text: content }],
    ipDatetime: '01/01 12:00',
    isOp: false,
    media: [],
    ...overrides,
  };
}

describe('articleSearch (#95)', () => {
  it('returns EMPTY_ARTICLE_SEARCH_INDEX for blank queries', () => {
    expect(buildArticleSearchIndex([], [], '   ')).toBe(EMPTY_ARTICLE_SEARCH_INDEX);
  });

  it('indexes body lines, classic pushes, Nest commentLines, and OP inlineReplies while skipping tombstones', () => {
    const lines: ArticleLine[] = [
      {
        segments: [
          { type: 'text', text: 'Hello ' },
          { type: 'link', label: 'PTT', url: 'https://www.ptt.cc' },
          { type: 'text', text: ' hello again' },
        ],
      },
      { segments: [] },
      { segments: [{ type: 'floorRef', floor: 2, raw: '>>2 hello' }] },
    ];
    const pushes: PushItem[] = [
      makePush(1, { content: 'First HELLO', userId: 'alice' }),
      makePush(2, {
        userId: 'bob',
        commentLines: [
          { segments: [{ type: 'text', text: 'line one hello' }] },
          { segments: [{ type: 'text', text: 'line two hello' }] },
        ],
        inlineReplies: [{ segments: [{ type: 'text', text: 'OP says hello' }] }],
      }),
      makePush(3, { content: 'deleted hello', isDeleted: true }),
      makePush(4, { content: 'removed hello', isRemoved: true }),
    ];

    const index = buildArticleSearchIndex(lines, pushes, 'HeLLo');
    expect(index.queryLower).toBe('hello');
    expect(index.truncated).toBe(false);
    expect(Array.from(index.matchedBodyLines)).toEqual([0, 2]);
    expect(Array.from(index.matchedFloors)).toEqual([1, 2]);
    expect(index.matches).toEqual([
      { kind: 'body', lineIndex: 0, unitOccurrence: 0 },
      { kind: 'body', lineIndex: 0, unitOccurrence: 1 },
      { kind: 'body', lineIndex: 2, unitOccurrence: 0 },
      { kind: 'push', floor: 1, filteredIdx: 0, unitOccurrence: 0 },
      { kind: 'push', floor: 2, filteredIdx: 1, unitOccurrence: 0 },
      { kind: 'push', floor: 2, filteredIdx: 1, unitOccurrence: 1 },
      { kind: 'inlineReply', floor: 2, filteredIdx: 1, unitOccurrence: 2 },
    ]);
  });

  it('handles Unicode length-changing lowercase characters (e.g. Turkish İ)', () => {
    const text = 'İstanbul abc';
    const ranges = findCaseInsensitiveRanges(text, 'abc');
    expect(ranges).toEqual([{ start: 9, end: 12 }]);
    expect(text.slice(ranges[0].start, ranges[0].end)).toBe('abc');
  });

  it('caps matches at MAX_ARTICLE_SEARCH_MATCHES and sets truncated=true', () => {
    const lines: ArticleLine[] = [
      { segments: [{ type: 'text', text: 'a '.repeat(MAX_ARTICLE_SEARCH_MATCHES + 50) }] },
    ];
    const index = buildArticleSearchIndex(lines, [], 'a');
    expect(index.matches).toHaveLength(MAX_ARTICLE_SEARCH_MATCHES);
    expect(index.truncated).toBe(true);
  });

  it('ranks push user ID suggestions (exact > prefix > substring), skips tombstones, and resolves canonical IDs', () => {
    const pushes: PushItem[] = [
      makePush(1, { userId: 'xAlice' }),
      makePush(2, { userId: 'AliceLong' }),
      makePush(3, { userId: 'alice' }),
      makePush(4, { userId: 'ALICE' }),
      makePush(5, { userId: 'Al' }),
      makePush(6, { userId: 'aliceDeleted', isDeleted: true }),
      makePush(7, { userId: 'aliceRemoved', isRemoved: true }),
    ];
    expect(collectMatchingPushUserIds(pushes, 'al', 6)).toEqual([
      'Al',
      'alice',
      'AliceLong',
      'xAlice',
    ]);
    expect(collectMatchingPushUserIds(pushes, 'alice', 2)).toEqual(['alice', 'AliceLong']);
    expect(resolveCanonicalPushUserId(pushes, 'OpUser', 'XALICE')).toBe('xAlice');
    expect(resolveCanonicalPushUserId(pushes, 'OpUser', 'opuser')).toBe('OpUser');
    expect(resolveCanonicalPushUserId(pushes, 'OpUser', 'aliceDeleted')).toBeNull();
    expect(resolveCanonicalPushUserId(pushes, 'OpUser', 'aliceRemoved')).toBeNull();
    expect(resolveCanonicalPushUserId([...pushes, makePush(8, { userId: '-' })], 'OpUser', '-')).toBeNull();
    expect(resolveCanonicalPushUserId([], '-', '-')).toBeNull();
    expect(resolveCanonicalPushUserId(pushes, 'OpUser', 'nobody')).toBeNull();
  });

  it('indexes 1,500 pushes well within interactive latency budget (< 100ms)', () => {
    const lines: ArticleLine[] = Array.from({ length: 120 }, (_, i) => ({
      segments: [{ type: 'text', text: `正文第 ${i} 行測試效能與關鍵字 Pixel` }],
    }));
    const pushes: PushItem[] = Array.from({ length: 1500 }, (_, i) =>
      makePush(i + 1, {
        userId: `u${i % 200}`,
        content: i % 10 === 0 ? `第 ${i + 1} 樓推 Pixel 讚` : `一般路過推文 ${i + 1}`,
      }),
    );
    const start = performance.now();
    const index = buildArticleSearchIndex(lines, pushes, 'pixel');
    const elapsedMs = performance.now() - start;
    expect(index.matches).toHaveLength(120 + 150);
    expect(elapsedMs).toBeLessThan(100);
  });
});

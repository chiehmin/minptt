// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PushItem } from '../../../shared/types';
import {
  alignElementInScroller,
  ansiClassToCss,
  canMergePushWithPrev,
  computePushMergeLayout,
  extractCommentPlainText,
  formatPushFloorLabel,
  getPushTimeGapMinutes,
  isPushPartialError,
  makePushDraftKey,
  matchesPushTabFilter,
  matchesPushUser,
  MAX_PUSH_DRAFTS,
  notifySettledPushDraft,
  PUSH_DRAFT_STORAGE_KEY,
  readPushDraft,
  resolveArticleBaseYear,
  shouldUseInstantJump,
  stripCategoryPrefix,
  subscribeSettledPushDraft,
  writePushDraft,
} from './readerUtils';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makePush(overrides: Partial<PushItem> & { floor: number; userId: string }): PushItem {
  return {
    tag: '→',
    content: 'hi',
    segments: [{ type: 'text', text: overrides.content ?? 'hi' }],
    ipDatetime: '12/30 10:00',
    isOp: false,
    media: [],
    ...overrides,
  };
}

describe('readerUtils', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds owner-scoped draft keys and enforces LRU eviction, cleanup, and prototype safety', () => {
    expect(makePushDraftKey('Alice', 'NBA:M.1.A.1')).toBe('alice::NBA:M.1.A.1');
    expect(makePushDraftKey('   ', 'NBA:M.1.A.1')).toBe('_anon::NBA:M.1.A.1');
    expect(makePushDraftKey('Alice', '')).toBe('');

    writePushDraft('', 'ignored');
    expect(readPushDraft('')).toBe('');
    expect(readPushDraft('toString')).toBe('');

    // Malformed / non-object JSON is safely ignored
    globalThis.localStorage.setItem(PUSH_DRAFT_STORAGE_KEY, 'not-json');
    expect(readPushDraft('alice::k1')).toBe('');
    globalThis.localStorage.setItem(PUSH_DRAFT_STORAGE_KEY, '[]');
    expect(readPushDraft('alice::k1')).toBe('');
    expect(readPushDraft('constructor')).toBe('');

    // Write MAX_PUSH_DRAFTS + 2 drafts; oldest 2 are evicted while touching k0 keeps it alive
    for (let i = 0; i < MAX_PUSH_DRAFTS; i++) {
      writePushDraft(`u::k${i}`, `draft-${i}`);
    }
    writePushDraft('u::k0', 'draft-0-updated');
    writePushDraft('u::k_new', 'draft-new');
    expect(readPushDraft('u::k0')).toBe('draft-0-updated');
    expect(readPushDraft('u::k1')).toBe('');
    expect(readPushDraft('u::k_new')).toBe('draft-new');

    // Clearing all entries removes the storage key completely
    globalThis.localStorage.clear();
    writePushDraft('u::only', 'hello');
    expect(readPushDraft('u::only')).toBe('hello');
    writePushDraft('u::only', '   ');
    expect(globalThis.localStorage.getItem(PUSH_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it('dispatches settled push draft notifications and unsubscribes cleanly', () => {
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = subscribeSettledPushDraft('u::art1', a);
    const unsubB = subscribeSettledPushDraft('u::art1', b);
    notifySettledPushDraft('u::art1', 'done');
    expect(a).toHaveBeenCalledWith('done');
    expect(b).toHaveBeenCalledWith('done');

    unsubA();
    notifySettledPushDraft('u::art1', 'again');
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    unsubB();
    notifySettledPushDraft('u::art1', 'none');
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('identifies PushPartialError, strips category prefixes, and formats ANSI classes', () => {
    expect(isPushPartialError(null)).toBe(false);
    expect(isPushPartialError(new Error('nope'))).toBe(false);
    expect(
      isPushPartialError({
        name: 'PushPartialError',
        sentCount: 1,
        totalCount: 2,
        remainingText: 'rest',
      }),
    ).toBe(true);

    expect(stripCategoryPrefix('[問卦] 測試標題', '問卦')).toBe('測試標題');
    expect(stripCategoryPrefix('Re: [問卦] 回覆標題', '問卦')).toBe('Re: 回覆標題');
    expect(stripCategoryPrefix('Fw: [BOX ] Game 1', 'BOX ')).toBe('Fw: Game 1');
    expect(stripCategoryPrefix('無分類標題', null)).toBe('無分類標題');
    expect(stripCategoryPrefix('[問卦]', '問卦')).toBe('[問卦]');

    expect(ansiClassToCss()).toBe('');
    expect(ansiClassToCss('f3 hl')).toBe('ptt-ansi-f3 ptt-ansi-hl');
    expect(formatPushFloorLabel(5, 5)).toBe('5F');
    expect(formatPushFloorLabel(5, 8)).toBe('5–8F');
  });

  it('matches push user & tab filters including OP inline replies', () => {
    const withInline = makePush({
      floor: 1,
      userId: 'bob',
      tag: '→',
      inlineReplies: [{ segments: [{ type: 'text', text: 'thanks' }] }],
    });
    expect(matchesPushUser(withInline, 'bob', 'Alice')).toBe(true);
    expect(matchesPushUser(withInline, 'BOB', 'Alice')).toBe(true);
    expect(matchesPushUser(withInline, 'alice', 'Alice')).toBe(true);
    expect(matchesPushUser(withInline, 'carol', 'Alice')).toBe(false);

    expect(matchesPushTabFilter(withInline, 'op')).toBe(true);
    expect(matchesPushTabFilter(withInline, 'push')).toBe(false);
    expect(matchesPushTabFilter(makePush({ floor: 2, userId: 'a', tag: '推' }), 'push')).toBe(true);
    expect(matchesPushTabFilter(makePush({ floor: 3, userId: 'a', tag: '噓' }), 'boo')).toBe(true);
    expect(
      matchesPushTabFilter(
        makePush({
          floor: 4,
          userId: 'a',
          media: [{ id: 'm1', url: 'https://i.imgur.com/a.jpg', originalUrl: 'https://i.imgur.com/a.jpg', source: 'push' }],
        }),
        'media',
      ),
    ).toBe(true);
    expect(matchesPushTabFilter(withInline, 'all')).toBe(true);
  });

  it('computes push time gaps across midnight, year-end, and leap day', () => {
    expect(resolveArticleBaseYear('M.1798588800.A.123')).toBe(2026);
    expect(getPushTimeGapMinutes('', '10:00')).toBeNull();
    expect(getPushTimeGapMinutes('10:00', '10:00')).toBe(0);
    expect(getPushTimeGapMinutes('23:55', '00:05')).toBe(10);
    expect(getPushTimeGapMinutes('12/31 23:55', '01/01 00:05', 2026)).toBe(10);
    expect(getPushTimeGapMinutes('02/28 23:55', '02/29 00:05', 2025)).toBe(10);
    expect(getPushTimeGapMinutes('12/30 10:00', '12/30 10:20', 2026)).toBe(20);
    expect(getPushTimeGapMinutes('invalid', '10:00')).toBeNull();
  });

  it('computes merged push layout respecting polarity, gaps, divider, inline replies, and Nest mode', () => {
    const pushes: PushItem[] = [
      makePush({ floor: 1, userId: 'alice', tag: '推', ipDatetime: '12/30 10:00' }),
      makePush({ floor: 2, userId: 'alice', tag: '→', ipDatetime: '12/30 10:05' }),
      makePush({ floor: 3, userId: 'alice', tag: '推', ipDatetime: '12/30 10:10' }),
      // Opposite polarity breaks merge
      makePush({ floor: 4, userId: 'alice', tag: '噓', ipDatetime: '12/30 10:12' }),
      // Gap > 15 min breaks merge
      makePush({ floor: 5, userId: 'alice', tag: '→', ipDatetime: '12/30 10:40' }),
      // First new push across divider (baselineFloor = 5) breaks merge
      makePush({ floor: 6, userId: 'alice', tag: '→', ipDatetime: '12/30 10:41' }),
      // Non-contiguous floor breaks merge
      makePush({ floor: 8, userId: 'alice', tag: '→', ipDatetime: '12/30 10:42' }),
    ];

    const layout = computePushMergeLayout(pushes, true, 'legacy', true, 5, 2026);
    expect(layout[0]).toMatchObject({
      mergedWithPrev: false,
      mergedWithNext: true,
      groupStartIdx: 0,
      groupEndIdx: 2,
      groupEndFloor: 3,
      groupTag: '推',
      groupVoteCount: 2,
    });
    expect(layout[1]).toMatchObject({ mergedWithPrev: true, mergedWithNext: true, groupEndFloor: 3 });
    expect(layout[2]).toMatchObject({ mergedWithPrev: true, mergedWithNext: false, groupStartIdx: 0 });
    expect(layout[3].mergedWithPrev).toBe(false);
    expect(layout[4].mergedWithPrev).toBe(false);
    expect(layout[5].mergedWithPrev).toBe(false);
    expect(layout[6].mergedWithPrev).toBe(false);

    // Inline reply prevents merging the next push into the previous one
    const prevWithReply = makePush({
      floor: 1,
      userId: 'bob',
      inlineReplies: [{ segments: [{ type: 'text', text: 'reply' }] }],
    });
    expect(canMergePushWithPrev(prevWithReply, makePush({ floor: 2, userId: 'bob' }), false)).toBe(false);

    // Nest comments never merge
    expect(canMergePushWithPrev(makePush({ floor: 1, userId: 'bob' }), makePush({ floor: 2, userId: 'bob' }), false, 'nest')).toBe(false);

    // Disabled layout keeps every row standalone
    const disabled = computePushMergeLayout(pushes.slice(0, 2), false, 'legacy', false, 0, 2026);
    expect(disabled[0].mergedWithNext).toBe(false);
    expect(disabled[1].mergedWithPrev).toBe(false);
    expect(disabled[0].groupVoteCount).toBe(1);
    expect(disabled[1].groupVoteCount).toBe(0);
  });

  it('extracts comment plain text from multiline commentLines and chooses instant vs smooth scroll', () => {
    const nestPush = makePush({
      floor: 1,
      userId: 'u',
      commentLines: [
        {
          segments: [
            { type: 'floorRef', floor: 2, raw: '>>2' },
            { type: 'text', text: ' see ' },
            { type: 'link', url: 'https://example.com', label: 'link' },
          ],
        },
        {
          segments: [
            { type: 'image', url: 'https://i.verb.tw/abc.jpg', originalUrl: 'https://img.verb.tw/view/abc.jpg' },
            { type: 'text', text: ' ' },
            { type: 'youtube', videoId: 'dQw4w9WgXcQ', url: 'https://youtu.be/dQw4w9WgXcQ' },
          ],
        },
      ],
    });
    expect(extractCommentPlainText(nestPush)).toBe(
      '>>2 see https://example.com\nhttps://img.verb.tw/view/abc.jpg https://youtu.be/dQw4w9WgXcQ',
    );
    expect(extractCommentPlainText(makePush({ floor: 2, userId: 'u', content: 'plain' }))).toBe('plain');

    const scroller = document.createElement('div');
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 10_000, configurable: true });
    scroller.scrollTop = 0;
    expect(shouldUseInstantJump(scroller, 200)).toBe(false);
    expect(shouldUseInstantJump(scroller, 5000)).toBe(true);

    const target = document.createElement('div');
    target.scrollIntoView = vi.fn();
    expect(alignElementInScroller(null, target, 'top', 16, { block: 'start' })).toBe('fallback');
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);

    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
    target.getBoundingClientRect = () => new DOMRect(0, 300, 400, 40);
    expect(alignElementInScroller(scroller, target, 'top', 16, { block: 'start' })).toBe('direct');
    expect(scroller.scrollTop).toBe(284);
  });
});

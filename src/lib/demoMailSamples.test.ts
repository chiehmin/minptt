import { describe, expect, it } from 'vitest';
import {
  createDemoMailFixtures,
  createDemoTrackedThreads,
  DEMO_MAIL_SAMPLE_COUNT,
} from './demoMailSamples';
import { DEMO_MAIL_INITIAL_UNREAD_COUNT } from './demoMode';
import type { DemoSnapshot } from './demoSnapshot';

describe('demoMailSamples', () => {
  it('creates coherent sample mails covering unread, replied, marked, and ANSI details', () => {
    const { mails, details } = createDemoMailFixtures();
    expect(mails).toHaveLength(DEMO_MAIL_SAMPLE_COUNT);
    expect(mails.map((m) => m.index)).toEqual([5, 4, 3, 2, 1]);
    expect(mails.filter((m) => m.isUnread)).toHaveLength(DEMO_MAIL_INITIAL_UNREAD_COUNT);
    expect(mails.some((m) => m.isReplied)).toBe(true);
    expect(mails.some((m) => m.isMarked)).toBe(true);

    for (const mail of mails) {
      const detail = details.get(mail.index);
      expect(detail).toBeDefined();
      expect(detail?.title).toBe(mail.title);
      expect(detail?.lines.length).toBeGreaterThan(2);
    }

    const welcome = details.get(5)!;
    const hasAnsiColor = welcome.richLines?.some((line) =>
      line.segments.some((seg) => seg.type === 'text' && Boolean(seg.colorClass)),
    );
    expect(hasAnsiColor).toBe(true);
  });

  it('prefers live non-Over-18 snapshot articles across distinct boards and falls back cleanly', () => {
    const fallback = createDemoTrackedThreads(null, 1_700_000_000_000);
    expect(fallback).toHaveLength(4);
    expect(fallback[0].pinned).toBe(true);
    expect(fallback[0].hasReplyToMe).toBe(true);
    expect(fallback[1].hasOpReply).toBe(true);
    expect(fallback[3].unreadCount).toBe(0);

    const makeArticle = (board: string, id: string, pushes: number, requiresOver18 = false) => ({
      id,
      board,
      title: `[測試] ${board} ${id}`,
      category: '測試',
      cleanTitle: `${board} ${id}`,
      author: 'tester',
      authorId: 'tester',
      date: '12/31',
      url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
      aid: '#1Test0001',
      lines: [],
      pushes: Array.from({ length: pushes }, (_, i) => ({
        floor: i + 1,
        tag: '推' as const,
        userId: `u${i}`,
        content: 'hi',
        segments: [{ type: 'text' as const, text: 'hi' }],
        ipDatetime: '12/31 09:00',
        isOp: false,
        media: [],
      })),
      media: [],
      stats: { total: pushes, push: pushes, boo: 0, arrow: 0, score: pushes },
      requiresOver18,
    });

    const snapshot = {
      version: 1,
      generatedAt: '2026-12-31T00:00:00Z',
      hotBoards: [],
      hotArticles: { mode: 'all' as const, articles: [], scannedBoards: [], failedBoards: [], skippedOver18Boards: [], updatedAt: 0 },
      boards: {},
      articles: {
        'gossiping:M.1': makeArticle('Gossiping', 'M.1', 99, true),
        'nba:M.2': makeArticle('NBA', 'M.2', 40),
        'stock:M.3': makeArticle('Stock', 'M.3', 30),
        'c_chat:M.4': makeArticle('C_Chat', 'M.4', 25),
        'baseball:M.5': makeArticle('Baseball', 'M.5', 20),
      },
    } satisfies DemoSnapshot;

    const seeded = createDemoTrackedThreads(snapshot, 1_700_000_000_000);
    expect(seeded.map((t) => t.board)).toEqual(['NBA', 'Stock', 'C_Chat', 'Baseball']);
    expect(seeded[0].latestKnownFloor).toBe(40);
    expect(seeded[0].lastSeenFloor).toBe(35);
    expect(seeded[0].unreadCount).toBe(5);
  });
});

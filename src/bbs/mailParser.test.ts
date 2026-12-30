import { describe, expect, it } from 'vitest';
import {
  mergePagerPageEntries,
  mergePagerPageLines,
  parseMailContent,
  parseMailListLines,
  parseMailListScreen,
  parseMailPagerFooter,
  stripMailAuthorNickname,
  type RawMailScreenLine,
} from './mailParser';

describe('PTT mailParser', () => {
  it('parses pttbbs mail list rows with unread, marked, replied, and normal flags', () => {
    const sampleRows = [
      '●  125 + 12/26 cmturtle     □ [通知] 測試站內信',
      '   124    1/05 SYSOP        ◇ 歡迎來到批踢踢實業坊',
      '   123 m 12/24 alice        R: 關於聚餐時間',
      '   122 r 12/23 bob          □ 剛剛寄出的檔案',
      '   121 D 12/22 spammer      □ 已刪除信件',
      '                                                                                ',
    ];

    const parsed = parseMailListLines(sampleRows);
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toMatchObject({
      index: 125,
      date: '12/26',
      author: 'cmturtle',
      title: '[通知] 測試站內信',
      isUnread: true,
      isReply: false,
    });
    expect(parsed[1]).toMatchObject({
      index: 124,
      date: '1/05',
      author: 'SYSOP',
      title: '歡迎來到批踢踢實業坊',
      isUnread: false,
    });
    expect(parsed[2]).toMatchObject({
      index: 123,
      isMarked: true,
      isReply: true,
      title: 'Re: 關於聚餐時間',
    });
    expect(parsed[3]).toMatchObject({
      index: 122,
      isReplied: true,
    });
  });

  it('parses pttbbs pager footer line range and completion percentage', () => {
    const mid = parseMailPagerFooter('  瀏覽 第 1/2 頁 ( 52%)  目前顯示: 第 01~23 行  (y)回應');
    expect(mid).toEqual({ startLine: 1, endLine: 23, percent: 52, isEnd: false });

    const end = parseMailPagerFooter('  瀏覽 第 2/2 頁 (100%)  目前顯示: 第 18~40 行  (y)回應');
    expect(end).toEqual({ startLine: 18, endLine: 40, percent: 100, isEnd: true });
  });

  it('merges overlapping pager pages cleanly without duplicating lines', () => {
    const page1 = ['L1', 'L2', 'L3', 'L4', 'L5'];
    const page2 = ['L4', 'L5', 'L6', 'L7', 'L8'];
    expect(mergePagerPageLines(page1, page2, 5, 4)).toEqual([
      'L1',
      'L2',
      'L3',
      'L4',
      'L5',
      'L6',
      'L7',
      'L8',
    ]);
  });

  it('extracts mail header metadata and trims blank padding around body', () => {
    const raw = [
      ' 作者  alice (愛麗絲)                                                         ',
      ' 標題  [詢問] 週末有空嗎                                                       ',
      ' 時間  Sat Dec 26 21:00:00 2026                                               ',
      '───────────────────────────────────────',
      '',
      '嗨！這週末要不要一起去吃飯？',
      'https://example.com/menu',
      '',
      '--                                                                            ',
      '※ 發信站: 批踢踢實業坊(ptt.cc)',
      '',
    ];
    const detail = parseMailContent(raw);
    expect(detail.author).toBe('alice (愛麗絲)');
    expect(detail.authorId).toBe('alice');
    expect(detail.title).toBe('[詢問] 週末有空嗎');
    expect(detail.date).toBe('Sat Dec 26 21:00:00 2026');
    expect(detail.bodyLines[0]).toBe('嗨！這週末要不要一起去吃飯？');
    expect(detail.bodyLines[1]).toBe('https://example.com/menu');
  });

  it('supports M/R unread flags, tight no-space index+flag (125+), and alice(nick) stripping (#18)', () => {
    const rows = [
      '●  125+ 12/26 cmturtle      □ 緊鄰未讀',
      '   124+12/26  bob(鮑伯)     □ 緊鄰日期與暱稱',
      '   123 M 12/24 alice        □ 未讀已標記',
      '   122 R 12/23 dave         R: 未讀已回覆',
      '  1000m 1/05  eve(伊芙)     □ 已讀已標記',
      '   999 r 1/04 frank         R: 已讀已回覆',
      '   12512/26   badrow        □ 缺少空白不可匹配',
      '   120   1/01 user.bbs@ptt2 □ 跨站信件',
    ];
    const parsed = parseMailListLines(rows);
    expect(parsed).toHaveLength(7);
    expect(parsed[0]).toMatchObject({ index: 125, isUnread: true, author: 'cmturtle' });
    expect(parsed[1]).toMatchObject({ index: 124, isUnread: true, author: 'bob' });
    expect(parsed[2]).toMatchObject({ index: 123, isUnread: true, isMarked: true, author: 'alice' });
    expect(parsed[3]).toMatchObject({
      index: 122,
      isUnread: true,
      isReplied: true,
      isReply: true,
      title: 'Re: 未讀已回覆',
    });
    expect(parsed[4]).toMatchObject({ index: 1000, isUnread: false, isMarked: true, author: 'eve' });
    expect(parsed[5]).toMatchObject({ index: 999, isUnread: false, isReplied: true });
    expect(parsed[6]).toMatchObject({ index: 120, author: 'user.bbs@ptt2' });

    expect(stripMailAuthorNickname('alice(愛麗絲)')).toBe('alice');
    expect(stripMailAuthorNickname('alice (愛麗絲)')).toBe('alice');
    expect(stripMailAuthorNickname('user.bbs@ptt2.cc')).toBe('user.bbs@ptt2.cc');

    const detail = parseMailContent([
      ' 作者  alice(愛麗絲)                                                          ',
      ' 標題  無空白暱稱測試                                                          ',
      ' 時間  Sun Dec 27 10:00:00 2026                                               ',
      '',
      '內文',
    ]);
    expect(detail.authorId).toBe('alice');
    expect(detail.author).toBe('alice(愛麗絲)');
  });

  it('parseMailListScreen captures cursor metadata on rows 3..22 and tracks deleted cursor rows (#18)', () => {
    const screen = Array.from({ length: 24 }, () => '');
    screen[0] = '【郵件選單】';
    screen[2] = '  編號    日 期  作 者       信 件 標 題';
    screen[3] = '     1   12/25 alice        □ 第一封';
    screen[4] = '>    2 m 12/26 bob          □ 第二封（保留）';
    screen[5] = '     3 D 12/27 carol        □ 已刪';
    screen[23] = '● 999   12/28 fake         □ 頁尾假游標';

    const parsed = parseMailListScreen(screen);
    expect(parsed.rows.map((r) => r.index)).toEqual([1, 2]);
    expect(parsed.cursorEntry).toMatchObject({
      index: 2,
      row: 4,
      isCursor: true,
      isMarked: true,
      isDeleted: false,
      author: 'bob',
    });

    screen[4] = '     2 m 12/26 bob          □ 第二封（保留）';
    screen[5] = '●    3 D 12/27 carol        □ 已刪';
    const onDeleted = parseMailListScreen(screen);
    expect(onDeleted.cursorEntry).toMatchObject({ index: 3, isDeleted: true });
    expect(onDeleted.rows.map((r) => r.index)).toEqual([1, 2]);
  });

  it('parseMailPagerFooter treats N/N without percent as end, but respects explicit < 100%', () => {
    expect(parseMailPagerFooter('  瀏覽 第 1/1 頁')).toMatchObject({ percent: null, isEnd: true });
    expect(parseMailPagerFooter('  瀏覽 第 2/2 頁 ( 80%)')).toMatchObject({
      percent: 80,
      isEnd: false,
    });
    // Truncated split packet mid-percent must NOT set isEnd = true
    expect(parseMailPagerFooter('  瀏覽 第 2/2 頁 ( 8')).toMatchObject({
      percent: null,
      isEnd: false,
    });
    expect(parseMailPagerFooter('  瀏覽 第 3/3 頁 (10')).toMatchObject({
      percent: null,
      isEnd: false,
    });
    expect(parseMailPagerFooter('  瀏覽 第 2/2 頁 ( 80%')).toMatchObject({
      percent: null,
      isEnd: false,
    });
  });

  it('parseMailContent stops header parsing after divider or body and does not overwrite date', () => {
    const parsed = parseMailContent(
      [
        ' 作者  alice (暱稱)',
        ' 標題  聚餐通知',
        ' 時間  Tue Dec 29 10:00:00 2026',
        '───────────────────────────────────────',
        '大家好',
        '時間：明天 19:00',
      ],
      {},
    );
    expect(parsed.date).toBe('Tue Dec 29 10:00:00 2026');
    expect(parsed.bodyLines).toEqual(['大家好', '時間：明天 19:00']);
  });

  it('preserves ANSI color runs across multi-page pager merges and annotates mail quotes, signatures, meta, and links', () => {
    const page1: RawMailScreenLine[] = [
      { text: ' 作者  craft (我是宇宙人)' },
      { text: ' 標題  Test' },
      { text: ' 時間  Wed Dec 30 23:30:00 2026' },
      { text: '───────────────────────────────────────' },
      { text: '' },
      {
        text: '重點：請看 https://www.ptt.cc/bbs/Test/M.1.A.001.html。',
        runs: [
          { text: '重點：', colorClass: 'f3 hl' },
          { text: '請看 https://www.ptt.cc/bbs/Test/M.1.A.001.html。', colorClass: 'f6' },
        ],
      },
      {
        text: ': 引用原文內容',
        runs: [{ text: ': 引用原文內容', colorClass: 'f6' }],
      },
    ];
    const page2: RawMailScreenLine[] = [
      {
        text: ': 引用原文內容',
        runs: [{ text: ': 引用原文內容', colorClass: 'f6' }],
      },
      { text: '' },
      { text: '--', runs: [{ text: '--' }] },
      {
        text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
        runs: [
          {
            text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
            colorClass: 'f2',
          },
        ],
      },
      {
        text: '    ',
        runs: [{ text: '    ', colorClass: 'b4' }],
      },
      { text: '' },
    ];

    const merged = mergePagerPageEntries(page1, page2, 7, 7, (e) => e.text);
    expect(merged).toHaveLength(12);

    const parsed = parseMailContent(
      merged.map((e) => e.text),
      {},
      merged.map((e) => e.runs),
    );
    expect(parsed.bodyLines).toEqual([
      '重點：請看 https://www.ptt.cc/bbs/Test/M.1.A.001.html。',
      ': 引用原文內容',
      '',
      '--',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
      '',
    ]);
    expect(parsed.richLines[0]).toEqual({
      segments: [
        { type: 'text', text: '重點：', colorClass: 'f3 hl' },
        { type: 'text', text: '請看 ', colorClass: 'f6' },
        {
          type: 'link',
          url: 'https://www.ptt.cc/bbs/Test/M.1.A.001.html',
          label: 'https://www.ptt.cc/bbs/Test/M.1.A.001.html',
        },
        { type: 'text', text: '。', colorClass: 'f6' },
      ],
    });
    expect(parsed.richLines[1]).toEqual({
      segments: [{ type: 'text', text: ': 引用原文內容', colorClass: 'f6' }],
      isQuote: true,
    });
    expect(parsed.richLines[3]).toEqual({
      segments: [{ type: 'text', text: '--' }],
      isSignature: true,
    });
    expect(parsed.richLines[4]).toEqual({
      segments: [
        {
          type: 'text',
          text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
          colorClass: 'f2',
        },
      ],
      isMeta: true,
    });
    // Background-colored trailing space bar is preserved rather than trimmed as blank padding
    expect(parsed.richLines[5]).toEqual({
      segments: [{ type: 'text', text: '    ', colorClass: 'b4' }],
      isSignature: true,
    });
  });
});

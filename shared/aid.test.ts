import { describe, expect, it } from 'vitest';
import {
  aidToArticleId,
  articleIdToAid,
  calcClassicPushMaxBytes,
  CLASSIC_PUSH_MAX_BYTES,
  extractTitleParts,
  getBig5ByteLength,
  hasPushLineExceeding,
  isValidArticleId,
  isValidBoardName,
  parseArticleJumpTarget,
  splitPushText,
} from './aid.js';

describe('PTT AID conversion', () => {
  it('round-trips standard M. article IDs accurately', () => {
    const id = 'M.1419434423.A.DF0';
    const aid = articleIdToAid(id);
    expect(aid).toBe('#1Kcjcttm');
    expect(aidToArticleId(aid!)).toBe(id);
  });

  it('round-trips recent timestamps and G. prefix', () => {
    const mId = 'M.1798289718.A.B98';
    const mAid = articleIdToAid(mId);
    expect(mAid).toMatch(/^#[0-9A-Za-z\-_]{8}$/);
    expect(aidToArticleId(mAid!)).toBe(mId);

    const gId = 'G.1700000000.A.00F';
    const gAid = articleIdToAid(gId);
    expect(gAid).toMatch(/^#[0-9A-Za-z\-_]{8}$/);
    expect(aidToArticleId(gAid!)).toBe(gId);
  });

  it('handles .html suffix and returns null for invalid IDs', () => {
    expect(articleIdToAid('M.1419434423.A.DF0.html')).toBe('#1Kcjcttm');
    expect(articleIdToAid('invalid')).toBeNull();
    expect(aidToArticleId('#short')).toBeNull();
  });
});

describe('Big5 push byte calculation and splitting', () => {
  it('counts ASCII as 1 byte and CJK as 2 bytes', () => {
    expect(getBig5ByteLength('abc 123')).toBe(7);
    expect(getBig5ByteLength('推一個')).toBe(6);
    expect(getBig5ByteLength('推PTT讚')).toBe(7);
  });

  it('splits long push comments without cutting characters', () => {
    const chunks = splitPushText('這是一段很長很長很長很長很長很長很長的測試推文內容喔喔喔', 20);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(getBig5ByteLength(c)).toBeLessThanOrEqual(20);
    }
    expect(chunks.join('')).toBe('這是一段很長很長很長很長很長很長很長的測試推文內容喔喔喔');
  });

  it('caps CLASSIC_PUSH_MAX_BYTES at 33 cols so 17 CJK chars wrap at 16+1 instead of truncating on IP-logging boards', () => {
    expect(CLASSIC_PUSH_MAX_BYTES).toBe(33);
    expect(splitPushText('一二三四五六七八九十甲乙丙丁戊己庚', CLASSIC_PUSH_MAX_BYTES)).toEqual([
      '一二三四五六七八九十甲乙丙丁戊己',
      '庚',
    ]);
    expect(splitPushText('一二三四五六七八九十甲乙丙丁戊己!', CLASSIC_PUSH_MAX_BYTES)).toEqual([
      '一二三四五六七八九十甲乙丙丁戊己!',
    ]);
    expect(splitPushText('a'.repeat(34), CLASSIC_PUSH_MAX_BYTES)).toEqual(['a'.repeat(33), 'a']);
    // 16 CJK (32) + '!' (1) = 33 cols; adding another CJK (2) pushes only that CJK to line 2
    expect(splitPushText('一二三四五六七八九十甲乙丙丁戊己!中', CLASSIC_PUSH_MAX_BYTES)).toEqual([
      '一二三四五六七八九十甲乙丙丁戊己!',
      '中',
    ]);
    // 15 CJK (30) + 4 ASCII (4) = 34 cols -> wraps cleanly at 33 + 1
    expect(splitPushText('一二三四五六七八九十甲乙丙丁戊abcd', CLASSIC_PUSH_MAX_BYTES)).toEqual([
      '一二三四五六七八九十甲乙丙丁戊abc',
      'd',
    ]);
  });

  it('keeps image URLs intact on their own line instead of chopping mid-URL at 34B', () => {
    const chunks = splitPushText('看看這張圖 https://iili.io/pUrR9R34.jpg', 34);
    expect(chunks).toEqual(['看看這張圖', 'https://iili.io/pUrR9R34.jpg']);
    for (const c of chunks) {
      expect(getBig5ByteLength(c)).toBeLessThanOrEqual(34);
    }
  });

  it('splits text before and after an intact URL into 3 clean lines when overflowing 34B', () => {
    const chunks = splitPushText('這畫面超讚 https://iili.io/pUrR9R34.jpg 大家覺得呢', 34);
    expect(chunks).toEqual(['這畫面超讚', 'https://iili.io/pUrR9R34.jpg', '大家覺得呢']);
    for (const c of chunks) {
      expect(getBig5ByteLength(c)).toBeLessThanOrEqual(34);
    }
  });

  it('preserves explicit newlines as clean push lines and skips blank lines', () => {
    expect(splitPushText('第一行\nhttps://iili.io/pUrR9R34.jpg', 34)).toEqual([
      '第一行',
      'https://iili.io/pUrR9R34.jpg',
    ]);
    expect(splitPushText('第一行\r\n\r\n第二行\n  \n', 34)).toEqual(['第一行', '第二行']);
  });

  it('keeps a short URL on the same line when total bytes fit within maxBytes', () => {
    expect(getBig5ByteLength('推 https://is.gd/abc123')).toBe(23);
    expect(splitPushText('推 https://is.gd/abc123', 34)).toEqual(['推 https://is.gd/abc123']);
  });

  it('keeps multiple URLs intact across lines when each URL fits within maxBytes', () => {
    const chunks = splitPushText(
      'https://iili.io/pUrR9R34.jpg https://iili.io/abcd1234.jpg',
      34,
    );
    expect(chunks).toEqual(['https://iili.io/pUrR9R34.jpg', 'https://iili.io/abcd1234.jpg']);
  });

  it('computes exact pttbbs classic push widths for all showIp/aligned/userId combinations with 33-col fail-safe', () => {
    expect(calcClassicPushMaxBytes(null)).toBe(33);
    expect(calcClassicPushMaxBytes(undefined, 'craft')).toBe(33);
    expect(calcClassicPushMaxBytes({})).toBe(33);
    expect(calcClassicPushMaxBytes({ showIp: true, aligned: true }, 'craft')).toBe(33);
    expect(calcClassicPushMaxBytes({ showIp: true, aligned: true }, 'tester12char')).toBe(33);
    expect(calcClassicPushMaxBytes({ showIp: true, aligned: false }, 'craft')).toBe(40);
    expect(calcClassicPushMaxBytes({ showIp: true, aligned: false }, 'craft,')).toBe(40);
    expect(calcClassicPushMaxBytes({ showIp: true, aligned: false }, 'tester12char')).toBe(33);
    expect(calcClassicPushMaxBytes({ showIp: true, aligned: false }, '')).toBe(33);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: true }, 'craft')).toBe(48);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: true }, 'tester12char')).toBe(48);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: false }, 'craft')).toBe(55);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: false }, 'testertwo')).toBe(51);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: false }, 'tester12char')).toBe(48);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: false }, 'a')).toBe(59);
    expect(calcClassicPushMaxBytes({ showIp: false, aligned: false }, null)).toBe(48);
  });

  it('checks whether any trimmed explicit line exceeds maxBytes', () => {
    expect(hasPushLineExceeding('', 33)).toBe(false);
    expect(hasPushLineExceeding('   \n  ', 33)).toBe(false);
    expect(hasPushLineExceeding('第一行\n第二行\n第三行', 33)).toBe(false);
    expect(hasPushLineExceeding(`  ${'a'.repeat(33)}  `, 33)).toBe(false);
    expect(hasPushLineExceeding(`  ${'a'.repeat(34)}  `, 33)).toBe(true);
    expect(hasPushLineExceeding('短行\n這樣在看板就能看出哪些文章有新推文', 33)).toBe(true);
  });
});

describe('Title extraction & validators', () => {
  it('parses category, reply flag, and clean thread title', () => {
    expect(extractTitleParts('Re: [問卦] 有沒有 MinPtt 的八卦？')).toEqual({
      category: '問卦',
      cleanTitle: '[問卦] 有沒有 MinPtt 的八卦？',
      isReply: true,
    });
    expect(extractTitleParts('[情報] 免費好康')).toEqual({
      category: '情報',
      cleanTitle: '[情報] 免費好康',
      isReply: false,
    });
  });

  it('validates board names and article IDs strictly', () => {
    expect(isValidBoardName('Gossiping')).toBe(true);
    expect(isValidBoardName('C_Chat')).toBe(true);
    expect(isValidBoardName('Boy-Girl')).toBe(true);
    expect(isValidBoardName('C.Chat')).toBe(true);
    expect(isValidBoardName('1A2B')).toBe(true);
    expect(isValidBoardName('.')).toBe(false);
    expect(isValidBoardName('..')).toBe(false);
    expect(isValidBoardName('...')).toBe(false);
    expect(isValidBoardName('a..b')).toBe(false);
    expect(isValidBoardName('_hidden')).toBe(false);
    expect(isValidBoardName('-dash')).toBe(false);
    expect(isValidBoardName('__HOT__')).toBe(false);
    expect(isValidBoardName('')).toBe(false);
    expect(isValidBoardName('Test\r')).toBe(false);
    expect(isValidBoardName('a'.repeat(33))).toBe(false);
    expect(isValidBoardName('../etc/passwd')).toBe(false);
    expect(isValidArticleId('M.1798289718.A.B98')).toBe(true);
    expect(isValidArticleId('M.1234.A.XYZ')).toBe(false);
  });
});

describe('Direct #AID and PTT URL jump parser', () => {
  it('parses full PTT web URLs', () => {
    expect(
      parseArticleJumpTarget('https://www.ptt.cc/bbs/Gossiping/M.1419434423.A.DF0.html'),
    ).toEqual({
      board: 'Gossiping',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
    });
  });

  it('parses #AID (Board), #AID Board, and Board #AID formats', () => {
    expect(parseArticleJumpTarget('#1Kcjcttm (Baseball)')).toEqual({
      board: 'Baseball',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
    });
    expect(parseArticleJumpTarget('#1Kcjcttm Stock')).toEqual({
      board: 'Stock',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
    });
    expect(parseArticleJumpTarget('C_Chat/#1Kcjcttm')).toEqual({
      board: 'C_Chat',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
    });
  });

  it('uses fallbackBoard for bare #AID and ignores __HOT__', () => {
    expect(parseArticleJumpTarget('#1Kcjcttm', 'Tech_Job')).toEqual({
      board: 'Tech_Job',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
    });
    expect(parseArticleJumpTarget('#1Kcjcttm', '__HOT__')).toEqual({
      board: null,
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
    });
  });

  it('returns null for normal board names or search queries', () => {
    expect(parseArticleJumpTarget('Gossiping')).toBeNull();
    expect(parseArticleJumpTarget('recommend:50')).toBeNull();
  });
});

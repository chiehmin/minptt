import { describe, expect, it } from 'vitest';
import {
  classifyOriginScanLine,
  classifyUrl,
  cleanFallbackTitle,
  createOriginLineScanner,
  detectHasAnsiArt,
  ensureSpaceBeforeInlineToken,
  findPushOriginBoundaryIndex,
  getImageFallbackCandidates,
  getImageReferrerPolicy,
  isOver18Html,
  tokenizeTextWithUrls,
  upgradeKnownHttpsImageUrl,
} from './pttParserCore';
import type { ArticleLine } from './types';

describe('upgradeKnownHttpsImageUrl', () => {
  it('upgrades http:// to https:// for known HTTPS-capable image hosts', () => {
    const hosts = [
      'i.imgur.com',
      'imgur.com',
      'www.imgur.com',
      'm.imgur.com',
      'i.meee.com.tw',
      'meee.com.tw',
      'www.meee.com.tw',
      'pbs.twimg.com',
      'iili.io',
      'files.catbox.moe',
      'i.redd.it',
      'preview.redd.it',
      'i.ibb.co',
      'i.postimg.cc',
      'upload.cc',
      'i.ytimg.com',
      'cdn.discordapp.com',
      'media.discordapp.net',
      'duk.tw',
      'www.duk.tw',
      'i.verb.tw',
      'img.verb.tw',
    ];
    for (const host of hosts) {
      expect(upgradeKnownHttpsImageUrl(`http://${host}/abc.jpg`)).toBe(
        `https://${host}/abc.jpg`,
      );
    }
    expect(upgradeKnownHttpsImageUrl('HTTP://I.IMGUR.COM/TN8U8Dq.jpg')).toBe(
      'https://i.imgur.com/TN8U8Dq.jpg',
    );
  });

  it('leaves unknown hosts, already-https URLs, custom ports, and invalid strings untouched', () => {
    expect(upgradeKnownHttpsImageUrl('http://example.com/pic.jpg')).toBe(
      'http://example.com/pic.jpg',
    );
    expect(upgradeKnownHttpsImageUrl('https://i.imgur.com/TN8U8Dq.jpg')).toBe(
      'https://i.imgur.com/TN8U8Dq.jpg',
    );
    expect(upgradeKnownHttpsImageUrl('http://i.imgur.com:8080/TN8U8Dq.jpg')).toBe(
      'http://i.imgur.com:8080/TN8U8Dq.jpg',
    );
    expect(upgradeKnownHttpsImageUrl('not-a-url')).toBe('not-a-url');
  });
});

describe('classifyUrl image normalization & Taiwan PTT hosts', () => {
  it('upgrades http://i.imgur.com direct links to https while preserving originalUrl', () => {
    expect(classifyUrl('http://i.imgur.com/TN8U8Dq.jpg')).toEqual({
      type: 'image',
      url: 'https://i.imgur.com/TN8U8Dq.jpg',
      originalUrl: 'http://i.imgur.com/TN8U8Dq.jpg',
    });
    expect(classifyUrl('http://i.meee.com.tw/IMHwvIP.jpg')).toEqual({
      type: 'image',
      url: 'https://i.meee.com.tw/IMHwvIP.jpg',
      originalUrl: 'http://i.meee.com.tw/IMHwvIP.jpg',
    });
    expect(classifyUrl('http://duk.tw/k9wan9.jpg')).toEqual({
      type: 'image',
      url: 'https://duk.tw/k9wan9.jpg',
      originalUrl: 'http://duk.tw/k9wan9.jpg',
    });
    expect(classifyUrl('http://i.verb.tw/mGkkiPSX.jpg')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/mGkkiPSX.jpg',
      originalUrl: 'http://i.verb.tw/mGkkiPSX.jpg',
    });
  });

  it('normalizes apex imgur direct links and .gifv links to i.imgur.com', () => {
    expect(classifyUrl('https://imgur.com/TN8U8Dq.png')).toEqual({
      type: 'image',
      url: 'https://i.imgur.com/TN8U8Dq.png',
      originalUrl: 'https://imgur.com/TN8U8Dq.png',
    });
    expect(classifyUrl('http://m.imgur.com/TN8U8Dq.JPEG')).toEqual({
      type: 'image',
      url: 'https://i.imgur.com/TN8U8Dq.jpeg',
      originalUrl: 'http://m.imgur.com/TN8U8Dq.JPEG',
    });
    expect(classifyUrl('https://i.imgur.com/abc.gifv')).toEqual({
      type: 'image',
      url: 'https://i.imgur.com/abc.gif',
      originalUrl: 'https://i.imgur.com/abc.gifv',
    });
    expect(classifyUrl('http://i.imgur.com/abc123.gifv')).toEqual({
      type: 'image',
      url: 'https://i.imgur.com/abc123.gif',
      originalUrl: 'http://i.imgur.com/abc123.gifv',
    });
  });

  it('recognizes meee.com.tw/<id>, meee.com.tw/<id>.ext, and duk.tw/<id> while excluding reserved site paths', () => {
    expect(classifyUrl('https://meee.com.tw/IMHwvIP')).toEqual({
      type: 'image',
      url: 'https://i.meee.com.tw/IMHwvIP.jpg',
      originalUrl: 'https://meee.com.tw/IMHwvIP',
    });
    expect(classifyUrl('https://www.meee.com.tw/IMHwvIP/')).toEqual({
      type: 'image',
      url: 'https://i.meee.com.tw/IMHwvIP.jpg',
      originalUrl: 'https://www.meee.com.tw/IMHwvIP/',
    });
    expect(classifyUrl('http://meee.com.tw/IMHwvIP.png')).toEqual({
      type: 'image',
      url: 'https://i.meee.com.tw/IMHwvIP.png',
      originalUrl: 'http://meee.com.tw/IMHwvIP.png',
    });
    expect(classifyUrl('https://duk.tw/k9wan9')).toEqual({
      type: 'image',
      url: 'https://duk.tw/k9wan9.jpg',
      originalUrl: 'https://duk.tw/k9wan9',
    });
    expect(classifyUrl('http://www.duk.tw/ab12/')).toEqual({
      type: 'image',
      url: 'https://duk.tw/ab12.jpg',
      originalUrl: 'http://www.duk.tw/ab12/',
    });

    const reserved = [
      'about',
      'terms',
      'privacy',
      'upload',
      'login',
      'register',
      'signin',
      'albums',
      'gallery',
      'api',
      'static',
      'assets',
      'search',
      'explore',
      'faq',
      'contact',
      'report',
    ];
    for (const path of reserved) {
      expect(classifyUrl(`https://meee.com.tw/${path}`), `meee /${path}`).toEqual({
        type: 'link',
        url: `https://meee.com.tw/${path}`,
        label: `https://meee.com.tw/${path}`,
      });
      expect(classifyUrl(`https://duk.tw/${path}`), `duk /${path}`).toEqual({
        type: 'link',
        url: `https://duk.tw/${path}`,
        label: `https://duk.tw/${path}`,
      });
      expect(classifyUrl(`https://imgur.com/${path}`), `imgur /${path}`).toEqual({
        type: 'link',
        url: `https://imgur.com/${path}`,
        label: `https://imgur.com/${path}`,
      });
    }
  });

  it('normalizes img.verb.tw/view/* and i.verb.tw/<id> to i.verb.tw while leaving site pages and delete links as links (#75)', () => {
    expect(classifyUrl('https://img.verb.tw/view/KM2qFqBO.jpg')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/KM2qFqBO.jpg',
      originalUrl: 'https://img.verb.tw/view/KM2qFqBO.jpg',
    });
    expect(classifyUrl('http://img.verb.tw/view/yMpXIaRj.GIF?v=1')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/yMpXIaRj.gif',
      originalUrl: 'http://img.verb.tw/view/yMpXIaRj.GIF?v=1',
    });
    expect(classifyUrl('https://img.verb.tw/view/KM2qFqBO')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/KM2qFqBO.jpg',
      originalUrl: 'https://img.verb.tw/view/KM2qFqBO',
    });
    expect(classifyUrl('https://img.verb.tw/view/KM2qFqBO/')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/KM2qFqBO.jpg',
      originalUrl: 'https://img.verb.tw/view/KM2qFqBO/',
    });
    expect(classifyUrl('https://i.verb.tw/z5u8IwuQ')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/z5u8IwuQ.jpg',
      originalUrl: 'https://i.verb.tw/z5u8IwuQ',
    });
    expect(classifyUrl('http://i.verb.tw/z5u8IwuQ/')).toEqual({
      type: 'image',
      url: 'https://i.verb.tw/z5u8IwuQ.jpg',
      originalUrl: 'http://i.verb.tw/z5u8IwuQ/',
    });

    // Site routes, delete URLs, and root non-view paths remain links
    for (const nonImage of [
      'https://img.verb.tw/',
      'https://img.verb.tw/home/upload/',
      'https://img.verb.tw/home/developers/',
      'https://img.verb.tw/delete/KM2qFqBO/secret',
      'https://img.verb.tw/KM2qFqBO',
      'https://i.verb.tw/about',
      'https://img.verb.tw/view/about',
    ]) {
      expect(classifyUrl(nonImage), nonImage).toEqual({
        type: 'link',
        url: nonImage,
        label: nonImage,
      });
    }

    // Static assets on img.verb.tw are not rewritten to i.verb.tw
    expect(classifyUrl('https://img.verb.tw/og-image.jpg')).toEqual({
      type: 'image',
      url: 'https://img.verb.tw/og-image.jpg',
      originalUrl: 'https://img.verb.tw/og-image.jpg',
    });

    // Extensionless verb.tw links get bounded extension fallbacks; explicit extensions do not
    expect(
      getImageFallbackCandidates(
        'https://i.verb.tw/KM2qFqBO.jpg',
        'https://img.verb.tw/view/KM2qFqBO',
      ),
    ).toEqual([
      'https://i.verb.tw/KM2qFqBO.jpg',
      'https://i.verb.tw/KM2qFqBO.png',
      'https://i.verb.tw/KM2qFqBO.webp',
      'https://i.verb.tw/KM2qFqBO.gif',
    ]);
    expect(
      getImageFallbackCandidates(
        'https://i.verb.tw/z5u8IwuQ.jpg',
        'https://i.verb.tw/z5u8IwuQ',
      ),
    ).toEqual([
      'https://i.verb.tw/z5u8IwuQ.jpg',
      'https://i.verb.tw/z5u8IwuQ.png',
      'https://i.verb.tw/z5u8IwuQ.webp',
      'https://i.verb.tw/z5u8IwuQ.gif',
    ]);
    expect(
      getImageFallbackCandidates(
        'https://i.verb.tw/KM2qFqBO.png',
        'https://img.verb.tw/view/KM2qFqBO.png',
      ),
    ).toEqual(['https://i.verb.tw/KM2qFqBO.png']);
  });
});

describe('getImageReferrerPolicy', () => {
  it('uses strict-origin-when-cross-origin for verb.tw hosts and no-referrer everywhere else', () => {
    expect(getImageReferrerPolicy('https://i.verb.tw/mGkkiPSX.jpg')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(getImageReferrerPolicy('HTTPS://I.VERB.TW/mGkkiPSX.gif')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(getImageReferrerPolicy('http://img.verb.tw/og-image.jpg')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(getImageReferrerPolicy('https://i.imgur.com/abc.jpg')).toBe('no-referrer');
    expect(getImageReferrerPolicy('https://i.meee.com.tw/abc.jpg')).toBe('no-referrer');
    expect(getImageReferrerPolicy('https://evil-i.verb.tw.example/a.jpg')).toBe('no-referrer');
    expect(getImageReferrerPolicy('javascript:alert(1)')).toBe('no-referrer');
    expect(getImageReferrerPolicy('')).toBe('no-referrer');
    expect(getImageReferrerPolicy(undefined)).toBe('no-referrer');
  });
});

describe('getImageFallbackCandidates', () => {
  it('tries https:// first then falls back to http:// for unknown HTTP image URLs', () => {
    expect(getImageFallbackCandidates('http://example.com/pic.jpg')).toEqual([
      'https://example.com/pic.jpg',
      'http://example.com/pic.jpg',
    ]);
  });

  it('appends .png, .webp, .gif candidates for extensionless meee.com.tw and duk.tw links (bounded to 4)', () => {
    const meee = getImageFallbackCandidates(
      'https://i.meee.com.tw/IMHwvIP.jpg',
      'https://meee.com.tw/IMHwvIP',
    );
    expect(meee).toEqual([
      'https://i.meee.com.tw/IMHwvIP.jpg',
      'https://i.meee.com.tw/IMHwvIP.png',
      'https://i.meee.com.tw/IMHwvIP.webp',
      'https://i.meee.com.tw/IMHwvIP.gif',
    ]);

    const duk = getImageFallbackCandidates(
      'https://duk.tw/k9wan9.jpg',
      'https://duk.tw/k9wan9',
    );
    expect(duk).toEqual([
      'https://duk.tw/k9wan9.jpg',
      'https://duk.tw/k9wan9.png',
      'https://duk.tw/k9wan9.webp',
      'https://duk.tw/k9wan9.gif',
    ]);

    // Explicit extension on meee.com.tw does NOT probe extra extensions
    expect(
      getImageFallbackCandidates(
        'https://i.meee.com.tw/IMHwvIP.png',
        'https://meee.com.tw/IMHwvIP.png',
      ),
    ).toEqual(['https://i.meee.com.tw/IMHwvIP.png']);
  });

  it('never produces non-http(s) schemes and returns empty array for unsafe or invalid URLs', () => {
    expect(getImageFallbackCandidates('javascript:alert(1)')).toEqual([]);
    expect(getImageFallbackCandidates('data:image/png;base64,AAAA')).toEqual([]);
    expect(getImageFallbackCandidates('file:///etc/passwd')).toEqual([]);
    expect(getImageFallbackCandidates('')).toEqual([]);
    expect(getImageFallbackCandidates('not-a-url')).toEqual([]);
  });
});

describe('Issue #27 P2 parser core hardening', () => {
  it('strips board suffixes for hyphenated board names like Boy-Girl and G-S-WARRIORS', () => {
    expect(cleanFallbackTitle('[討論] 交往三年 - 看板 Boy-Girl - 批踢踢實業坊', 'Boy-Girl')).toBe(
      '[討論] 交往三年',
    );
    expect(cleanFallbackTitle('[情報] 賽後 - 看板 G-S-WARRIORS - 批踢踢實業坊', 'G-S-WARRIORS')).toBe(
      '[情報] 賽後',
    );
    expect(cleanFallbackTitle('閱讀文章 - 看板 Boy-Girl - 批踢踢實業坊', 'Boy-Girl')).toBe('');
  });

  it('preserves balanced parentheses in Wikipedia URLs while stripping outer enclosing parens and punctuation', () => {
    const wiki = 'https://en.wikipedia.org/wiki/TypeScript_(programming_language)';
    expect(classifyUrl(wiki)).toEqual({ type: 'link', url: wiki, label: wiki });
    expect(classifyUrl(`${wiki})`)).toEqual({ type: 'link', url: wiki, label: wiki });
    expect(classifyUrl(`${wiki}.`)).toEqual({ type: 'link', url: wiki, label: wiki });

    expect(tokenizeTextWithUrls(`參考(${wiki})。`)).toEqual([
      { type: 'text', text: '參考(' },
      { type: 'link', url: wiki, label: wiki },
      { type: 'text', text: ')。' },
    ]);

    expect(tokenizeTextWithUrls('看(https://example.com/a)喔')).toEqual([
      { type: 'text', text: '看(' },
      { type: 'link', url: 'https://example.com/a', label: 'https://example.com/a' },
      { type: 'text', text: ')喔' },
    ]);
  });

  it('does not match YouTube prev= query param as video id v=', () => {
    expect(classifyUrl('https://www.youtube.com/watch?prev=dQw4w9WgXcQ')).toEqual({
      type: 'link',
      url: 'https://www.youtube.com/watch?prev=dQw4w9WgXcQ',
      label: 'https://www.youtube.com/watch?prev=dQw4w9WgXcQ',
    });
    expect(classifyUrl('https://www.youtube.com/watch?prev=12345678901&v=dQw4w9WgXcQ')).toEqual({
      type: 'youtube',
      videoId: 'dQw4w9WgXcQ',
      url: 'https://www.youtube.com/watch?prev=12345678901&v=dQw4w9WgXcQ',
    });
    expect(classifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({
      type: 'youtube',
      videoId: 'dQw4w9WgXcQ',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
  });

  it('only treats real over18 gate markup as over18, ignoring raw /ask/over18 text and links', () => {
    expect(isOver18Html('<div class="over18-notice">年滿18</div>')).toBe(true);
    expect(isOver18Html('<button name="yes" value="yes">我同意</button>')).toBe(true);
    expect(isOver18Html('<form action="/ask/over18" method="post"></form>')).toBe(true);
    expect(
      isOver18Html('<meta http-equiv="refresh" content="0;url=https://www.ptt.cc/ask/over18">'),
    ).toBe(true);
    expect(
      isOver18Html(
        `<head><script>if(document.cookie.indexOf('over18=1')===-1){location='/ask/over18?from=/bbs/Gossiping/index.html'}</script></head>`,
      ),
    ).toBe(true);

    // Raw text or anchor referencing /ask/over18 in a normal article must NOT trigger gate
    expect(
      isOver18Html('<div id="main-content">大家不要點 https://www.ptt.cc/ask/over18 連結</div>'),
    ).toBe(false);
    expect(
      isOver18Html('<div id="main-content"><a href="https://www.ptt.cc/ask/over18">說明</a></div>'),
    ).toBe(false);
  });
});

describe('detectHasAnsiArt (conservative auto board mode)', () => {
  const txt = (text: string, colorClass?: string): ArticleLine => ({
    segments: [{ type: 'text', text, ...(colorClass ? { colorClass } : {}) }],
  });
  const img = (url: string): ArticleLine => ({
    segments: [{ type: 'image', url, originalUrl: url }],
  });

  it('returns false for prose news articles with multi-line ANSI background highlights', () => {
    const lines: ArticleLine[] = [
      txt('1.媒體來源：民視新聞網'),
      img('https://i.meee.com.tw/a.jpg'),
      {
        segments: [
          { type: 'text', text: '面對警方偵訊與外界質疑，男子還原當下心境。' },
          { type: 'text', text: '他表', colorClass: 'b4 hl' },
        ],
      },
      txt('示，事發時看見店員在女兒座位旁進行壓縮垃圾的動作，第一時間已先出言提醒；沒想到', 'b4 hl'),
      {
        segments: [
          { type: 'text', text: '對方疑似沒聽清楚，只簡短回了一字「蛤？」，隨即又二度動手壓垃圾', colorClass: 'b4 hl' },
          { type: 'text', text: '。' },
          { type: 'text', text: '正是這短短一個', colorClass: 'b1 hl' },
        ],
      },
      txt('字的回應與後續動作，瞬間點燃怒火，讓他理智斷線、當場失控，直接拿起手邊的檸', 'b1 hl'),
      txt('檬紅茶朝店員身上潑灑。', 'b1 hl'),
    ];
    expect(detectHasAnsiArt(lines)).toBe(false);
  });

  it('returns false for pure horizontal dividers, 1-line block kaomoji, scattered redactions, and pasted Q AID boxes', () => {
    expect(
      detectHasAnsiArt([
        txt('第一段內文'),
        txt('────────────────────'),
        txt('第二段內文'),
        txt('════════════════════'),
        txt('第三段內文'),
        txt('────────────────────'),
      ]),
    ).toBe(false);

    expect(
      detectHasAnsiArt([
        txt('◢▆▅▄▃ 崩╰(〒皿〒)╯潰 ▃▄▅▆◣'),
        txt('我是███，昨天去███買東西'),
        txt('今天又去███'),
      ]),
    ).toBe(false);

    expect(
      detectHasAnsiArt([
        txt('┌─────────────────────────────────────┐'),
        txt('│ 文章代碼(AID): #1hCUOfn_ (LoL) [ptt.cc] [公告] 活動 │'),
        txt('│ 文章網址: https://www.ptt.cc/bbs/LoL/M.1.A.html │'),
        txt('└──────────────────────── [再按 Q 切換價格列表] ─┘'),
      ]),
    ).toBe(false);

    // Scattered double-spaced prose must not trigger wide table detection
    expect(
      detectHasAnsiArt([
        txt('台積電今日開高走低  尾盤小幅拉回  整體量能溫和放大'),
        txt('普通一行'),
        txt('外資連三日買超  投信同步加碼  自營商偏向觀望'),
        txt('普通一行'),
        txt('短線支撐看月線  上方壓力在前高  投資人留意震盪'),
        txt('普通一行'),
        txt('以上僅供參考  盈虧請自負  記得設好停損停利'),
      ]),
    ).toBe(false);
  });

  it('returns false for photo-heavy unboxing articles with only one small embedded box table', () => {
    const lines: ArticleLine[] = [
      ...Array.from({ length: 12 }, (_, i) => img(`https://example.com/${i}.jpg`)),
      ...Array.from({ length: 40 }, (_, i) => txt(`開箱心得段落第 ${i + 1} 行，描述外觀與線材細節。`)),
      txt('┌─────┬─────┬─────┐'),
      txt('│ 電壓項目 │ 目前電壓 │ 最高電壓 │'),
      txt('├─────┼─────┼─────┤'),
      txt('│ +12V     │ 11.808V  │ 11.952V  │'),
      txt('└─────┴─────┴─────┘'),
    ];
    expect(detectHasAnsiArt(lines)).toBe(false);
  });

  it('returns true for genuine ANSI block art, padded background banners, and multi-column tables', () => {
    expect(
      detectHasAnsiArt([
        txt('█▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄█'),
        txt('  ◣ ◣ ◣ ▄ ▅▃ ▂▃▁ ▂▃▁ ▄ ◢ ◢ ◢'),
        txt('▆▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▆'),
      ]),
    ).toBe(true);

    expect(
      detectHasAnsiArt([
        txt('  TEAM A        112   ', 'b4 hl'),
        txt('  TEAM B        104   ', 'b1 hl'),
        txt('  Q1   Q2   Q3   Q4   ', 'b2 hl'),
        txt('  28   30   25   29   ', 'b5 hl'),
        txt('  24   27   26   27   ', 'b6 hl'),
      ]),
    ).toBe(true);

    // 8+ consecutive 4-column stock rows with max width >= 44
    expect(
      detectHasAnsiArt(
        Array.from({ length: 10 }, (_, i) =>
          txt(
            i === 5
              ? '6       00981A  主動統一台股增長        6,870'
              : `${i + 1}       289${i}    中信金  17,294`,
          ),
        ),
      ),
    ).toBe(true);
  });
});

describe('push origin boundary scanner', () => {
  it('classifies only f2-styled origin/url/forwarder lines and matches selfUrl by exact article id', () => {
    expect(classifyOriginScanLine('※ 發信站: 批踢踢實業坊(ptt.cc)', false, 'M.1.A.001')).toBe('other');
    expect(classifyOriginScanLine('※ 發信站: 批踢踢實業坊(ptt.cc)', true, 'M.1.A.001')).toBe('origin');
    expect(classifyOriginScanLine('※ 轉錄者: fwd (1.2.3.4)', true, 'M.1.A.001')).toBe('forwarder');
    expect(
      classifyOriginScanLine(
        '※ 文章網址: https://www.ptt.cc/bbs/Gossiping/M.1.A.001.html',
        true,
        'M.1.A.001.html',
      ),
    ).toBe('selfUrl');
    expect(
      classifyOriginScanLine(
        '※ 文章網址: https://www.ptt.cc/bbs/Gossiping/M.1.A.0012.html',
        true,
        'M.1.A.001',
      ),
    ).toBe('originUrl');
    expect(
      classifyOriginScanLine(
        '※ 文章網址: https://www.ptt.cc/bbs/Gossiping/M.1.A.001.html',
        false,
        'M.1.A.001',
      ),
    ).toBe('other');
  });

  it('prefers selfUrl over later f2 origin jokes, skips crosspost origin+forwarder pairs, and falls back to originUrl or -1', () => {
    expect(findPushOriginBoundaryIndex(['origin', 'selfUrl'])).toBe(-1);
    expect(findPushOriginBoundaryIndex(['push', 'other'])).toBe(-1);
    // selfUrl beats a later f2 origin injected after real pushes
    expect(findPushOriginBoundaryIndex(['push', 'origin', 'selfUrl', 'push', 'origin', 'push'])).toBe(2);
    // crosspost origin immediately followed by forwarder is skipped in favor of earlier source origin
    expect(
      findPushOriginBoundaryIndex([
        'push',
        'origin',
        'originUrl',
        'push',
        'origin',
        'forwarder',
        'push',
      ]),
    ).toBe(1);
    // falls back to originUrl when ※ 發信站: was removed
    expect(findPushOriginBoundaryIndex(['push', 'originUrl', 'push'])).toBe(1);
    // falls back to -1 when only a crosspost origin+forwarder exists
    expect(findPushOriginBoundaryIndex(['push', 'origin', 'forwarder', 'push'])).toBe(-1);
  });

  it('tracks line starts across CRLF/chunks and inserts a single space only when needed', () => {
    const scanner = createOriginLineScanner('M.9.A.123');
    scanner.pushText('正文\r\n  ');
    const sigPush = scanner.pushMarker('push');
    scanner.pushText('inline ');
    scanner.pushText('※ 發信站: 批踢踢實業坊(ptt.cc)\r\n', 'f2');
    scanner.pushText('※ 發信站: 批踢踢實業坊(ptt.cc)\r\n', 'f2');
    scanner.pushText('※ 文章網址: ', 'f2');
    scanner.pushText('https://www.ptt.cc/bbs/Test/M.9.A.123.html\n');
    const realPush = scanner.pushMarker('push');
    const boundary = scanner.finish();
    expect(sigPush).toBeLessThan(boundary);
    expect(realPush).toBeGreaterThan(boundary);

    const line: ArticleLine = { segments: [{ type: 'text', text: ': 內容' }] };
    ensureSpaceBeforeInlineToken(line, '01/28 18:39\n');
    expect(line.segments).toHaveLength(2);
    expect(line.segments[1]).toEqual({ type: 'text', text: ' ' });
    ensureSpaceBeforeInlineToken(line, '01/28 18:40');
    expect(line.segments).toHaveLength(2);

    const alreadySpaced: ArticleLine = { segments: [{ type: 'text', text: ': 內容' }] };
    ensureSpaceBeforeInlineToken(alreadySpaced, ' 01/28 18:39');
    expect(alreadySpaced.segments).toHaveLength(1);
  });
});

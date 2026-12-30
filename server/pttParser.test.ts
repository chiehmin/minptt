import { describe, expect, it } from 'vitest';
import { parseArticle, parseBoardPage, parseHotBoards, parsePushDelta } from './pttParser.js';
import { appendPushesToArticleDetail } from '../shared/polling.js';

describe('pttParser', () => {
  it('parses hotboards HTML cleanly', () => {
    const html = `
      <div class="b-ent">
        <a class="board" href="/bbs/Gossiping/index.html">
          <div class="board-name">Gossiping</div>
          <div class="board-nuser"><span class="hl f6">12345</span></div>
          <div class="board-class">綜合</div>
          <div class="board-title">◎[八卦] 歡迎來到八卦板</div>
        </a>
      </div>
      <div class="b-ent">
        <a class="board" href="/bbs/C_Chat/index.html">
          <div class="board-name">C_Chat</div>
          <div class="board-nuser"><span class="hl f1">HOT</span></div>
          <div class="board-class">閒談</div>
          <div class="board-title">◎[希洽] 動漫綜合討論</div>
        </a>
      </div>
    `;
    const boards = parseHotBoards(html);
    expect(boards).toHaveLength(2);
    expect(boards[0]).toEqual({
      name: 'Gossiping',
      nuser: 12345,
      nuserRaw: '12345',
      className: '綜合',
      title: '◎[八卦] 歡迎來到八卦板',
    });
    expect(boards[1].nuser).toBe(100);
  });

  it('parses board page with pinned separator, deleted entries, and pagination', () => {
    const html = `
      <div class="btn-group btn-group-paging">
        <a class="btn wide" href="/bbs/Gossiping/index1.html">最舊</a>
        <a class="btn wide" href="/bbs/Gossiping/index39119.html">&lsaquo; 上頁</a>
        <a class="btn wide disabled">下頁 &rsaquo;</a>
        <a class="btn wide" href="/bbs/Gossiping/index.html">最新</a>
      </div>
      <div class="r-list-container action-bar-margin bbs-screen">
        <div class="r-ent">
          <div class="nrec"><span class="hl f1">爆</span></div>
          <div class="title"><a href="/bbs/Gossiping/M.1798289700.A.123.html">[問卦] 舊一篇</a></div>
          <div class="meta"><div class="author">alice</div><div class="date">12/26</div></div>
        </div>
        <div class="r-ent">
          <div class="nrec"><span class="hl f0">X2</span></div>
          <div class="title"><a href="/bbs/Gossiping/M.1798289718.A.B98.html">Re: [新聞] 最新一篇</a></div>
          <div class="meta"><div class="author">bob</div><div class="date">12/26</div></div>
        </div>
        <div class="r-ent">
          <div class="nrec"></div>
          <div class="title">(本文已被刪除) [charlie]</div>
          <div class="meta"><div class="author">-</div><div class="date">12/26</div></div>
        </div>
        <div class="r-list-sep"></div>
        <div class="r-ent">
          <div class="nrec"></div>
          <div class="title"><a href="/bbs/Gossiping/M.1700000001.A.001.html">[公告] 板規</a></div>
          <div class="meta"><div class="author">mod</div><div class="date"> 1/01</div></div>
        </div>
      </div>
    `;
    const res = parseBoardPage(html, 'Gossiping');
    expect(res.prevPage).toBe(39119);
    expect(res.nextPage).toBeNull();
    expect(res.pinnedArticles).toHaveLength(1);
    expect(res.pinnedArticles[0].isPinned).toBe(true);
    expect(res.articles).toHaveLength(3);
    // Reversed so newest regular article comes first
    expect(res.articles[0].isDeleted).toBe(true);
    expect(res.articles[1].title).toBe('Re: [新聞] 最新一篇');
    expect(res.articles[1].isReply).toBe(true);
    expect(res.articles[1].pushScore).toBe(-20);
    expect(res.articles[2].pushScore).toBe(100);
    expect(res.articles[2].category).toBe('問卦');
  });

  it('parses article body safely without XSS, extracts media, and annotates OP pushes', () => {
    const html = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice (小艾)</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">Gossiping</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[問卦] 測試圖片與影片</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Sat Dec 26 21:00:00 2026</span></div>
        <script>alert('xss')</script>
        內文第一行 <span class="f3 hl">亮黃色重點</span>
        圖片在這：<a href="https://imgur.com/AbCdEf1">https://imgur.com/AbCdEf1</a>
        影片在這：<a href="https://youtu.be/dQw4w9WgXcQ">https://youtu.be/dQw4w9WgXcQ</a>
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4</span>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">bob</span><span class="f3 push-content">: 支援圖片 https://i.imgur.com/XyZ1234.png</span><span class="push-ipdatetime"> 12/26 21:01</span></div>
        <div class="push"><span class="f1 hl push-tag">→ </span><span class="f3 hl push-userid">alice</span><span class="f3 push-content">: 感謝支援！</span><span class="push-ipdatetime"> 12/26 21:02</span></div>
        <div class="push"><span class="f1 hl push-tag">噓 </span><span class="f3 hl push-userid">troll</span><span class="f3 push-content">: 樓下怎麼看</span><span class="push-ipdatetime"> 12/26 21:03</span></div>
      </div>
    `;
    const art = parseArticle(html, 'Gossiping', 'M.1798289718.A.B98');
    expect(art.authorId).toBe('alice');
    expect(art.category).toBe('問卦');
    expect(art.aid).toMatch(/^#[0-9A-Za-z\-_]{8}$/);
    // Script tag stripped
    const allText = art.lines
      .flatMap((l) => l.segments)
      .filter((s) => s.type === 'text')
      .map((s) => s.text)
      .join('');
    expect(allText).not.toContain('alert');
    expect(allText).toContain('亮黃色重點');

    // Media extracted from both body and push
    expect(art.media).toHaveLength(2);
    expect(art.media[0].url).toBe('https://i.imgur.com/AbCdEf1.jpg');
    expect(art.media[0].source).toBe('body');
    expect(art.media[1].url).toBe('https://i.imgur.com/XyZ1234.png');
    expect(art.media[1].source).toBe('push');
    expect(art.media[1].floor).toBe(1);

    // YouTube detected
    const hasYt = art.lines.some((l) => l.segments.some((s) => s.type === 'youtube' && s.videoId === 'dQw4w9WgXcQ'));
    expect(hasYt).toBe(true);

    // Pushes parsed with OP badge and stats
    expect(art.stats).toEqual({ total: 3, push: 1, boo: 1, arrow: 1, score: 0 });
    expect(art.pushes[1].isOp).toBe(true);
    expect(art.pushes[0].isOp).toBe(false);
  });

  it('detects inline /ask/over18 gate when over18Confirmed is false and strips empty author parens', () => {
    const gatedHtml = `<head><script>if(document.cookie.indexOf('over18=1')===-1){location='https://www.ptt.cc/ask/over18?from=/bbs/Gossiping/index.html'}</script></head><div class="r-list-container"></div>`;
    expect(parseBoardPage(gatedHtml, 'Gossiping', null, null, false).requiresOver18).toBe(true);
    expect(parseBoardPage(gatedHtml, 'Gossiping', null, null, true).requiresOver18).toBeUndefined();

    const emptyNickHtml = `<div id="main-content"><div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">srx080578 ()</span></div></div>`;
    expect(parseArticle(emptyNickHtml, 'Gossiping', 'M.1798289718.A.B98', true).author).toBe('srx080578');
  });

  it('recovers author/date, preserves b0..b7 ANSI classes, and sets hasAnsiArt on metaline-stripped NBA boxscore HTML', () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>閱讀文章 - 看板 NBA - 批踢踢實業坊</title>
        </head>
        <body>
          <div id="topbar"><a class="board" href="/bbs/NBA/index.html"><span class="board-label">看板 </span>NBA</a></div>
          <div id="main-content" class="bbs-screen bbs-content">
<span class="f0 b4">◤</span><span class="f4 b4 hl">╱╱╱</span> <span class="f0 b3">◤</span><span class="f3 b3 hl">╱╱╱</span>
<span class="f4 b4 hl">█◣█  </span> <span class="f3 b3 hl">▊▊█  </span>
<span class="f4">╭──────────────┬──────────────────────╮</span>
<span class="f4">│</span><span class="f3 b4 hl">ARENA STATS                 </span><span class="f4">│</span><span class="f3 b5 hl">Nuggets                                     </span><span class="f4">│</span>
<span class="f4">│</span><span class="f2">                            </span><span class="f4">│</span><span class="f0 b7"> Warriors                                   </span><span class="f4">│</span>
<span class="f4">└──────────────┴──────────────────────┘</span>
<span class="b1 hl"> Denver Nuggets        (16-12)                                                  </span>
<span class="b2 hl">PLAYERS        P  MIN  FGM-A 3PM-A FTM-A +/- OR DR TR AS PF ST TO BS BA PTS EFF </span>
<span class="b5 hl">N. Jokic       C 36:21  8-13 </span><span class="f2 b5 hl">  0-3</span><span class="b5 hl">   6-9  +6  6  8 </span><span class="f1 b5 hl">14</span><span class="b5 hl"> </span><span class="f1 b5 hl">14</span><span class="b5 hl">  2  3  5  1  0 </span><span class="f3 b5 hl"> 22</span><span class="b5 hl"> </span><span class="f1 b5 hl"> 41</span><span class="b5 hl"> </span>
<span class="b0 f6 hl">Dark canvas cell</span><span class="b6 f0">Cyan bg cell</span>
--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 220.132.32.225 (臺灣)
</span><span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html">https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html</a>
</span><span class="f2">※ 編輯: jason911152 (220.132.32.225 臺灣), 12/26/2026 14:05:55
</span><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">blackheart33</span><span class="f3 push-content">: 失守附加賽了</span><span class="push-ipdatetime"> 12/26 14:05</span></div><span class="f2">※ </span><span class="f2 hl">steven183</span><span class="f2">:轉錄至看板 G-S-WARRIORS</span>                               12/26 14:06
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">jason911152 </span><span class="f3 push-content">: 感謝大家收看 Box</span><span class="push-ipdatetime"> 12/26 14:07</span></div></div>
        </body>
      </html>
    `;

    const art = parseArticle(html, 'NBA', 'M.1798265140.A.C62', true);
    expect(art.aid).toBe('#1hBraqnY');
    expect(art.board).toBe('NBA');
    // Generic <title>閱讀文章 - 看板 NBA - 批踢踢實業坊</title> is ignored so UI can merge board summary
    expect(art.title).toBe('');
    expect(art.cleanTitle).toBe('');
    // Author recovered from `※ 編輯:` (not confused by `※ steven183:轉錄至看板`)
    expect(art.author).toBe('jason911152');
    expect(art.authorId).toBe('jason911152');
    // Date recovered deterministically from M.1798265140.A.C62 in Asia/Taipei (UTC+8)
    expect(art.date).toBe('Sat Dec 26 14:05:40 2026');
    expect(art.hasAnsiArt).toBe(true);

    // All b0..b7 background and hl classes preserved on RichSegment
    const colorClasses = new Set(
      art.lines
        .flatMap((l) => l.segments)
        .filter((s) => s.type === 'text' && s.colorClass)
        .map((s) => (s.type === 'text' ? s.colorClass : '')),
    );
    expect(colorClasses.has('f0 b4')).toBe(true);
    expect(colorClasses.has('f4 b4 hl')).toBe(true);
    expect(colorClasses.has('f0 b3')).toBe(true);
    expect(colorClasses.has('f3 b3 hl')).toBe(true);
    expect(colorClasses.has('f3 b4 hl')).toBe(true);
    expect(colorClasses.has('f3 b5 hl')).toBe(true);
    expect(colorClasses.has('f0 b7')).toBe(true);
    expect(colorClasses.has('b1 hl')).toBe(true);
    expect(colorClasses.has('b2 hl')).toBe(true);
    expect(colorClasses.has('b5 hl')).toBe(true);
    expect(colorClasses.has('f1 b5 hl')).toBe(true);
    expect(colorClasses.has('b0 f6 hl')).toBe(true);
    expect(colorClasses.has('b6 f0')).toBe(true);

    // OP badge works after author recovery from `※ 編輯:`
    expect(art.pushes).toHaveLength(2);
    expect(art.pushes[0].isOp).toBe(false);
    expect(art.pushes[1].userId).toBe('jason911152');
    expect(art.pushes[1].isOp).toBe(true);

    // Crosspost footer line is annotated as metadata
    const crosspostLine = art.lines.find((l) =>
      l.segments.some((s) => s.type === 'text' && s.text.includes('轉錄至看板')),
    );
    expect(crosspostLine?.isMeta).toBe(true);
  });

  it('recovers title from og:title, <title>, and plain-text headers while keeping empty string when truly absent', () => {
    const ogHtml = `
      <html>
        <head>
          <meta property="og:title" content="[BOX ] Nuggets 116:108 Warriors ">
          <title>[BOX ] Nuggets 116:108 Warriors - 看板 NBA - 批踢踢實業坊</title>
        </head>
        <body><div id="main-content">簡單文字內容</div></body>
      </html>
    `;
    const ogArt = parseArticle(ogHtml, 'NBA', 'M.1798265140.A.C62', true);
    expect(ogArt.title).toBe('[BOX ] Nuggets 116:108 Warriors');
    expect(ogArt.category).toBe('BOX');
    expect(ogArt.cleanTitle).toBe('[BOX ] Nuggets 116:108 Warriors');
    expect(ogArt.author).toBe('');
    expect(ogArt.hasAnsiArt).toBe(false);

    const docTitleHtml = `
      <html>
        <head>
          <title>看板 NBA - [情報] 季後賽對戰表 - 看板 NBA - 批踢踢實業坊</title>
        </head>
        <body>
          <div id="main-content">
            內容
            --
            <span class="f2">※ 編輯: modUser (1.2.3.4 臺灣), 12/26/2026 14:05:55</span>
          </div>
        </body>
      </html>
    `;
    const docArt = parseArticle(docTitleHtml, 'NBA', 'custom-id', true);
    expect(docArt.title).toBe('[情報] 季後賽對戰表');
    expect(docArt.category).toBe('情報');
    expect(docArt.author).toBe('modUser');
    // Falls back to footer edit timestamp when articleId has no Unix timestamp
    expect(docArt.date).toBe('12/26/2026 14:05:55');

    const plainHeaderHtml = `
      <div id="main-content">
作者: plainAuthor (測試暱稱) 看板: NBA
標題: [討論] 無 metaline 純文字標頭
時間: Sat Dec 26 16:30:00 2026

內文第一行
      </div>
    `;
    const plainArt = parseArticle(plainHeaderHtml, 'NBA', 'M.1798265140.A.C62', true);
    expect(plainArt.author).toBe('plainAuthor (測試暱稱)');
    expect(plainArt.authorId).toBe('plainAuthor');
    expect(plainArt.title).toBe('[討論] 無 metaline 純文字標頭');
    expect(plainArt.date).toBe('Sat Dec 26 16:30:00 2026');
  });

  it('detects wide aligned plain-text boxscore tables, merges nested ANSI spans, and avoids false positives on prose', () => {
    const tableHtml = `
      <div id="main-content">
PLAYERS        P  MIN  FGM-A 3PM-A FTM-A +/- OR DR TR AS PTS EFF
D. Jones Jr.   F 33:23  3-11   1-3   3-5 +11  6  2  8  0  10  12
C. Johnson     F 32:26  6-11   1-5   2-2  +2  1  4  5  2  15  19
N. Jokic       C 36:21  8-13   0-3   6-9  +6  6  8 14 14  22  41
<span class="b4"><span class="f3 hl">Nested ANSI</span></span>
      </div>
    `;
    const tableArt = parseArticle(tableHtml, 'NBA', 'M.1798265140.A.C62', true);
    expect(tableArt.hasAnsiArt).toBe(true);
    const nestedSeg = tableArt.lines
      .flatMap((l) => l.segments)
      .find((s) => s.type === 'text' && s.text === 'Nested ANSI');
    expect(nestedSeg && nestedSeg.type === 'text' ? nestedSeg.colorClass : '').toBe('f3 b4 hl');

    const proseWithDividerHtml = `
      <div id="main-content">
        這是一篇普通的心得文章，沒有任何表格或 ANSI 圖形。
        ────────────────────────
        第二段普通文字內容，即使很長也不會被誤判為寬表格或 ANSI 進板圖。
        --
        ██████ 簽名檔不應該觸發正文 ANSI 模式 ██████
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
      </div>
    `;
    const proseArt = parseArticle(proseWithDividerHtml, 'Gossiping', 'M.1798289718.A.B98', true);
    expect(proseArt.hasAnsiArt).toBe(false);
  });

  it('treats invalid href URLs as text and prevents duplicate push image id collisions', () => {
    const html = `
      <div id="main-content">
        <a href="https://[::invalid">無效連結</a>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">a</span><span class="push-content">: https://i.imgur.com/same01.png</span><span class="push-ipdatetime"> 12/27 11:00</span></div>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">b</span><span class="push-content">: https://i.imgur.com/same01.png</span><span class="push-ipdatetime"> 12/27 11:01</span></div>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">c</span><span class="push-content">: https://i.imgur.com/next02.png</span><span class="push-ipdatetime"> 12/27 11:02</span></div>
      </div>
    `;
    const parsed = parseArticle(html, 'Test', 'M.1798289718.A.B98', true);
    const nonBlankSegs = parsed.lines
      .flatMap((l) => l.segments)
      .filter((s) => !(s.type === 'text' && !s.text.trim()));
    expect(nonBlankSegs).toEqual([{ type: 'text', text: '無效連結' }]);
    expect(parsed.media.map((m) => m.id)).toEqual(['push-0', 'push-1']);
    expect(parsed.pushes[1].media[0].id).toBe('push-0');
    expect(parsed.pushes[2].media[0].id).toBe('push-1');
  });

  it('parses incremental /poll contentHtml push deltas with sequential floors, OP badge, and media dedup', () => {
    const deltaHtml = `
      <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">alice</span><span class="f3 push-content">: 補圖 https://i.imgur.com/dup01.png https://i.imgur.com/new02.png</span><span class="push-ipdatetime"> 12/27 21:05</span></div>
      <div class="push"><span class="f1 hl push-tag">→ </span><span class="f3 hl push-userid">bob</span><span class="f3 push-content">: 即時推文</span><span class="push-ipdatetime"> 12/27 21:06</span></div>
    `;
    const res = parsePushDelta(
      deltaHtml,
      'alice',
      5,
      new Set(['https://i.imgur.com/dup01.png']),
      1,
    );
    expect(res.pushes).toHaveLength(2);
    expect(res.pushes[0]).toMatchObject({
      floor: 6,
      tag: '推',
      userId: 'alice',
      isOp: true,
    });
    expect(res.pushes[1]).toMatchObject({
      floor: 7,
      tag: '→',
      userId: 'bob',
      isOp: false,
      content: '即時推文',
    });
    expect(res.media.map((m) => m.url)).toEqual(['https://i.imgur.com/new02.png']);
  });

  it('extracts inline OP replies between pushes (real-world 10F/11F/12F + trailing edit meta + #article-polling)', () => {
    const html = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">Gorilla1234 (大猩猩)</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">MobileComm</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[心得] 開源 PTT Client 分享</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Sun Dec 27 20:00:00 2026</span></div>
        這是正文第一行
        --
        簽名檔內容
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)</span>
        <span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/MobileComm/M.1798372886.A.FE7.html">https://www.ptt.cc/bbs/MobileComm/M.1798372886.A.FE7.html</a></span>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u01</span><span class="f3 push-content">: 1F</span><span class="push-ipdatetime"> 12/27 20:01</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u02</span><span class="f3 push-content">: 2F</span><span class="push-ipdatetime"> 12/27 20:02</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u03</span><span class="f3 push-content">: 3F</span><span class="push-ipdatetime"> 12/27 20:03</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u04</span><span class="f3 push-content">: 4F</span><span class="push-ipdatetime"> 12/27 20:04</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u05</span><span class="f3 push-content">: 5F</span><span class="push-ipdatetime"> 12/27 20:05</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u06</span><span class="f3 push-content">: 6F</span><span class="push-ipdatetime"> 12/27 20:06</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u07</span><span class="f3 push-content">: 7F</span><span class="push-ipdatetime"> 12/27 20:07</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u08</span><span class="f3 push-content">: 8F</span><span class="push-ipdatetime"> 12/27 20:08</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u09</span><span class="f3 push-content">: 9F</span><span class="push-ipdatetime"> 12/27 20:09</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">abccbaandy</span><span class="f3 push-content">: 被PTT當bot鎖</span><span class="push-ipdatetime"> 12/27 20:10</span></div>
        <div class="richcontent"><img src="https://example.com/ignored-embed.jpg" /></div>

感謝分享跟提醒！剛去看了一下你的 repo，原來之前就有人在做開源版了，做得很棒～
關於自動重連被當 bot 鎖的點超實用：<a href="https://github.com/example/open-ptt">https://github.com/example/open-ptt</a>
<span class="f3 hl">已經加上冷卻時間限制</span>，並附上截圖 https://imgur.com/AbCdE12
相關影片：<a href="https://youtu.be/dQw4w9WgXcQ">https://youtu.be/dQw4w9WgXcQ</a>

        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">abc0922001</span><span class="f3 push-content">: 讚喔</span><span class="push-ipdatetime"> 12/27 20:11</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">u12</span><span class="f3 push-content">: 12F</span><span class="push-ipdatetime"> 12/27 20:12</span></div>
<span class="f2">※ 編輯: Gorilla1234 (114.34.238.12 臺灣), 12/27/2026 21:29:02</span>
        <div id="article-polling" data-pollurl="/poll/MobileComm/M.1798372886.A.FE7.html" data-longpollurl="/v1/longpoll" data-offset="1234">推文自動更新已關閉</div>
      </div>
    `;

    const art = parseArticle(html, 'MobileComm', 'M.1798372886.A.FE7', true);
    expect(art.pushes).toHaveLength(12);

    // Body lines must NOT contain inline reply lines, signature misclassification, or #article-polling text
    const bodyText = art.lines
      .flatMap((l) => l.segments)
      .map((s) =>
        s.type === 'text' ? s.text : s.type === 'floorRef' ? s.raw : s.type === 'link' ? s.label : s.url,
      )
      .join('\n');
    expect(bodyText).not.toContain('感謝分享跟提醒');
    expect(bodyText).not.toContain('自動重連被當 bot 鎖');
    expect(bodyText).not.toContain('推文自動更新已關閉');

    // `※ 編輯:` must still be in article.lines with isMeta: true and NOT isSignature
    const editMetaLine = art.lines.find((l) =>
      l.segments.some((s) => s.type === 'text' && s.text.includes('※ 編輯: Gorilla1234')),
    );
    expect(editMetaLine).toBeDefined();
    expect(editMetaLine?.isMeta).toBe(true);
    expect(editMetaLine?.isSignature).toBeUndefined();

    // 10F (`abccbaandy`, index 9) gets exact 4 inline reply lines with blank leading/trailing trimmed
    const push10 = art.pushes[9];
    expect(push10.floor).toBe(10);
    expect(push10.userId).toBe('abccbaandy');
    expect(push10.inlineReplies).toHaveLength(4);
    expect(push10.inlineReplies?.[0].segments).toEqual([
      {
        type: 'text',
        text: '感謝分享跟提醒！剛去看了一下你的 repo，原來之前就有人在做開源版了，做得很棒～',
      },
    ]);
    expect(push10.inlineReplies?.[1].segments).toContainEqual({
      type: 'link',
      url: 'https://github.com/example/open-ptt',
      label: 'https://github.com/example/open-ptt',
    });
    expect(push10.inlineReplies?.[2].segments).toContainEqual({
      type: 'text',
      text: '已經加上冷卻時間限制',
      colorClass: 'f3 hl',
    });
    expect(push10.inlineReplies?.[2].segments).toContainEqual({
      type: 'image',
      url: 'https://i.imgur.com/AbCdE12.jpg',
      originalUrl: 'https://imgur.com/AbCdE12',
    });
    expect(push10.inlineReplies?.[3].segments).toContainEqual({
      type: 'youtube',
      videoId: 'dQw4w9WgXcQ',
      url: 'https://youtu.be/dQw4w9WgXcQ',
    });

    // Media extracted from inline reply has floor 10 and OP authorId
    expect(art.media).toHaveLength(1);
    expect(art.media[0]).toMatchObject({
      url: 'https://i.imgur.com/AbCdE12.jpg',
      originalUrl: 'https://imgur.com/AbCdE12',
      source: 'push',
      floor: 10,
      author: 'Gorilla1234',
    });
    expect(push10.media).toHaveLength(1);
    expect(push10.media[0].url).toBe('https://i.imgur.com/AbCdE12.jpg');

    // 11F (`abc0922001`, index 10) and 12F have no inlineReplies
    expect(art.pushes[10].userId).toBe('abc0922001');
    expect(art.pushes[10].inlineReplies).toBeUndefined();
    expect(art.pushes[11].inlineReplies).toBeUndefined();
  });

  it('recovers author from post-push `※ 編輯:` on metaline-stripped articles and attaches inline replies after the very last push', () => {
    const html = `
      <div id="main-content">
        無標頭內文
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">Gorilla1234</span><span class="push-content">: 自己先推</span><span class="push-ipdatetime"> 12/27 21:00</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">reader01</span><span class="push-content">: 最後一樓提問</span><span class="push-ipdatetime"> 12/27 21:05</span></div>
最後一樓的插行回覆 https://i.imgur.com/LastImg1.png
第二行補充說明
<span class="f2">※ 編輯: Gorilla1234 (114.34.238.12 臺灣), 12/27/2026 21:30:00</span>
      </div>
    `;

    const art = parseArticle(html, 'MobileComm', 'M.1798372886.A.FE7', true);
    expect(art.author).toBe('Gorilla1234');
    expect(art.authorId).toBe('Gorilla1234');
    expect(art.pushes[0].isOp).toBe(true);
    expect(art.pushes[1].isOp).toBe(false);
    expect(art.pushes[1].inlineReplies).toHaveLength(2);
    expect(art.media[0]).toMatchObject({
      url: 'https://i.imgur.com/LastImg1.png',
      source: 'push',
      floor: 2,
      author: 'Gorilla1234',
    });
    const editMeta = art.lines.find((l) =>
      l.segments.some((s) => s.type === 'text' && s.text.includes('※ 編輯: Gorilla1234')),
    );
    expect(editMeta?.isMeta).toBe(true);
  });

  it('parses inline OP replies in /poll contentHtml deltas (skipping `※ 編輯:` & `#article-polling`) and preserves them via appendPushesToArticleDetail', () => {
    const baseArt = parseArticle(
      `<div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">Gorilla1234</span></div>
        正文
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: 1F</span><span class="push-ipdatetime"> 12/27 21:00</span></div>
      </div>`,
      'MobileComm',
      'M.1798372886.A.FE7',
      true,
    );

    const deltaHtml = `
      <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">abccbaandy</span><span class="push-content">: 2F 建議</span><span class="push-ipdatetime"> 12/27 21:05</span></div>
      <span class="f3">即時回覆這樓</span> https://i.imgur.com/DeltaImg1.png
      <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">abc0922001</span><span class="push-content">: 3F</span><span class="push-ipdatetime"> 12/27 21:06</span></div>
      <span class="f2">※ 編輯: Gorilla1234 (114.34.238.12 臺灣), 12/27/2026 21:31:00</span>
      <div id="article-polling">推文自動更新已關閉</div>
    `;

    const delta = parsePushDelta(deltaHtml, 'Gorilla1234', 1, new Set(), 0);
    expect(delta.pushes).toHaveLength(2);
    expect(delta.pushes[0].inlineReplies).toHaveLength(1);
    expect(delta.pushes[0].inlineReplies?.[0].segments).toContainEqual({
      type: 'text',
      text: '即時回覆這樓',
      colorClass: 'f3',
    });
    expect(delta.pushes[0].inlineReplies?.[0].segments).toContainEqual({
      type: 'image',
      url: 'https://i.imgur.com/DeltaImg1.png',
      originalUrl: 'https://i.imgur.com/DeltaImg1.png',
    });
    expect(delta.pushes[1].inlineReplies).toBeUndefined();
    expect(delta.media).toHaveLength(1);
    expect(delta.media[0]).toMatchObject({
      url: 'https://i.imgur.com/DeltaImg1.png',
      floor: 2,
      author: 'Gorilla1234',
    });

    const merged = appendPushesToArticleDetail(baseArt, delta.pushes, delta.media);
    expect(merged.pushes).toHaveLength(3);
    expect(merged.pushes[1].floor).toBe(2);
    expect(merged.pushes[1].inlineReplies).toEqual(delta.pushes[0].inlineReplies);
    expect(merged.pushes[2].inlineReplies).toBeUndefined();
    expect(merged.media.map((m) => m.url)).toEqual(['https://i.imgur.com/DeltaImg1.png']);
    expect(merged.media[0]).toMatchObject({ floor: 2, author: 'Gorilla1234', source: 'push' });
  });

  it('tokenizes >>N floor references in legacy pushes and inlineReplies without breaking URLs, ANSI colors, or body code', () => {
    const html = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice</span></div>
        C++ shift in body should stay plain text: x &gt;&gt; 1 and &gt;&gt;2
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">bob</span><span class="push-content">: 頭香</span><span class="push-ipdatetime"> 12/27 21:00</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">carol</span><span class="push-content">: &gt;&gt;1 說得對！看 https://example.com/a?x=1 &gt;&gt;0 &gt;&gt;1a</span><span class="push-ipdatetime"> 12/27 21:01</span></div>
<span class="f3 hl">回覆 &gt;&gt;2 感謝支持</span>
      </div>
    `;
    const art = parseArticle(html, 'Test', 'M.1798372886.A.FE7', true);
    // Legacy article does not set commentMode: 'nest'
    expect(art.commentMode).toBeUndefined();
    // Body lines do NOT tokenize >>N
    expect(art.lines.flatMap((l) => l.segments).some((s) => s.type === 'floorRef')).toBe(false);
    // Push 2F tokenizes >>1 cleanly without touching URL or >>0 / >>1a
    expect(art.pushes[1].segments).toEqual([
      { type: 'floorRef', floor: 1, raw: '>>1' },
      { type: 'text', text: ' 說得對！看 ' },
      { type: 'link', url: 'https://example.com/a?x=1', label: 'https://example.com/a?x=1' },
      { type: 'text', text: ' >>0 >>1a' },
    ]);
    // Inline reply preserves ANSI colorClass around >>2
    expect(art.pushes[1].inlineReplies?.[0].segments).toEqual([
      { type: 'text', text: '回覆 ', colorClass: 'f3 hl' },
      { type: 'floorRef', floor: 2, raw: '>>2' },
      { type: 'text', text: ' 感謝支持', colorClass: 'f3 hl' },
    ]);
  });

  it('detects raw \\x1e Nest RS comments and sets commentMode to nest while keeping body lines clean', () => {
    const html = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice (小艾)</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[討論] 新式留言測試</span></div>
        正文內容第一行
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
\x1e*alice|1|12/27/2026 21:00|1.2.3.4|原PO留言第一段
\x1e*+alice|原PO留言第二段 https://i.imgur.com/RsImg01.png
\x1ebob|~2|12/27/2026 21:02||&gt;&gt;1 已編輯回覆
\x1e-carol|3|12/27/2026 21:05||
\x1e!troll|4|12/27/2026 21:06||違反板規
      </div>
    `;
    const art = parseArticle(html, 'Test', 'M.1798372886.A.FE7', true);
    expect(art.commentMode).toBe('nest');
    expect(art.pushes).toHaveLength(4);
    expect(art.lines.some((l) => l.segments.some((s) => s.type === 'text' && s.text.includes('\x1e')))).toBe(false);
    expect(art.pushes[0]).toMatchObject({
      floor: 1,
      userId: 'alice',
      isOp: true,
      mode: 'nest',
    });
    expect(art.pushes[0].commentLines).toHaveLength(2);
    expect(art.media).toHaveLength(1);
    expect(art.media[0]).toMatchObject({
      url: 'https://i.imgur.com/RsImg01.png',
      source: 'push',
      floor: 1,
      author: 'alice',
    });
    expect(art.pushes[1]).toMatchObject({ floor: 2, userId: 'bob', isEdited: true, mode: 'nest' });
    expect(art.pushes[1].segments).toContainEqual({ type: 'floorRef', floor: 1, raw: '>>1' });
    expect(art.pushes[2]).toMatchObject({ floor: 3, userId: 'carol', isDeleted: true, mode: 'nest' });
    expect(art.pushes[3]).toMatchObject({
      floor: 4,
      userId: 'troll',
      isRemoved: true,
      removalReason: '違反板規',
      mode: 'nest',
    });
  });

  it('detects forward-compatible .comment / [data-comment-floor] HTML containers and #article-rating metadata', () => {
    const html = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice</span></div>
        正文內容
        <div id="article-rating" data-rating-upvotes="42" data-rating-downvotes="5" data-comment-count="3"></div>
        <div class="comment" data-comment-floor="1" data-comment-userid="alice" data-comment-edited="true">
          <span class="comment-floor">~1F</span>
          <span class="comment-userid">alice</span>
          <div class="comment-content">
            <div class="comment-line">第一段 <span class="f3 hl">&gt;&gt;2 搶先</span></div>
            <div class="comment-line">第二段 https://i.imgur.com/HtmlNest1.png</div>
          </div>
          <span class="comment-ipdatetime">12/27/2026 21:00</span>
        </div>
        <div data-comment-floor="2" data-comment-userid="bob" data-comment-deleted="true">
          <span class="comment-ipdatetime">12/27/2026 21:01</span>
        </div>
        <div class="comment comment-removed" data-comment-floor="3" data-comment-userid="troll" data-removal-reason="廣告文">
          <span class="comment-ipdatetime">12/27/2026 21:02</span>
        </div>
      </div>
    `;
    const art = parseArticle(html, 'Test', 'M.1798372886.A.FE7', true);
    expect(art.commentMode).toBe('nest');
    expect(art.rating).toEqual({
      enabled: true,
      upvotes: 42,
      downvotes: 5,
      score: 37,
      commentCount: 3,
    });
    expect(art.pushes).toHaveLength(3);
    expect(art.pushes[0]).toMatchObject({
      floor: 1,
      userId: 'alice',
      isOp: true,
      isEdited: true,
      mode: 'nest',
      ipDatetime: '12/27/2026 21:00',
    });
    expect(art.pushes[0].commentLines).toHaveLength(2);
    expect(art.pushes[0].commentLines?.[0].segments).toContainEqual({
      type: 'floorRef',
      floor: 2,
      raw: '>>2',
    });
    expect(art.media[0]).toMatchObject({
      url: 'https://i.imgur.com/HtmlNest1.png',
      source: 'push',
      floor: 1,
      author: 'alice',
    });
    expect(art.pushes[1]).toMatchObject({ floor: 2, userId: 'bob', isDeleted: true, mode: 'nest' });
    expect(art.pushes[2]).toMatchObject({
      floor: 3,
      userId: 'troll',
      isRemoved: true,
      removalReason: '廣告文',
      mode: 'nest',
    });

    // data-comment-count="0" is preserved as 0 (not dropped as undefined)
    const zeroCountHtml = `
      <div id="main-content">
        正文
        <div id="article-rating" data-rating-upvotes="1" data-rating-downvotes="0" data-comment-count="0"></div>
      </div>
    `;
    const zeroCountArt = parseArticle(zeroCountHtml, 'Test', 'M.1798372886.A.FE7', true);
    expect(zeroCountArt.rating).toEqual({
      enabled: true,
      upvotes: 1,
      downvotes: 0,
      score: 1,
      commentCount: 0,
    });
  });

  it('infers search page numbers accurately (page 1 instead of 3) and generates unique cross-page deleted IDs', () => {
    const searchPage1 = `
      <div class="btn-group btn-group-paging">
        <a class="btn wide" href="/bbs/Gossiping/search?page=2&amp;q=test">&lsaquo; 上頁</a>
        <a class="btn wide disabled">下頁 &rsaquo;</a>
      </div>
      <div class="r-list-container">
        <div class="r-ent"><div class="title">(本文已被刪除)</div><div class="meta"><div class="author">-</div><div class="date">12/27</div></div></div>
      </div>
    `;
    const searchPage2 = `
      <div class="btn-group btn-group-paging">
        <a class="btn wide" href="/bbs/Gossiping/search?page=3&amp;q=test">&lsaquo; 上頁</a>
        <a class="btn wide" href="/bbs/Gossiping/search?page=1&amp;q=test">下頁 &rsaquo;</a>
      </div>
      <div class="r-list-container">
        <div class="r-ent"><div class="title">(本文已被刪除)</div><div class="meta"><div class="author">-</div><div class="date">12/26</div></div></div>
      </div>
    `;
    const searchPage3 = `
      <div class="btn-group btn-group-paging">
        <a class="btn wide disabled">&lsaquo; 上頁</a>
        <a class="btn wide" href="/bbs/Gossiping/search?page=2&amp;q=test">下頁 &rsaquo;</a>
      </div>
      <div class="r-list-container"></div>
    `;

    const r1 = parseBoardPage(searchPage1, 'Gossiping', 'test');
    const r2 = parseBoardPage(searchPage2, 'Gossiping', 'test');
    const r3 = parseBoardPage(searchPage3, 'Gossiping', 'test');
    expect(r1.page).toBe(1);
    expect(r2.page).toBe(2);
    expect(r3.page).toBe(3);
    expect(r1.articles[0].id).not.toBe(r2.articles[0].id);

    const boardP100 = parseBoardPage(
      `<div class="btn-group btn-group-paging"><a href="/bbs/Gossiping/index99.html">上頁</a></div><div class="r-list-container"><div class="r-ent"><div class="title">(本文已被刪除)</div><div class="meta"><div class="author">-</div><div class="date">12/27</div></div></div></div>`,
      'Gossiping',
    );
    const boardP99 = parseBoardPage(
      `<div class="btn-group btn-group-paging"><a href="/bbs/Gossiping/index98.html">上頁</a></div><div class="r-list-container"><div class="r-ent"><div class="title">(本文已被刪除)</div><div class="meta"><div class="author">-</div><div class="date">12/26</div></div></div></div>`,
      'Gossiping',
      null,
      99,
    );
    expect(boardP100.page).toBe(100);
    expect(boardP100.articles[0].id).not.toBe(boardP99.articles[0].id);
  });

  it('strips leading colon only on the first .comment-line and ignores raw /ask/over18 text when unconfirmed', () => {
    const html = `
      <div id="main-content">
        這裡只是提到 https://www.ptt.cc/ask/over18 的網址
        <div class="comment" data-comment-floor="1" data-comment-userid="alice">
          <div class="comment-line">: 第一行前導冒號應移除</div>
          <div class="comment-line">:) 第二行表情符號保留</div>
          <div class="comment-line">: 第三行冒號保留</div>
        </div>
      </div>
    `;
    const art = parseArticle(html, 'Test', 'M.1798372886.A.FE7', false);
    expect(art.requiresOver18).toBeUndefined();
    expect(art.pushes[0].content).toBe('第一行前導冒號應移除\n:) 第二行表情符號保留\n: 第三行冒號保留');
  });

  it('uses .first() on Cheerio selectors to avoid concatenating duplicate elements', () => {
    const hotHtml = `
      <div class="b-ent">
        <div class="board-name">Stock</div><div class="board-name">DUP</div>
        <div class="board-nuser">123</div><div class="board-nuser">999</div>
        <div class="board-class">學術</div><div class="board-class">DUP</div>
        <div class="board-title">股板</div><div class="board-title">DUP</div>
      </div>
    `;
    expect(parseHotBoards(hotHtml)[0]).toEqual({
      name: 'Stock',
      nuser: 123,
      nuserRaw: '123',
      className: '學術',
      title: '股板',
    });

    const dupPushHtml = `
      <div id="main-content">
        <div class="push">
          <span class="push-tag">推</span><span class="push-tag">噓</span>
          <span class="push-userid">alice</span><span class="push-userid">bob</span>
          <span class="push-content">: first</span><span class="push-content">: second</span>
          <span class="push-ipdatetime">12/27 10:00</span><span class="push-ipdatetime">12/27 11:00</span>
        </div>
      </div>
    `;
    const art = parseArticle(dupPushHtml, 'Test', 'M.1798372886.A.FE7', true);
    expect(art.pushes[0]).toMatchObject({
      tag: '推',
      userId: 'alice',
      content: 'first',
      ipDatetime: '12/27 10:00',
    });
    const delta = parsePushDelta(
      `<div class="push"><span class="push-tag">推</span><span class="push-tag">噓</span><span class="push-userid">carol</span><span class="push-userid">dave</span><span class="push-content">: d1</span><span class="push-content">: d2</span><span class="push-ipdatetime">12/27 12:00</span><span class="push-ipdatetime">12/27 13:00</span></div>`,
      'op',
      1,
    );
    expect(delta.pushes[0]).toMatchObject({
      tag: '推',
      userId: 'carol',
      content: 'd1',
      ipDatetime: '12/27 12:00',
    });
  });

  it('keeps push-formatted <div class="push"> lines inside signature/body before `※ 發信站:` out of pushes and inlineReplies', () => {
    const html = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">newsop</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[新聞] 測試</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Tue Dec 29 15:49:13 2026</span></div>
正文
--
<span class="f4 b7"> 作者 </span><span class="b4"> orig (甲) </span>
<div class="push"><span class="f1 hl push-tag">→ </span><span class="f3 hl push-userid">sig1</span><span class="f3 push-content">: 簽名檔第一行 &gt;&gt;9</span><span class="push-ipdatetime">01/28 18:39
</span></div><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">sig2</span><span class="f3 push-content">: 簽名檔第二行</span><span class="push-ipdatetime"> 01/28 18:48</span></div>
--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1 (臺灣)
</span><span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Gossiping/M.1798530555.A.1AA.html">https://www.ptt.cc/bbs/Gossiping/M.1798530555.A.1AA.html</a>
</span><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">real1</span><span class="f3 push-content">: 真一樓</span><span class="push-ipdatetime">  127.0.0.2 12/29 15:50
</span></div><div class="push"><span class="f1 hl push-tag">噓 </span><span class="f3 hl push-userid">real2</span><span class="f3 push-content">: 真二樓</span><span class="push-ipdatetime">  127.0.0.3 12/29 15:51
</span></div></div>
    `;
    const art = parseArticle(html, 'Gossiping', 'M.1798530555.A.1AA', true);
    expect(art.pushes.map((p) => `${p.floor}F:${p.userId}`)).toEqual(['1F:real1', '2F:real2']);
    expect(art.stats).toEqual({ total: 2, push: 1, boo: 1, arrow: 0, score: 0 });
    expect(art.pushes.every((p) => p.inlineReplies === undefined)).toBe(true);
    expect(art.hasAnsiArt).toBe(false);

    const sigLines = art.lines
      .filter((l) => l.isSignature)
      .map((l) => l.segments.map((s) => (s.type === 'text' ? s.text : '')).join(''));
    // Space inserted before `01/28 18:39` when stripped; existing space preserved on sig2.
    expect(sigLines).toContain('→ sig1: 簽名檔第一行 >>9 01/28 18:39');
    expect(sigLines).toContain('推 sig2: 簽名檔第二行 01/28 18:48');
    // Body/signature `>>9` must NOT be parsed as a clickable floorRef.
    expect(art.lines.flatMap((l) => l.segments).some((s) => s.type === 'floorRef')).toBe(false);
    // ANSI classes remain intact on flattened signature push lines.
    const sig1Line = art.lines.find((l) =>
      l.segments.some((s) => s.type === 'text' && s.text.includes('sig1')),
    );
    expect(sig1Line?.segments).toContainEqual({ type: 'text', text: '→ ', colorClass: 'f1 hl' });
    expect(sig1Line?.segments).toContainEqual({ type: 'text', text: 'sig1', colorClass: 'f3 hl' });
    // Origin meta lines stay in lines[] with isMeta=true and no stray `--` leaked into pushes.
    expect(art.lines.filter((l) => l.isMeta)).toHaveLength(2);
  });

  it('handles 0 real pushes, crosspost footers, pasted older origin blocks, and plain-text inline origin jokes', () => {
    // 1. Only signature fake pushes + 0 real pushes -> pushes is empty
    const zeroRealHtml = `
      <div id="main-content">
正文
--
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">sigOnly</span><span class="f3 push-content">: 假推文</span><span class="push-ipdatetime">01/28 18:39</span></div>
--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1</span>
      </div>
    `;
    const zeroReal = parseArticle(zeroRealHtml, 'Test', 'M.1798530000.A.001', true);
    expect(zeroReal.pushes).toEqual([]);
    expect(zeroReal.stats.total).toBe(0);

    // 2. Crosspost (`Fw:`): keeps source-board pushes before `※ 發信站:` + `※ 轉錄者:` while skipping signature push
    const crosspostHtml = `
      <div id="main-content">
※ [本文轉錄自 Src 看板 #1xxxx ]
正文
--
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">sigFake</span><span class="f3 push-content">: 簽名檔</span><span class="push-ipdatetime">01/01 00:00</span></div>
--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1</span>
<span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Src/M.1798000001.A.AAA.html">https://www.ptt.cc/bbs/Src/M.1798000001.A.AAA.html</a></span>
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">srcUser</span><span class="f3 push-content">: 原板推文</span><span class="push-ipdatetime">12/29 10:00</span></div>

<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
<span class="f2">※ 轉錄者: fwdUser (127.0.0.2), 12/29/2026 10:05:00</span>
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">dstUser</span><span class="f3 push-content">: 轉錄板推文</span><span class="push-ipdatetime">12/29 10:06</span></div>
      </div>
    `;
    const crosspost = parseArticle(crosspostHtml, 'Dst', 'M.1798000002.A.BBB', true);
    expect(crosspost.pushes.map((p) => p.userId)).toEqual(['srcUser', 'dstUser']);

    // 3. Pasted older `※ 發信站:` + fake push in body, plus plain-text joke `※ 發信站:` inside inline OP reply
    const pastedAndJokeHtml = `
      <div id="main-content">
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.9</span>
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">quotedOld</span><span class="f3 push-content">: 舊文推文</span><span class="push-ipdatetime">01/01 00:00</span></div>
--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1</span>
<span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Test/M.1798530555.A.1AA.html">https://www.ptt.cc/bbs/Test/M.1798530555.A.1AA.html</a></span>
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">real1</span><span class="f3 push-content">: 一樓</span><span class="push-ipdatetime">12/29 12:00</span></div>
※ 發信站: 這是純文字搞笑行不是發信站
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">real2</span><span class="f3 push-content">: 二樓</span><span class="push-ipdatetime">12/29 12:01</span></div>
      </div>
    `;
    const pasted = parseArticle(pastedAndJokeHtml, 'Test', 'M.1798530555.A.1AA', true);
    expect(pasted.pushes.map((p) => p.userId)).toEqual(['real1', 'real2']);

    // 4. Stripped origin footer (no `※ 發信站:` / `※ 文章網址:`) preserves all pushes
    const noOriginHtml = `
      <div id="main-content">
正文
<span class="f2">※ 編輯: op (127.0.0.1), 12/29/2026 12:00:00</span>
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">kept1</span><span class="f3 push-content">: 保留</span><span class="push-ipdatetime">12/29 12:01</span></div>
      </div>
    `;
    expect(parseArticle(noOriginHtml, 'Test', 'M.1798530000.A.002', true).pushes.map((p) => p.userId)).toEqual([
      'kept1',
    ]);

    // 5. Zero-comment Nest article carrying #article-rating emits commentMode: 'nest' (B-8)
    const zeroCommentRated = `
      <div id="main-content">
        <div id="article-rating" data-rating-enabled="true" data-rating-upvotes="12" data-rating-downvotes="2" data-rating-score="10"></div>
        內文
      </div>
    `;
    const ratedParsed = parseArticle(zeroCommentRated, 'Test', 'M.1798530000.A.003', true);
    expect(ratedParsed.commentMode).toBe('nest');
    expect(ratedParsed.rating?.score).toBe(10);

    // 6. Mixed explicit and missing Nest comment floors do not collide (B-10)
    const mixedFloorHtml = `
      <div id="main-content">
        內文
        <div class="comment" data-comment-floor="2"><span class="comment-userid">u2</span><span class="comment-content">two</span><span class="comment-datetime">12/29 12:01</span></div>
        <div class="comment"><span class="comment-userid">u3</span><span class="comment-content">three</span><span class="comment-datetime">12/29 12:02</span></div>
      </div>
    `;
    const mixedParsed = parseArticle(mixedFloorHtml, 'Test', 'M.1798530000.A.004', true);
    expect(mixedParsed.pushes.map((p) => p.floor)).toEqual([2, 3]);
  });
});

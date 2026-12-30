// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  parseArticleDom,
  parseBoardClassDom,
  parseBoardPageDom,
  parseHotBoardsDom,
  parsePushDeltaDom,
} from './pttHtmlParser';
import {
  parseArticle,
  parseBoardClass,
  parseBoardPage,
  parsePushDelta,
} from '../../server/pttParser';
import { formatBoardClassTitle } from '../../shared/pttParserCore';

const NBA_BOXSCORE_FIXTURE = `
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
<script>window.__xss = 2</script>
--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 220.132.32.225 (臺灣)
</span><span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html">https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html</a>
</span><span class="f2">※ 編輯: jason911152 (220.132.32.225 臺灣), 12/26/2026 14:05:55
</span><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">blackheart33</span><span class="f3 push-content">: 失守附加賽了</span><span class="push-ipdatetime"> 12/26 14:05</span></div><span class="f2">※ </span><span class="f2 hl">steven183</span><span class="f2">:轉錄至看板 G-S-WARRIORS</span>                               12/26 14:06
<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">jason911152 </span><span class="f3 push-content">: 感謝大家收看 Box</span><span class="push-ipdatetime"> 12/26 14:07</span></div></div>
  </body>
</html>
`;

describe('pttHtmlParser (zero-server browser/Capacitor DOMParser)', () => {
  it('parses hotboards cleanly without Node/cheerio', () => {
    const html = `
      <div class="b-ent">
        <a class="board" href="/bbs/Stock/index.html">
          <div class="board-name">Stock</div>
          <div class="board-nuser"><span class="hl f1">2500</span></div>
          <div class="board-class">學術</div>
          <div class="board-title">◎[股票] 股板</div>
        </a>
      </div>
    `;
    const boards = parseHotBoardsDom(html);
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({ name: 'Stock', nuser: 2500, className: '學術' });
  });

  it('parses /cls/<id> mixed class and board entries with exact server parser parity', () => {
    const html = `
      <div class="b-list-container action-bar-margin bbs-screen">
        <div class="b-ent">
          <a class="board" href="/cls/806">
            <div class="board-name">J_Group</div>
            <div class="board-nuser"></div>
            <div class="board-class">一一</div>
            <div class="board-title">&#931;生活娛樂館   生活, 娛樂, 心情  </div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="/cls/4843">
            <div class="board-name">LifePlan</div>
            <div class="board-nuser"></div>
            <div class="board-class">人生</div>
            <div class="board-title">&#931;人生規劃局 → 人生/理財/考試/證照</div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="/bbs/QuestCenter/index.html">
            <div class="board-name">QuestCenter</div>
            <div class="board-nuser">2</div>
            <div class="board-class">推廣</div>
            <div class="board-title">&#9678;[推廣] 看板資訊公佈欄</div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="/bbs/Gossiping/index.html">
            <div class="board-name">Gossiping</div>
            <div class="board-nuser"><span class="hl f1">爆</span></div>
            <div class="board-class">綜合</div>
            <div class="board-title">◎[八卦] 歡迎來到八卦板</div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="https://evil.example.com/phish">
            <div class="board-name">Evil</div>
            <div class="board-title">ignored</div>
          </a>
        </div>
      </div>
    `;
    const domRes = parseBoardClassDom(html, 1);
    const serverRes = parseBoardClass(html, 1);
    expect(domRes).toEqual(serverRes);
    expect(domRes.classId).toBe(1);
    expect(domRes.entries).toEqual([
      {
        kind: 'class',
        classId: 806,
        name: 'J_Group',
        className: '一一',
        title: '生活娛樂館   生活, 娛樂, 心情',
      },
      {
        kind: 'class',
        classId: 4843,
        name: 'LifePlan',
        className: '人生',
        title: '人生規劃局 → 人生/理財/考試/證照',
      },
      {
        kind: 'board',
        name: 'QuestCenter',
        nuser: 2,
        nuserRaw: '2',
        className: '推廣',
        title: '◎[推廣] 看板資訊公佈欄',
      },
      {
        kind: 'board',
        name: 'Gossiping',
        nuser: 1000,
        nuserRaw: '爆',
        className: '綜合',
        title: '◎[八卦] 歡迎來到八卦板',
      },
    ]);

    expect(formatBoardClassTitle('Σ生活娛樂館   生活, 娛樂, 心情')).toEqual({
      heading: '生活娛樂館',
      description: '生活, 娛樂, 心情',
    });
    expect(formatBoardClassTitle('人生規劃局 → 人生/理財/考試/證照')).toEqual({
      heading: '人生規劃局',
      description: '人生/理財/考試/證照',
    });
    expect(formatBoardClassTitle('數位 生活 電腦')).toEqual({
      heading: '數位 生活 電腦',
      description: '',
    });
  });

  it('detects over18 inline script gate when over18Confirmed is false', () => {
    const gated = `<head><script>if(document.cookie.indexOf('over18=1')===-1){location='https://www.ptt.cc/ask/over18?from=/bbs/Gossiping/index.html'}</script></head><div class="r-list-container"></div>`;
    expect(parseBoardPageDom(gated, 'Gossiping', null, null, false).requiresOver18).toBe(true);
    expect(parseBoardPageDom(gated, 'Gossiping', null, null, true).requiresOver18).toBeUndefined();
  });

  it('parses article body, strips script tags and empty author parens, extracts media and OP pushes', () => {
    const html = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">demoUser ()</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[心得] 原生直連測試</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Sat Dec 26 22:00:00 2026</span></div>
        <script>window.__xss = 1</script>
        第一行內文 <a href="https://imgur.com/AbCdEf1">https://imgur.com/AbCdEf1</a>
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">demoUser</span><span class="push-content">: 自己推 https://i.imgur.com/XyZ1234.png</span><span class="push-ipdatetime"> 12/26 22:01</span></div>
      </div>
    `;
    const art = parseArticleDom(html, 'Stock', 'M.1798289718.A.B98', true);
    expect(art.author).toBe('demoUser');
    expect(art.hasAnsiArt).toBe(false);
    expect(art.media).toHaveLength(2);
    expect(art.media[0].source).toBe('body');
    expect(art.media[1].source).toBe('push');
    expect(art.pushes).toHaveLength(1);
    expect(art.pushes[0].isOp).toBe(true);
  });

  it('recovers metadata, preserves b0..b7 ANSI classes, sets hasAnsiArt, and matches server parser parity on metaline-stripped NBA boxscore', () => {
    const domArt = parseArticleDom(NBA_BOXSCORE_FIXTURE, 'NBA', 'M.1798265140.A.C62', true);
    const serverArt = parseArticle(NBA_BOXSCORE_FIXTURE, 'NBA', 'M.1798265140.A.C62', true);

    expect(domArt.aid).toBe('#1hBraqnY');
    expect(domArt.title).toBe('');
    expect(domArt.author).toBe('jason911152');
    expect(domArt.authorId).toBe('jason911152');
    expect(domArt.date).toBe('Sat Dec 26 14:05:40 2026');
    expect(domArt.hasAnsiArt).toBe(true);

    // Script skipped without cloning pushes; pushes still extracted with OP tag
    const bodyText = domArt.lines
      .flatMap((l) => l.segments)
      .filter((s) => s.type === 'text')
      .map((s) => s.text)
      .join('');
    expect(bodyText).not.toContain('__xss');
    expect(bodyText).not.toContain('失守附加賽了');
    expect(domArt.pushes).toHaveLength(2);
    expect(domArt.pushes[1].isOp).toBe(true);

    // b0..b7 classes preserved
    const colorClasses = new Set(
      domArt.lines
        .flatMap((l) => l.segments)
        .filter((s) => s.type === 'text' && s.colorClass)
        .map((s) => (s.type === 'text' ? s.colorClass : '')),
    );
    expect(colorClasses.has('f0 b4')).toBe(true);
    expect(colorClasses.has('f4 b4 hl')).toBe(true);
    expect(colorClasses.has('b1 hl')).toBe(true);
    expect(colorClasses.has('b2 hl')).toBe(true);
    expect(colorClasses.has('b5 hl')).toBe(true);
    expect(colorClasses.has('f0 b7')).toBe(true);
    expect(colorClasses.has('b0 f6 hl')).toBe(true);
    expect(colorClasses.has('b6 f0')).toBe(true);

    // Exact parity between browser DOMParser and server Cheerio parser
    expect(domArt).toEqual(serverArt);
  });

  it('recovers title from og:title, <title>, and plain-text headers, and detects wide tables without false positives', () => {
    const ogHtml = `
      <html>
        <head>
          <meta property="og:title" content="[BOX ] Nuggets 116:108 Warriors ">
          <title>[BOX ] Nuggets 116:108 Warriors - 看板 NBA - 批踢踢實業坊</title>
        </head>
        <body><div id="main-content">一般內文</div></body>
      </html>
    `;
    const ogArt = parseArticleDom(ogHtml, 'NBA', 'M.1798265140.A.C62', true);
    expect(ogArt.title).toBe('[BOX ] Nuggets 116:108 Warriors');
    expect(ogArt.category).toBe('BOX');
    expect(ogArt.author).toBe('');
    expect(ogArt.hasAnsiArt).toBe(false);

    const docTitleHtml = `
      <html>
        <head>
          <title>看板 NBA - [情報] 賽程表 - 看板 NBA - 批踢踢實業坊</title>
        </head>
        <body>
          <div id="main-content">
PLAYERS        P  MIN  FGM-A 3PM-A FTM-A +/- OR DR TR AS PTS EFF
D. Jones Jr.   F 33:23  3-11   1-3   3-5 +11  6  2  8  0  10  12
C. Johnson     F 32:26  6-11   1-5   2-2  +2  1  4  5  2  15  19
N. Jokic       C 36:21  8-13   0-3   6-9  +6  6  8 14 14  22  41
<span class="b4"><span class="f3 hl">Nested ANSI</span></span>
--
<span class="f2">※ 編輯: editorTwo (1.2.3.4 臺灣), 12/26/2026 14:05:55</span>
          </div>
        </body>
      </html>
    `;
    const docArt = parseArticleDom(docTitleHtml, 'NBA', 'custom-id', true);
    expect(docArt.title).toBe('[情報] 賽程表');
    expect(docArt.author).toBe('editorTwo');
    expect(docArt.date).toBe('12/26/2026 14:05:55');
    expect(docArt.hasAnsiArt).toBe(true);
    const nestedSeg = docArt.lines
      .flatMap((l) => l.segments)
      .find((s) => s.type === 'text' && s.text === 'Nested ANSI');
    expect(nestedSeg && nestedSeg.type === 'text' ? nestedSeg.colorClass : '').toBe('f3 b4 hl');
    expect(docArt).toEqual(parseArticle(docTitleHtml, 'NBA', 'custom-id', true));
  });

  it('matches server fallback parity when #main-content is absent, handles invalid hrefs, and avoids duplicate push media id collisions', () => {
    const noMainHtml = `
      <html>
        <head>
          <meta property="og:title" content="[閒聊] 無 main-content 頁面" />
        </head>
        <body>
          <div id="topbar"><a class="board" href="/bbs/Stock/index.html"><span class="board-label">看板 </span>Stock</a></div>
        </body>
      </html>
    `;
    const clientNoMain = parseArticleDom(noMainHtml, '', 'M.1798265140.A.C62', true);
    const serverNoMain = parseArticle(noMainHtml, '', 'M.1798265140.A.C62', true);
    expect(clientNoMain).toEqual(serverNoMain);
    expect(clientNoMain.title).toBe('[閒聊] 無 main-content 頁面');
    expect(clientNoMain.board).toBe('Stock');
    expect(clientNoMain.hasAnsiArt).toBe(false);
    expect(clientNoMain.date).toBeTruthy();

    const edgeHtml = `
      <div id="main-content">
        <a href="https://[::bad-url">壞連結文字</a>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: https://i.imgur.com/dup111.jpg</span><span class="push-ipdatetime"> 12/27 10:00</span></div>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u2</span><span class="push-content">: https://i.imgur.com/dup111.jpg</span><span class="push-ipdatetime"> 12/27 10:01</span></div>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u3</span><span class="push-content">: https://i.imgur.com/uniq22.jpg</span><span class="push-ipdatetime"> 12/27 10:02</span></div>
      </div>
    `;
    const clientEdge = parseArticleDom(edgeHtml, 'Test', 'M.1798265140.A.C62', true);
    const serverEdge = parseArticle(edgeHtml, 'Test', 'M.1798265140.A.C62', true);
    expect(clientEdge).toEqual(serverEdge);

    const bodySegs = clientEdge.lines.flatMap((l) => l.segments);
    expect(bodySegs.some((s) => s.type === 'link')).toBe(false);
    expect(bodySegs.some((s) => s.type === 'text' && s.text === '壞連結文字')).toBe(true);

    // Push #2 reuses Push #1's media item (id 'push-0'), so Push #3 gets distinct 'push-1' without collision
    expect(clientEdge.media.map((m) => m.id)).toEqual(['push-0', 'push-1']);
    expect(clientEdge.pushes[0].media[0].id).toBe('push-0');
    expect(clientEdge.pushes[1].media[0].id).toBe('push-0');
    expect(clientEdge.pushes[2].media[0].id).toBe('push-1');
  });

  it('extracts inline OP replies between pushes with 100% Cheerio/DOMParser parity (including trailing last-push reply, metaline-stripped edit author recovery, and /poll deltas)', () => {
    const realWorldHtml = `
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

    const domArt = parseArticleDom(realWorldHtml, 'MobileComm', 'M.1798372886.A.FE7', true);
    const serverArt = parseArticle(realWorldHtml, 'MobileComm', 'M.1798372886.A.FE7', true);
    expect(domArt).toEqual(serverArt);
    expect(domArt.pushes).toHaveLength(12);
    expect(domArt.pushes[9].inlineReplies).toHaveLength(4);
    expect(domArt.pushes[10].userId).toBe('abc0922001');
    expect(domArt.pushes[10].inlineReplies).toBeUndefined();
    expect(domArt.media).toHaveLength(1);
    expect(domArt.media[0]).toMatchObject({
      url: 'https://i.imgur.com/AbCdE12.jpg',
      source: 'push',
      floor: 10,
      author: 'Gorilla1234',
    });

    // Metaline-stripped article with inline reply after the VERY LAST push (before `※ 編輯:`)
    const trailingReplyHtml = `
      <div id="main-content">
        內文
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">Gorilla1234</span><span class="push-content">: 1F</span><span class="push-ipdatetime"> 12/27 21:00</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">lastUser</span><span class="push-content">: 最後一樓</span><span class="push-ipdatetime"> 12/27 21:01</span></div>
最後一樓的回覆 https://i.imgur.com/LastImg2.png
<span class="f2">※ 編輯: Gorilla1234 (114.34.238.12 臺灣), 12/27/2026 21:30:00</span>
      </div>
    `;
    const domTrailing = parseArticleDom(trailingReplyHtml, 'MobileComm', 'M.1798372886.A.FE7', true);
    const serverTrailing = parseArticle(trailingReplyHtml, 'MobileComm', 'M.1798372886.A.FE7', true);
    expect(domTrailing).toEqual(serverTrailing);
    expect(domTrailing.authorId).toBe('Gorilla1234');
    expect(domTrailing.pushes[0].isOp).toBe(true);
    expect(domTrailing.pushes[1].inlineReplies).toHaveLength(1);
    expect(domTrailing.media[0]).toMatchObject({
      url: 'https://i.imgur.com/LastImg2.png',
      floor: 2,
      author: 'Gorilla1234',
    });

    // /poll contentHtml delta parity
    const deltaHtml = `
      <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">abccbaandy</span><span class="push-content">: 即時推文</span><span class="push-ipdatetime"> 12/27 21:05</span></div>
      <span class="f3 hl">插行回覆</span> https://i.imgur.com/DeltaImg2.png
      <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">abc0922001</span><span class="push-content">: 下一樓</span><span class="push-ipdatetime"> 12/27 21:06</span></div>
      <span class="f2">※ 編輯: Gorilla1234 (114.34.238.12 臺灣), 12/27/2026 21:31:00</span>
      <div id="article-polling">推文自動更新已關閉</div>
    `;
    const domDelta = parsePushDeltaDom(deltaHtml, 'Gorilla1234', 10, new Set(), 1);
    const serverDelta = parsePushDelta(deltaHtml, 'Gorilla1234', 10, new Set(), 1);
    expect(domDelta).toEqual(serverDelta);
    expect(domDelta.pushes[0].inlineReplies).toHaveLength(1);
    expect(domDelta.pushes[1].inlineReplies).toBeUndefined();
    expect(domDelta.media).toHaveLength(1);
    expect(domDelta.media[0]).toMatchObject({
      id: 'push-1',
      url: 'https://i.imgur.com/DeltaImg2.png',
      floor: 11,
      author: 'Gorilla1234',
    });
  });

  it('maintains 100% DOMParser/Cheerio parity for >>N floor references, raw \\x1e RS Nest comments, forward-compatible .comment HTML containers, and Nest deltas', () => {
    // 1. Legacy push + inlineReply >>N floorRef parity
    const legacyFloorRefHtml = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice</span></div>
        正文位元運算 x &gt;&gt; 1 與 &gt;&gt;2 不應轉換
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">bob</span><span class="push-content">: &gt;&gt;12 附連結 https://example.com/p?v=1 &gt;&gt;3a &gt;&gt;0</span><span class="push-ipdatetime"> 12/27 21:00</span></div>
<span class="f3 hl">原PO回應 &gt;&gt;1 謝謝</span>
      </div>
    `;
    const domLegacy = parseArticleDom(legacyFloorRefHtml, 'Test', 'M.1798372886.A.FE7', true);
    const serverLegacy = parseArticle(legacyFloorRefHtml, 'Test', 'M.1798372886.A.FE7', true);
    expect(domLegacy).toEqual(serverLegacy);
    expect(domLegacy.commentMode).toBeUndefined();
    expect(domLegacy.pushes[0].segments).toContainEqual({ type: 'floorRef', floor: 12, raw: '>>12' });
    expect(domLegacy.pushes[0].inlineReplies?.[0].segments).toEqual([
      { type: 'text', text: '原PO回應 ', colorClass: 'f3 hl' },
      { type: 'floorRef', floor: 1, raw: '>>1' },
      { type: 'text', text: ' 謝謝', colorClass: 'f3 hl' },
    ]);

    // 2. Raw \x1e Nest RS comments parity
    const rsHtml = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice</span></div>
        正文
        --
        <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
\x1e*alice|1|12/27/2026 21:00|1.2.3.4|第一行 &gt;&gt;2
\x1e*\\alice|軟換行接續
\x1e*+alice|第二段 https://imgur.com/AbCdE12
\x1ebob|~2|12/27/2026 21:01||已編輯
\x1e-carol|3|12/27/2026 21:02||
\x1e!troll|4|12/27/2026 21:03||板規移除
      </div>
    `;
    const domRs = parseArticleDom(rsHtml, 'Test', 'M.1798372886.A.FE7', true);
    const serverRs = parseArticle(rsHtml, 'Test', 'M.1798372886.A.FE7', true);
    expect(domRs).toEqual(serverRs);
    expect(domRs.commentMode).toBe('nest');
    expect(domRs.pushes).toHaveLength(4);
    expect(domRs.media).toHaveLength(1);

    // 3. Forward-compatible .comment / [data-comment-floor] HTML containers + rating parity
    const nestContainerHtml = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice</span></div>
        正文
        <div id="article-rating" data-rating-upvotes="15" data-rating-downvotes="3" data-comment-count="2"></div>
        <div class="comment" data-comment-floor="1" data-comment-userid="alice" data-comment-edited="true">
          <div class="comment-content">第一行 &gt;&gt;2<br />第二行 https://i.imgur.com/DomParity1.png</div>
          <span class="comment-ipdatetime">12/27/2026 21:10</span>
        </div>
        <div data-comment-floor="2" data-comment-userid="bob" data-comment-removed="true" data-removal-reason="洗板">
          <span class="comment-ipdatetime">12/27/2026 21:11</span>
        </div>
      </div>
    `;
    const domNest = parseArticleDom(nestContainerHtml, 'Test', 'M.1798372886.A.FE7', true);
    const serverNest = parseArticle(nestContainerHtml, 'Test', 'M.1798372886.A.FE7', true);
    expect(domNest).toEqual(serverNest);
    expect(domNest.commentMode).toBe('nest');
    expect(domNest.rating).toEqual({
      enabled: true,
      upvotes: 15,
      downvotes: 3,
      score: 12,
      commentCount: 2,
    });
    expect(domNest.pushes[0].commentLines).toHaveLength(2);
    expect(domNest.pushes[1]).toMatchObject({ isRemoved: true, removalReason: '洗板' });

    // 4. Delta parity for .comment container and raw \x1e RS delta
    const nestDeltaHtml = `
      <div class="comment" data-comment-floor="5" data-comment-userid="bob">
        <div class="comment-content">&gt;&gt;1 新留言 https://i.imgur.com/DeltaNest5.png</div>
        <span class="comment-ipdatetime">12/27/2026 21:20</span>
      </div>
    `;
    const domNestDelta = parsePushDeltaDom(nestDeltaHtml, 'alice', 4, new Set(), 0);
    const serverNestDelta = parsePushDelta(nestDeltaHtml, 'alice', 4, new Set(), 0);
    expect(domNestDelta).toEqual(serverNestDelta);
    expect(domNestDelta.pushes[0]).toMatchObject({ floor: 5, mode: 'nest', userId: 'bob' });

    const rsDeltaHtml = `\x1ebob|6|12/27/2026 21:25||&gt;&gt;5 RS即時留言`;
    const domRsDelta = parsePushDeltaDom(rsDeltaHtml, 'alice', 5, new Set(), 0);
    const serverRsDelta = parsePushDelta(rsDeltaHtml, 'alice', 5, new Set(), 0);
    expect(domRsDelta).toEqual(serverRsDelta);
    expect(domRsDelta.pushes[0]).toMatchObject({ floor: 6, mode: 'nest', userId: 'bob' });

    // 5. data-comment-count="0" parity between DOMParser and Cheerio
    const zeroCountHtml = `
      <div id="main-content">
        正文
        <div id="article-rating" data-rating-upvotes="0" data-rating-downvotes="0" data-comment-count="0"></div>
      </div>
    `;
    const domZero = parseArticleDom(zeroCountHtml, 'Test', 'M.1798372886.A.FE7', true);
    const serverZero = parseArticle(zeroCountHtml, 'Test', 'M.1798372886.A.FE7', true);
    expect(domZero).toEqual(serverZero);
    expect(domZero.rating).toEqual({
      enabled: true,
      upvotes: 0,
      downvotes: 0,
      score: 0,
      commentCount: 0,
    });
  });

  it('matches OP authorId case-insensitively in both full article and delta parses across DOMParser and Cheerio', () => {
    const html = `
      <div id="main-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">DemoAuthor (OP)</span></div>
        Body
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">demoauthor</span><span class="push-content">: lower op</span><span class="push-ipdatetime"> 12/27 22:00</span></div>
        <div class="push"><span class="hl push-tag">→ </span><span class="push-userid">DEMOAUTHOR</span><span class="push-content">: upper op</span><span class="push-ipdatetime"> 12/27 22:01</span></div>
        <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">otherUser</span><span class="push-content">: not op</span><span class="push-ipdatetime"> 12/27 22:02</span></div>
      </div>
    `;
    const domArt = parseArticleDom(html, 'Test', 'M.1798372886.A.FE7', true);
    const serverArt = parseArticle(html, 'Test', 'M.1798372886.A.FE7', true);
    expect(domArt).toEqual(serverArt);
    expect(domArt.pushes.map((p) => p.isOp)).toEqual([true, true, false]);

    const deltaHtml = `
      <div class="push"><span class="hl push-tag">推 </span><span class="push-userid">demoAuthor</span><span class="push-content">: delta mixed case op</span><span class="push-ipdatetime"> 12/27 22:03</span></div>
      <div class="comment" data-comment-floor="5" data-comment-userid="DEMOAUTHOR"><div class="comment-content">nest op</div></div>
    `;
    const domDelta = parsePushDeltaDom(deltaHtml, 'DemoAuthor', 3);
    const serverDelta = parsePushDelta(deltaHtml, 'DemoAuthor', 3);
    expect(domDelta).toEqual(serverDelta);
    expect(domDelta.pushes.map((p) => p.isOp)).toEqual([true, true]);
  });

  it('matches server parser parity for search page inference, unique deleted IDs, .comment-line colons, over18 text, and duplicate elements', () => {
    const searchHtml = `
      <div class="btn-group btn-group-paging">
        <a href="/bbs/Boy-Girl/search?page=2&amp;q=hi">上頁</a>
      </div>
      <div class="r-list-container">
        <div class="r-ent"><div class="title">(本文已被刪除)</div><div class="meta"><div class="author">-</div><div class="date">12/27</div></div></div>
      </div>
    `;
    const domSearch = parseBoardPageDom(searchHtml, 'Boy-Girl', 'hi');
    const srvSearch = parseBoardPage(searchHtml, 'Boy-Girl', 'hi');
    expect(domSearch).toEqual(srvSearch);
    expect(domSearch.page).toBe(1);

    const searchHtml2 = `
      <div class="btn-group btn-group-paging">
        <a href="/bbs/Boy-Girl/search?page=3&amp;q=hi">上頁</a>
        <a href="/bbs/Boy-Girl/search?page=1&amp;q=hi">下頁</a>
      </div>
      <div class="r-list-container">
        <div class="r-ent"><div class="title">(本文已被刪除)</div><div class="meta"><div class="author">-</div><div class="date">12/26</div></div></div>
      </div>
    `;
    expect(parseBoardPageDom(searchHtml2, 'Boy-Girl', 'hi').articles[0].id).not.toBe(
      domSearch.articles[0].id,
    );

    const articleHtml = `
      <head><title>[討論] 測試 - 看板 Boy-Girl - 批踢踢實業坊</title></head>
      <div id="main-content">
        討論 /ask/over18 機制 https://en.wikipedia.org/wiki/Foo_(bar)
        <div class="comment" data-comment-floor="1" data-comment-userid="alice">
          <div class="comment-line">: line 1</div>
          <div class="comment-line">:) line 2</div>
        </div>
        <div class="push">
          <span class="push-tag">推</span><span class="push-tag">噓</span>
          <span class="push-userid">bob</span><span class="push-userid">eve</span>
          <span class="push-content">: ok</span><span class="push-content">: dup</span>
        </div>
      </div>
    `;
    const domArt = parseArticleDom(articleHtml, 'Boy-Girl', 'M.1798372886.A.FE7', false);
    const srvArt = parseArticle(articleHtml, 'Boy-Girl', 'M.1798372886.A.FE7', false);
    expect(domArt).toEqual(srvArt);
    expect(domArt.requiresOver18).toBeUndefined();
    expect(domArt.title).toBe('[討論] 測試');
    expect(domArt.pushes[0].content).toBe('line 1\n:) line 2');
    expect(domArt.pushes[1]).toMatchObject({ userId: 'bob', content: 'ok' });
  });

  it('matches server parser parity when signature/body contains push-formatted divs before `※ 發信站:` (incl. 0 real pushes, crossposts, and Nest comments)', () => {
    const cases: Array<{ html: string; board: string; id: string; expectedUsers: string[] }> = [
      {
        board: 'Gossiping',
        id: 'M.1798530555.A.1AA',
        expectedUsers: ['real1'],
        html: `<div id="main-content">正文\n--\n<div class="push"><span class="f1 hl push-tag">→ </span><span class="f3 hl push-userid">sig1</span><span class="f3 push-content">: 假推文 &gt;&gt;3</span><span class="push-ipdatetime">01/28 18:39\n</span></div><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">sig2</span><span class="f3 push-content">: 無換行</span><span class="push-ipdatetime">01/28 18:40</span></div>\n--\n<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1\n</span><span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Gossiping/M.1798530555.A.1AA.html">https://www.ptt.cc/bbs/Gossiping/M.1798530555.A.1AA.html</a>\n</span><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">real1</span><span class="f3 push-content">: 真一樓</span><span class="push-ipdatetime">  127.0.0.2 12/29 15:50\n</span></div></div>`,
      },
      {
        board: 'Dst',
        id: 'M.1798000002.A.BBB',
        expectedUsers: ['srcUser', 'dstUser'],
        html: `<div id="main-content">※ [本文轉錄自 Src 看板 #1xxxx ]\n--\n<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">sig</span><span class="f3 push-content">: 簽名</span><span class="push-ipdatetime">01/01 00:00</span></div>\n--\n<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1</span>\n<span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Src/M.1798000001.A.AAA.html">https://www.ptt.cc/bbs/Src/M.1798000001.A.AAA.html</a></span>\n<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">srcUser</span><span class="f3 push-content">: 原板</span><span class="push-ipdatetime">12/29 10:00</span></div>\n<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>\n<span class="f2">※ 轉錄者: fwd (127.0.0.2), 12/29/2026 10:05:00</span>\n<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">dstUser</span><span class="f3 push-content">: 轉錄板</span><span class="push-ipdatetime">12/29 10:06</span></div></div>`,
      },
      {
        board: 'Test',
        id: 'M.1798530555.A.1BB',
        expectedUsers: ['nest1'],
        html: `<div id="main-content">正文\n--\n<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">sig</span><span class="f3 push-content">: 假推</span><span class="push-ipdatetime">01/01 00:00</span></div>\n--\n<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1</span>\n<div class="comment" data-comment-floor="1" data-comment-userid="nest1"><div class="comment-content">真留言</div><span class="comment-ipdatetime">12/29/2026 15:50</span></div></div>`,
      },
    ];
    for (const c of cases) {
      const domArt = parseArticleDom(c.html, c.board, c.id, true);
      const srvArt = parseArticle(c.html, c.board, c.id, true);
      expect(domArt).toEqual(srvArt);
      expect(domArt.pushes.map((p) => p.userId)).toEqual(c.expectedUsers);
      expect(domArt.pushes.every((p) => p.inlineReplies === undefined)).toBe(true);
    }
  });
});

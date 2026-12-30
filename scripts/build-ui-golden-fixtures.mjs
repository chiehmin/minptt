#!/usr/bin/env node
// Deterministically builds scripts/fixtures/ui-golden/{articles,manifest}.json
// from pinned real articles in site/demo-snapshot.json plus synthetic edge-case
// articles covering archetypes absent from the daily demo snapshot (500 pushes,
// >>N floor refs, YouTube + local images, 2026 Nest comments, ANSI false positives).
//
// Run only when intentionally updating the golden UI corpus:
//   node scripts/build-ui-golden-fixtures.mjs

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEMO_SNAPSHOT_PATH = join(REPO_ROOT, 'site/demo-snapshot.json');
const OUT_DIR = join(REPO_ROOT, 'scripts/fixtures/ui-golden');

export const FIXTURE_ORIGIN_TOKEN = '__FIXTURE_ORIGIN__';
const CORPUS_CAPTURED_AT = '2026-12-29T00:00:00.000Z';

function makeLine(text, colorClass) {
  const seg = colorClass ? { type: 'text', text, colorClass } : { type: 'text', text };
  return { segments: [seg] };
}

function buildLongPushesArticle() {
  const id = 'M.1798000500.A.001';
  const board = 'Test';
  const img1 = `${FIXTURE_ORIGIN_TOKEN}/__fixture__/img-landscape.svg`;
  const img2 = `${FIXTURE_ORIGIN_TOKEN}/__fixture__/img-portrait.svg`;
  const pushes = [];
  const baseHour = 8;

  for (let floor = 1; floor <= 500; floor++) {
    const minuteOffset = Math.floor(floor / 3);
    const hh = String(baseHour + Math.floor(minuteOffset / 60)).padStart(2, '0');
    const mm = String(minuteOffset % 60).padStart(2, '0');
    const ipDatetime = `12/29 ${hh}:${mm}`;

    let userId = `user${String(floor % 40).padStart(3, '0')}`;
    let tag = floor % 17 === 0 ? '噓' : floor % 5 === 0 ? '→' : '推';
    let content = `第 ${floor} 樓測試推文內容，確認長串推文捲動與合併排版穩定`;

    // Consecutive same-author run at 3..5 for merged-push display & multi-line copy
    if (floor >= 3 && floor <= 5) {
      userId = 'longusername123';
      tag = floor === 3 ? '推' : '→';
      content =
        floor === 3
          ? '第一段連續推文測試（含較長使用者 ID）'
          : floor === 4
            ? '第二段緊接在後應與前段合併顯示'
            : '第三段收尾確認樓層區間對齊 3-5F';
    } else if (floor === 12) {
      userId = 'targetAuthor';
      tag = '推';
      content = '這是第 12 樓目標推文，給 >>12 預覽與跳樓層返回測試使用';
    } else if (floor === 15) {
      userId = 'refChecker';
      tag = '→';
      content = '同意 >>12 的看法，另外 >>999 不存在';
    } else if (floor === 25) {
      userId = 'longthreadop';
      tag = '推';
      content = '原 PO 回覆大家，感謝測試 500 樓長推文串！';
    }

    const segments = [];
    if (floor === 15) {
      segments.push({ type: 'text', text: '同意 ' });
      segments.push({ type: 'floorRef', floor: 12, raw: '>>12' });
      segments.push({ type: 'text', text: ' 的看法，另外 >>999 不存在' });
    } else {
      segments.push({ type: 'text', text: content });
    }

    pushes.push({
      floor,
      tag,
      userId,
      content,
      segments,
      ipDatetime,
      isOp: userId === 'longthreadop',
      media: [],
      ...(floor === 8
        ? {
            inlineReplies: [
              makeLine('原 PO 內嵌插行回覆：確認不會套用 content-visibility 導致捲動跳動', 'f3'),
            ],
          }
        : {}),
    });
  }

  let push = 0;
  let boo = 0;
  let arrow = 0;
  for (const p of pushes) {
    if (p.tag === '推') push++;
    else if (p.tag === '噓') boo++;
    else arrow++;
  }

  const media = [
    {
      id: `${id}-img-1`,
      url: img1,
      originalUrl: img1,
      source: 'body',
      author: 'longthreadop',
    },
    {
      id: `${id}-img-2`,
      url: img2,
      originalUrl: img2,
      source: 'body',
      author: 'longthreadop',
    },
  ];

  const lines = [
    makeLine('這是一篇 100% 離線可重現的 500 樓長推文黃金測試文章。'),
    makeLine('涵蓋：圖片置中預覽、ImageLightbox 雙擊放大、連續推文合併、長 ID 對齊、>>12 樓層預覽與返回、以及到底後上滑不抖動（Issue #54）。'),
    {
      segments: [{ type: 'image', url: img1, originalUrl: img1 }],
    },
    makeLine('第二張直式測試圖片：'),
    {
      segments: [{ type: 'image', url: img2, originalUrl: img2 }],
    },
    makeLine(''),
    makeLine('--', 'f0'),
    { segments: [{ type: 'text', text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1 (臺灣)', colorClass: 'f2' }], isSignature: true },
  ];

  return {
    id,
    board,
    aid: '#1hUI500A',
    author: 'longthreadop (長文測試原PO)',
    authorId: 'longthreadop',
    title: '[測試] 500 樓長推文、圖片燈箱與樓層跳轉黃金樣本',
    category: '測試',
    cleanTitle: '500 樓長推文、圖片燈箱與樓層跳轉黃金樣本',
    date: 'Tue Dec 29 08:00:00 2026',
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    lines,
    pushes,
    media,
    stats: {
      total: pushes.length,
      push,
      boo,
      arrow,
      score: push - boo,
    },
    hasAnsiArt: false,
    commentMode: 'legacy',
  };
}

function buildNestArticle() {
  const id = 'M.1798000501.A.002';
  const board = 'Test';
  const pushes = [
    {
      floor: 1,
      tag: '→',
      userId: 'alice',
      content: '第一行新式多行留言\n第二行補充說明（已編輯）',
      segments: [{ type: 'text', text: '第一行新式多行留言\n第二行補充說明（已編輯）' }],
      commentLines: [
        makeLine('第一行新式多行留言'),
        makeLine('第二行補充說明（已編輯）'),
      ],
      ipDatetime: '12/29 12:01',
      isOp: false,
      isEdited: true,
      media: [],
    },
    {
      floor: 2,
      tag: '→',
      userId: 'nestauthor',
      content: '原 PO 回覆 >>1 確認多行留言與評分列渲染正常',
      segments: [
        { type: 'text', text: '原 PO 回覆 ' },
        { type: 'floorRef', floor: 1, raw: '>>1' },
        { type: 'text', text: ' 確認多行留言與評分列渲染正常' },
      ],
      commentLines: [
        {
          segments: [
            { type: 'text', text: '原 PO 回覆 ' },
            { type: 'floorRef', floor: 1, raw: '>>1' },
            { type: 'text', text: ' 確認多行留言與評分列渲染正常' },
          ],
        },
      ],
      ipDatetime: '12/29 12:03',
      isOp: true,
      media: [],
    },
    {
      floor: 3,
      tag: '→',
      userId: 'bob',
      content: '',
      segments: [],
      commentLines: [],
      ipDatetime: '12/29 12:05',
      isOp: false,
      isRemoved: true,
      removalReason: '違反板規',
      media: [],
    },
  ];

  return {
    id,
    board,
    aid: '#1hUINest',
    author: 'nestauthor (新式留言原PO)',
    authorId: 'nestauthor',
    title: '[測試] 2026 Nest 多行留言與評分黃金樣本',
    category: '測試',
    cleanTitle: '2026 Nest 多行留言與評分黃金樣本',
    date: 'Tue Dec 29 12:00:00 2026',
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    lines: [
      makeLine('此樣本鎖定 2026 Nest 新式多行留言、評分統計列、已編輯標記與移除留言樣式。'),
      makeLine('在 Nest 模式下不應觸發傳統 BBS 尾部推文同步提示。'),
    ],
    pushes,
    media: [],
    stats: { total: 3, push: 0, boo: 0, arrow: 3, score: 0 },
    hasAnsiArt: false,
    commentMode: 'nest',
    rating: {
      enabled: true,
      upvotes: 42,
      downvotes: 5,
      score: 37,
      commentCount: 3,
      myVote: 0,
    },
  };
}

function buildAnsiFalsePositivesArticle() {
  const id = 'M.1798000502.A.003';
  const board = 'Test';
  return {
    id,
    board,
    aid: '#1hUIAnsi',
    author: 'prosewriter (一般散文作者)',
    authorId: 'prosewriter',
    title: '[測試] ANSI 誤判防線（分隔線、反白重點、單欄 Q 框、塗黑）',
    category: '測試',
    cleanTitle: 'ANSI 誤判防線（分隔線、反白重點、單欄 Q 框、塗黑）',
    date: 'Tue Dec 29 13:00:00 2026',
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    lines: [
      makeLine('════════════════════════════════════════'),
      {
        segments: [
          { type: 'text', text: '新聞內文常見的 ' },
          { type: 'text', text: '藍色反白重點段落', colorClass: 'b4 hl' },
          { type: 'text', text: ' 與 ' },
          { type: 'text', text: '紅色強調字句', colorClass: 'b1 hl' },
          { type: 'text', text: '。' },
        ],
      },
      makeLine('────────────────────────────────────────'),
      makeLine('單行方塊塗黑防雷：████████ 不應觸發看板模式。'),
      makeLine('┌─────────────────────────────────────┐'),
      makeLine('│ 文章代碼(AID): #1hBraqnY (NBA) [ptt.cc] [BOX ] Nuggets 116:108      │'),
      makeLine('│ 文章網址: https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html        │'),
      makeLine('└─────────────────────────────────────┘'),
      makeLine('偶爾有兩個空白的散文  用來分隔日期  2026/12/29  也不是表格。'),
      makeLine('這篇文章必須維持預設「閱讀模式」，不可自動切入看板模式。'),
    ],
    pushes: [
      {
        floor: 1,
        tag: '推',
        userId: 'checker',
        content: '確認預設保持閱讀模式',
        segments: [{ type: 'text', text: '確認預設保持閱讀模式' }],
        ipDatetime: '12/29 13:01',
        isOp: false,
        media: [],
      },
    ],
    media: [],
    stats: { total: 1, push: 1, boo: 0, arrow: 0, score: 1 },
    hasAnsiArt: false,
    commentMode: 'legacy',
  };
}

async function main() {
  const refreshReal = process.argv.includes('--refresh-real');
  const existingArticlesPath = join(OUT_DIR, 'articles.json');
  const existingManifestPath = join(OUT_DIR, 'manifest.json');
  const existingArticles = existsSync(existingArticlesPath)
    ? JSON.parse(readFileSync(existingArticlesPath, 'utf8'))
    : {};
  const existingManifest = existsSync(existingManifestPath)
    ? JSON.parse(readFileSync(existingManifestPath, 'utf8'))
    : { version: 1, pttFormatVersion: 1, htmlFixtures: [] };
  const demo = existsSync(DEMO_SNAPSHOT_PATH)
    ? JSON.parse(readFileSync(DEMO_SNAPSHOT_PATH, 'utf8'))
    : { articles: {} };
  const demoArticles = demo.articles || {};

  const realSpecs = [
    {
      id: 'nba-boxscore-ansi',
      key: 'nba:M.1798265140.A.C62',
      purpose: 'Real 80-col NBA ANSI boxscore; MUST auto-enable Board Mode.',
      expected: { hasAnsiArt: true, commentMode: 'legacy', minPushes: 50, hasMedia: false },
    },
    {
      id: 'baseball-stats-ansi',
      key: 'baseball:M.1798338503.A.67B',
      purpose: 'Real dense Baseball ANSI stats table; MUST auto-enable Board Mode.',
      expected: { hasAnsiArt: true, commentMode: 'legacy', minPushes: 40, hasMedia: false },
    },
    {
      id: 'prose-rich-softjob',
      key: 'soft_job:M.1797814677.A.688',
      purpose: 'Real text-rich discussion with 70 pushes incl. consecutive same-author merges.',
      expected: { hasAnsiArt: false, commentMode: 'legacy', minPushes: 50, hasMedia: false },
    },
    {
      id: 'news-ansi-highlight',
      key: 'gossiping:M.1798332486.A.0F7',
      purpose: 'Real Gossiping news with b1..b7 prose highlights; MUST stay in Reading Mode.',
      expected: { hasAnsiArt: false, commentMode: 'legacy', minPushes: 0, hasMedia: true },
    },
    {
      id: 'photo-heavy-post',
      key: 'c_chat:M.1798340569.A.F34',
      purpose: 'Real photo-heavy post (39 media items); MUST stay in Reading Mode with centered images.',
      expected: { hasAnsiArt: false, commentMode: 'legacy', minPushes: 50, hasMedia: true },
    },
    {
      id: 'long-prose-no-pushes',
      key: 'boy-girl:M.1798342619.A.A64',
      purpose: 'Real hyphenated board (Boy-Girl) long prose (323 lines) with 0 pushes.',
      expected: { hasAnsiArt: false, commentMode: 'legacy', minPushes: 0, exactPushes: 0 },
    },
  ];

  const articlesOut = {};
  const manifestArticles = [];

  for (const spec of realSpecs) {
    const art = refreshReal
      ? demoArticles[spec.key] || existingArticles[spec.key]
      : existingArticles[spec.key] || demoArticles[spec.key];
    if (!art) {
      throw new Error(`Missing pinned article ${spec.key} in articles.json and site/demo-snapshot.json`);
    }
    articlesOut[spec.key] = art;
    const prevMeta = (existingManifest.articles || []).find((a) => a.id === spec.id);
    manifestArticles.push({
      id: spec.id,
      kind: 'real-snapshot',
      articleKey: spec.key,
      board: art.board,
      articleId: art.id,
      title: art.title,
      capturedAt: (!refreshReal && prevMeta?.capturedAt) || demo.generatedAt || CORPUS_CAPTURED_AT,
      purpose: spec.purpose,
      expected: spec.expected,
    });
  }

  const syntheticList = [
    {
      id: 'long-pushes-500',
      article: buildLongPushesArticle(),
      purpose: 'Synthetic 500-push thread with local images, >>12 floor ref, OP inline reply, merged same-author pushes, and Issue #54 scroll stability.',
      expected: { hasAnsiArt: false, commentMode: 'legacy', minPushes: 500, exactPushes: 500, hasMedia: true },
    },
    {
      id: 'nest-multiline-2026',
      article: buildNestArticle(),
      purpose: 'Synthetic 2026 Nest multiline comments + decoupled rating summary + edited/removed states.',
      expected: { hasAnsiArt: false, commentMode: 'nest', minPushes: 3, exactPushes: 3, hasRating: true },
    },
    {
      id: 'ansi-false-positives',
      article: buildAnsiFalsePositivesArticle(),
      purpose: 'Synthetic prose containing dividers, b1/b4 highlights, single-line redaction, 1-col Q box, and double-spaced text; MUST stay in Reading Mode.',
      expected: { hasAnsiArt: false, commentMode: 'legacy', minPushes: 1, exactPushes: 1 },
    },
  ];

  for (const item of syntheticList) {
    const key = `${item.article.board.toLowerCase()}:${item.article.id}`;
    articlesOut[key] = item.article;
    manifestArticles.push({
      id: item.id,
      kind: 'synthetic',
      articleKey: key,
      board: item.article.board,
      articleId: item.article.id,
      title: item.article.title,
      capturedAt: CORPUS_CAPTURED_AT,
      purpose: item.purpose,
      expected: item.expected,
    });
  }

  // Preserve manifest.json htmlFixtures (so manually added fixtures like signature-push-format
  // are never wiped out) and parse entries flagged `includeInGoldenArticles: true` into articles.json.
  const htmlFixtures = Array.isArray(existingManifest.htmlFixtures)
    ? existingManifest.htmlFixtures
    : [];
  const toInject = htmlFixtures.filter(
    (fx) => fx.kind === 'article' && fx.includeInGoldenArticles === true,
  );
  if (toInject.length > 0) {
    const { parseArticle } = await import('../server/pttParser.ts');
    for (const fx of toInject) {
      const html = readFileSync(join(OUT_DIR, fx.file), 'utf8');
      const parsed = parseArticle(html, fx.board, fx.articleId, fx.over18Confirmed !== false);
      if (fx.fallbackTitle && !parsed.title.trim()) {
        parsed.title = fx.fallbackTitle;
        parsed.cleanTitle = fx.fallbackTitle;
      }
      const key = `${fx.board.toLowerCase()}:${fx.articleId}`;
      articlesOut[key] = parsed;
    }
  }

  const manifest = {
    version: existingManifest.version ?? 1,
    pttFormatVersion: existingManifest.pttFormatVersion ?? 1,
    capturedAt: existingManifest.capturedAt || CORPUS_CAPTURED_AT,
    note:
      existingManifest.note ||
      'Deterministic UI & parser golden corpus. Do NOT overwrite on routine runs; see .agents/skills/ui-verify/SKILL.md for when to add or refresh fixtures.',
    articles: manifestArticles,
    htmlFixtures,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'articles.json'), `${JSON.stringify(articlesOut)}\n`, 'utf8');
  writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `Built golden UI corpus: ${manifest.articles.length} articles, ${toInject.length} injected HTML fixtures, ${manifest.htmlFixtures.length} total HTML fixtures.`,
  );
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

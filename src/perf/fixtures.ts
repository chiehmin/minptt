import type { ArticleSummary, BoardInfo, BoardPageResponse } from '../../shared/types';
import { articleIdToAid } from '../../shared/aid';

export const PERF_FIXTURE_SEED = 0x50545401;
export const PERF_PAGE_SIZE = 20;
export const PERF_GOSSIPING_TOTAL = 2_000;
export const PERF_GOSSIPING_PAGES = PERF_GOSSIPING_TOTAL / PERF_PAGE_SIZE;
/** Newest timestamp anchored deterministically so ages/scores never drift across runs. */
export const PERF_ANCHOR_SEC = 1_798_600_000;
export const PERF_THREAD_TITLE = '[問卦] 台積電擴廠最新進度';
export const PERF_POWER_AUTHOR = 'poweruser0';
export const PERF_SIMULATED_RTT_MS = 220;

export interface PerfBoardDataset {
  board: string;
  boardTitle: string;
  /** Newest-first articles (index 0 is newest). */
  articles: ArticleSummary[];
  pinnedArticles: ArticleSummary[];
  totalPages: number;
  pageSize: number;
  stats: {
    total: number;
    boomCount: number;
    hot30Count: number;
    hot10Count: number;
    replyCount: number;
    deletedCount: number;
    firstBoomIndex: number;
    firstBoomPage: number;
    first20BoomPage: number;
    firstHot30Index: number;
    firstHot30Page: number;
    threadCount: number;
    threadBoomCount: number;
    powerAuthorCount: number;
    powerAuthorHot10Count: number;
  };
  fingerprint: string;
}

export interface MockPttRequestRecord {
  url: string;
  path: string;
  board: string;
  kind: 'index' | 'search';
  page: number | null;
  query: string | null;
  bytes: number;
  resultCount: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatPushRaw(score: number): string {
  if (score >= 100) return '爆';
  if (score > 0) return String(score);
  if (score <= -100) return 'XX';
  if (score <= -10) return `X${Math.min(9, Math.floor(Math.abs(score) / 10))}`;
  return '';
}

function formatPushSpan(pushRaw: string, score: number): string {
  if (!pushRaw) return '';
  if (score >= 100) return `<span class="hl f1">${pushRaw}</span>`;
  if (score >= 10) return `<span class="hl f3">${pushRaw}</span>`;
  if (score > 0) return `<span class="hl f2">${pushRaw}</span>`;
  return `<span class="hl f0">${pushRaw}</span>`;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function computeDatasetFingerprint(board: string, articles: readonly ArticleSummary[]): string {
  const parts = articles.map((a) => `${a.id}|${a.pushScore}|${a.author}|${a.isDeleted ? 1 : 0}|${a.title}`);
  const h1 = fnv1aHex(`${board}:${articles.length}:${parts.join('\n')}`);
  const h2 = fnv1aHex(parts.slice().reverse().join('\t'));
  return `${h1}${h2}`;
}

const CATEGORIES = ['問卦', '新聞', '爆卦', '討論', 'ＦＢ'] as const;
const TOPICS = [
  '今天晚餐吃什麼最划算',
  '台股尾盤急拉原因整理',
  '台北捷運尖峰時刻觀察',
  '最新氣象預報週末降溫',
  '超商新品開箱實測心得',
  '手機電池健康度討論串',
  '連假國道疏運措施公布',
  '咖啡廳工作座位禮儀',
  '日本旅遊日圓換匯時機',
  '高鐵自由座車廂調整',
  '半導體供應鏈季度展望',
  '租屋電費新制上路影響',
  '棒球經典賽名單熱議',
  'AI 工具日常工作效率',
  '外送平台運費方案比較',
  '夜市必吃攤位口袋名單',
  '台北大巨蛋演唱會心得',
  '筆電續航與散熱實測',
  '健檢報告紅字怎麼改善',
  '家裡網路路由器挑選',
] as const;

function buildBoardDataset(params: {
  board: string;
  boardTitle: string;
  total: number;
  seed: number;
  boomIndices: ReadonlySet<number>;
  hot30StartIndex: number;
  hot30Rate: number;
  hot10Rate: number;
  includeThreadSeries: boolean;
  includePowerAuthor: boolean;
}): PerfBoardDataset {
  const {
    board,
    boardTitle,
    total,
    seed,
    boomIndices,
    hot30StartIndex,
    hot30Rate,
    hot10Rate,
    includeThreadSeries,
    includePowerAuthor,
  } = params;
  const rand = mulberry32(seed);
  const articles: ArticleSummary[] = [];

  // Deterministic placement for the 15-post thread series and 45 power-author posts
  const threadIndices = new Set<number>();
  const threadBoomIndices = new Set<number>();
  if (includeThreadSeries && total >= 900) {
    for (let k = 0; k < 15; k++) {
      const idx = 2 + k * 55;
      threadIndices.add(idx);
      if (k === 11 || k === 13) threadBoomIndices.add(idx);
    }
  }
  const powerAuthorIndices = new Set<number>();
  if (includePowerAuthor && total >= 1_000) {
    for (let k = 0; k < 45; k++) {
      const idx = 4 + k * 21;
      if (!threadIndices.has(idx)) powerAuthorIndices.add(idx);
    }
  }

  let boomCount = 0;
  let hot30Count = 0;
  let hot10Count = 0;
  let replyCount = 0;
  let deletedCount = 0;
  let firstBoomIndex = -1;
  let first20BoomIndex = -1;
  let firstHot30Index = -1;
  let threadCount = 0;
  let threadBoomCount = 0;
  let powerAuthorCount = 0;
  let powerAuthorHot10Count = 0;
  let powerAuthorSeen = 0;

  for (let i = 0; i < total; i++) {
    const ts = PERF_ANCHOR_SEC - i * 42;
    const hex = ((i * 37 + 0x100) & 0xfff).toString(16).toUpperCase().padStart(3, '0');
    const id = `M.${ts}.A.${hex}`;
    const aid = articleIdToAid(id);
    const isThread = threadIndices.has(i);
    const isPower = powerAuthorIndices.has(i);
    const isDeleted = !isThread && !isPower && !boomIndices.has(i) && i % 53 === 17;

    let pushScore = 0;
    if (isDeleted) {
      pushScore = 0;
    } else if (boomIndices.has(i) || threadBoomIndices.has(i)) {
      pushScore = 100 + Math.floor(rand() * 140);
    } else if (isPower) {
      pushScore =
        powerAuthorSeen < 25
          ? i >= hot30StartIndex
            ? 30 + Math.floor(rand() * 55)
            : 12 + Math.floor(rand() * 16)
          : Math.floor(rand() * 10);
    } else if (i >= hot30StartIndex && rand() < hot30Rate) {
      pushScore = 30 + Math.floor(rand() * 68);
    } else if (rand() < hot10Rate) {
      pushScore = 10 + Math.floor(rand() * 20);
    } else {
      const roll = rand();
      pushScore = roll < 0.08 ? -(10 + Math.floor(rand() * 40)) : Math.floor(rand() * 10);
    }

    const pushRaw = formatPushRaw(pushScore);
    const cat = isDeleted ? null : isThread ? '問卦' : CATEGORIES[Math.floor(rand() * CATEGORIES.length)];
    const isReply = !isDeleted && (isThread ? threadCount > 0 : rand() < 0.18);
    const baseTopic = TOPICS[(i * 7 + Math.floor(rand() * 5)) % TOPICS.length];
    const cleanTitle = isThread
      ? PERF_THREAD_TITLE.replace(/^\[[^\]]+\]\s*/, '')
      : `${baseTopic} #${total - i}`;
    const title = isDeleted
      ? `(本文已被刪除) [ghost${i}]`
      : isThread
        ? isReply
          ? `Re: ${PERF_THREAD_TITLE}`
          : PERF_THREAD_TITLE
        : `${isReply ? 'Re: ' : ''}[${cat}] ${cleanTitle}`;
    const author = isDeleted ? '-' : isPower ? PERF_POWER_AUTHOR : `pttuser${(i * 13) % 400}`;
    const day = 30 - Math.min(2, Math.floor(i / 700));
    const date = `12/${String(day).padStart(2, '0')}`;

    if (isDeleted) deletedCount += 1;
    if (isReply) replyCount += 1;
    if (pushScore >= 100) {
      boomCount += 1;
      if (firstBoomIndex === -1) firstBoomIndex = i;
      if (boomCount === PERF_PAGE_SIZE) first20BoomIndex = i;
      if (isThread) threadBoomCount += 1;
    }
    if (pushScore >= 30) {
      hot30Count += 1;
      if (firstHot30Index === -1) firstHot30Index = i;
    }
    if (pushScore >= 10) hot10Count += 1;
    if (isThread) threadCount += 1;
    if (isPower) {
      powerAuthorCount += 1;
      powerAuthorSeen += 1;
      if (pushScore >= 10) powerAuthorHot10Count += 1;
    }

    articles.push({
      id,
      board,
      title,
      category: cat,
      cleanTitle: isDeleted ? title : cleanTitle,
      isReply,
      author,
      date,
      pushRaw,
      pushScore,
      url: isDeleted ? '' : `https://www.ptt.cc/bbs/${board}/${id}.html`,
      aid: isDeleted ? null : aid,
      isPinned: false,
      isDeleted,
    });
  }

  const pinnedId = `M.${PERF_ANCHOR_SEC - 86_400}.A.001`;
  const pinnedArticles: ArticleSummary[] = [
    {
      id: pinnedId,
      board,
      title: `[公告] ${board} 板規與置底閒聊`,
      category: '公告',
      cleanTitle: `${board} 板規與置底閒聊`,
      isReply: false,
      author: 'boardmod',
      date: '12/01',
      pushRaw: '12',
      pushScore: 12,
      url: `https://www.ptt.cc/bbs/${board}/${pinnedId}.html`,
      aid: articleIdToAid(pinnedId),
      isPinned: true,
      isDeleted: false,
    },
  ];

  const totalPages = Math.max(1, Math.ceil(total / PERF_PAGE_SIZE));
  return {
    board,
    boardTitle,
    articles,
    pinnedArticles,
    totalPages,
    pageSize: PERF_PAGE_SIZE,
    stats: {
      total,
      boomCount,
      hot30Count,
      hot10Count,
      replyCount,
      deletedCount,
      firstBoomIndex,
      firstBoomPage: firstBoomIndex >= 0 ? Math.floor(firstBoomIndex / PERF_PAGE_SIZE) + 1 : -1,
      first20BoomPage:
        first20BoomIndex >= 0 ? Math.floor(first20BoomIndex / PERF_PAGE_SIZE) + 1 : -1,
      firstHot30Index,
      firstHot30Page: firstHot30Index >= 0 ? Math.floor(firstHot30Index / PERF_PAGE_SIZE) + 1 : -1,
      threadCount,
      threadBoomCount,
      powerAuthorCount,
      powerAuthorHot10Count,
    },
    fingerprint: computeDatasetFingerprint(board, articles),
  };
}

let cachedGossiping: PerfBoardDataset | null = null;
let cachedQuiet: PerfBoardDataset | null = null;

/**
 * Deterministic 2,000-article (100-page) Gossiping-scale fixture:
 * - Pages 1..30 (indices 0..599): 0 `爆` posts (mirrors fast-moving feed where users
 *   previously had to paginate repeatedly before finding burst threads).
 * - Pages 1..5 (indices 0..99): 0 `30+` posts.
 * - Pages 31..100 (indices 600..1999): 55 `爆` posts (starting at index 600, page 31).
 */
export function buildGossipingPerfDataset(): PerfBoardDataset {
  if (cachedGossiping) return cachedGossiping;
  const boomIndices = new Set<number>();
  // 53 non-thread boom posts across indices 600..1950 (plus 2 inside the thread series = 55 total)
  for (let k = 0; k < 53; k++) {
    boomIndices.add(600 + k * 25);
  }
  cachedGossiping = buildBoardDataset({
    board: 'Gossiping',
    boardTitle: '綜合 ◎ 八卦板（效能測試集）',
    total: PERF_GOSSIPING_TOTAL,
    seed: PERF_FIXTURE_SEED,
    boomIndices,
    hot30StartIndex: 100,
    hot30Rate: 0.085,
    hot10Rate: 0.2,
    includeThreadSeries: true,
    includePowerAuthor: true,
  });
  return cachedGossiping;
}

/** Deterministic 40-article (2-page) quiet board with zero `爆` posts. */
export function buildQuietBoardPerfDataset(): PerfBoardDataset {
  if (cachedQuiet) return cachedQuiet;
  cachedQuiet = buildBoardDataset({
    board: 'Coffee',
    boardTitle: '美食 ◎ 咖啡板（效能測試集）',
    total: 40,
    seed: PERF_FIXTURE_SEED ^ 0x9e3779b9,
    boomIndices: new Set<number>(),
    hot30StartIndex: 20,
    hot30Rate: 0.2,
    hot10Rate: 0.25,
    includeThreadSeries: false,
    includePowerAuthor: false,
  });
  return cachedQuiet;
}

function renderEntryHtml(art: ArticleSummary): string {
  const nrec = formatPushSpan(art.pushRaw, art.pushScore);
  const titleHtml = art.isDeleted
    ? escapeHtml(art.title)
    : `<a href="/bbs/${art.board}/${art.id}.html">${escapeHtml(art.title)}</a>`;
  return [
    '<div class="r-ent">',
    `<div class="nrec">${nrec}</div>`,
    `<div class="title">${titleHtml}</div>`,
    `<div class="meta"><div class="author">${escapeHtml(art.author)}</div><div class="article-menu"></div><div class="date">${escapeHtml(art.date)}</div><div class="mark"></div></div>`,
    '</div>',
  ].join('');
}

/** Render an authentic `www.ptt.cc` board index or search result page (oldest-to-newest inside HTML). */
export function renderBoardPageHtml(
  board: string,
  itemsNewestFirst: readonly ArticleSummary[],
  opts: {
    boardTitle?: string;
    isSearch: boolean;
    query?: string | null;
    prevPageHref: string | null;
    nextPageHref: string | null;
    pinnedArticles?: readonly ArticleSummary[];
  },
): string {
  const prevBtn = opts.prevPageHref
    ? `<a class="btn wide" href="${escapeHtml(opts.prevPageHref)}">&lsaquo; 上頁</a>`
    : '<a class="btn wide disabled">&lsaquo; 上頁</a>';
  const nextBtn = opts.nextPageHref
    ? `<a class="btn wide" href="${escapeHtml(opts.nextPageHref)}">下頁 &rsaquo;</a>`
    : '<a class="btn wide disabled">下頁 &rsaquo;</a>';

  // PTT Web renders index pages oldest-at-top, newest-at-bottom, and search pages newest-at-top.
  const ordered = opts.isSearch ? itemsNewestFirst : itemsNewestFirst.slice().reverse();
  const rows = ordered.map(renderEntryHtml).join('\n');
  const pinned =
    !opts.isSearch && opts.pinnedArticles && opts.pinnedArticles.length > 0
      ? `\n<div class="r-list-sep"></div>\n${opts.pinnedArticles.map(renderEntryHtml).join('\n')}`
      : '';
  const titleText = opts.boardTitle ? `看板 ${board} 文章列表 - ${opts.boardTitle}` : `看板 ${board} 文章列表`;

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(titleText)}</title></head><body><div id="topbar-container"><div id="topbar" class="bbs-content"><a id="logo" href="/bbs/">批踢踢實業坊</a><span>&rsaquo;</span><a class="board" href="/bbs/${board}/index.html"><span class="board-label">看板 </span>${board}</a></div></div><div id="main-container"><div id="action-bar-container"><div class="action-bar"><div class="btn-group btn-group-paging"><a class="btn wide" href="/bbs/${board}/index1.html">最舊</a>${prevBtn}${nextBtn}<a class="btn wide" href="/bbs/${board}/index.html">最新</a></div></div></div><div class="r-list-container action-bar-margin bbs-screen">${rows}${pinned}</div></div></body></html>`;
}

function normalizeThreadNeedle(raw: string): string {
  return raw.replace(/^(?:(?:Re|Fw|R):\s*)+/i, '').trim().toLowerCase();
}

/**
 * Faithful offline query matcher mirroring `www.ptt.cc/bbs/<Board>/search?q=...` semantics:
 * - `thread:<title>` treats everything after `thread:` literally (combining with `recommend:` matches 0).
 * - `recommend:<N>`, `author:<id>`, and plain title keywords can be combined freely.
 */
export function filterPttServerSearch(
  articles: readonly ArticleSummary[],
  rawQuery: string,
): ArticleSummary[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return articles.slice();

  const threadMatch = /^thread:(.+)$/i.exec(trimmed);
  if (threadMatch) {
    const rawNeedle = threadMatch[1].trim();
    // Mirror www.ptt.cc behavior verified on 2026-12-30: trailing recommend: tokens stay literal and match nothing.
    if (/(?:^|\s)recommend:-?\d+(?=\s|$)/i.test(rawNeedle)) {
      return [];
    }
    const needle = normalizeThreadNeedle(rawNeedle);
    if (!needle) return [];
    return articles.filter((a) => !a.isDeleted && normalizeThreadNeedle(a.title).includes(needle));
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return articles.filter((a) => {
    if (a.isDeleted) return false;
    const titleLower = a.title.toLowerCase();
    const authorLower = a.author.toLowerCase();
    for (const token of tokens) {
      const rec = /^recommend:(-?\d+)$/i.exec(token);
      if (rec) {
        const min = Number.parseInt(rec[1], 10);
        if (Number.isFinite(min) && a.pushScore < min) return false;
        continue;
      }
      const auth = /^author:(.+)$/i.exec(token);
      if (auth) {
        const target = auth[1].trim().toLowerCase();
        if (target && authorLower !== target) return false;
        continue;
      }
      if (!titleLower.includes(token.toLowerCase())) return false;
    }
    return true;
  });
}

export function createMockPttSearchBackend(datasets: readonly PerfBoardDataset[]) {
  const byBoard = new Map<string, PerfBoardDataset>();
  for (const ds of datasets) {
    byBoard.set(ds.board.toLowerCase(), ds);
  }
  const requests: MockPttRequestRecord[] = [];
  let totalBytes = 0;

  function resolveIndexPage(ds: PerfBoardDataset, requestedPage: number | null) {
    const pageNum = requestedPage && requestedPage > 0 ? requestedPage : ds.totalPages;
    if (pageNum < 1 || pageNum > ds.totalPages) return null;
    const offsetFromNewest = (ds.totalPages - pageNum) * ds.pageSize;
    const slice = ds.articles.slice(offsetFromNewest, offsetFromNewest + ds.pageSize);
    const prevPage = pageNum > 1 ? pageNum - 1 : null;
    const nextPage = pageNum < ds.totalPages ? pageNum + 1 : null;
    const isLatest = requestedPage === null || pageNum === ds.totalPages;
    return { pageNum, slice, prevPage, nextPage, isLatest };
  }

  function resolveSearchPage(ds: PerfBoardDataset, query: string, requestedPage: number | null) {
    const pageNum = requestedPage && requestedPage > 0 ? requestedPage : 1;
    const matched = filterPttServerSearch(ds.articles, query);
    const start = (pageNum - 1) * ds.pageSize;
    const slice = matched.slice(start, start + ds.pageSize);
    const hasOlder = start + ds.pageSize < matched.length;
    const prevPage = hasOlder ? pageNum + 1 : null;
    const nextPage = pageNum > 1 ? pageNum - 1 : null;
    return { pageNum, slice, prevPage, nextPage };
  }

  function byteLengthUtf8(str: string): number {
    return new TextEncoder().encode(str).byteLength;
  }

  function handleNativeHttpGet(rawUrl: string): { status: number; body: string; url: string } {
    const parsed = new URL(rawUrl);
    const m = /^\/bbs\/([^/]+)\/(.+)$/.exec(parsed.pathname);
    if (!m) return { status: 404, body: 'Not Found', url: rawUrl };
    const board = decodeURIComponent(m[1]);
    const leaf = m[2];
    const ds = byBoard.get(board.toLowerCase());
    if (!ds) return { status: 404, body: 'Not Found', url: rawUrl };

    if (leaf === 'search') {
      const q = parsed.searchParams.get('q') ?? '';
      const pageParam = parsed.searchParams.get('page');
      const reqPage = pageParam ? Number.parseInt(pageParam, 10) : 1;
      const resolved = resolveSearchPage(ds, q, reqPage);
      const makeHref = (p: number) =>
        `/bbs/${ds.board}/search?${new URLSearchParams({ page: String(p), q }).toString()}`;
      const body = renderBoardPageHtml(ds.board, resolved.slice, {
        boardTitle: ds.boardTitle,
        isSearch: true,
        query: q,
        prevPageHref: resolved.prevPage ? makeHref(resolved.prevPage) : null,
        nextPageHref: resolved.nextPage ? makeHref(resolved.nextPage) : null,
      });
      const bytes = byteLengthUtf8(body);
      totalBytes += bytes;
      requests.push({
        url: rawUrl,
        path: `${parsed.pathname}${parsed.search}`,
        board: ds.board,
        kind: 'search',
        page: resolved.pageNum,
        query: q,
        bytes,
        resultCount: resolved.slice.length,
      });
      return { status: 200, body, url: rawUrl };
    }

    const idxMatch = /^index(\d*)\.html$/.exec(leaf);
    if (!idxMatch) return { status: 404, body: 'Not Found', url: rawUrl };
    const reqPage = idxMatch[1] ? Number.parseInt(idxMatch[1], 10) : null;
    const resolved = resolveIndexPage(ds, reqPage);
    if (!resolved) return { status: 404, body: 'Not Found', url: rawUrl };
    const body = renderBoardPageHtml(ds.board, resolved.slice, {
      boardTitle: ds.boardTitle,
      isSearch: false,
      prevPageHref: resolved.prevPage ? `/bbs/${ds.board}/index${resolved.prevPage}.html` : null,
      nextPageHref: resolved.nextPage ? `/bbs/${ds.board}/index${resolved.nextPage}.html` : null,
      pinnedArticles: resolved.isLatest ? ds.pinnedArticles : undefined,
    });
    const bytes = byteLengthUtf8(body);
    totalBytes += bytes;
    requests.push({
      url: rawUrl,
      path: `${parsed.pathname}${parsed.search}`,
      board: ds.board,
      kind: 'index',
      page: resolved.isLatest && reqPage === null ? null : resolved.pageNum,
      query: null,
      bytes,
      resultCount: resolved.slice.length,
    });
    return { status: 200, body, url: rawUrl };
  }

  function handleWebApiBoardArticles(
    board: string,
    searchParams: URLSearchParams,
    rawUrl: string,
  ): { status: number; payload: BoardPageResponse | { error: string }; bytes: number } {
    const ds = byBoard.get(board.toLowerCase());
    if (!ds) {
      const payload = { error: `找不到看板「${board}」` };
      return { status: 404, payload, bytes: byteLengthUtf8(JSON.stringify(payload)) };
    }
    const q = (searchParams.get('q') ?? '').trim();
    const pageParam = searchParams.get('page');
    const reqPage = pageParam ? Number.parseInt(pageParam, 10) : null;
    const parsedPath = new URL(rawUrl, 'http://127.0.0.1');

    if (q) {
      const resolved = resolveSearchPage(ds, q, reqPage);
      const payload: BoardPageResponse = {
        board: ds.board,
        page: resolved.pageNum,
        prevPage: resolved.prevPage,
        nextPage: resolved.nextPage,
        query: q,
        articles: resolved.slice,
        pinnedArticles: [],
        requiresOver18: false,
      };
      const bytes = byteLengthUtf8(JSON.stringify(payload));
      totalBytes += bytes;
      requests.push({
        url: rawUrl,
        path: `${parsedPath.pathname}${parsedPath.search}`,
        board: ds.board,
        kind: 'search',
        page: resolved.pageNum,
        query: q,
        bytes,
        resultCount: resolved.slice.length,
      });
      return { status: 200, payload, bytes };
    }

    const resolved = resolveIndexPage(ds, reqPage);
    if (!resolved) {
      const payload = { error: '該頁不存在' };
      return { status: 404, payload, bytes: byteLengthUtf8(JSON.stringify(payload)) };
    }
    const payload: BoardPageResponse = {
      board: ds.board,
      page: resolved.isLatest && reqPage === null ? null : resolved.pageNum,
      prevPage: resolved.prevPage,
      nextPage: resolved.nextPage,
      query: null,
      articles: resolved.slice,
      pinnedArticles: resolved.isLatest ? ds.pinnedArticles : [],
      requiresOver18: false,
    };
    const bytes = byteLengthUtf8(JSON.stringify(payload));
    totalBytes += bytes;
    requests.push({
      url: rawUrl,
      path: `${parsedPath.pathname}${parsedPath.search}`,
      board: ds.board,
      kind: 'index',
      page: resolved.isLatest && reqPage === null ? null : resolved.pageNum,
      query: null,
      bytes,
      resultCount: resolved.slice.length,
    });
    return { status: 200, payload, bytes };
  }

  return {
    requests,
    getTotalBytes: () => totalBytes,
    reset: () => {
      requests.length = 0;
      totalBytes = 0;
    },
    handleNativeHttpGet,
    handleWebApiBoardArticles,
  };
}

/**
 * Exact cost (in extra pages, HTML bytes, and simulated RTT) of the legacy client-side
 * approach that sequentially loads older `indexN.html` pages starting from already-loaded page 1.
 */
export function computeLegacyClientPaginationCost(
  ds: PerfBoardDataset,
  predicate: (art: ArticleSummary) => boolean,
  targetCount: number,
  rttMs = PERF_SIMULATED_RTT_MS,
): { extraPages: number; htmlBytes: number; simulatedMs: number; found: number } {
  const probe = createMockPttSearchBackend([ds]);
  let found = ds.articles.slice(0, ds.pageSize).filter(predicate).length;
  let extraPages = 0;
  let pageNum = ds.totalPages - 1;
  while (found < targetCount && pageNum >= 1) {
    probe.handleNativeHttpGet(`https://www.ptt.cc/bbs/${ds.board}/index${pageNum}.html`);
    extraPages += 1;
    const offset = (ds.totalPages - pageNum) * ds.pageSize;
    found += ds.articles.slice(offset, offset + ds.pageSize).filter(predicate).length;
    pageNum -= 1;
  }
  return {
    extraPages,
    htmlBytes: probe.getTotalBytes(),
    simulatedMs: extraPages * rttMs,
    found,
  };
}

/** Realistic 1,500-push article HTML for parser & burst-thread regression tracking. */
export function buildMegaArticleHtml(pushCount = 1_500): string {
  const tags = [
    ['hl push-tag', '推 '],
    ['f1 hl push-tag', '→ '],
    ['f1 hl push-tag', '噓 '],
  ] as const;
  const pushes: string[] = [];
  for (let i = 1; i <= pushCount; i++) {
    const [cls, tag] = tags[i % 5 === 0 ? 2 : i % 3 === 0 ? 1 : 0];
    const ref = i > 12 && i % 17 === 0 ? `>>${i - 10} ` : '';
    const link =
      i % 40 === 0
        ? ' <a href="https://www.ptt.cc/bbs/Gossiping/M.1798500001.A.AAA.html" target="_blank">https://www.ptt.cc/bbs/Gossiping/M.1798500001.A.AAA.html</a>'
        : '';
    const mm = String(Math.floor(i / 60) % 60).padStart(2, '0');
    const hh = String((10 + Math.floor(i / 3600)) % 24).padStart(2, '0');
    const ipLast = (i % 80) + 1;
    pushes.push(
      `<div class="push"><span class="${cls}">${tag}</span><span class="f3 hl push-userid">commenter${i % 250}</span><span class="f3 push-content">: ${ref}這是第 ${i} 樓的測試推文內容${link}</span><span class="push-ipdatetime"> 114.32.10.${ipLast} 12/30 ${hh}:${mm}\n</span></div>`,
    );
  }
  const bodyLines = Array.from(
    { length: 40 },
    (_, idx) => `這是長篇爆文的第 ${idx + 1} 段測試內文，用來量測解析器處理大型文章的效能。\n`,
  ).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>[爆卦] 千推效能測試文 - 看板 Gossiping</title></head><body><div id="main-container"><div id="main-content" class="bbs-screen bbs-content"><div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">perftest (效能測試)</span></div><div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">Gossiping</span></div><div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[爆卦] 千推效能測試文</span></div><div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Wed Dec 30 10:00:00 2026</span></div>${bodyLines}--\n<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.32.10.1 (臺灣)\n</span><span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Gossiping/M.1798600000.A.FFF.html">https://www.ptt.cc/bbs/Gossiping/M.1798600000.A.FFF.html</a>\n</span>${pushes.join('\n')}</div></div></body></html>`;
}

/** Realistic `/cls/1` board class HTML with deliberate duplicates to benchmark dedupe. */
export function buildBoardClassHtml(entryCount = 200, duplicateCount = 20): string {
  const rows: string[] = [];
  for (let i = 0; i < entryCount; i++) {
    if (i % 4 === 0) {
      rows.push(
        `<div class="b-ent"><a class="board" href="/cls/${100 + i}"><div class="board-name">Group_${i}</div><div class="board-nuser"></div><div class="board-class">目錄</div><div class="board-title">&#931;分類群組 ${i}</div></a></div>`,
      );
    } else {
      rows.push(
        `<div class="b-ent"><a class="board" href="/bbs/Board_${i}/index.html"><div class="board-name">Board_${i}</div><div class="board-nuser">${(i * 19) % 500}</div><div class="board-class">綜合</div><div class="board-title">&#9678;[綜合] 測試看板 ${i}</div></a></div>`,
      );
    }
  }
  for (let d = 0; d < duplicateCount; d++) {
    rows.push(rows[d % rows.length]);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>分類看板</title></head><body><div class="b-list-container action-bar-margin bbs-screen">${rows.join('\n')}</div></body></html>`;
}

export function buildHotBoardsFixture(count = 128): BoardInfo[] {
  const seedNames = [
    'Gossiping',
    'Stock',
    'C_Chat',
    'NBA',
    'Baseball',
    'MobileComm',
    'Lifeismoney',
    'PC_Shopping',
    'iOS',
    'HatePolitics',
    'Soft_Job',
    'Tech_Job',
    'Coffee',
    'Boy-Girl',
  ];
  const out: BoardInfo[] = [];
  for (let i = 0; i < count; i++) {
    const name = i < seedNames.length ? seedNames[i] : `HotBoard_${i}`;
    const nuser = Math.max(10, Math.round(14_000 / Math.pow(i + 1, 0.72)));
    out.push({
      name,
      nuser,
      nuserRaw: String(nuser),
      className: CATEGORIES[i % CATEGORIES.length],
      title: `${name} 熱門討論看板`,
    });
  }
  return out;
}

export function buildMultiBoardCandidates(boardCount = 24, perBoard = 84): ArticleSummary[] {
  const rand = mulberry32(PERF_FIXTURE_SEED ^ 0x2468ace1);
  const hotBoards = buildHotBoardsFixture(boardCount);
  const out: ArticleSummary[] = [];
  for (let b = 0; b < boardCount; b++) {
    const board = hotBoards[b].name;
    for (let i = 0; i < perBoard; i++) {
      const ts = PERF_ANCHOR_SEC - Math.floor(rand() * 70 * 3_600);
      const hex = ((b * 97 + i * 13) & 0xfff).toString(16).toUpperCase().padStart(3, '0');
      const id = `M.${ts}.A.${hex}`;
      const score = rand() < 0.15 ? 100 + Math.floor(rand() * 120) : 10 + Math.floor(rand() * 89);
      const cat = CATEGORIES[(b + i) % CATEGORIES.length];
      out.push({
        id,
        board,
        title: `[${cat}] ${board} 候選文章 #${i + 1}`,
        category: cat,
        cleanTitle: `${board} 候選文章 #${i + 1}`,
        isReply: i % 6 === 0,
        author: `user${(b * 31 + i) % 120}`,
        date: '12/30',
        pushRaw: formatPushRaw(score),
        pushScore: score,
        url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
        aid: articleIdToAid(id),
        isPinned: false,
        isDeleted: false,
      });
    }
  }
  return out;
}

// Generates a 100% static, daily-refreshed real PTT snapshot (`demo-snapshot.json`)
// for the GitHub Pages Web Demo (`/minptt/demo/` and `/minptt/demo/nightly/`).
// Zero external proxy servers required — runs directly inside GitHub Actions (or locally).
//
// Usage:
//   node scripts/generate-demo-snapshot.mjs [--out artifacts/demo-snapshot.json] [--write-baseline]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_PATH = join(root, 'artifacts/demo-snapshot.json');
const BASELINE_SNAPSHOT_PATH = join(root, 'site/demo-snapshot.json');
const LIVE_SNAPSHOT_URL = 'https://cmwang.dev/minptt/demo/demo-snapshot.json';

// All-ages featured boards (never include Over-18 boards in the public un-gated Web Demo).
const FEATURED_BOARDS = [
  'C_Chat',
  'Stock',
  'NBA',
  'Baseball',
  'Tech_Job',
  'Soft_Job',
  'Lifeismoney',
  'iOS',
  'MobileComm',
  'PC_Shopping',
  'KoreaStar',
  'LoL',
  'Boy-Girl',
  'movie',
  'car',
];

const DEMO_DEFAULT_FAVORITES = [
  'C_Chat',
  'Stock',
  'Tech_Job',
  'Lifeismoney',
  'NBA',
  'Baseball',
  'iOS',
  'MobileComm',
  'Soft_Job',
  'movie',
  'car',
];

// Defensive blocklist for `hotBoards` (which lacks an `isOver18` flag) and cached fallback snapshots.
const DEMO_EXCLUDED_OVER18_BOARDS = new Set([
  'gossiping',
  'beauty',
  'hatepolitics',
  'sex',
  'japanavgirls',
  'ac_in',
  'feminine_sex',
  'lgbt_sex',
  'avencode',
  'h-game',
  'erotic',
]);

export function stripOver18FromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const isExcluded = (name) =>
    DEMO_EXCLUDED_OVER18_BOARDS.has(String(name || '').trim().toLowerCase());
  const hotBoards = Array.isArray(snapshot.hotBoards)
    ? snapshot.hotBoards.filter((b) => !isExcluded(b?.name))
    : [];
  const rawHot = snapshot.hotArticles && typeof snapshot.hotArticles === 'object' ? snapshot.hotArticles : {};
  const hotArticlesList = Array.isArray(rawHot.articles)
    ? rawHot.articles.filter((a) => !isExcluded(a?.board) && !a?.requiresOver18)
    : [];
  const hotArticles = {
    ...rawHot,
    articles: hotArticlesList,
    scannedBoards: Array.isArray(rawHot.scannedBoards)
      ? rawHot.scannedBoards.filter((b) => !isExcluded(b))
      : [],
    skippedOver18Boards: [],
  };
  const boards = {};
  if (snapshot.boards && typeof snapshot.boards === 'object') {
    for (const [k, v] of Object.entries(snapshot.boards)) {
      if (isExcluded(k) || isExcluded(v?.board) || v?.requiresOver18) continue;
      boards[k] = v;
    }
  }
  const articles = {};
  if (snapshot.articles && typeof snapshot.articles === 'object') {
    for (const [k, v] of Object.entries(snapshot.articles)) {
      const boardPrefix = k.split(':')[0];
      if (isExcluded(boardPrefix) || isExcluded(v?.board) || v?.requiresOver18) continue;
      articles[k] = v;
    }
  }
  const pinnedCount = PINNED_SHOWCASE_ARTICLES.filter((p) =>
    Boolean(articles[`${p.board.toLowerCase()}:${p.articleId}`]),
  ).length;
  return {
    ...snapshot,
    hotBoards,
    hotArticles,
    boards,
    articles,
    stats: {
      boardCount: Object.keys(boards).length,
      hotArticleCount: hotArticlesList.length,
      articleDetailCount: Object.keys(articles).length,
      pinnedCount,
    },
  };
}

// Pinned showcase articles ALWAYS included in the demo snapshot
// (e.g. 80-col NBA Boxscore Board Mode showcase & Soft_Job showcase)
const PINNED_SHOWCASE_ARTICLES = [
  {
    board: 'NBA',
    articleId: 'M.1798265140.A.C62',
    fallbackTitle: '[BOX ] Nuggets 116:108 Warriors（80 欄原色 ANSI 看板模式示範）',
  },
  {
    board: 'NBA',
    articleId: 'M.1798338673.A.B35',
    fallbackTitle: '[BOX ] Raptors vs Magic（80 欄雙寬製表對齊示範）',
  },
  {
    board: 'Soft_Job',
    articleId: 'M.1797814677.A.688',
    fallbackTitle: '[心得] Soft_Job 精選文章',
  },
];

const MAX_BOARD_COUNT = 15;
const MAX_HOT_ARTICLES = 150;
const TOP_HOT_ARTICLE_DETAILS = 35;
const PER_BOARD_ARTICLE_DETAILS = 4;
const MAX_TOTAL_ARTICLE_DETAILS = 95;
const MAX_SNAPSHOT_BYTES = 1_450_000; // Keep strictly under 1.5 MB uncompressed (~250 KB gzipped)
const FETCH_CONCURRENCY = 5;

function parseArgs(argv) {
  let outPath = DEFAULT_OUT_PATH;
  let writeBaseline = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outPath = resolve(root, argv[++i]);
    } else if (argv[i] === '--write-baseline') {
      writeBaseline = true;
    }
  }
  return { outPath, writeBaseline };
}

export function isValidSnapshotData(parsed) {
  return Boolean(
    parsed &&
      typeof parsed === 'object' &&
      Array.isArray(parsed.hotBoards) &&
      parsed.hotBoards.length > 0 &&
      Array.isArray(parsed.hotArticles?.articles) &&
      parsed.hotArticles.articles.length > 0 &&
      parsed.boards &&
      typeof parsed.boards === 'object' &&
      Object.keys(parsed.boards).length > 0 &&
      parsed.articles &&
      typeof parsed.articles === 'object' &&
      Object.keys(parsed.articles).length > 0,
  );
}

function readValidSnapshotFile(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const text = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (!isValidSnapshotData(parsed)) return null;
    return { parsed, text, timestamp: Date.parse(parsed.generatedAt || '') || 0 };
  } catch {
    return null;
  }
}

async function fetchValidLiveSnapshot() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(LIVE_SNAPSHOT_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const text = await res.text();
    const parsed = JSON.parse(text);
    if (!isValidSnapshotData(parsed)) return null;
    return { parsed, text, timestamp: Date.parse(parsed.generatedAt || '') || 0 };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function ensureServerDistBuilt() {
  const clientJs = join(root, 'dist-server/server/pttClient.js');
  const sourceFiles = [
    join(root, 'server/pttParser.ts'),
    join(root, 'server/pttClient.ts'),
    join(root, 'shared/hotRank.ts'),
    join(root, 'shared/pttHtmlParser.ts'),
    join(root, 'shared/pttParserCore.ts'),
    join(root, 'shared/pttPollingClient.ts'),
    join(root, 'shared/polling.ts'),
    join(root, 'shared/httpRetry.ts'),
    join(root, 'shared/abort.ts'),
    join(root, 'shared/aid.ts'),
    join(root, 'shared/nestComments.ts'),
    join(root, 'shared/bbsTailPushes.ts'),
    join(root, 'shared/ttlCache.ts'),
    join(root, 'shared/types.ts'),
  ];

  let needsBuild = !existsSync(clientJs);
  if (!needsBuild) {
    const builtMtime = statSync(clientJs).mtimeMs;
    for (const src of sourceFiles) {
      if (existsSync(src) && statSync(src).mtimeMs > builtMtime) {
        needsBuild = true;
        break;
      }
    }
  }

  if (needsBuild) {
    console.log('Compiling server PTT parser bundle (`npm run build:server`)...');
    execFileSync('npm', ['run', 'build:server'], {
      cwd: root,
      stdio: 'inherit',
    });
  }
  return clientJs;
}

function capArticlePushes(detail, maxPushes) {
  if (!Array.isArray(detail.pushes) || detail.pushes.length <= maxPushes) {
    return detail;
  }
  const headCount = Math.max(10, Math.floor(maxPushes * 0.7));
  const tailCount = Math.max(0, maxPushes - headCount);
  const keptPushes =
    tailCount > 0
      ? [...detail.pushes.slice(0, headCount), ...detail.pushes.slice(-tailCount)]
      : detail.pushes.slice(0, headCount);

  const keptFloors = new Set(keptPushes.map((p) => p.floor));
  const keptMedia = Array.isArray(detail.media)
    ? detail.media.filter((m) => m.source === 'body' || (m.floor !== undefined && keptFloors.has(m.floor)))
    : [];

  return {
    ...detail,
    pushes: keptPushes,
    media: keptMedia,
  };
}

function makeSummaryFromDetail(detail, fallbackTitle) {
  const title = detail.title?.trim() || fallbackTitle || '(無標題)';
  const cleanTitle = detail.cleanTitle?.trim() || title;
  const score = detail.stats?.score ?? 0;
  let pushRaw = '';
  if (score >= 100) pushRaw = '爆';
  else if (score > 0) pushRaw = String(score);
  else if (score <= -100) pushRaw = 'XX';
  else if (score <= -10) pushRaw = `X${Math.min(9, Math.floor(Math.abs(score) / 10))}`;

  // Convert full PTT date or article timestamp into MM/DD board format
  let date = '';
  const m = /^[MG]\.(\d+)\.A/.exec(detail.id);
  if (m) {
    const ts = Number.parseInt(m[1], 10);
    if (Number.isFinite(ts)) {
      const d = new Date((ts + 8 * 3600) * 1000);
      date = `${d.getUTCMonth() + 1}/${String(d.getUTCDate()).padStart(2, '0')}`;
    }
  }

  return {
    id: detail.id,
    board: detail.board,
    title,
    category: detail.category ?? null,
    cleanTitle,
    isReply: /^Re:/i.test(title),
    author: detail.authorId || detail.author || '-',
    date: date || '12/27',
    pushRaw,
    pushScore: score,
    url: detail.url,
    aid: detail.aid,
    isPinned: false,
    isDeleted: false,
  };
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
  return results;
}

function fitSnapshotBudget(snapshot) {
  let json = JSON.stringify(snapshot);
  if (Buffer.byteLength(json, 'utf8') <= MAX_SNAPSHOT_BYTES) {
    return { snapshot, json };
  }

  // Pass 1: progressively trim pushes on non-pinned articles (preserving full stats!)
  const pinnedKeys = new Set(
    PINNED_SHOWCASE_ARTICLES.map((p) => `${p.board.toLowerCase()}:${p.articleId}`),
  );
  for (const pushCap of [45, 28, 16]) {
    for (const [key, detail] of Object.entries(snapshot.articles)) {
      const cap = pinnedKeys.has(key) ? Math.max(pushCap, 40) : pushCap;
      snapshot.articles[key] = capArticlePushes(detail, cap);
    }
    json = JSON.stringify(snapshot);
    if (Buffer.byteLength(json, 'utf8') <= MAX_SNAPSHOT_BYTES) {
      return { snapshot, json };
    }
  }

  // Pass 2: trim lower-ranked non-pinned article details if still over budget
  const keysToTrim = Object.keys(snapshot.articles).filter((k) => !pinnedKeys.has(k));
  while (Buffer.byteLength(json, 'utf8') > MAX_SNAPSHOT_BYTES && keysToTrim.length > 25) {
    const dropKey = keysToTrim.pop();
    if (dropKey) delete snapshot.articles[dropKey];
    snapshot.stats.articleDetailCount = Object.keys(snapshot.articles).length;
    json = JSON.stringify(snapshot);
  }

  return { snapshot, json };
}

async function main() {
  const { outPath, writeBaseline } = parseArgs(process.argv.slice(2));
  const clientJsPath = ensureServerDistBuilt();
  const pttClient = await import(pathToFileURL(clientJsPath).href);
  const { getHotBoards, getBoardArticles, getArticleDetail, getHotArticles } = pttClient;

  const startedAt = Date.now();
  const generatedAt = new Date().toISOString();
  console.log(`Generating MinPtt Demo static PTT snapshot (${generatedAt})...`);

  // 1. Fetch live Hot Boards
  let hotBoards = [];
  try {
    hotBoards = await getHotBoards(true);
    console.log(`  ✓ hotBoards: ${hotBoards.length} boards`);
  } catch (err) {
    console.warn(`  ! hotBoards fetch failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Fetch unified Hot Articles (global + default favorites)
  let hotArticles = {
    mode: 'all',
    articles: [],
    scannedBoards: [],
    skippedOver18Boards: [],
    failedBoards: [],
    updatedAt: Date.now(),
  };
  try {
    const fetchedHot = await getHotArticles({
      mode: 'unified',
      favorites: DEMO_DEFAULT_FAVORITES,
      over18: false,
      refresh: true,
    });
    hotArticles = {
      ...fetchedHot,
      articles: fetchedHot.articles.slice(0, MAX_HOT_ARTICLES),
    };
    console.log(
      `  ✓ hotArticles: ${hotArticles.articles.length} articles across ${hotArticles.scannedBoards.length} boards`,
    );
  } catch (err) {
    console.warn(`  ! hotArticles fetch failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 3. Select target boards (featured + top live hot boards, deduplicated up to MAX_BOARD_COUNT)
  const targetBoards = [];
  const seenBoardLower = new Set();
  for (const name of [...FEATURED_BOARDS, ...hotBoards.map((b) => b.name)]) {
    const clean = String(name || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seenBoardLower.has(key)) continue;
    seenBoardLower.add(key);
    targetBoards.push(clean);
    if (targetBoards.length >= MAX_BOARD_COUNT) break;
  }

  // Fetch page 1 of each featured board in parallel
  const boards = {};
  await runPool(targetBoards, FETCH_CONCURRENCY, async (board) => {
    try {
      const page = await getBoardArticles({ board, over18: false, refresh: true });
      if (!page.requiresOver18) {
        boards[board.toLowerCase()] = {
          ...page,
          // Disable pagination links in static snapshot so "Load More" never fails
          prevPage: null,
          nextPage: null,
        };
      }
    } catch (err) {
      console.warn(
        `  ! board ${board} fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });
  console.log(`  ✓ boards: ${Object.keys(boards).length}/${targetBoards.length} boards loaded`);

  // 4. Collect article detail candidates:
  //    Priority 1: Pinned showcase articles (NBA 80-col Boxscore, Soft_Job)
  //    Priority 2: Top Hot Articles (both favorites & global)
  //    Priority 3: Top 4 non-deleted articles from each featured board
  const detailQueue = [];
  const queuedKeys = new Set();

  const enqueueArticle = (board, articleId, meta = {}) => {
    if (!board || !articleId || articleId.startsWith('deleted-')) return;
    const key = `${board.toLowerCase()}:${articleId}`;
    if (queuedKeys.has(key)) return;
    queuedKeys.add(key);
    detailQueue.push({ board, articleId, ...meta });
  };

  for (const pin of PINNED_SHOWCASE_ARTICLES) {
    enqueueArticle(pin.board, pin.articleId, {
      isPinnedShowcase: true,
      fallbackTitle: pin.fallbackTitle,
    });
  }

  for (const art of hotArticles.articles.slice(0, TOP_HOT_ARTICLE_DETAILS)) {
    if (!art.isDeleted) {
      enqueueArticle(art.board, art.id, { summary: art });
    }
  }

  for (const boardPage of Object.values(boards)) {
    const readable = boardPage.articles.filter((a) => !a.isDeleted).slice(0, PER_BOARD_ARTICLE_DETAILS);
    for (const art of readable) {
      if (detailQueue.length >= MAX_TOTAL_ARTICLE_DETAILS) break;
      enqueueArticle(art.board, art.id, { summary: art });
    }
  }

  const articles = {};
  let pinnedLoaded = 0;

  await runPool(detailQueue, FETCH_CONCURRENCY, async (item) => {
    try {
      let detail = await getArticleDetail({
        board: item.board,
        articleId: item.articleId,
        over18: false,
        refresh: false,
      });
      if (detail.requiresOver18) return;

      // Recover title for metaline-stripped articles (e.g. NBA Boxscores) from summary or author search
      if (!detail.title?.trim()) {
        let recoveredTitle = item.summary?.title?.trim() || '';
        if (!recoveredTitle && detail.authorId) {
          try {
            const authorPage = await getBoardArticles({
              board: item.board,
              query: `author:${detail.authorId}`,
              over18: false,
            });
            const match =
              authorPage.articles.find((a) => a.id === detail.id) ??
              authorPage.pinnedArticles.find((a) => a.id === detail.id);
            if (match?.title?.trim()) {
              recoveredTitle = match.title.trim();
            }
          } catch {
            // non-fatal
          }
        }
        if (!recoveredTitle && item.fallbackTitle) {
          recoveredTitle = item.fallbackTitle;
        }
        if (recoveredTitle) {
          detail = {
            ...detail,
            title: recoveredTitle,
            cleanTitle: detail.cleanTitle?.trim() || recoveredTitle,
          };
        }
      }

      const capped = capArticlePushes(detail, 70);
      const key = `${item.board.toLowerCase()}:${capped.id}`;
      articles[key] = capped;

      if (item.isPinnedShowcase) {
        pinnedLoaded++;
        const boardKey = item.board.toLowerCase();
        const existingBoard = boards[boardKey];
        if (existingBoard) {
          const alreadyListed =
            existingBoard.articles.some((a) => a.id === capped.id) ||
            existingBoard.pinnedArticles.some((a) => a.id === capped.id);
          if (!alreadyListed) {
            const summary = makeSummaryFromDetail(capped, item.fallbackTitle);
            existingBoard.articles = [summary, ...existingBoard.articles];
          }
        }
      }
    } catch (err) {
      console.warn(
        `  ! article ${item.board}/${item.articleId} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  });

  console.log(
    `  ✓ articles: ${Object.keys(articles).length}/${detailQueue.length} parsed (${pinnedLoaded}/${PINNED_SHOWCASE_ARTICLES.length} showcase articles)`,
  );

  // Bail gracefully if PTT was unreachable or only partially fetched (e.g. HTTP 403 on CI datacenter IPs):
  // fall back to newest valid snapshot among existing output, live published demo, or checked-in baseline.
  if (!isValidSnapshotData({ hotBoards, hotArticles, boards, articles })) {
    const candidates = [];
    const existingOut = readValidSnapshotFile(outPath);
    if (existingOut) candidates.push({ label: outPath, ...existingOut });
    const baseline = readValidSnapshotFile(BASELINE_SNAPSHOT_PATH);
    if (baseline) candidates.push({ label: 'site/demo-snapshot.json', ...baseline });
    const live = await fetchValidLiveSnapshot();
    if (live) candidates.push({ label: LIVE_SNAPSHOT_URL, ...live });

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.timestamp - a.timestamp);
      const chosen = candidates[0];
      const sanitized = stripOver18FromSnapshot(chosen.parsed);
      const { json: sanitizedJson } = fitSnapshotBudget(sanitized);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, sanitizedJson, 'utf8');
      const sizeKb = (Buffer.byteLength(sanitizedJson, 'utf8') / 1024).toFixed(1);
      console.warn(
        `Warning: PTT unreachable or incomplete from this runner (e.g. HTTP 403 on datacenter IP); using fallback snapshot from ${chosen.label} (${sizeKb} KB, generatedAt=${chosen.parsed.generatedAt || 'unknown'}).`,
      );
      return;
    }
    throw new Error(
      'Failed to fetch complete PTT data for demo-snapshot.json and no fallback snapshot available',
    );
  }

  const rawSnapshot = {
    version: 1,
    generatedAt,
    hotBoards,
    hotArticles,
    boards,
    articles,
    stats: {
      boardCount: Object.keys(boards).length,
      hotArticleCount: hotArticles.articles.length,
      articleDetailCount: Object.keys(articles).length,
      pinnedCount: pinnedLoaded,
    },
  };

  const { snapshot, json } = fitSnapshotBudget(stripOver18FromSnapshot(rawSnapshot));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, json, 'utf8');
  if (writeBaseline && resolve(outPath) !== resolve(BASELINE_SNAPSHOT_PATH)) {
    mkdirSync(dirname(BASELINE_SNAPSHOT_PATH), { recursive: true });
    writeFileSync(BASELINE_SNAPSHOT_PATH, json, 'utf8');
    console.log(`Updated checked-in baseline snapshot at ${BASELINE_SNAPSHOT_PATH}.`);
  }

  const sizeKb = (Buffer.byteLength(json, 'utf8') / 1024).toFixed(1);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `Wrote ${outPath} (${sizeKb} KB, ${snapshot.stats.boardCount} boards, ${snapshot.stats.hotArticleCount} hot articles, ${snapshot.stats.articleDetailCount} full articles, ${snapshot.stats.pinnedCount} pinned showcase) in ${elapsedSec}s.`,
  );
}

const isCliEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}

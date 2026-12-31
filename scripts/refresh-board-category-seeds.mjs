#!/usr/bin/env node
// Rebuilds `src/data/pttBoardCategorySeeds.ts` from live public www.ptt.cc HTTPS board index
// pages (0 BBS logins, 0 WebSockets, 0 credentials, 0 writes to PTT).
//
// Intended as a pre-release freshness gate (`.agents/skills/release-minptt/SKILL.md`).
//
// Usage:
//   npm run categories:sync
//   node scripts/refresh-board-category-seeds.mjs --dry-run
//   node scripts/refresh-board-category-seeds.mjs --top 64 --pages 3 --max-boards 80
//   node scripts/refresh-board-category-seeds.mjs --check-age 7

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
export const SEEDS_FILE_PATH = join(REPO_ROOT, 'src/data/pttBoardCategorySeeds.ts');

export const DEFAULT_TOP_BOARDS = 64;
export const DEFAULT_PAGES_PER_BOARD = 3;
export const DEFAULT_MAX_BOARDS = 80;
export const DEFAULT_CONCURRENCY = 3;
export const DEFAULT_DELAY_MS = 160;
export const MAX_CATEGORIES_PER_BOARD = 6;
export const MIN_CATEGORIES_PER_BOARD = 2;
const MAX_CATEGORY_LENGTH = 8;
const MAX_FAILURE_RATIO = 0.25;

// Boards intentionally omitted from automatic seeding (dynamic trade-tag formats, sandbox, meta).
export const EXCLUDED_SEED_BOARDS = new Set([
  'test',
  'sysop',
  'pttnewhand',
  'hardwaresale',
  'macshop',
  'gamesale',
  'mobilesales',
  'dc_sale',
  'drama-ticket',
  'forsale',
  'buytogether',
  'helpsell',
  'give',
  'barter',
  'carshop',
  'bikershop',
  'watchforsale',
]);

// Moderator/system categories omitted from everyday quick-filter seeds.
export const EXCLUDED_SEED_CATEGORIES = new Set(['公告', '置底', '水桶']);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function parseArgs(argv) {
  const opts = {
    top: DEFAULT_TOP_BOARDS,
    pages: DEFAULT_PAGES_PER_BOARD,
    maxBoards: DEFAULT_MAX_BOARDS,
    concurrency: DEFAULT_CONCURRENCY,
    delayMs: DEFAULT_DELAY_MS,
    dryRun: false,
    checkAgeDays: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--top' && i + 1 < argv.length) opts.top = Math.max(1, Math.min(128, Number(argv[++i]) || opts.top));
    else if (a === '--pages' && i + 1 < argv.length) opts.pages = Math.max(1, Math.min(5, Number(argv[++i]) || opts.pages));
    else if (a === '--max-boards' && i + 1 < argv.length) opts.maxBoards = Math.max(1, Math.min(128, Number(argv[++i]) || opts.maxBoards));
    else if (a === '--concurrency' && i + 1 < argv.length) opts.concurrency = Math.max(1, Math.min(5, Number(argv[++i]) || opts.concurrency));
    else if (a === '--delay-ms' && i + 1 < argv.length) opts.delayMs = Math.max(0, Math.min(5000, Number(argv[++i]) || 0));
    else if (a === '--check-age' && i + 1 < argv.length) {
      const days = Number(argv[++i]);
      opts.checkAgeDays = Number.isFinite(days) && days >= 0 ? days : 7;
    }
  }
  return opts;
}

export function shouldSkipDynamicCategoryBoard(articles) {
  let total = 0;
  let slashCount = 0;
  for (const a of articles) {
    if (a?.isDeleted || typeof a?.category !== 'string') continue;
    const trimmed = a.category.trim();
    if (!trimmed) continue;
    total += 1;
    if (trimmed.includes('/')) slashCount += 1;
  }
  return total >= 4 && slashCount / total > 0.4;
}

export function extractBoardCategorySeeds(articles, limit = MAX_CATEGORIES_PER_BOARD) {
  if (shouldSkipDynamicCategoryBoard(articles)) return [];
  const countsByLower = new Map();
  for (const a of articles) {
    if (a?.isDeleted || typeof a?.category !== 'string') continue;
    const cat = a.category.trim();
    if (
      !cat ||
      cat.length > MAX_CATEGORY_LENGTH ||
      cat.includes('/') ||
      cat.includes('[') ||
      cat.includes(']') ||
      EXCLUDED_SEED_CATEGORIES.has(cat) ||
      FORBIDDEN_KEYS.has(cat)
    ) {
      continue;
    }
    const lower = cat.toLowerCase();
    let bucket = countsByLower.get(lower);
    if (!bucket) {
      bucket = { total: 0, forms: new Map() };
      countsByLower.set(lower, bucket);
    }
    bucket.total += 1;
    bucket.forms.set(cat, (bucket.forms.get(cat) ?? 0) + 1);
  }
  const counts = [];
  for (const bucket of countsByLower.values()) {
    let bestLabel = '';
    let bestCount = -1;
    for (const [label, c] of bucket.forms.entries()) {
      if (c > bestCount || (c === bestCount && label.localeCompare(bestLabel, 'zh-Hant') < 0)) {
        bestLabel = label;
        bestCount = c;
      }
    }
    counts.push([bestLabel, bucket.total]);
  }
  const sorted = counts.sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0], 'zh-Hant');
  });
  const recurring = sorted.filter(([, count]) => count >= 2);
  const chosen = recurring.length >= 3 ? recurring : sorted;
  const labels = chosen.slice(0, limit).map(([cat]) => cat);
  return labels.length >= MIN_CATEGORIES_PER_BOARD ? labels : [];
}

export function parseExistingSeeds(source) {
  const updatedMatch = /export const BOARD_CATEGORY_SEEDS_UPDATED_AT\s*=\s*'([^']+)'/.exec(source);
  const updatedAt = updatedMatch ? updatedMatch[1] : null;
  const entries = new Map();
  const rowRe = /\['([A-Za-z0-9_.-]+)',\s*\[([^\]]*)\]\]/g;
  let match;
  while ((match = rowRe.exec(source)) !== null) {
    const board = match[1];
    const cats = [];
    const catRe = /'((?:\\'|[^'])+)'/g;
    let cm;
    while ((cm = catRe.exec(match[2])) !== null) {
      cats.push(cm[1].replace(/\\'/g, "'"));
    }
    if (cats.length > 0) {
      entries.set(board.toLowerCase(), { board, categories: cats });
    }
  }
  return { updatedAt, entries };
}

export function checkSeedAge(updatedAt, maxAgeDays, nowMs = Date.now()) {
  if (!updatedAt || !/^\d{4}-\d{2}-\d{2}$/.test(updatedAt)) {
    return { fresh: false, ageDays: Infinity };
  }
  const parsed = Date.parse(`${updatedAt}T00:00:00Z`);
  if (!Number.isFinite(parsed)) {
    return { fresh: false, ageDays: Infinity };
  }
  const ageDays = Math.max(0, (nowMs - parsed) / (24 * 60 * 60 * 1000));
  return { fresh: ageDays <= maxAgeDays, ageDays };
}

function escapeSingleQuoted(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function formatSeedsFile(rows, updatedAt) {
  const lines = rows.map(
    ([board, cats]) =>
      `  ['${escapeSingleQuoted(board)}', [${cats.map((c) => `'${escapeSingleQuoted(c)}'`).join(', ')}]],`,
  );
  return `/**
 * Initial curated category seeds for major high-traffic PTT boards (Option 3).
 *
 * IMPORTANT: These entries are used strictly as initial low-weight seeds when a board has no
 * persisted entry in \`boardCategoryMemory.ts\` yet (or when an infrequent visitor returns after
 * long inactivity / a newer release). They are NOT hardcoded permanently — once a user visits a
 * board, real observed articles plus visit/time decay and stale-search eviction take over so
 * renamed or retired board categories fade out automatically without an app update.
 *
 * Boards whose \`[category]\` token encodes dynamic metadata (e.g. \`HardwareSale\`'s \`[賣/台北/皆可]\`)
 * are intentionally omitted so they rely on observed categories.
 *
 * Refreshed before releases via \`npm run categories:sync\` (stateless www.ptt.cc HTTPS, 0 BBS logins).
 */
export const BOARD_CATEGORY_SEEDS_UPDATED_AT = '${escapeSingleQuoted(updatedAt)}';

const RAW_BOARD_CATEGORY_SEEDS: ReadonlyArray<readonly [string, readonly string[]]> = [
${lines.join('\n')}
];

const SEED_MAP = new Map<string, readonly string[]>(
  RAW_BOARD_CATEGORY_SEEDS.map(([board, cats]) => [board.toLowerCase(), cats]),
);

export function getBoardCategorySeed(board: string): readonly string[] {
  const key = board.trim().toLowerCase();
  if (!key) return [];
  return SEED_MAP.get(key) ?? [];
}
`;
}

function ensureServerClient() {
  const clientJs = join(REPO_ROOT, 'dist-server/server/pttClient.js');
  const deps = [
    join(REPO_ROOT, 'server/pttClient.ts'),
    join(REPO_ROOT, 'server/pttParser.ts'),
    join(REPO_ROOT, 'shared/aid.ts'),
    join(REPO_ROOT, 'shared/pttParserCore.ts'),
  ];
  let needsBuild = !existsSync(clientJs);
  if (!needsBuild) {
    const builtMtime = statSync(clientJs).mtimeMs;
    needsBuild = deps.some((p) => existsSync(p) && statSync(p).mtimeMs > builtMtime);
  }
  if (needsBuild) {
    console.log('[categories:sync] Compiling dist-server (`npm run build:server`)...');
    execFileSync('npm', ['run', 'build:server'], { cwd: REPO_ROOT, stdio: 'inherit' });
  }
  return clientJs;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRecentBoardArticles(getBoardArticles, board, pages, delayMs) {
  const all = [];
  let page = null;
  for (let i = 0; i < pages; i += 1) {
    const res = await getBoardArticles({ board, page, over18: true, refresh: true });
    if (Array.isArray(res.articles)) all.push(...res.articles);
    if (!res.prevPage || res.prevPage <= 0) break;
    page = res.prevPage;
    if (i + 1 < pages && delayMs > 0) await sleep(delayMs);
  }
  return all;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const existingSource = existsSync(SEEDS_FILE_PATH) ? readFileSync(SEEDS_FILE_PATH, 'utf8') : '';
  const { updatedAt: existingUpdatedAt, entries: existingEntries } = parseExistingSeeds(existingSource);

  if (opts.checkAgeDays !== null) {
    const { fresh, ageDays } = checkSeedAge(existingUpdatedAt, opts.checkAgeDays);
    if (fresh) {
      console.log(
        `[categories:sync] Fresh: updated ${existingUpdatedAt} (${ageDays.toFixed(1)}d ago <= ${opts.checkAgeDays}d).`,
      );
      return;
    }
    console.error(
      `[categories:sync] Stale: updated ${existingUpdatedAt ?? 'unknown'} (${Number.isFinite(ageDays) ? `${ageDays.toFixed(1)}d` : 'unknown'} ago > ${opts.checkAgeDays}d). Run \`npm run categories:sync\`.`,
    );
    process.exitCode = 1;
    return;
  }

  const clientJs = ensureServerClient();
  const { getHotBoards, getBoardArticles } = await import(pathToFileURL(clientJs).href);

  console.log('[categories:sync] Fetching live hotboards from www.ptt.cc (HTTPS only)...');
  const hotBoards = await getHotBoards(true);
  if (!Array.isArray(hotBoards) || hotBoards.length === 0) {
    throw new Error('Failed to fetch hotboards from www.ptt.cc; keeping existing seeds untouched.');
  }

  const targetBoards = [];
  const seen = new Set();
  for (const b of hotBoards.slice(0, opts.top)) {
    const name = String(b?.name || '').trim();
    const key = name.toLowerCase();
    if (!key || seen.has(key) || EXCLUDED_SEED_BOARDS.has(key) || FORBIDDEN_KEYS.has(key)) continue;
    seen.add(key);
    targetBoards.push({ board: name, hotRank: targetBoards.length });
  }
  for (const [key, entry] of existingEntries.entries()) {
    if (targetBoards.length >= opts.maxBoards) break;
    if (seen.has(key) || EXCLUDED_SEED_BOARDS.has(key) || FORBIDDEN_KEYS.has(key)) continue;
    seen.add(key);
    targetBoards.push({ board: entry.board, hotRank: 10_000 });
  }

  console.log(
    `[categories:sync] Scanning ${targetBoards.length} boards (${opts.pages} pages/board, concurrency=${opts.concurrency})...`,
  );

  const results = new Map();
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < targetBoards.length) {
      const idx = cursor;
      cursor += 1;
      const item = targetBoards[idx];
      const key = item.board.toLowerCase();
      try {
        const articles = await fetchRecentBoardArticles(
          getBoardArticles,
          item.board,
          opts.pages,
          opts.delayMs,
        );
        const cats = extractBoardCategorySeeds(articles, MAX_CATEGORIES_PER_BOARD);
        if (cats.length > 0) {
          results.set(key, { board: item.board, categories: cats, hotRank: item.hotRank });
        }
      } catch (err) {
        failed += 1;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[categories:sync] Warn: ${item.board} failed (${msg}); keeping prior seed if any.`);
        const prev = existingEntries.get(key);
        if (prev) {
          results.set(key, { board: prev.board, categories: prev.categories, hotRank: item.hotRank });
        }
      }
      if (opts.delayMs > 0) await sleep(opts.delayMs);
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));

  if (targetBoards.length === 0 || failed / targetBoards.length > MAX_FAILURE_RATIO) {
    throw new Error(
      `Too many failures (${failed}/${targetBoards.length}); aborting without overwriting ${SEEDS_FILE_PATH}.`,
    );
  }

  const ordered = Array.from(results.values())
    .sort((a, b) => {
      if (a.hotRank !== b.hotRank) return a.hotRank - b.hotRank;
      return a.board.toLowerCase().localeCompare(b.board.toLowerCase(), 'en');
    })
    .slice(0, opts.maxBoards)
    .map((r) => [r.board, r.categories]);

  const today = new Date().toISOString().slice(0, 10);
  const nextSource = formatSeedsFile(ordered, today);

  if (opts.dryRun) {
    console.log(
      `[categories:sync] Dry run complete: ${ordered.length} boards ready (${failed} failed, date=${today}).`,
    );
    return;
  }

  writeFileSync(SEEDS_FILE_PATH, nextSource, 'utf8');
  console.log(
    `[categories:sync] Wrote ${ordered.length} boards to src/data/pttBoardCategorySeeds.ts (${failed} failed, date=${today}).`,
  );
}

const isDirectRun =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main().catch((err) => {
    console.error(`[categories:sync] Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

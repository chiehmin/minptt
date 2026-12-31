#!/usr/bin/env node
// Captures clean, Apple Guideline 2.3.8 / 2.3.9 compliant (4+ safe) App Store screenshots
// (iPhone 6.9" 1320x2868) directly from the compiled MinPtt iOS app running inside Xcode's iOS Simulator.
//
// Usage:
//   npm run screenshots:ios
//   node scripts/capture-appstore-screenshots.mjs --skip-build
//   node scripts/capture-appstore-screenshots.mjs --device "iPhone 17 Pro Max"

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'docs/screenshots/appstore/iphone-6.9');
const DERIVED_DATA = '/tmp/minptt-ios-sim-build';
const BUNDLE_ID = 'dev.cmwang.minptt';

// Curated 4+-safe non-18+ boards (deliberately excludes 18+ boards and Stock,
// which frequently surfaces geopolitical/military breaking news).
export const DEFAULT_CLEAN_FAVORITES = [
  'NBA',
  'Baseball',
  'iOS',
  'PC_Shopping',
  'Lifeismoney',
  'Tech_Job',
  'Soft_Job',
  'Coffee',
];

// Proven evergreen 4+-safe fallback articles matching site-screenshots
export const SAFE_SHOWCASE_FALLBACKS = {
  boxscore: {
    board: 'NBA',
    id: 'M.1798265140.A.C62',
    title: '[BOX ] Nuggets 116:108 Warriors',
  },
  darkReader: {
    board: 'Soft_Job',
    id: 'M.1797814677.A.688',
    title: '[請益] 如何讓AI撰寫的程式符合內部規範',
  },
  lightReader: {
    board: 'Soft_Job',
    id: 'M.1797814677.A.688',
    title: '[請益] 如何讓AI撰寫的程式符合內部規範',
  },
};

// Apple Guideline 2.3.8 / 2.3.9 — metadata & screenshots must be appropriate for a 4+ audience.
// Reject military/violence/crime/tragedy, adult/profanity/vulgarity, and removed/moderation noise.
const UNSAFE_MILITARY_VIOLENCE_RE =
  /美軍|解放軍|共軍|國軍|軍隊|軍事|開戰|戰爭|戰火|空襲|打擊|飛彈|導彈|轟炸|炸彈|氣爆|入侵|襲擊|攻擊|核武|戰機|軍演|砲擊|炮擊|槍擊|兇殺|殺人|命案|自殺|輕生|死亡|身亡|墜樓|血腥|恐怖|暴力|火警|傷亡|虐待|性侵|猥褻|霸凌|毒販|毒品|詐騙|綁架|搶劫|酒駕|撞死|中東衝突|以伊|俄烏|斬首/;

const UNSAFE_ADULT_PROFANITY_RE =
  /18\+|滿\s*18\s*歲|成人|色情|性愛|裸體|裸照|約砲|嫖|AV女優|中指|髒話|幹你|他媽|媽的|靠北|靠腰|三小|屁股|拉屎|屎尿|智障|白痴|廢物|垃圾人|去死|滾蛋|抽菸|吸菸|香菸|酗酒|賭博|\b(?:fuck|shit|bitch|porn|nsfw|nude)\b/i;

const UNSAFE_MODERATION_NOISE_RE =
  /本文已被移除|本文已被刪除|已被刪除|已被移除|水桶|退文|\[公告\]|Fw:\s*\[公告\]|\[版務\]|置底|OP幫刪|\[發錢\]|\[廣宣\]|\[販售\]|\[交易\]|\[徵求\]|\[買賣\]|\[轉讓\]|\[合購\]|賣貨便/i;

export function isScreenshotSafeTitle(title) {
  const clean = String(title ?? '').trim();
  if (!clean) return false;
  if (UNSAFE_MODERATION_NOISE_RE.test(clean)) return false;
  if (UNSAFE_MILITARY_VIOLENCE_RE.test(clean)) return false;
  if (UNSAFE_ADULT_PROFANITY_RE.test(clean)) return false;
  return true;
}

export function isScreenshotSafeContent(text) {
  const clean = String(text ?? '').trim();
  if (clean.length < 120) return false;
  if (UNSAFE_MILITARY_VIOLENCE_RE.test(clean)) return false;
  if (UNSAFE_ADULT_PROFANITY_RE.test(clean)) return false;
  return true;
}

function hasUnsafePolicyContent(title) {
  const clean = String(title ?? '').trim();
  if (!clean) return true;
  return UNSAFE_MILITARY_VIOLENCE_RE.test(clean) || UNSAFE_ADULT_PROFANITY_RE.test(clean);
}

/**
 * Audits candidate boards' live entries for 4+ screenshot compliance.
 * - For Hot Feed favorites: ignores removed/deleted placeholders & [公告] (Hot Feed filters those out),
 *   and excludes boards whose active recent/hot titles contain military/violent/18+/profane topics.
 * - For the Board List shot: inspects visible rows INCLUDING removed rows so 03-board-* stays spotless.
 */
export function selectSafeShowcaseBoards(boardEntriesMap, candidateBoards = DEFAULT_CLEAN_FAVORITES) {
  const safeBoards = [];
  const excluded = [];
  const boardCleanliness = [];

  for (const board of candidateBoards) {
    const entries = boardEntriesMap.get(board) || [];
    const activeEntries = entries.filter(
      (e) => !e.isRemoved && !/^\[公告\]|^Fw:\s*\[公告\]|OP幫刪/i.test(String(e.title ?? '').trim()),
    );
    // PTT lists newest entries at the end of index.html; MinPtt displays newest at top.
    const newestActive = activeEntries.slice(-14);
    const hotCandidates = activeEntries.filter((e) => e.score >= 10);
    const auditPool = Array.from(
      new Map([...newestActive, ...hotCandidates].map((e) => [e.id || e.title, e])).values(),
    );
    const flagged = auditPool.filter((e) => hasUnsafePolicyContent(e.title));

    boardCleanliness.push({ board, flagged, total: auditPool.length });
    if (flagged.length === 0 && auditPool.length > 0) {
      safeBoards.push(board);
    } else if (flagged.length > 0) {
      excluded.push({ board, reasons: flagged.map((f) => f.title) });
    }
  }

  // Ensure at least 4 boards stay in favorites even during noisy breaking-news windows
  let activeFavorites = safeBoards;
  if (activeFavorites.length < 4) {
    activeFavorites = boardCleanliness
      .filter((b) => b.total > 0)
      .sort((a, b) => a.flagged.length - b.flagged.length)
      .slice(0, 6)
      .map((b) => b.board);
  }
  if (activeFavorites.length === 0) {
    activeFavorites = [...DEFAULT_CLEAN_FAVORITES];
  }

  // Prefer high-signal non-commercial boards for the board-list shot when top 10 visible rows are 100% clean
  const boardPriority = ['NBA', 'Lifeismoney', 'iOS', 'Baseball', 'Tech_Job', 'Soft_Job', 'PC_Shopping', 'Coffee'];
  let showcaseBoard = null;
  for (const board of boardPriority) {
    const entries = boardEntriesMap.get(board) || [];
    const topVisible = entries.slice(-10);
    if (topVisible.length >= 6 && topVisible.every((e) => !e.isRemoved && isScreenshotSafeTitle(e.title))) {
      showcaseBoard = board;
      break;
    }
  }
  if (!showcaseBoard) {
    // Fallback: pick first board with zero policy-unsafe headlines in top 10 (even if 1 row is a benign [公告]/deleted placeholder)
    const fallbackRanked = boardPriority
      .map((board) => {
        const topVisible = (boardEntriesMap.get(board) || []).slice(-10);
        const policyUnsafe = topVisible.filter((e) => !e.isRemoved && hasUnsafePolicyContent(e.title)).length;
        const noiseCount = topVisible.filter((e) => e.isRemoved || !isScreenshotSafeTitle(e.title)).length;
        return { board, total: topVisible.length, policyUnsafe, noiseCount };
      })
      .filter((b) => b.total >= 6 && b.policyUnsafe === 0)
      .sort((a, b) => a.noiseCount - b.noiseCount);
    showcaseBoard = fallbackRanked[0]?.board || activeFavorites[0] || 'NBA';
  }

  return { activeFavorites, showcaseBoard, excluded };
}

const PREFERRED_DEVICES = [
  'iPhone 17 Pro Max',
  'iPhone 16 Pro Max',
  'iPhone 15 Pro Max',
];

function parseArgs(argv) {
  let skipBuild = false;
  let keepBooted = false;
  let deviceName = null;
  let only = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--keep-booted') keepBooted = true;
    else if (arg === '--device' && i + 1 < argv.length) deviceName = argv[++i];
    else if (arg === '--only' && i + 1 < argv.length) {
      only = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return { skipBuild, keepBooted, deviceName, only };
}

function resolveDeveloperDir() {
  if (process.env.DEVELOPER_DIR && existsSync(process.env.DEVELOPER_DIR)) {
    return process.env.DEVELOPER_DIR;
  }
  const xcodeDev = '/Applications/Xcode.app/Contents/Developer';
  if (existsSync(xcodeDev)) return xcodeDev;
  return undefined;
}

const DEVELOPER_DIR = resolveDeveloperDir();
const XCODE_ENV = {
  ...process.env,
  ...(DEVELOPER_DIR ? { DEVELOPER_DIR } : {}),
};

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    env: { ...XCODE_ENV, ...(opts.env ?? {}) },
    encoding: 'utf8',
    stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0 && !opts.allowFail) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`Command failed (${cmd} ${args.join(' ')}):\n${detail}`);
  }
  return res;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getLatestIosRuntime() {
  const out = execFileSync('xcrun', ['simctl', 'list', 'runtimes', '-j'], {
    env: XCODE_ENV,
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out);
  const runtimes = (parsed.runtimes || [])
    .filter((r) => r.isAvailable && /iOS/i.test(r.name || r.identifier))
    .sort((a, b) => String(b.version || '').localeCompare(String(a.version || ''), undefined, { numeric: true }));
  if (runtimes.length === 0) {
    throw new Error(
      'No available iOS Simulator runtime found. Run `xcodebuild -downloadPlatform iOS` first.',
    );
  }
  return runtimes[0];
}

export function formatManagedSimulatorName(deviceName) {
  return `MinPtt AppStore (${deviceName})`;
}

export function findReusableSimulatorDevice(
  runtimeDevices,
  preferredName,
  preferredDevices = PREFERRED_DEVICES,
) {
  const candidates = Array.from(
    new Set(preferredName ? [preferredName, ...preferredDevices] : preferredDevices),
  );
  const available = (runtimeDevices || []).filter((d) => d && d.isAvailable);
  const pickByName = (target) =>
    available.find((d) => d.name === target && d.state === 'Booted') ??
    available.find((d) => d.name === target);

  for (const name of candidates) {
    // Match both stock device names and the managed `MinPtt AppStore (<name>)`
    // simulator this script creates, so repeated runs reuse it instead of
    // accumulating duplicate ~1.5–1.8 GB simulator instances.
    const existing = pickByName(name) ?? pickByName(formatManagedSimulatorName(name));
    if (existing) {
      return existing;
    }
  }
  return null;
}

function ensureSimulatorDevice(preferredName) {
  const runtime = getLatestIosRuntime();
  const devicesJson = JSON.parse(
    execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], {
      env: XCODE_ENV,
      encoding: 'utf8',
    }),
  );
  const runtimeDevices = devicesJson.devices?.[runtime.identifier] || [];
  const existing = findReusableSimulatorDevice(runtimeDevices, preferredName);
  if (existing) {
    return { udid: existing.udid, name: existing.name, runtime: runtime.name };
  }

  const candidates = Array.from(
    new Set(preferredName ? [preferredName, ...PREFERRED_DEVICES] : PREFERRED_DEVICES),
  );

  // Create a fresh Simulator device on the installed iOS runtime
  const typesJson = JSON.parse(
    execFileSync('xcrun', ['simctl', 'list', 'devicetypes', '-j'], {
      env: XCODE_ENV,
      encoding: 'utf8',
    }),
  );
  const deviceTypes = typesJson.devicetypes || [];
  for (const name of candidates) {
    const dt = deviceTypes.find((t) => t.name === name);
    if (dt) {
      const createdName = formatManagedSimulatorName(name);
      const udid = execFileSync(
        'xcrun',
        ['simctl', 'create', createdName, dt.identifier, runtime.identifier],
        { env: XCODE_ENV, encoding: 'utf8' },
      ).trim();
      return { udid, name: createdName, runtime: runtime.name };
    }
  }

  throw new Error('Could not find a 6.9"/6.7" iPhone Simulator device type in Xcode.');
}

function parseBoardHtmlEntries(html, { includeRemoved = false } = {}) {
  // Ignore pinned rows below <div class="r-list-sep"></div> so audit checks real feed rows
  const mainHtml = html.split('<div class="r-list-sep"></div>')[0] ?? html;
  const entries = [];
  const entryRe = /<div class="r-ent">([\s\S]*?)<div class="mark">/g;
  let m;
  while ((m = entryRe.exec(mainHtml)) !== null) {
    const chunk = m[1];
    const linkMatch = /<a href="\/bbs\/([^/]+)\/(M\.\d+\.A\.[0-9A-F]+)\.html">([\s\S]*?)<\/a>/i.exec(chunk);
    if (!linkMatch) {
      if (includeRemoved) {
        const titleMatch = /<div class="title">([\s\S]*?)<\/div>/i.exec(chunk);
        const removedTitle = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '(本文已被刪除)';
        entries.push({ board: '', id: '', title: removedTitle, score: 0, isRemoved: true });
      }
      continue;
    }
    const nrecMatch = /<div class="nrec"><span[^>]*>([^<]+)<\/span><\/div>/i.exec(chunk);
    const rawScore = nrecMatch ? nrecMatch[1].trim() : '';
    const score = rawScore === '爆' ? 100 : /^\d+$/.test(rawScore) ? Number(rawScore) : 0;
    const title = linkMatch[3].replace(/<[^>]+>/g, '').trim();
    if (!title) continue;
    entries.push({
      board: linkMatch[1],
      id: linkMatch[2],
      title,
      score,
      isRemoved: false,
    });
  }
  return entries;
}

async function fetchPttBoardArticles(board, opts = {}) {
  try {
    const res = await fetch(`https://www.ptt.cc/bbs/${encodeURIComponent(board)}/index.html`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    let entries = parseBoardHtmlEntries(html, opts);
    // Match MinPtt's auto-backfill behavior when PTT's latest index page has only a few entries
    const minEntries = opts.minEntries ?? 0;
    if (minEntries > 0 && entries.length < minEntries) {
      const prevMatch = /href="(\/bbs\/[^"]+\/index\d+\.html)"[^>]*>&lsaquo;\s*上頁/i.exec(html);
      if (prevMatch) {
        const prevRes = await fetch(`https://www.ptt.cc${prevMatch[1]}`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
          signal: AbortSignal.timeout(10000),
        });
        if (prevRes.ok) {
          const prevEntries = parseBoardHtmlEntries(await prevRes.text(), opts);
          entries = [...prevEntries, ...entries];
        }
      }
    }
    return entries;
  } catch {
    return [];
  }
}

async function fetchPreviousBoardPageArticles(board) {
  try {
    const res = await fetch(`https://www.ptt.cc/bbs/${encodeURIComponent(board)}/index.html`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const prevMatch = /href="(\/bbs\/[^"]+\/index\d+\.html)"[^>]*>&lsaquo;\s*上頁/i.exec(html);
    if (!prevMatch) return [];
    const prevRes = await fetch(`https://www.ptt.cc${prevMatch[1]}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      signal: AbortSignal.timeout(10000),
    });
    if (!prevRes.ok) return [];
    const prevHtml = await prevRes.text();
    return parseBoardHtmlEntries(prevHtml);
  } catch {
    return [];
  }
}

async function fetchArticleTextSample(board, id) {
  try {
    const res = await fetch(`https://www.ptt.cc/bbs/${encodeURIComponent(board)}/${encodeURIComponent(id)}.html`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return '';
    const html = await res.text();
    const mainIdx = html.indexOf('id="main-content"');
    const slice = mainIdx >= 0 ? html.slice(mainIdx, mainIdx + 12000) : html.slice(0, 12000);
    return slice
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 4500);
  } catch {
    return '';
  }
}

async function pickVerifiedReaderArticle(candidates, usedIds) {
  for (const cand of candidates.slice(0, 10)) {
    if (!cand?.id || usedIds.has(cand.id)) continue;
    if (!isScreenshotSafeTitle(cand.title)) continue;
    const sample = await fetchArticleTextSample(cand.board, cand.id);
    if (isScreenshotSafeContent(sample)) {
      usedIds.add(cand.id);
      return cand;
    }
  }
  return null;
}

async function pickShowcaseContent() {
  const boardResults = await Promise.all(
    DEFAULT_CLEAN_FAVORITES.map(async (board) => [
      board,
      await fetchPttBoardArticles(board, { includeRemoved: true, minEntries: 14 }),
    ]),
  );
  const boardEntriesMap = new Map(boardResults);
  const nbaPrev = await fetchPreviousBoardPageArticles('NBA');

  const { activeFavorites, showcaseBoard, excluded } = selectSafeShowcaseBoards(
    boardEntriesMap,
    DEFAULT_CLEAN_FAVORITES,
  );

  const nbaLatestClean = (boardEntriesMap.get('NBA') || []).filter((e) => !e.isRemoved);
  const nbaAll = [...nbaLatestClean, ...nbaPrev].filter((e) => isScreenshotSafeTitle(e.title));
  const boxscore =
    nbaAll.find((a) => /\[BOX\s*\]/i.test(a.title) && a.score >= 10) ||
    nbaAll.find((a) => /\[BOX\s*\]/i.test(a.title)) ||
    SAFE_SHOWCASE_FALLBACKS.boxscore;

  const readerBoards = ['Soft_Job', 'iOS', 'Tech_Job', 'Coffee', 'NBA', 'PC_Shopping', 'Lifeismoney'];
  const readerCandidates = readerBoards
    .flatMap((b) => (boardEntriesMap.get(b) || []).filter((e) => !e.isRemoved))
    .filter((a) => a.id !== boxscore.id)
    .filter((a) => !/\[BOX\s*\]|\[Live\]|\[花邊\]/i.test(a.title))
    .filter((a) => isScreenshotSafeTitle(a.title))
    .sort((a, b) => b.score - a.score);

  const usedIds = new Set([boxscore.id]);
  const darkReader =
    (await pickVerifiedReaderArticle(readerCandidates, usedIds)) || SAFE_SHOWCASE_FALLBACKS.darkReader;
  // Pin evergreen structured Chinese discussion for Light Reader (matching site-screenshots)
  // so daytime reading avoids unpredictable external link-preview Cloudflare/login walls.
  const lightReader = SAFE_SHOWCASE_FALLBACKS.lightReader;

  return { activeFavorites, showcaseBoard, excluded, boxscore, darkReader, lightReader };
}

function getPngInfo(filePath) {
  const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', filePath], {
    encoding: 'utf8',
  });
  const width = Number(/pixelWidth:\s*(\d+)/.exec(out)?.[1] ?? 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(out)?.[1] ?? 0);
  const hasAlpha = /hasAlpha:\s*yes/i.test(out);
  return { width, height, hasAlpha };
}

function ensureOpaquePng(filePath) {
  const info = getPngInfo(filePath);
  if (info.hasAlpha) {
    // App Store Connect rejects screenshots with alpha channels; flatten cleanly using macOS sips
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '100', filePath, '--out', `${filePath}.tmp.jpg`]);
    execFileSync('sips', ['-s', 'format', 'png', `${filePath}.tmp.jpg`, '--out', filePath]);
    rmSync(`${filePath}.tmp.jpg`, { force: true });
    return getPngInfo(filePath);
  }
  return info;
}

const MIN_RENDERED_PNG_BYTES = 180_000;

async function captureScenario(udid, scenario, favoritesCsv) {
  const { filename, appearance, hash, theme, action, waitMs } = scenario;
  runCmd('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], { allowFail: true });
  runCmd('xcrun', ['simctl', 'ui', udid, 'appearance', appearance]);
  await sleep(400);

  const launchEnv = {
    SIMCTL_CHILD_MINPTT_SIM_THEME: theme,
    SIMCTL_CHILD_MINPTT_SIM_FAVORITES: favoritesCsv,
    ...(hash ? { SIMCTL_CHILD_MINPTT_SIM_HASH: hash } : {}),
    ...(action ? { SIMCTL_CHILD_MINPTT_SIM_ACTION: action } : {}),
  };

  runCmd('xcrun', ['simctl', 'launch', udid, BUNDLE_ID], { env: launchEnv });
  await sleep(waitMs);

  const outPath = join(OUT_DIR, filename);
  let info = null;
  let bytes = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    runCmd('xcrun', ['simctl', 'io', udid, 'screenshot', '--type=png', outPath]);
    info = ensureOpaquePng(outPath);
    bytes = statSync(outPath).size;
    if (bytes >= MIN_RENDERED_PNG_BYTES) break;
    if (attempt < 2) {
      console.log(`  … ${filename} looks blank (${Math.round(bytes / 1024)}KB), waiting 4s and retrying...`);
      await sleep(4000);
    }
  }
  if (bytes < MIN_RENDERED_PNG_BYTES) {
    throw new Error(
      `Captured ${filename} appears blank (${bytes} bytes < ${MIN_RENDERED_PNG_BYTES}); aborting to avoid blank store screenshot.`,
    );
  }
  console.log(
    `  ✓ ${filename} (${info.width}×${info.height}, alpha=${info.hasAlpha ? 'yes' : 'no'}, ${Math.round(bytes / 1024)}KB)`,
  );
  return { filename, outPath, ...info, bytes };
}

async function main() {
  const { skipBuild, keepBooted, deviceName, only } = parseArgs(process.argv.slice(2));
  const sim = ensureSimulatorDevice(deviceName);
  console.log(`Using Simulator: ${sim.name} (${sim.runtime}, UDID=${sim.udid})`);

  if (!skipBuild) {
    console.log('1. Building App Store web bundle (self-update disabled) & syncing iOS...');
    runCmd('npm', ['run', 'build:mobile:appstore'], { inherit: true });
    runCmd('npm', ['run', 'cap:sync:ios'], { inherit: true });

    console.log('2. Compiling MinPtt for iOS Simulator...');
    runCmd(
      'xcodebuild',
      [
        '-project',
        'ios/App/App.xcodeproj',
        '-scheme',
        'App',
        '-configuration',
        'Debug',
        '-sdk',
        'iphonesimulator',
        '-destination',
        `id=${sim.udid}`,
        '-derivedDataPath',
        DERIVED_DATA,
        'CODE_SIGNING_ALLOWED=NO',
        'build',
      ],
      { inherit: true },
    );
  }

  const appPath = join(DERIVED_DATA, 'Build/Products/Debug-iphonesimulator/App.app');
  if (!existsSync(appPath)) {
    throw new Error(`Compiled simulator App.app not found at ${appPath}`);
  }

  console.log('3. Auditing live PTT boards & selecting 4+-safe showcase articles (Guideline 2.3.8 / 2.3.9)...');
  const { activeFavorites, showcaseBoard, excluded, boxscore, darkReader, lightReader } =
    await pickShowcaseContent();
  const favoritesCsv = activeFavorites.join(',');
  console.log(`   - Active Favorites (4+ safe): ${favoritesCsv}`);
  if (excluded.length > 0) {
    for (const item of excluded) {
      console.log(`   - Excluded board ${item.board}: ${item.reasons.slice(0, 2).join(' | ')}`);
    }
  }
  console.log(`   - Board List shot:   ${showcaseBoard}`);
  console.log(`   - Boxscore (80-col): ${boxscore.board}/${boxscore.id} ${boxscore.title}`);
  console.log(`   - Reader (Dark):     ${darkReader.board}/${darkReader.id} ${darkReader.title}`);
  console.log(`   - Reader (Light):    ${lightReader.board}/${lightReader.id} ${lightReader.title}`);

  console.log('4. Booting Simulator & configuring 9:41 clean status bar...');
  runCmd('xcrun', ['simctl', 'boot', sim.udid], { allowFail: true });
  runCmd('xcrun', ['simctl', 'bootstatus', sim.udid, '-b']);
  runCmd('xcrun', [
    'simctl',
    'status_bar',
    sim.udid,
    'override',
    '--time',
    '9:41',
    '--dataNetwork',
    'wifi',
    '--wifiMode',
    'active',
    '--wifiBars',
    '3',
    '--cellularMode',
    'active',
    '--cellularBars',
    '4',
    '--batteryState',
    'charged',
    '--batteryLevel',
    '100',
  ]);

  runCmd('xcrun', ['simctl', 'uninstall', sim.udid, BUNDLE_ID], { allowFail: true });
  runCmd('xcrun', ['simctl', 'install', sim.udid, appPath]);

  // Warm up the freshly installed app once so WKWebView/Capacitor cold-start doesn't catch the splash screen
  runCmd('xcrun', ['simctl', 'ui', sim.udid, 'appearance', 'dark']);
  runCmd('xcrun', ['simctl', 'launch', sim.udid, BUNDLE_ID], {
    env: {
      SIMCTL_CHILD_MINPTT_SIM_THEME: 'dark',
      SIMCTL_CHILD_MINPTT_SIM_FAVORITES: favoritesCsv,
      SIMCTL_CHILD_MINPTT_SIM_HASH: '#/_hot',
    },
  });
  await sleep(7500);

  mkdirSync(OUT_DIR, { recursive: true });

  const scenarios = [
    {
      filename: '01-hot-feed-dark.png',
      appearance: 'dark',
      theme: 'dark',
      hash: '#/_hot',
      waitMs: 9000,
    },
    {
      filename: '02-boards-favorites-dark.png',
      appearance: 'dark',
      theme: 'dark',
      hash: '#/_hot',
      action: 'tab:boards',
      waitMs: 7000,
    },
    {
      filename: '03-board-nba-dark.png',
      appearance: 'dark',
      theme: 'dark',
      hash: `#/${showcaseBoard}`,
      waitMs: 7000,
    },
    {
      filename: '04-reader-dark.png',
      appearance: 'dark',
      theme: 'dark',
      hash: `#/${darkReader.board}/${darkReader.id}`,
      action: 'scrollPushes',
      waitMs: 5500,
    },
    {
      filename: '05-board-mode-80col.png',
      appearance: 'dark',
      theme: 'dark',
      hash: `#/${boxscore.board}/${boxscore.id}`,
      action: 'boardMode:on',
      waitMs: 5500,
    },
    {
      filename: '06-reader-light.png',
      appearance: 'light',
      theme: 'light',
      hash: `#/${lightReader.board}/${lightReader.id}`,
      waitMs: 5000,
    },
    {
      filename: '07-settings-dark.png',
      appearance: 'dark',
      theme: 'dark',
      hash: '#/_hot',
      action: 'tab:settings',
      waitMs: 4500,
    },
  ];

  const activeScenarios = only?.length
    ? scenarios.filter((sc) => only.some((token) => sc.filename.includes(token)))
    : scenarios;

  console.log(`5. Capturing ${activeScenarios.length} App Store screenshots into ${OUT_DIR}...`);
  const results = [];
  for (const sc of activeScenarios) {
    results.push(await captureScenario(sim.udid, sc, favoritesCsv));
  }

  runCmd('xcrun', ['simctl', 'terminate', sim.udid, BUNDLE_ID], { allowFail: true });
  if (!keepBooted) {
    runCmd('xcrun', ['simctl', 'shutdown', sim.udid], { allowFail: true });
  }

  console.log(`\nDone! Captured ${results.length} opaque App Store PNG screenshots in ${OUT_DIR}`);
  console.log('Visual review required (Apple Guideline 2.3.8 / 2.3.9): inspect every PNG to confirm zero 18+ banners, zero military/violent/profane headlines, and crisp 4+-safe copy before uploading.');
}

const isDirectExecution =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

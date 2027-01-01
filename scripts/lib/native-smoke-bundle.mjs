// Shared offline bundle builder for native Simulator/Emulator verification
// (`scripts/verify-ios-sim.mjs` and `scripts/verify-android-emu.mjs`).
//
// Builds `dist/` with `VITE_MOBILE_BUILD=1 VITE_DEMO_MODE=true VITE_NATIVE_SMOKE=1`,
// bundles the merged golden offline snapshot + local SVG fixtures into `dist/`,
// runs `npx cap sync <platform>`, and restores any pre-existing `dist/` directory
// via `restoreNativeSmokeBundle()` so a smoke bundle is never left behind.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_ORIGIN_TOKEN } from '../build-ui-golden-fixtures.mjs';
import { resolveNightlyBaseVersion } from '../resolve-nightly-version.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '../..');
const DIST_DIR = join(REPO_ROOT, 'dist');
const PLATFORM_PUBLIC_DIRS = {
  ios: join(REPO_ROOT, 'ios/App/App/public'),
  android: join(REPO_ROOT, 'android/app/src/main/assets/public'),
};
const DEMO_SNAPSHOT_PATH = join(REPO_ROOT, 'site/demo-snapshot.json');
const GOLDEN_ARTICLES_PATH = join(REPO_ROOT, 'scripts/fixtures/ui-golden/articles.json');

function makeSvgFixture(width, height, label, accent) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#111722"/>
  <rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" fill="#171f2e" stroke="${accent}" stroke-width="4"/>
  <circle cx="${Math.round(width / 2)}" cy="${Math.round(height / 2) - 24}" r="42" fill="${accent}" fill-opacity="0.25" stroke="${accent}" stroke-width="3"/>
  <text x="50%" y="${Math.round(height / 2) + 52}" text-anchor="middle" fill="#eef2f7" font-family="sans-serif" font-size="24" font-weight="700">${label}</text>
  <text x="50%" y="${Math.round(height / 2) + 84}" text-anchor="middle" fill="#9aa7bc" font-family="monospace" font-size="16">${width}x${height}</text>
</svg>`;
}

export function buildOfflineMergedSnapshotJson() {
  const demo = JSON.parse(readFileSync(DEMO_SNAPSHOT_PATH, 'utf8'));
  const goldenRaw = readFileSync(GOLDEN_ARTICLES_PATH, 'utf8').replaceAll(FIXTURE_ORIGIN_TOKEN, '');
  const goldenArticles = JSON.parse(goldenRaw);

  const mergedArticles = { ...(demo.articles || {}), ...goldenArticles };
  const mergedBoards = { ...(demo.boards || {}) };

  const toSummary = (a) => ({
    id: a.id,
    board: a.board,
    title: a.title || a.cleanTitle || a.id,
    category: a.category,
    cleanTitle: a.cleanTitle || a.title || a.id,
    isReply: Boolean(a.title && /^Re:/i.test(a.title)),
    author: a.authorId,
    date: '12/29',
    pushRaw: a.stats.score >= 100 ? '爆' : String(a.stats.score || ''),
    pushScore: a.stats.score,
    url: a.url,
    aid: a.aid,
    isPinned: false,
    isDeleted: false,
  });

  for (const a of Object.values(goldenArticles)) {
    const bKey = a.board.toLowerCase();
    if (!mergedBoards[bKey]) {
      mergedBoards[bKey] = {
        board: a.board,
        page: 1,
        prevPage: null,
        nextPage: null,
        query: null,
        articles: [],
        pinnedArticles: [],
      };
    }
    if (!mergedBoards[bKey].articles.some((x) => x.id === a.id)) {
      mergedBoards[bKey] = {
        ...mergedBoards[bKey],
        articles: [toSummary(a), ...mergedBoards[bKey].articles],
      };
    }
  }

  return JSON.stringify({
    ...demo,
    boards: mergedBoards,
    articles: mergedArticles,
    stats: {
      ...(demo.stats || {}),
      boardCount: Object.keys(mergedBoards).length,
      articleDetailCount: Object.keys(mergedArticles).length,
    },
  });
}

function runOrThrow(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
    encoding: 'utf8',
    stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`Command failed (${cmd} ${args.join(' ')}):\n${detail}`);
  }
  return res;
}

export function prepareNativeSmokeBundle(platform, options = {}) {
  const mode = options.mode || 'offline'; // 'offline' | 'live-http' | 'live-bbs' | 'docker-bbs'
  const scope = options.scope || 'readonly';
  const credsUrl = options.credsUrl || '';
  const controlUrl = options.controlUrl || '';
  const controlToken = options.controlToken || '';
  const testSitePort = options.testSitePort ? String(options.testSitePort) : '';
  const skipShots = Boolean(options.skipShots);
  const skipTypecheck = Boolean(options.skipTypecheck) || process.env.MINPTT_SKIP_TSC === '1';
  const isOffline = mode === 'offline';

  const nativePublicDir = PLATFORM_PUBLIC_DIRS[platform] ?? null;
  let backupRoot = null;
  let hadDist = false;
  let hadNativePublic = false;
  try {
    if (existsSync(DIST_DIR)) {
      hadDist = true;
      backupRoot = mkdtempSync(join(tmpdir(), 'minptt-dist-backup-'));
      cpSync(DIST_DIR, join(backupRoot, 'dist'), { recursive: true });
    }
    if (nativePublicDir && existsSync(nativePublicDir)) {
      hadNativePublic = true;
      if (!backupRoot) {
        backupRoot = mkdtempSync(join(tmpdir(), 'minptt-dist-backup-'));
      }
      cpSync(nativePublicDir, join(backupRoot, 'native-public'), { recursive: true });
    }
  } catch (err) {
    if (backupRoot) {
      try {
        rmSync(backupRoot, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure while propagating the backup error.
      }
    }
    throw err;
  }

  try {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    const nightlyBase = resolveNightlyBaseVersion(pkg);
    const shaRes = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const shortSha = (shaRes.stdout || '').trim() || 'local';

    if (!skipTypecheck) {
      runOrThrow('npx', ['tsc', '--noEmit'], { inherit: true });
    }
    runOrThrow('npx', ['vite', 'build'], {
      inherit: true,
      env: {
        VITE_APP_VERSION: `${nightlyBase}-nightly+${shortSha}`,
        VITE_MOBILE_BUILD: '1',
        VITE_DEMO_MODE: isOffline ? 'true' : 'false',
        ...(isOffline ? { VITE_DEMO_CHANNEL: 'nightly' } : {}),
        VITE_ENABLE_SELF_UPDATE: 'false',
        VITE_DISABLE_ANALYTICS: 'true',
        VITE_NATIVE_SMOKE: '1',
        VITE_NATIVE_SMOKE_MODE: mode,
        ...(mode === 'live-bbs' ? { VITE_NATIVE_SMOKE_SCOPE: scope } : {}),
        ...(credsUrl ? { VITE_NATIVE_SMOKE_CREDS_URL: credsUrl } : {}),
        ...(controlUrl ? { VITE_NATIVE_SMOKE_CONTROL_URL: controlUrl } : {}),
        ...(controlToken ? { VITE_NATIVE_SMOKE_CONTROL_TOKEN: controlToken } : {}),
        ...(testSitePort ? { VITE_NATIVE_SMOKE_TEST_PORT: testSitePort } : {}),
        ...(skipShots ? { VITE_NATIVE_SMOKE_SKIP_SHOTS: '1' } : {}),
        VITE_BASE_PATH: '/',
      },
    });

    if (isOffline) {
      writeFileSync(join(DIST_DIR, 'demo-snapshot.json'), buildOfflineMergedSnapshotJson(), 'utf8');
      const fixtureDir = join(DIST_DIR, '__fixture__');
      mkdirSync(fixtureDir, { recursive: true });
      writeFileSync(
        join(fixtureDir, 'img-landscape.svg'),
        makeSvgFixture(1200, 675, 'Landscape Fixture', '#10b981'),
        'utf8',
      );
      writeFileSync(
        join(fixtureDir, 'img-portrait.svg'),
        makeSvgFixture(675, 1200, 'Portrait Fixture', '#38bdf8'),
        'utf8',
      );
    }

    runOrThrow('npm', ['run', `cap:sync:${platform}`], { inherit: true });
    return { backupRoot, hadDist, nativePublicDir, hadNativePublic };
  } catch (err) {
    restoreNativeSmokeBundle({ backupRoot, hadDist, nativePublicDir, hadNativePublic });
    throw err;
  }
}

function restoreBackedUpDir(targetDir, hadBackup, backupPath, label) {
  try {
    if (hadBackup && (!backupPath || !existsSync(backupPath))) {
      console.error(
        `[native-smoke-bundle] Backup for ${label} is missing (${backupPath ?? 'none'}); refusing to delete ${targetDir}.`,
      );
      return false;
    }
    rmSync(targetDir, { recursive: true, force: true });
    if (hadBackup && backupPath) {
      cpSync(backupPath, targetDir, { recursive: true });
    }
    return true;
  } catch (err) {
    console.error(`[native-smoke-bundle] Failed to restore ${label} (${targetDir}):`, err);
    return false;
  }
}

export function restoreNativeSmokeBundle(handle) {
  if (!handle) return true;
  const distOk = restoreBackedUpDir(
    DIST_DIR,
    handle.hadDist,
    handle.backupRoot ? join(handle.backupRoot, 'dist') : null,
    'dist',
  );
  const nativeOk = handle.nativePublicDir
    ? restoreBackedUpDir(
        handle.nativePublicDir,
        handle.hadNativePublic,
        handle.backupRoot ? join(handle.backupRoot, 'native-public') : null,
        'native public',
      )
    : true;
  const allOk = distOk && nativeOk;
  if (handle.backupRoot) {
    if (allOk) {
      try {
        rmSync(handle.backupRoot, { recursive: true, force: true });
      } catch (err) {
        console.error(
          `[native-smoke-bundle] Failed to remove temp backup (${handle.backupRoot}):`,
          err,
        );
      }
    } else {
      console.error(
        `[native-smoke-bundle] Keeping backup at ${handle.backupRoot} because restoration was incomplete.`,
      );
    }
  }
  if (!allOk) {
    process.exitCode = process.exitCode || 1;
  }
  return allOk;
}

export function extractSmokeMarker(line, marker) {
  const idx = line.indexOf(marker);
  if (idx === -1) return null;
  return line.slice(idx + marker.length).trim();
}

export function slugifyDeviceName(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const KNOWN_BLOCK_REASONS = new Set(['ptt_http', 'upload_host', 'ios_photos_daemon']);

export function isWarnableBlockedCheck(check, warnOnIpBlock) {
  return Boolean(
    warnOnIpBlock &&
      check &&
      !check.ok &&
      typeof check.blockedBy === 'string' &&
      KNOWN_BLOCK_REASONS.has(check.blockedBy),
  );
}

export function summarizeNativeSmokeReport(report, options = {}) {
  const warnOnIpBlock = Boolean(options.warnOnIpBlock);
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  let passed = 0;
  let warned = 0;
  let hardFailedChecks = 0;
  for (const check of checks) {
    if (check?.ok) {
      passed += 1;
    } else if (isWarnableBlockedCheck(check, warnOnIpBlock)) {
      warned += 1;
    } else {
      hardFailedChecks += 1;
    }
  }
  const reportedFailed = typeof report?.failed === 'number' && Number.isFinite(report.failed)
    ? report.failed
    : checks.length - passed;
  const hardFailed = Math.max(hardFailedChecks, reportedFailed - warned);
  return { total: checks.length, passed, warned, hardFailed };
}

export function printNativeSmokeChecks(prefix, checks, options = {}) {
  const warnOnIpBlock = Boolean(options.warnOnIpBlock);
  const emitAnnotations = process.env.GITHUB_ACTIONS === 'true';
  for (const c of checks) {
    const warned = isWarnableBlockedCheck(c, warnOnIpBlock);
    const mark = c.ok ? 'PASS' : warned ? 'WARN' : 'FAIL';
    const tag = warned ? ` [blockedBy=${c.blockedBy}]` : '';
    const suffix = c.detail ? ` — ${c.detail}` : '';
    console.log(`  ${mark}  ${c.name} (${c.ms}ms)${tag}${suffix}`);
    if (warned && emitAnnotations) {
      const msg = `[${prefix}] ${c.name} warned due to ${c.blockedBy}: ${c.detail || 'upstream block'}`.replace(
        /\r?\n/g,
        ' ',
      );
      console.log(`::warning::${msg}`);
    }
  }
}

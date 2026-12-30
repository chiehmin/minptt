#!/usr/bin/env node
// Deterministic offline performance regression runner & baseline tracker.
//
// Usage:
//   npm run perf                             # Run bench + bundle check against baseline.json
//   npm run perf -- --skip-build             # Reuse existing dist/
//   npm run perf -- --build                  # Force rebuild dist/ via npm run build:web
//   npm run perf:cdp                         # Also run real Chrome CDP search benchmarks
//   npm run perf:update                      # Update scripts/perf/baseline.json & append history.jsonl
//   npm run perf:compare -- path/to/old.json # Compare current run against a custom JSON snapshot
//   npm run perf -- --strict-timing          # Fail exit code 1 on timing WARN (> +35% & > +0.5ms)

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../..');
const DEFAULT_BASELINE = join(SCRIPT_DIR, 'baseline.json');
const HISTORY_PATH = join(SCRIPT_DIR, 'history.jsonl');
const DEFAULT_OUT = join(REPO_ROOT, 'artifacts/perf/latest.json');

const BYTE_SOFT_RATIO = 0.05;
const BYTE_MIN_ALLOWANCE_RAW = 16 * 1024;
const BYTE_MIN_ALLOWANCE_GZIP = 8 * 1024;
const TIMING_WARN_RATIO = 0.35;
const TIMING_WARN_FLOOR_MS = 0.5;
const TIMING_CATASTROPHIC_RATIO = 4.0;
const TIMING_CATASTROPHIC_FLOOR_MS = 20;

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    forceBuild: false,
    updateBaseline: false,
    comparePath: null,
    outPath: DEFAULT_OUT,
    distDir: join(REPO_ROOT, 'dist'),
    cdp: false,
    rttMs: 0,
    strictTiming: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--build') opts.forceBuild = true;
    else if (a === '--update-baseline') opts.updateBaseline = true;
    else if (a === '--compare' && argv[i + 1]) opts.comparePath = resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.outPath = resolve(argv[++i]);
    else if (a === '--dist-dir' && argv[i + 1]) opts.distDir = resolve(argv[++i]);
    else if (a === '--cdp') opts.cdp = true;
    else if (a === '--rtt-ms' && argv[i + 1]) opts.rttMs = Number(argv[++i]);
    else if (a === '--strict-timing') opts.strictTiming = true;
  }
  return opts;
}

function getGitSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

function measureBundle(distDir) {
  const indexPath = join(distDir, 'index.html');
  const assetsDir = join(distDir, 'assets');
  if (!existsSync(indexPath) || !existsSync(assetsDir)) {
    throw new Error(`Missing build output in ${distDir}. Run \`npm run build:web\` or omit --skip-build.`);
  }
  const html = readFileSync(indexPath, 'utf8');
  const eagerJsFiles = new Set();
  const eagerCssFiles = new Set();

  for (const m of html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)) {
    eagerJsFiles.add(m[1].replace(/^\/(?:minptt\/demo\/(?:nightly\/)?)?/, ''));
  }
  for (const m of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+\.js)"/g)) {
    eagerJsFiles.add(m[1].replace(/^\/(?:minptt\/demo\/(?:nightly\/)?)?/, ''));
  }
  for (const m of html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/g)) {
    eagerCssFiles.add(m[1].replace(/^\/(?:minptt\/demo\/(?:nightly\/)?)?/, ''));
  }

  let eagerJsRaw = 0;
  let eagerJsGzip = 0;
  let eagerContainsBbs = false;
  for (const rel of eagerJsFiles) {
    const full = join(distDir, rel);
    if (!existsSync(full)) continue;
    const buf = readFileSync(full);
    eagerJsRaw += buf.byteLength;
    eagerJsGzip += gzipSync(buf, { level: 9 }).byteLength;
    if (/assets\/session-[^/]+\.js$/.test(rel) || buf.includes('ws.ptt.cc/bbs')) {
      eagerContainsBbs = true;
    }
  }

  let totalJsRaw = 0;
  let totalJsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let lazySessionRaw = 0;
  let lazySessionGzip = 0;
  for (const name of readdirSync(assetsDir)) {
    const full = join(assetsDir, name);
    if (name.endsWith('.js')) {
      const buf = readFileSync(full);
      const gz = gzipSync(buf, { level: 9 }).byteLength;
      totalJsRaw += buf.byteLength;
      totalJsGzip += gz;
      if (/^session-.*\.js$/.test(name)) {
        lazySessionRaw += buf.byteLength;
        lazySessionGzip += gz;
      }
    } else if (name.endsWith('.css')) {
      const buf = readFileSync(full);
      cssRaw += buf.byteLength;
      cssGzip += gzipSync(buf, { level: 9 }).byteLength;
    }
  }

  return {
    'bundle.eagerJsRaw': { value: eagerJsRaw, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.eagerJsGzip': { value: eagerJsGzip, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.totalJsRaw': { value: totalJsRaw, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.cssRaw': { value: cssRaw, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.cssGzip': { value: cssGzip, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.lazySessionRaw': { value: lazySessionRaw, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.lazySessionGzip': { value: lazySessionGzip, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'bundle.sessionLazyIsolated': {
      value: eagerContainsBbs || lazySessionRaw === 0 ? 0 : 1,
      unit: 'bool',
      kind: 'count',
      lowerIsBetter: false,
      min: 1,
    },
  };
}

function formatValue(value, unit) {
  if (unit === 'B') return `${(value / 1024).toFixed(2)} KiB`;
  if (unit === 'ms') return `${Number(value).toFixed(value >= 100 ? 0 : 2)} ms`;
  if (unit === 'bool') return value === 1 ? 'yes' : 'no';
  return `${value} ${unit}`;
}

function formatDelta(baseVal, curVal, unit) {
  if (baseVal === undefined || baseVal === null) return '—';
  const diff = curVal - baseVal;
  if (diff === 0) return '0';
  const sign = diff > 0 ? '+' : '';
  const pct = baseVal !== 0 ? ` (${sign}${((diff / Math.abs(baseVal)) * 100).toFixed(1)}%)` : '';
  if (unit === 'B') return `${sign}${(diff / 1024).toFixed(2)} KiB${pct}`;
  if (unit === 'ms') return `${sign}${diff.toFixed(Math.abs(diff) >= 100 ? 0 : 2)} ms${pct}`;
  return `${sign}${diff}${pct}`;
}

function evaluateMetric(id, cur, base, strictTiming, samePlatform) {
  if (cur.infoOnly) return 'INFO';
  if (cur.kind === 'count') {
    if (cur.max !== undefined && cur.value > cur.max) return 'FAIL';
    if (cur.min !== undefined && cur.value < cur.min) return 'FAIL';
    if (base) {
      const worse = cur.lowerIsBetter ? cur.value > base.value : cur.value < base.value;
      const better = cur.lowerIsBetter ? cur.value < base.value : cur.value > base.value;
      if (worse) return 'FAIL';
      if (better) return 'IMPROVED';
    }
    return 'PASS';
  }
  if (!base) return 'NEW';
  const diff = cur.value - base.value;
  if (cur.kind === 'bytes') {
    const isGzip = id.toLowerCase().includes('gzip');
    const allowance = Math.max(
      base.value * BYTE_SOFT_RATIO,
      isGzip ? BYTE_MIN_ALLOWANCE_GZIP : BYTE_MIN_ALLOWANCE_RAW,
    );
    if (cur.lowerIsBetter && diff > allowance) return 'FAIL';
    if (cur.lowerIsBetter && diff < -1024) return 'IMPROVED';
    return 'PASS';
  }
  if (cur.kind === 'ms') {
    const ratio = base.value > 0 ? diff / base.value : 0;
    if ((strictTiming || samePlatform) && ratio > TIMING_CATASTROPHIC_RATIO && diff > TIMING_CATASTROPHIC_FLOOR_MS) {
      return 'FAIL';
    }
    if (ratio > TIMING_WARN_RATIO && diff > TIMING_WARN_FLOOR_MS) {
      return strictTiming ? 'FAIL' : 'WARN';
    }
    if (ratio < -0.15 && Math.abs(diff) > TIMING_WARN_FLOOR_MS) return 'IMPROVED';
    return 'PASS';
  }
  return 'PASS';
}

async function runBenchScript() {
  const { build } = await import('esbuild');
  const cacheRoot = join(REPO_ROOT, 'node_modules/.cache');
  mkdirSync(cacheRoot, { recursive: true });
  const tmpDir = mkdtempSync(join(cacheRoot, 'minptt-perf-bench-'));
  const outFile = join(tmpDir, 'bench.mjs');
  try {
    await build({
      entryPoints: [join(SCRIPT_DIR, 'bench.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      outfile: outFile,
      define: {
        'import.meta.env': JSON.stringify({
          MODE: 'test',
          DEV: false,
          PROD: true,
          VITE_DEMO_MODE: 'false',
          BASE_URL: '/',
        }),
      },
    });
    return execFileSync(process.execPath, [outFile], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const tsxBin = join(REPO_ROOT, 'node_modules/.bin/tsx');
  const distExists = existsSync(join(opts.distDir, 'index.html'));

  if (opts.forceBuild || (!opts.skipBuild && !distExists)) {
    console.error('[perf] Building Web bundle (`npm run build:web`)...');
    execFileSync('npm', ['run', 'build:web'], { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  console.error('[perf] Running deterministic CPU & mock-search benchmarks...');
  const benchRaw = await runBenchScript();
  const bench = JSON.parse(benchRaw);

  const bundleMetrics = measureBundle(opts.distDir);
  const metrics = { ...bench.metrics, ...bundleMetrics };

  let cdp = null;
  if (opts.cdp) {
    console.error(`[perf] Running Chrome CDP search benchmark (rtt=${opts.rttMs}ms)...`);
    const cdpRaw = execFileSync(
      tsxBin,
      [join(SCRIPT_DIR, 'cdp-bench.ts'), '--dist-dir', opts.distDir, '--rtt-ms', String(opts.rttMs)],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
    cdp = JSON.parse(cdpRaw);
    for (const [name, s] of Object.entries(cdp.scenarios)) {
      metrics[`cdp.${name}.requests`] = {
        value: s.requests,
        unit: 'req',
        kind: 'count',
        lowerIsBetter: true,
        max: 1,
      };
      metrics[`cdp.${name}.bytes`] = {
        value: s.bytes,
        unit: 'B',
        kind: 'bytes',
        lowerIsBetter: true,
      };
      if (s.settledMs !== undefined) {
        metrics[`cdp.${name}.settledMs`] = {
          value: s.settledMs,
          unit: 'ms',
          kind: 'ms',
          lowerIsBetter: true,
        };
      }
      if (s.backToAllRequests !== undefined) {
        metrics[`cdp.${name}.backToAllRequests`] = {
          value: s.backToAllRequests,
          unit: 'req',
          kind: 'count',
          lowerIsBetter: true,
          max: 0,
        };
      }
    }
  }

  const report = {
    schemaVersion: 1,
    version: pkg.version,
    gitSha: getGitSha(),
    capturedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    fixture: bench.fixture,
    metrics,
    ...(cdp ? { cdp } : {}),
  };

  mkdirSync(dirname(opts.outPath), { recursive: true });
  writeFileSync(opts.outPath, `${JSON.stringify(report, null, 2)}\n`);

  const baselinePath = opts.comparePath || DEFAULT_BASELINE;
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;

  if (opts.updateBaseline) {
    // Strip optional CDP metrics unless explicitly present so default baseline matches CI (`npm run perf`)
    writeFileSync(DEFAULT_BASELINE, `${JSON.stringify(report, null, 2)}\n`);
    const compact = {
      capturedAt: report.capturedAt,
      gitSha: report.gitSha,
      version: report.version,
      platform: report.platform,
      metrics: Object.fromEntries(Object.entries(report.metrics).map(([k, v]) => [k, v.value])),
    };
    appendFileSync(HISTORY_PATH, `${JSON.stringify(compact)}\n`);
    console.error(`[perf] Updated ${DEFAULT_BASELINE} and appended ${HISTORY_PATH}`);
  }

  const samePlatform = !baseline || baseline.platform === report.platform;
  const rows = [];
  let failures = 0;
  let warnings = 0;
  for (const [id, cur] of Object.entries(metrics)) {
    const base = baseline?.metrics?.[id];
    const status = evaluateMetric(id, cur, base, opts.strictTiming, samePlatform);
    if (status === 'FAIL') failures += 1;
    if (status === 'WARN') warnings += 1;
    rows.push(
      `| \`${id}\` | ${base ? formatValue(base.value, cur.unit) : '—'} | ${formatValue(cur.value, cur.unit)} | ${formatDelta(base?.value, cur.value, cur.unit)} | ${status} |`,
    );
  }

  const header = baseline
    ? `### MinPtt Perf Regression Report (\`${baseline.gitSha}\` → \`${report.gitSha}\`)`
    : `### MinPtt Perf Regression Report (\`${report.gitSha}\`, no baseline)`;
  const platformNote = !samePlatform
    ? ` · cross-platform vs \`${baseline.platform}\` (timing soft-gated to WARN)`
    : '';
  const md = [
    header,
    '',
    `Fixture: \`Gossiping\` ${bench.fixture.gossipingStats.total} articles (${bench.fixture.gossipingStats.boomCount} 爆, first at page ${bench.fixture.gossipingStats.firstBoomPage}, fp \`${bench.fixture.gossipingFingerprint}\`) · Node ${report.node} · ${report.platform}${platformNote}`,
    '',
    '| Metric | Baseline | Current | Delta | Status |',
    '| :--- | ---: | ---: | ---: | :--- |',
    ...rows,
    '',
    `Summary: **${failures} failed**, **${warnings} warnings**, **${rows.length} metrics** (report: \`${opts.outPath}\`).`,
  ].join('\n');

  const mdPath = opts.outPath.replace(/\.json$/i, '.md');
  writeFileSync(mdPath, `${md}\n`);
  console.log(md);

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${md}\n`);
    } catch {
      // Ignore if summary file is not writable
    }
  }

  if (failures > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

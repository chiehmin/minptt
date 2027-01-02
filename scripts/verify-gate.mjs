#!/usr/bin/env node
// Impact-aware, closed-loop verification gate & environment doctor for MinPtt.
//
// Reads changed paths (git diff vs `--base` + untracked, or `--files`), selects the
// minimal-yet-complete required checks via `scripts/lib/change-impact.mjs`, executes
// independent checks in parallel, enforces repo hygiene, prints diff-coverage when
// available, and emits a machine-verifiable receipt (`receipt.json` + `receipt.md`)
// separating PASS, FAIL, SKIPPED_UNAVAILABLE, and HUMAN_ONLY items honestly.
//
// Never triggers formal-site `--live-bbs` or `test:live`.
//
// Usage:
//   npm run doctor
//   npm run verify:gate -- --plan
//   npm run verify:gate -- --plan --base origin/main --tier pr
//   npm run verify:gate -- --run --tier quick
//   npm run verify:gate -- --run --tier pr --base origin/main
//   npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from './lib/cdp.mjs';
import { analyzeChangeImpact } from './lib/change-impact.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '..');

const SECRET_FILE_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?$|.*\.(?:jks|keystore|p8|p12|mobileprovision|pem|key)$|.*service-account.*\.json$|google-services\.json$)/i;

function runSyncQuiet(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: opts.env ?? process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: opts.timeoutMs ?? 8_000,
  });
}

function detectAndroidSdk() {
  const home = homedir();
  const sdk = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(home, 'Library/Android/sdk'),
    join(home, 'Android/Sdk'),
  ]
    .filter(Boolean)
    .find((p) => existsSync(p));
  const java = [
    process.env.JAVA_HOME,
    '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
    '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home',
  ]
    .filter(Boolean)
    .find((p) => existsSync(join(p, 'bin/java')));
  const adb = sdk && existsSync(join(sdk, 'platform-tools/adb')) ? join(sdk, 'platform-tools/adb') : null;
  const emulator = sdk && existsSync(join(sdk, 'emulator/emulator')) ? join(sdk, 'emulator/emulator') : null;
  let onlineDevices = [];
  if (adb) {
    const res = runSyncQuiet(adb, ['devices']);
    if (res.status === 0) {
      onlineDevices = (res.stdout || '')
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((p) => p.length >= 2 && p[1] === 'device')
        .map((p) => p[0]);
    }
  }
  return { sdk, java, adb, emulator, onlineDevices, ready: Boolean(sdk && java && adb && (emulator || onlineDevices.length > 0)) };
}

function detectDocker() {
  const candidates = [
    'docker',
    '/opt/homebrew/bin/docker',
    '/usr/local/bin/docker',
    '/Applications/Docker.app/Contents/Resources/bin/docker',
    join(homedir(), '.orbstack/bin/docker'),
  ];
  for (const bin of candidates) {
    if (bin.includes('/') && !existsSync(bin)) continue;
    const info = runSyncQuiet(bin, ['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 4_000 });
    if (info.status === 0 && (info.stdout || '').trim()) {
      const ps = runSyncQuiet(bin, ['ps', '--filter', 'name=minptt-pttbbs', '--format', '{{.Status}}'], {
        timeoutMs: 4_000,
      });
      return {
        ready: true,
        bin,
        version: info.stdout.trim(),
        pttbbsRunning: Boolean((ps.stdout || '').trim()),
      };
    }
  }
  // Check if a forwarded/remote pttbbs TCP endpoint is reachable on 127.0.0.1:3023
  const tcpProbe = runSyncQuiet(
    'node',
    [
      '-e',
      'const n=require("net");const s=n.createConnection({host:"127.0.0.1",port:Number(process.env.PTT_DOCKER_BBS_PORT||3023)});s.setTimeout(300);s.on("connect",()=>{console.log("ok");s.destroy();});s.on("error",()=>process.exit(1));s.on("timeout",()=>process.exit(1));',
    ],
    { timeoutMs: 2_000 },
  );
  return {
    ready: false,
    bin: null,
    version: null,
    pttbbsRunning: tcpProbe.status === 0 && tcpProbe.stdout.trim() === 'ok',
  };
}

function detectXcode() {
  if (process.platform !== 'darwin') return { ready: false, detail: 'requires macOS', booted: [] };
  const sim = runSyncQuiet('xcrun', ['simctl', 'list', 'devices', 'booted']);
  const booted =
    sim.status === 0
      ? (sim.stdout || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.includes('(Booted)'))
      : [];
  const available = runSyncQuiet('xcrun', ['simctl', 'list', 'runtimes', '-j']);
  let iosRuntimes = 0;
  if (available.status === 0) {
    try {
      const parsed = JSON.parse(available.stdout);
      iosRuntimes = (parsed.runtimes || []).filter((r) => r.isAvailable && /iOS/i.test(r.name || '')).length;
    } catch {
      iosRuntimes = 0;
    }
  }
  return { ready: iosRuntimes > 0, detail: `${iosRuntimes} iOS runtime(s)`, booted };
}

function detectLiveLockStatus() {
  const path = join(tmpdir(), 'minptt-ptt-live-cooldown.json');
  if (!existsSync(path)) return { blocked: false, detail: 'no cooldown file (formal --live-bbs stays human-only)' };
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    const blockedUntil = Number(data.blockedUntil || 0);
    if (blockedUntil > Date.now()) {
      return {
        blocked: true,
        detail: `LOCKED until ${new Date(blockedUntil).toISOString()} (${data.blockKind || 'blocked'})`,
      };
    }
    return { blocked: false, detail: 'not locked (formal --live-bbs stays human-only)' };
  } catch {
    return { blocked: false, detail: 'cooldown file unreadable' };
  }
}

export function runDoctor() {
  const chrome = findChrome();
  const xcode = detectXcode();
  const android = detectAndroidSdk();
  const docker = detectDocker();
  const gh = runSyncQuiet('gh', ['auth', 'status']);
  const gitBranch = runSyncQuiet('git', ['rev-parse', '--abbrev-ref', 'HEAD']).stdout?.trim() || 'unknown';
  const gitHead = runSyncQuiet('git', ['rev-parse', '--short=7', 'HEAD']).stdout?.trim() || 'unknown';
  const gitDirty = (runSyncQuiet('git', ['status', '-s']).stdout || '').split(/\r?\n/).filter(Boolean).length;
  const live = detectLiveLockStatus();

  return {
    node: process.version,
    git: { branch: gitBranch, head: gitHead, dirtyFiles: gitDirty },
    chrome: { ready: Boolean(chrome), path: chrome || null },
    xcode,
    android: {
      ready: android.ready,
      onlineDevices: android.onlineDevices,
      hasSdk: Boolean(android.sdk),
      hasJava: Boolean(android.java),
      sdk: android.sdk || null,
      java: android.java || null,
    },
    docker,
    gh: { ready: gh.status === 0 },
    formalPttLive: live,
  };
}

export function getChangedFiles(baseRef) {
  const set = new Set();
  const addLines = (out) => {
    for (const line of String(out || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) set.add(trimmed);
    }
  };
  if (baseRef) {
    const ref = String(baseRef).trim();
    if (!ref || ref.startsWith('-')) {
      throw new Error(`Invalid --base git ref: "${baseRef}"`);
    }
    const diffBase = runSyncQuiet('git', ['diff', '--name-only', `${ref}...HEAD`, '--']);
    if (diffBase.status === 0) addLines(diffBase.stdout);
    else {
      const fallback = runSyncQuiet('git', ['diff', '--name-only', ref, '--']);
      if (fallback.status !== 0) {
        throw new Error(`Failed to diff against --base "${ref}": ${(fallback.stderr || diffBase.stderr || '').trim()}`);
      }
      addLines(fallback.stdout);
    }
  }
  addLines(runSyncQuiet('git', ['diff', '--name-only', 'HEAD']).stdout);
  addLines(runSyncQuiet('git', ['ls-files', '--others', '--exclude-standard']).stdout);
  return [...set].sort();
}

function hasStringInDir(dir, needle) {
  if (!existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of readdirSync(cur)) {
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) stack.push(full);
      else if (/\.(?:js|mjs|cjs|html|css|json)$/i.test(entry) && st.size <= 15 * 1024 * 1024) {
        if (readFileSync(full, 'utf8').includes(needle)) return true;
      }
    }
  }
  return false;
}

export function runHygieneChecks(repoRoot = REPO_ROOT) {
  const issues = [];
  const diffCheck = runSyncQuiet('git', ['diff', '--check'], { cwd: repoRoot });
  if (diffCheck.status !== 0) {
    issues.push(`git diff --check reported whitespace/conflict markers: ${(diffCheck.stdout || '').trim().split('\n')[0]}`);
  }
  const cachedDiffCheck = runSyncQuiet('git', ['diff', '--cached', '--check'], { cwd: repoRoot });
  if (cachedDiffCheck.status !== 0) {
    issues.push(`git diff --cached --check reported whitespace/conflict markers: ${(cachedDiffCheck.stdout || '').trim().split('\n')[0]}`);
  }
  const staged = (runSyncQuiet('git', ['diff', '--cached', '--name-only'], { cwd: repoRoot }).stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const f of staged) {
    if (SECRET_FILE_RE.test(f)) {
      issues.push(`Sensitive/secret file is staged: ${f}`);
    }
  }
  for (const relBundleDir of [
    'dist',
    'dist-extension',
    'ios/App/App/public',
    'android/app/src/main/assets/public',
  ]) {
    const absBundleDir = join(repoRoot, relBundleDir);
    if (existsSync(absBundleDir) && hasStringInDir(absBundleDir, 'MINPTT_NATIVE_SMOKE_')) {
      issues.push(`${relBundleDir}/ contains nativeSmoke harness — rebuild clean bundle before shipping`);
    }
  }
  const swiftpmDir = join(repoRoot, 'ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm');
  if (existsSync(swiftpmDir)) {
    issues.push('Stray ios/.../xcshareddata/swiftpm directory present — remove before committing');
  }
  return { ok: issues.length === 0, issues };
}

export function readDiffCoverage(changedFiles, repoRoot = REPO_ROOT) {
  const summaryPath = join(repoRoot, 'coverage/coverage-summary.json');
  if (!existsSync(summaryPath)) return null;
  try {
    const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    const total = summary.total || null;
    const touched = [];
    for (const rel of changedFiles) {
      if (!/^(?:src|shared|server)\/.*\.tsx?$/.test(rel) || /\.(?:test|spec)\./.test(rel)) continue;
      const abs = join(repoRoot, rel);
      const entry = summary[abs];
      if (!entry) continue;
      touched.push({
        file: rel,
        linesPct: entry.lines.pct,
        branchesPct: entry.branches.pct,
        functionsPct: entry.functions.pct,
        uncoveredLines: entry.lines.total - entry.lines.covered,
      });
    }
    return {
      total: total
        ? {
            lines: total.lines.pct,
            statements: total.statements.pct,
            branches: total.branches.pct,
            functions: total.functions.pct,
          }
        : null,
      touched,
      lowCoverageTouched: touched.filter((t) => t.linesPct < 70),
    };
  } catch {
    return null;
  }
}

function runShellCommand(cmd, logPath, env = process.env) {
  return new Promise((resolveRun) => {
    const t0 = Date.now();
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolveRun(payload);
    };
    const child = spawn('/bin/sh', ['-c', cmd], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    child.on('error', (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (logPath) {
        mkdirSync(dirname(logPath), { recursive: true });
        writeFileSync(logPath, `${msg}\n`, 'utf8');
      }
      finish({ ok: false, code: -1, signal: null, ms: Date.now() - t0, tail: msg });
    });
    child.on('close', (code, signal) => {
      const output = Buffer.concat(chunks).toString('utf8');
      if (logPath) {
        mkdirSync(dirname(logPath), { recursive: true });
        writeFileSync(logPath, output, 'utf8');
      }
      const tail = output
        .trim()
        .split(/\r?\n/)
        .slice(-12)
        .join('\n');
      finish({
        ok: code === 0,
        code: code ?? -1,
        signal: signal ?? null,
        ms: Date.now() - t0,
        tail,
      });
    });
  });
}

export function checkAvailability(check, doctor, opts) {
  const reqs = Array.isArray(check.requires) ? check.requires : check.requires ? [check.requires] : [];
  if (
    opts.skipNative &&
    (reqs.some((r) => r === 'ios' || r === 'xcode' || r === 'android') ||
      check.id.startsWith('ui-triage-android') ||
      check.id.startsWith('ui-triage-ios'))
  ) {
    return { runnable: false, status: 'SKIPPED_FLAG', note: 'skipped via --skip-native' };
  }
  if (opts.skipDocker && (reqs.includes('docker') || check.id.endsWith('-docker'))) {
    return { runnable: false, status: 'SKIPPED_FLAG', note: 'skipped via --skip-docker' };
  }
  const missing = [];
  if (reqs.includes('chrome') && !doctor.chrome.ready) {
    missing.push('Chrome/Chromium not installed');
  }
  if (reqs.includes('xcode') && !doctor.xcode.ready) {
    missing.push('Xcode/iOS Simulator runtime unavailable');
  }
  if (reqs.includes('android') && !doctor.android.ready) {
    missing.push('Android SDK/JDK/emulator unavailable');
  }
  if (reqs.includes('docker') && !doctor.docker.ready) {
    missing.push(
      doctor.docker.pttbbsRunning
        ? 'docker CLI missing (TCP :3023 is reachable — run Docker suite directly with PTT_DOCKER_BBS_CONTAINER="")'
        : 'Docker daemon unavailable (install colima/docker or run bbs-e2e.yml on GitHub Actions)',
    );
  }
  if (missing.length > 0) {
    return { runnable: false, status: 'SKIPPED_UNAVAILABLE', note: missing.join('; ') };
  }
  return { runnable: true, status: 'PENDING', note: '' };
}

export function buildGateEnv(baseEnv, doctor) {
  const gateEnv = { ...baseEnv };
  // Prevent caller-exported build/smoke/live/Docker-control overrides from poisoning checks or
  // accidentally firing formal-site PTT_LIVE_* suites during unit-tests.
  for (const key of Object.keys(gateEnv)) {
    if (key.startsWith('VITE_') || key.startsWith('PTT_LIVE_')) {
      delete gateEnv[key];
    }
  }
  for (const key of [
    'PTTBBS_PROFILE',
    'PTTBBS_REF',
    'PTTWEB_REF',
    'PTT_DOCKER_BBS_TEST',
    'PTT_DOCKER_WEB_TEST',
    'PTT_DOCKER_BBS_PROFILE',
    'PTT_DOCKER_BBS_GROUP',
    'PTT_DOCKER_BBS_CONTAINER',
    'PTT_DOCKER_BBS_ENCODING',
  ]) {
    delete gateEnv[key];
  }
  const extraPathDirs = [];
  if (doctor.android?.sdk && !gateEnv.ANDROID_HOME) gateEnv.ANDROID_HOME = doctor.android.sdk;
  if (doctor.android?.java && !gateEnv.JAVA_HOME) gateEnv.JAVA_HOME = doctor.android.java;
  if (doctor.docker?.bin && doctor.docker.bin.includes('/')) extraPathDirs.push(dirname(doctor.docker.bin));
  if (extraPathDirs.length > 0) {
    gateEnv.PATH = `${extraPathDirs.join(':')}:${gateEnv.PATH || ''}`;
  }
  return gateEnv;
}

const DOCKER_TRIAGE_DEPS = {
  'ui-triage-android-docker': {
    baseDir: 'artifacts/verify-android-docker',
    parents: [
      ['verify-android-docker-web', 'artifacts/verify-android-docker/web'],
      ['verify-android-docker-nest', 'artifacts/verify-android-docker/nest'],
    ],
  },
  'ui-triage-ios-docker': {
    baseDir: 'artifacts/verify-ios-docker',
    parents: [
      ['verify-ios-docker-web', 'artifacts/verify-ios-docker/web'],
      ['verify-ios-docker-nest', 'artifacts/verify-ios-docker/nest'],
    ],
  },
};

export function resolveSequentialCheck(check, statusById, builtDockerProfiles = new Set()) {
  if (check.id === 'ui-triage-android' && statusById.get('verify-android') !== 'PASS') {
    return { skip: true, status: 'SKIPPED_UNAVAILABLE', note: 'verify-android did not pass' };
  }
  if (check.id === 'ui-triage-ios' && statusById.get('verify-ios') !== 'PASS') {
    return { skip: true, status: 'SKIPPED_UNAVAILABLE', note: 'verify-ios did not pass' };
  }
  if (check.id === 'ui-triage' && statusById.get('verify-ui') !== 'PASS') {
    return { skip: true, status: 'SKIPPED_UNAVAILABLE', note: 'verify-ui did not pass' };
  }
  if (check.id === 'verify-extension' && statusById.get('build-web-server') !== 'PASS') {
    return { skip: true, status: 'SKIPPED_UNAVAILABLE', note: 'build-web-server did not pass' };
  }
  if (
    (check.id === 'perf' ||
      (check.id.startsWith('bbs-docker-fullstack-') && check.cmd.includes('--skip-build'))) &&
    statusById.get('build-web-server') === 'FAIL'
  ) {
    return { skip: true, status: 'SKIPPED_UNAVAILABLE', note: 'build-web-server failed' };
  }
  let checkToRun = check;
  const dockerTriage = DOCKER_TRIAGE_DEPS[check.id];
  if (dockerTriage) {
    const passingDirs = dockerTriage.parents
      .filter(([id]) => statusById.get(id) === 'PASS')
      .map(([, dir]) => dir);
    if (passingDirs.length === 0) {
      return { skip: true, status: 'SKIPPED_UNAVAILABLE', note: 'no paired native docker test-site check passed' };
    }
    checkToRun = {
      ...checkToRun,
      cmd: checkToRun.cmd.replace(`--dir ${dockerTriage.baseDir}`, `--dir ${passingDirs.join(',')}`),
    };
  }
  // Once a docker/pttbbs profile image has been built cleanly in this run, reuse it via :up*.
  if (checkToRun.dockerProfile && builtDockerProfiles.has(checkToRun.dockerProfile)) {
    const suffix = checkToRun.dockerProfile === 'classic' ? '' : `:${checkToRun.dockerProfile}`;
    const buildToken = `npm run bbs:docker:build${suffix}`;
    if (checkToRun.cmd.includes(buildToken)) {
      checkToRun = {
        ...checkToRun,
        cmd: checkToRun.cmd.replace(buildToken, `npm run bbs:docker:up${suffix}`),
      };
    }
  }
  return { skip: false, check: checkToRun };
}

export function formatReceiptMarkdown(receipt) {
  const lines = [
    '# Verification Gate Receipt',
    '',
    `- **Generated**: ${receipt.generatedAt}`,
    `- **Git**: \`${receipt.git.branch}\` @ \`${receipt.git.head}\` (tier: \`${receipt.tier}\`, base: \`${receipt.baseRef || 'working-tree'}\`, changed files: **${receipt.changedFiles.length}**)`,
    `- **Categories**: ${receipt.categories.length ? receipt.categories.join(', ') : '(none)'}`,
    `- **Overall**: **${receipt.overall}**`,
    '',
    '## Checks',
    '',
    '| Check | Status | Duration | Note |',
    '| :--- | :--- | ---: | :--- |',
  ];
  for (const r of receipt.results) {
    const dur = r.ms !== undefined ? `${(r.ms / 1000).toFixed(1)}s` : '—';
    const note = (r.note || r.reason || '').replace(/\|/g, '\\|');
    lines.push(`| ${r.label} (\`${r.id}\`) | **${r.status}** | ${dur} | ${note} |`);
  }
  lines.push(
    '',
    `## Hygiene: ${receipt.hygiene.ok ? 'PASS' : 'FAIL'}`,
  );
  if (receipt.hygiene.issues.length > 0) {
    for (const issue of receipt.hygiene.issues) lines.push(`- ${issue}`);
  } else {
    lines.push('- `git diff --check` clean, no staged secrets, no `nativeSmoke` in `dist/`, no stray `swiftpm/`.');
  }
  if (receipt.coverage?.total) {
    const t = receipt.coverage.total;
    lines.push(
      '',
      '## Coverage Snapshot (V8)',
      `- Total: Lines **${t.lines.toFixed(2)}%**, Statements **${t.statements.toFixed(2)}%**, Branches **${t.branches.toFixed(2)}%**, Functions **${t.functions.toFixed(2)}%**`,
    );
    if (receipt.coverage.lowCoverageTouched.length > 0) {
      lines.push('- Touched files below 70% lines:');
      for (const f of receipt.coverage.lowCoverageTouched) {
        lines.push(`  - \`${f.file}\`: ${f.linesPct.toFixed(1)}% lines (${f.uncoveredLines} uncovered)`);
      }
    }
  }
  if (receipt.bbsChecklistRequired || receipt.manualQaTags.length > 0 || receipt.humanOnlyNotes.length > 0) {
    lines.push('', '## Residual Checklists / Human-Only Items');
    if (receipt.bbsChecklistRequired) lines.push('- Mandatory: `docs/bbs-verification-checklist.md`');
    if (receipt.manualQaTags.length > 0) lines.push(`- Related \`docs/manual-qa.md\` tags: ${receipt.manualQaTags.join(', ')}`);
    for (const note of receipt.humanOnlyNotes) lines.push(`- ${note}`);
  }
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const opts = {
    mode: 'plan', // doctor | plan | run
    tier: 'pr',
    base: null,
    files: null,
    outDir: join(REPO_ROOT, 'artifacts/verify-gate'),
    skipNative: false,
    skipDocker: false,
    strictMissing: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--doctor') opts.mode = 'doctor';
    else if (a === '--plan') opts.mode = 'plan';
    else if (a === '--run') opts.mode = 'run';
    else if (a === '--tier' && i + 1 < argv.length) opts.tier = argv[++i];
    else if (a === '--base' && i + 1 < argv.length) opts.base = argv[++i];
    else if (a === '--files' && i + 1 < argv.length) opts.files = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out' && i + 1 < argv.length) opts.outDir = resolve(argv[++i]);
    else if (a === '--skip-native') opts.skipNative = true;
    else if (a === '--skip-docker') opts.skipDocker = true;
    else if (a === '--strict-missing') opts.strictMissing = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const doctor = runDoctor();

  if (opts.mode === 'doctor') {
    if (opts.json) {
      console.log(JSON.stringify(doctor, null, 2));
      return;
    }
    const mark = (ok) => (ok ? 'OK  ' : 'MISS');
    console.log('# MinPtt Verification Environment Doctor\n');
    console.log(`  Node.js : ${doctor.node}`);
    console.log(`  Git     : ${doctor.git.branch} @ ${doctor.git.head} (${doctor.git.dirtyFiles} dirty)`);
    console.log(`  [${mark(doctor.chrome.ready)}] Chrome   : ${doctor.chrome.path || 'not found (set CHROME_PATH)'}`);
    console.log(`  [${mark(doctor.xcode.ready)}] Xcode/iOS: ${doctor.xcode.detail}${doctor.xcode.booted.length ? ` | booted: ${doctor.xcode.booted[0]}` : ''}`);
    console.log(`  [${mark(doctor.android.ready)}] Android  : sdk=${doctor.android.hasSdk} java=${doctor.android.hasJava} online=${doctor.android.onlineDevices.join(',') || 'none'}`);
    console.log(`  [${mark(doctor.docker.ready)}] Docker   : ${doctor.docker.ready ? `v${doctor.docker.version} (pttbbs running=${doctor.docker.pttbbsRunning})` : doctor.docker.pttbbsRunning ? 'CLI missing, TCP :3023 reachable' : 'not installed (macOS: brew install colima docker docker-compose)'}`);
    console.log(`  [${mark(doctor.gh.ready)}] GitHub CLI: ${doctor.gh.ready ? 'authenticated' : 'not authenticated'}`);
    console.log(`  [INFO] Formal PTT: ${doctor.formalPttLive.detail}`);
    return;
  }

  const changedFiles = opts.files ?? getChangedFiles(opts.base);
  const plan = analyzeChangeImpact(changedFiles, { tier: opts.tier });

  if (opts.mode === 'plan') {
    const annotated = {
      ...plan,
      checks: plan.checks.map((c) => ({ ...c, availability: checkAvailability(c, doctor, opts) })),
    };
    if (opts.json) {
      console.log(JSON.stringify(annotated, null, 2));
      return;
    }
    console.log(`# Verify Gate Plan (tier=${plan.tier}, files=${plan.files.length}, categories=${plan.categories.join(',') || 'none'})\n`);
    if (annotated.checks.length === 0) {
      console.log('No automated checks required (docs/non-code only).');
    } else {
      for (const c of annotated.checks) {
        const tag = c.availability.runnable ? 'RUN ' : c.availability.status;
        console.log(`  [${tag}] ${c.id}: ${c.label}`);
        console.log(`         reason: ${c.reason}`);
        if (c.availability.note) console.log(`         note: ${c.availability.note}`);
      }
    }
    if (plan.screenshotScope.all) {
      console.log('\nScreenshot scope: ALL (filter via Tier 1 pixel-diff / anomaly triage).');
    } else if (plan.screenshotScope.patterns.length > 0) {
      console.log(`\nScreenshot scope patterns: ${plan.screenshotScope.patterns.join(', ')}`);
    }
    if (plan.bbsChecklistRequired) console.log('Mandatory checklist: docs/bbs-verification-checklist.md');
    if (plan.manualQaTags.length > 0) console.log(`Manual QA tags: ${plan.manualQaTags.join(', ')}`);
    for (const n of plan.humanOnlyNotes) console.log(`Note: ${n}`);
    return;
  }

  // --run mode
  mkdirSync(opts.outDir, { recursive: true });
  const logsDir = join(opts.outDir, 'logs');
  mkdirSync(logsDir, { recursive: true });

  const PARALLEL_IDS = new Set(['version-check', 'category-seeds-fresh', 'typecheck', 'unit-tests', 'bridge-contract-tests']);
  const results = [];
  const runnableParallel = [];
  const runnableSeq = [];

  for (const check of plan.checks) {
    const avail = checkAvailability(check, doctor, opts);
    if (!avail.runnable) {
      results.push({ id: check.id, label: check.label, reason: check.reason, status: avail.status, note: avail.note });
      continue;
    }
    if (PARALLEL_IDS.has(check.id)) runnableParallel.push(check);
    else runnableSeq.push(check);
  }

  const gateEnv = buildGateEnv(process.env, doctor);

  const executeOne = async (check) => {
    const logPath = join(logsDir, `${check.id}.log`);
    console.log(`[verify:gate] -> ${check.id}: ${check.label}`);
    const res = await runShellCommand(check.cmd, logPath, gateEnv);
    const status = res.ok ? 'PASS' : 'FAIL';
    console.log(`[verify:gate] ${status} ${check.id} (${(res.ms / 1000).toFixed(1)}s)`);
    if (!res.ok && res.tail) {
      console.error(res.tail.split('\n').map((l) => `    ${l}`).join('\n'));
    }
    return {
      id: check.id,
      label: check.label,
      reason: check.reason,
      status,
      ms: res.ms,
      code: res.code,
      logPath,
      note: res.ok ? '' : `exit ${res.code} (see ${logPath})`,
    };
  };

  if (runnableParallel.length > 0) {
    const parallelRes = await Promise.all(runnableParallel.map(executeOne));
    results.push(...parallelRes);
  }

  const statusById = new Map(results.map((r) => [r.id, r.status]));
  const builtDockerProfiles = new Set();
  for (const check of runnableSeq) {
    const resolved = resolveSequentialCheck(check, statusById, builtDockerProfiles);
    if (resolved.skip) {
      results.push({ id: check.id, label: check.label, reason: check.reason, status: resolved.status, note: resolved.note });
      statusById.set(check.id, resolved.status);
      continue;
    }
    const r = await executeOne(resolved.check);
    if (r.status === 'PASS' && resolved.check.dockerProfile && resolved.check.cmd.includes('bbs:docker:build')) {
      builtDockerProfiles.add(resolved.check.dockerProfile);
    }
    results.push(r);
    statusById.set(r.id, r.status);
  }

  const hygiene = runHygieneChecks(REPO_ROOT);
  const coverage = readDiffCoverage(changedFiles, REPO_ROOT);
  const anyFail = results.some((r) => r.status === 'FAIL') || !hygiene.ok;
  const anyMissing = results.some((r) => r.status === 'SKIPPED_UNAVAILABLE' || r.status === 'SKIPPED_FLAG');
  const overall = anyFail ? 'FAIL' : anyMissing && opts.strictMissing ? 'INCOMPLETE' : anyMissing ? 'PASS_WITH_SKIPPED' : 'PASS';

  const receipt = {
    generatedAt: new Date().toISOString(),
    git: doctor.git,
    tier: opts.tier,
    baseRef: opts.base,
    changedFiles: plan.files,
    categories: plan.categories,
    overall,
    results,
    hygiene,
    coverage,
    bbsChecklistRequired: plan.bbsChecklistRequired,
    manualQaTags: plan.manualQaTags,
    humanOnlyNotes: plan.humanOnlyNotes,
  };

  writeFileSync(join(opts.outDir, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  const md = formatReceiptMarkdown(receipt);
  writeFileSync(join(opts.outDir, 'receipt.md'), md, 'utf8');

  if (opts.json) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    console.log(`\n${md.trim()}\n\n[verify:gate] Receipt written to ${join(opts.outDir, 'receipt.md')}`);
  }

  if (anyFail || (anyMissing && opts.strictMissing)) {
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[verify:gate] ERROR: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}

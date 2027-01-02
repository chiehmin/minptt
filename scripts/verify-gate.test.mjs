import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildGateEnv,
  checkAvailability,
  formatReceiptMarkdown,
  getChangedFiles,
  readDiffCoverage,
  REPO_ROOT,
  resolveSequentialCheck,
  runHygieneChecks,
} from './verify-gate.mjs';
import { analyzeChangeImpact } from './lib/change-impact.mjs';

const tempDirs = [];
function makeGitRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'minptt-gate-test-'));
  tempDirs.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe('verify-gate hygiene & receipt', () => {
  it('passes on a clean repo and flags leaked nativeSmoke, swiftpm, and staged secrets', () => {
    const repo = makeGitRepo();
    expect(runHygieneChecks(repo).ok).toBe(true);

    mkdirSync(join(repo, 'dist'), { recursive: true });
    writeFileSync(join(repo, 'dist/index.js'), 'console.log("MINPTT_NATIVE_SMOKE_RESULT:");');
    mkdirSync(join(repo, 'ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm'), { recursive: true });
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    execFileSync('git', ['add', '.env'], { cwd: repo });

    const res = runHygieneChecks(repo);
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.includes('nativeSmoke'))).toBe(true);
    expect(res.issues.some((i) => i.includes('swiftpm'))).toBe(true);
    expect(res.issues.some((i) => i.includes('.env'))).toBe(true);

    // Native synced public/ leak check
    rmSync(join(repo, 'dist'), { recursive: true, force: true });
    mkdirSync(join(repo, 'android/app/src/main/assets/public'), { recursive: true });
    writeFileSync(join(repo, 'android/app/src/main/assets/public/app.js'), 'MINPTT_NATIVE_SMOKE_RESULT');
    const nativeLeak = runHygieneChecks(repo);
    expect(nativeLeak.issues.some((i) => i.includes('android/app/src/main/assets/public'))).toBe(true);
  });

  it('rejects option-like or unknown --base refs and orders perf before build-mobile', () => {
    expect(() => getChangedFiles('--output=/tmp/pwn')).toThrow(/Invalid --base/);
    expect(() => getChangedFiles('definitely-nonexistent-ref-xyz')).toThrow(/Failed to diff/);

    const clientPlan = analyzeChangeImpact(['src/lib/hotRank.ts'], { tier: 'pr' });
    const ids = clientPlan.checks.map((c) => c.id);
    expect(ids.indexOf('build-web-server')).toBeLessThan(ids.indexOf('perf'));
    expect(ids.indexOf('perf')).toBeLessThan(ids.indexOf('build-mobile'));
    expect(clientPlan.checks.find((c) => c.id === 'perf')?.cmd).toBe('npm run perf -- --skip-build');

    const perfOnlyPlan = analyzeChangeImpact(['scripts/perf/run-perf.mjs'], { tier: 'pr' });
    expect(perfOnlyPlan.checks.find((c) => c.id === 'perf')?.cmd).toBe('npm run perf -- --build');

    const iosScriptPlan = analyzeChangeImpact(['scripts/verify-ios-sim.mjs'], { tier: 'pr' });
    expect(iosScriptPlan.checks.map((c) => c.id)).toContain('verify-ios');
    expect(iosScriptPlan.checks.map((c) => c.id)).not.toContain('verify-android');
  });

  it('includes full isolated test-site E2E, category seeds, and smoke-leak checks in release tier', () => {
    const plan = analyzeChangeImpact([], { tier: 'release' });
    const ids = plan.checks.map((c) => c.id);
    for (const requiredId of [
      'version-check',
      'category-seeds-fresh',
      'typecheck',
      'unit-tests',
      'build-web-server',
      'perf',
      'bbs-docker-fullstack-classic',
      'bbs-docker-fullstack-nest',
      'build-mobile',
      'store-dce',
      'verify-ui',
      'ui-triage',
      'verify-android',
      'android-release-compile',
      'ui-triage-android',
      'verify-ios',
      'ui-triage-ios',
      'bbs-docker-classic',
      'bbs-docker-nest',
      'bbs-docker-web',
      'verify-android-docker-web',
      'verify-android-docker-nest',
      'ui-triage-android-docker',
      'verify-ios-docker-web',
      'verify-ios-docker-nest',
      'ui-triage-ios-docker',
    ]) {
      expect(ids, `release plan missing ${requiredId}`).toContain(requiredId);
    }
    // Full-stack Chrome CDP runs while dist/ still holds the Web PWA build (before build-mobile).
    expect(ids.indexOf('build-web-server')).toBeLessThan(ids.indexOf('bbs-docker-fullstack-classic'));
    expect(ids.indexOf('bbs-docker-fullstack-nest')).toBeLessThan(ids.indexOf('build-mobile'));
    expect(plan.checks.find((c) => c.id === 'bbs-docker-fullstack-classic')?.cmd).toContain('--skip-build');
    expect(plan.checks.find((c) => c.id === 'bbs-docker-fullstack-classic')?.cmd).toContain('PTTBBS_PROFILE=classic');
    expect(plan.checks.find((c) => c.id === 'store-dce')?.cmd).toContain('MINPTT_NATIVE_SMOKE_');
    expect(plan.checks.find((c) => c.id === 'store-dce')?.cmd).toContain('test -f dist/index.html');
    expect(plan.humanOnlyNotes.some((n) => n.includes('adversarial-review'))).toBe(true);
    expect(plan.humanOnlyNotes.some((n) => n.includes('bbs-e2e.yml'))).toBe(true);
  });

  it('routes bbsDailyLogin, shared HTTP/polling parsers, Android debug loopback, test-only scripts, and Docker builds accurately', () => {
    expect(analyzeChangeImpact(['CLAUDE.md', 'docker/pttbbs/README.md']).checks).toHaveLength(0);

    const dailyLoginPlan = analyzeChangeImpact(['src/lib/bbsDailyLogin.ts'], { tier: 'pr' });
    expect(dailyLoginPlan.bbsChecklistRequired).toBe(true);
    expect(dailyLoginPlan.checks.map((c) => c.id)).toContain('bbs-docker-classic');
    expect(dailyLoginPlan.checks.map((c) => c.id)).toContain('bbs-docker-fullstack-classic');
    expect(dailyLoginPlan.checks.map((c) => c.id)).not.toContain('bbs-docker-nest');

    for (const parserFile of ['src/lib/pttHtmlParser.ts', 'shared/pttHtmlParser.ts', 'shared/pttPollingClient.ts']) {
      const parserPlan = analyzeChangeImpact([parserFile], { tier: 'pr' });
      expect(parserPlan.checks.map((c) => c.id), `${parserFile} should trigger bbs-docker-web`).toContain('bbs-docker-web');
    }

    // Unrelated substrings ("operating", "honest") and docs/fixtures must not flip includeNest on.
    const noNestPlan = analyzeChangeImpact(['src/bbs/session.ts', 'src/lib/operating.ts', 'src/lib/honest.ts', 'docker/pttbbs/README.md'], { tier: 'pr' });
    expect(noNestPlan.checks.map((c) => c.id)).not.toContain('bbs-docker-nest');

    // Editing docker/pttbbs/* emits bbs:docker:build* (never stale :up*) and clears fullstack out dirs.
    const dockerOnlyPlan = analyzeChangeImpact(['docker/pttbbs/Dockerfile'], { tier: 'pr' });
    expect(dockerOnlyPlan.dockerFilesChanged).toBe(true);
    const fsClassic = dockerOnlyPlan.checks.find((c) => c.id === 'bbs-docker-fullstack-classic');
    const bbsClassic = dockerOnlyPlan.checks.find((c) => c.id === 'bbs-docker-classic');
    expect(fsClassic?.cmd).not.toContain('--skip-build');
    expect(fsClassic?.cmd).toContain('npm run bbs:docker:build');
    expect(fsClassic?.cmd).toContain('rm -rf artifacts/fullstack-bbs/classic');
    expect(bbsClassic?.cmd).toContain('npm run bbs:docker:build');

    // Test-only scripts must not pull in full native/Docker suites, and category-seeds-fresh stays release-only.
    const testScriptPlan = analyzeChangeImpact(['scripts/ptt-test-site.test.mjs'], { tier: 'pr' });
    expect(testScriptPlan.checks.map((c) => c.id)).not.toContain('verify-ios');
    expect(testScriptPlan.checks.map((c) => c.id)).not.toContain('verify-android');
    expect(testScriptPlan.checks.map((c) => c.id)).not.toContain('bbs-docker-web');
    const seedScriptPlan = analyzeChangeImpact(['scripts/refresh-board-category-seeds.mjs', 'scripts/refresh-board-category-seeds.test.mjs'], { tier: 'pr' });
    expect(seedScriptPlan.checks.map((c) => c.id)).not.toContain('category-seeds-fresh');

    // Platform parity: iOS WebSocket and Android DebugLoopback / debug manifest trigger only their own native test-site.
    const iosWsPlan = analyzeChangeImpact(['ios/App/App/PttNativePlugin+WebSocket.swift'], { tier: 'pr' });
    expect(iosWsPlan.checks.map((c) => c.id)).toContain('verify-ios-docker-web');
    expect(iosWsPlan.checks.map((c) => c.id)).not.toContain('verify-android-docker-web');
    for (const androidFile of [
      'android/app/src/debug/java/dev/cmwang/minptt/PttNativeDebugLoopback.java',
      'android/app/src/debug/AndroidManifest.xml',
    ]) {
      const androidPlan = analyzeChangeImpact([androidFile], { tier: 'pr' });
      expect(androidPlan.checks.map((c) => c.id), `${androidFile} should trigger verify-android-docker-web`).toContain('verify-android-docker-web');
      expect(androidPlan.checks.map((c) => c.id)).not.toContain('verify-ios-docker-web');
    }
  });

  it('sanitizes gateEnv, reports all missing requirements, and resolves sequential check dependencies', () => {
    const env = buildGateEnv(
      { PATH: '/usr/bin', PTTBBS_PROFILE: 'nest', PTT_DOCKER_BBS_PROFILE: 'nest', VITE_OUT_DIR: 'dist-custom' },
      { android: { sdk: '/sdk', java: '/jdk' }, docker: { bin: '/opt/homebrew/bin/docker' } },
    );
    expect(env.PTTBBS_PROFILE).toBeUndefined();
    expect(env.PTT_DOCKER_BBS_PROFILE).toBeUndefined();
    expect(env.VITE_OUT_DIR).toBeUndefined();
    expect(env.ANDROID_HOME).toBe('/sdk');
    expect(env.JAVA_HOME).toBe('/jdk');
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin');

    const doctorNone = {
      chrome: { ready: false },
      xcode: { ready: false },
      android: { ready: true },
      docker: { ready: false, pttbbsRunning: false },
    };
    const iosDockerCheck = { id: 'verify-ios-docker-web', requires: ['xcode', 'docker'] };
    const missingBoth = checkAvailability(iosDockerCheck, doctorNone, {});
    expect(missingBoth.status).toBe('SKIPPED_UNAVAILABLE');
    expect(missingBoth.note).toContain('Xcode/iOS Simulator');
    expect(missingBoth.note).toContain('Docker daemon');
    expect(checkAvailability(iosDockerCheck, doctorNone, { skipDocker: true }).status).toBe('SKIPPED_FLAG');
    expect(checkAvailability(iosDockerCheck, doctorNone, { skipNative: true }).status).toBe('SKIPPED_FLAG');

    // build-web-server failure skips fullstack --skip-build, but not standalone fullstack builds.
    const failedBuild = new Map([['build-web-server', 'FAIL']]);
    expect(resolveSequentialCheck({ id: 'bbs-docker-fullstack-classic', cmd: 'node x --skip-build' }, failedBuild).skip).toBe(true);
    expect(resolveSequentialCheck({ id: 'bbs-docker-fullstack-classic', cmd: 'node x' }, failedBuild).skip).toBe(false);

    // Docker triage rewrites --dir to only passing parent subdirs (0, 1, or 2 parents).
    const triage = { id: 'ui-triage-ios-docker', cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/verify-ios-docker --strict' };
    expect(resolveSequentialCheck(triage, new Map([['verify-ios-docker-web', 'FAIL']])).skip).toBe(true);
    const onePass = resolveSequentialCheck(
      triage,
      new Map([['verify-ios-docker-web', 'PASS'], ['verify-ios-docker-nest', 'FAIL']]),
    );
    expect(onePass.skip).toBe(false);
    expect(onePass.check.cmd).toContain('--dir artifacts/verify-ios-docker/web --strict');
    const twoPass = resolveSequentialCheck(
      triage,
      new Map([['verify-ios-docker-web', 'PASS'], ['verify-ios-docker-nest', 'PASS']]),
    );
    expect(twoPass.skip).toBe(false);
    expect(twoPass.check.cmd).toContain('--dir artifacts/verify-ios-docker/web,artifacts/verify-ios-docker/nest --strict');

    // Docker profile build downgrades to :up* once that profile built cleanly in the same run.
    const dockerCheck = { id: 'bbs-docker-classic', dockerProfile: 'classic', cmd: 'PTTBBS_PROFILE=classic npm run bbs:docker:build && true' };
    expect(resolveSequentialCheck(dockerCheck, new Map(), new Set()).check.cmd).toContain('npm run bbs:docker:build');
    expect(resolveSequentialCheck(dockerCheck, new Map(), new Set(['classic'])).check.cmd).toContain('npm run bbs:docker:up');
    const webCheck = { id: 'verify-ios-docker-web', dockerProfile: 'web', cmd: 'PTTBBS_PROFILE=classic npm run bbs:docker:build:web && true' };
    expect(resolveSequentialCheck(webCheck, new Map(), new Set(['web'])).check.cmd).toContain('npm run bbs:docker:up:web');
  });

  it('keeps store-dce scan fail-closed and native-verify.yml android-emu script single-line POSIX sh', () => {
    const plan = analyzeChangeImpact([], { tier: 'release' });
    const storeCmd = plan.checks.find((c) => c.id === 'store-dce').cmd;
    // Extract the first checkDistBundle fragment and confirm it fails when dist/ is missing,
    // fails when a forbidden token exists, and passes when dist/ has only clean files (incl. literal-dot non-match).
    const fragment = storeCmd.split(' && ').slice(1, 3).join(' && ');
    const emptyDir = mkdtempSync(join(tmpdir(), 'minptt-dce-test-'));
    tempDirs.push(emptyDir);
    expect(spawnSync('/bin/sh', ['-c', fragment], { cwd: emptyDir }).status).not.toBe(0);

    mkdirSync(join(emptyDir, 'dist'), { recursive: true });
    writeFileSync(join(emptyDir, 'dist/index.html'), '<html></html>');
    writeFileSync(join(emptyDir, 'dist/app.js'), 'const x = "apiXgithubXcom";');
    expect(spawnSync('/bin/sh', ['-c', fragment], { cwd: emptyDir }).status).toBe(0);

    writeFileSync(join(emptyDir, 'dist/app.js'), 'const x = "MINPTT_NATIVE_SMOKE_SHOT:";');
    expect(spawnSync('/bin/sh', ['-c', fragment], { cwd: emptyDir }).status).toBe(1);

    writeFileSync(join(emptyDir, 'dist/app.js'), 'const x = "https://api.github.com/x";');
    expect(spawnSync('/bin/sh', ['-c', fragment], { cwd: emptyDir }).status).toBe(1);

    // reactivecircus/android-emulator-runner executes each line of `script:` in its own `sh -c`.
    const wf = readFileSync(join(REPO_ROOT, '.github/workflows/native-verify.yml'), 'utf8');
    const scriptMatch = wf.match(/script:\s*\|\n((?:            .*\n)+)/);
    expect(scriptMatch).toBeTruthy();
    for (const rawLine of scriptMatch[1].split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const check = spawnSync('/bin/sh', ['-n', '-c', line], { encoding: 'utf8' });
      expect(check.status, `Invalid standalone sh line in native-verify.yml: ${line}\n${check.stderr}`).toBe(0);
    }
  });

  it('reads diff coverage for touched files and flags files below 70% lines', () => {
    const repo = makeGitRepo();
    mkdirSync(join(repo, 'coverage'), { recursive: true });
    const goodPath = join(repo, 'src/good.ts');
    const lowPath = join(repo, 'src/low.ts');
    writeFileSync(
      join(repo, 'coverage/coverage-summary.json'),
      JSON.stringify({
        total: {
          lines: { total: 100, covered: 88, pct: 88 },
          statements: { total: 100, covered: 88, pct: 88 },
          branches: { total: 50, covered: 41, pct: 82 },
          functions: { total: 20, covered: 18, pct: 90 },
        },
        [goodPath]: { lines: { total: 10, covered: 9, pct: 90 }, branches: { pct: 80 }, functions: { pct: 100 } },
        [lowPath]: { lines: { total: 20, covered: 10, pct: 50 }, branches: { pct: 40 }, functions: { pct: 50 } },
      }),
    );

    const cov = readDiffCoverage(['src/good.ts', 'src/low.ts', 'src/low.test.ts', 'docs/a.md'], repo);
    expect(cov.touched).toHaveLength(2);
    expect(cov.lowCoverageTouched.map((f) => f.file)).toEqual(['src/low.ts']);
  });

  it('formats a readable Markdown receipt preserving PASS vs SKIPPED_UNAVAILABLE separation', () => {
    const md = formatReceiptMarkdown({
      generatedAt: '2027-01-01T04:00:00.000Z',
      git: { branch: 'main', head: 'abc1234', dirtyFiles: 0 },
      tier: 'pr',
      baseRef: 'origin/main',
      changedFiles: ['src/bbs/session.ts'],
      categories: ['bbs'],
      overall: 'PASS_WITH_SKIPPED',
      results: [
        { id: 'unit-tests', label: 'Vitest', status: 'PASS', ms: 6200, reason: 'src modified' },
        { id: 'bbs-docker-classic', label: 'Docker pttbbs', status: 'SKIPPED_UNAVAILABLE', note: 'no docker' },
      ],
      hygiene: { ok: true, issues: [] },
      coverage: null,
      bbsChecklistRequired: true,
      manualQaTags: ['T0-3'],
      humanOnlyNotes: ['Verify 1 manual write flow.'],
    });
    expect(md).toContain('PASS_WITH_SKIPPED');
    expect(md).toContain('SKIPPED_UNAVAILABLE');
    expect(md).toContain('docs/bbs-verification-checklist.md');
    expect(md).toContain('T0-3');
  });
});

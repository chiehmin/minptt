import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatReceiptMarkdown, getChangedFiles, readDiffCoverage, runHygieneChecks } from './verify-gate.mjs';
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

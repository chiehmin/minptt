import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  composeContactSheets,
  composeDiffTriptych,
  detectBlankScreen,
  detectRepeatedHorizontalBands,
  diffImages,
  triageDirectory,
} from './ai-ui-triage.mjs';
import { analyzeChangeImpact, matchesScreenshotScope } from './lib/change-impact.mjs';
import { decodePng, drawText, encodePng, fillRect, resizeRgba } from './lib/png-codec.mjs';

const tempDirs = [];
function makeTempDir() {
  const d = mkdtempSync(join(tmpdir(), 'minptt-triage-test-'));
  tempDirs.push(d);
  return d;
}

function makeCanvas(width, height, bg = [11, 15, 23, 255]) {
  const img = { width, height, rgba: new Uint8Array(width * height * 4) };
  fillRect(img, 0, 0, width, height, bg);
  return img;
}

function paintRichCard(img, y, seed, label) {
  fillRect(img, 16, y, img.width - 32, 92, [23, 31, 46, 255]);
  // Deterministic varied horizontal & vertical texture resembling text lines and icons
  for (let row = 8; row < 82; row++) {
    for (let x = 28; x < img.width - 28; x++) {
      const h = ((x * 73856093) ^ ((row + seed * 31) * 19349663) ^ (seed * 83492791)) >>> 0;
      if (row % 3 !== 0 && (h & 7) === 0) {
        const i = ((y + row) * img.width + x) * 4;
        img.rgba[i] = 180 + (h & 63);
        img.rgba[i + 1] = 190 + ((h >>> 6) & 63);
        img.rgba[i + 2] = 210 + ((h >>> 12) & 45);
        img.rgba[i + 3] = 255;
      }
    }
  }
  drawText(img, label, 30, y + 14, 2, [248, 250, 252, 255]);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('png-codec', () => {
  it('round-trips RGBA images cleanly and preserves pixel values', () => {
    const src = makeCanvas(64, 48, [12, 34, 56, 255]);
    fillRect(src, 8, 10, 20, 14, [200, 120, 40, 255]);
    drawText(src, 'A1', 12, 12, 2, [255, 255, 255, 255]);
    const buf = encodePng(src.width, src.height, src.rgba);
    const decoded = decodePng(buf);
    expect(decoded.width).toBe(64);
    expect(decoded.height).toBe(48);
    expect(Buffer.from(decoded.rgba).equals(Buffer.from(src.rgba))).toBe(true);
  });

  it('downscales cleanly with box averaging', () => {
    const src = makeCanvas(20, 20, [0, 0, 0, 255]);
    fillRect(src, 0, 0, 10, 20, [200, 100, 50, 255]);
    const dst = resizeRgba(src, 2, 2);
    expect(dst.width).toBe(2);
    expect(dst.rgba[0]).toBe(200);
    expect(dst.rgba[4]).toBe(0);
  });
});

describe('ai-ui-triage Tier 1 detectors', () => {
  it('flags blank/solid screens and accepts rich UI screens', () => {
    const blank = makeCanvas(390, 844, [255, 255, 255, 255]);
    expect(detectBlankScreen(blank).blank).toBe(true);

    const rich = makeCanvas(390, 844, [11, 15, 23, 255]);
    paintRichCard(rich, 100, 1, 'HOT 01');
    paintRichCard(rich, 210, 2, 'HOT 02');
    expect(detectBlankScreen(rich).blank).toBe(false);
  });

  it('detects synthetic Skia tile-aliased repeated horizontal bands without false-positiving on distinct cards', () => {
    const clean = makeCanvas(390, 844, [11, 15, 23, 255]);
    for (let k = 0; k < 6; k++) {
      paintRichCard(clean, 80 + k * 116, k + 1, `ROW ${k + 1}`);
    }
    expect(detectRepeatedHorizontalBands(clean)).toHaveLength(0);

    // Stamp the exact same rich card at y=100 and y=420 (simulates Android WebView Skia duplication).
    const broken = makeCanvas(390, 844, [11, 15, 23, 255]);
    paintRichCard(broken, 100, 42, 'PTT ACCOUNT');
    paintRichCard(broken, 240, 7, 'OTHER SECTION');
    paintRichCard(broken, 420, 42, 'PTT ACCOUNT');
    const bands = detectRepeatedHorizontalBands(broken);
    expect(bands.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(bands[0].distance - 320)).toBeLessThanOrEqual(2);
    expect(bands[0].height).toBeGreaterThanOrEqual(60);
  });

  it('ignores status-bar clock changes during pixel diff and reports real interior diffs', () => {
    const base = makeCanvas(200, 400, [11, 15, 23, 255]);
    const clockOnly = makeCanvas(200, 400, [11, 15, 23, 255]);
    fillRect(clockOnly, 10, 4, 80, 14, [255, 255, 255, 255]); // inside top 6%
    expect(diffImages(base, clockOnly, { ignoreTopPct: 0.06 }).changed).toBe(false);
    expect(diffImages(base, clockOnly, { ignoreTopPct: 0 }).changed).toBe(true);

    const moved = makeCanvas(200, 400, [11, 15, 23, 255]);
    fillRect(moved, 40, 150, 60, 40, [16, 185, 129, 255]);
    const res = diffImages(base, moved, { ignoreTopPct: 0.06, buildDiffOverlay: true });
    expect(res.changed).toBe(true);
    expect(res.bbox).toEqual({ x: 40, y: 150, w: 60, h: 40 });
    expect(res.diffRgba).not.toBeNull();

    const tri = composeDiffTriptych(base, moved, res.diffRgba, 'A1');
    expect(tri.width).toBeGreaterThan(900);
  });

  it('packs only escalated screenshots into contact sheets and tracks token savings', () => {
    const root = makeTempDir();
    const baseDir = join(root, 'base');
    const currDir = join(root, 'curr');
    mkdirSync(baseDir);
    mkdirSync(currDir);

    const clean1 = makeCanvas(300, 600);
    paintRichCard(clean1, 90, 1, 'ONE');
    paintRichCard(clean1, 240, 2, 'TWO');
    const clean2 = makeCanvas(300, 600);
    paintRichCard(clean2, 90, 3, 'THREE');
    paintRichCard(clean2, 240, 4, 'FOUR');
    const changed = makeCanvas(300, 600);
    paintRichCard(changed, 90, 3, 'THREE');
    paintRichCard(changed, 240, 99, 'MODIFIED');
    const blank = makeCanvas(300, 600, [255, 255, 255, 255]);

    writeFileSync(join(baseDir, '01-same.png'), encodePng(300, 600, clean1.rgba));
    writeFileSync(join(currDir, '01-same.png'), encodePng(300, 600, clean1.rgba));
    writeFileSync(join(baseDir, '02-changed.png'), encodePng(300, 600, clean2.rgba));
    writeFileSync(join(currDir, '02-changed.png'), encodePng(300, 600, changed.rgba));
    writeFileSync(join(currDir, '03-blank.png'), encodePng(300, 600, blank.rgba));

    const report = triageDirectory({ dirs: [currDir], baselineDir: baseDir, triptychs: true });
    expect(report.counts.total).toBe(3);
    expect(report.counts.unchanged).toBe(1);
    expect(report.counts.changed).toBe(1);
    expect(report.counts.flagged).toBe(1);
    expect(report.counts.sheets).toBe(1);
    expect(report.counts.triptychs).toBe(1);
    expect(report.tokenEstimate.savedPct).toBeGreaterThan(70);

    const extraSheets = composeContactSheets(
      Array.from({ length: 7 }, (_, i) => ({
        relName: `p${i}.png`,
        file: `/tmp/p${i}.png`,
        status: 'new',
        anomalies: [],
        diff: null,
        img: clean1,
      })),
    );
    expect(extraSheets).toHaveLength(2);
  });

  it('catches odd-pixel vertical offsets on tall (>1400px) Retina shots and isolates multi-dir baselines', () => {
    const tall = makeCanvas(390, 1600, [11, 15, 23, 255]);
    // 130px-tall duplicated band shifted by an odd physical pixel delta (401px)
    paintRichCard(tall, 120, 55, 'TOP PART');
    paintRichCard(tall, 190, 56, 'BOT PART');
    paintRichCard(tall, 521, 55, 'TOP PART');
    paintRichCard(tall, 591, 56, 'BOT PART');
    const bands = detectRepeatedHorizontalBands(tall);
    expect(bands.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(bands[0].distance - 401)).toBeLessThanOrEqual(1);

    // Multi-dir baseline isolation + unsupported PNG tracking + missing dir tracking
    const root = makeTempDir();
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    const base = join(root, 'base');
    mkdirSync(join(base, 'a'), { recursive: true });
    mkdirSync(join(base, 'b'), { recursive: true });
    mkdirSync(dirA);
    mkdirSync(dirB);
    const imgA = makeCanvas(300, 600);
    paintRichCard(imgA, 100, 1, 'DIR A');
    paintRichCard(imgA, 240, 2, 'DIR A2');
    const imgB = makeCanvas(300, 600);
    paintRichCard(imgB, 100, 3, 'DIR B');
    paintRichCard(imgB, 240, 4, 'DIR B2');
    writeFileSync(join(dirA, '01.png'), encodePng(300, 600, imgA.rgba));
    writeFileSync(join(dirB, '01.png'), encodePng(300, 600, imgB.rgba));
    writeFileSync(join(dirA, 'broken.png'), Buffer.from('not-a-png'));
    writeFileSync(join(base, 'a', '01.png'), encodePng(300, 600, imgA.rgba));
    writeFileSync(join(base, 'b', '01.png'), encodePng(300, 600, imgB.rgba));

    const res = triageDirectory({ dirs: [dirA, dirB, join(root, 'missing')], baselineDir: base });
    expect(res.counts.unchanged).toBe(2);
    expect(res.counts.unsupported).toBe(1);
    expect(res.missingDirs).toHaveLength(1);
    const bad = res.items.find((i) => i.status === 'unsupported');
    expect(bad?.rel).toBe('broken.png');
  });
});

describe('change-impact mapper', () => {
  it('selects narrow checks for docs-only changes and full checks for native/BBS edits', () => {
    const docsPlan = analyzeChangeImpact(['docs/manual-qa.md']);
    expect(docsPlan.checks).toHaveLength(0);
    expect(docsPlan.bbsChecklistRequired).toBe(false);

    const searchPlan = analyzeChangeImpact(['src/components/Articles/BoardSearchSheet.tsx']);
    expect(searchPlan.checks.map((c) => c.id)).toContain('verify-ui');
    expect(searchPlan.checks.map((c) => c.id)).not.toContain('verify-ios');
    expect(matchesScreenshotScope('mobile-board-search-sheet-dark.png', searchPlan.screenshotScope)).toBe(true);
    expect(matchesScreenshotScope('mobile-mail-dark.png', searchPlan.screenshotScope)).toBe(false);

    const iosPlan = analyzeChangeImpact(['ios/App/App/PttNativePlugin+WebSocket.swift']);
    expect(iosPlan.bbsChecklistRequired).toBe(true);
    expect(iosPlan.checks.map((c) => c.id)).toContain('verify-ios');
    expect(iosPlan.checks.map((c) => c.id)).not.toContain('verify-android');

    const bbsPlan = analyzeChangeImpact(['src/bbs/session.ts']);
    expect(bbsPlan.bbsChecklistRequired).toBe(true);
    expect(bbsPlan.checks.map((c) => c.id)).toContain('bbs-docker-classic');
    expect(bbsPlan.manualQaTags).toContain('T0-3');

    const updatePlan = analyzeChangeImpact(['src/lib/update/config.ts']);
    expect(updatePlan.storeDceRequired).toBe(true);
    expect(updatePlan.checks.map((c) => c.id)).toContain('store-dce');
    expect(updatePlan.checks.map((c) => c.id)).toContain('version-check');
  });
});

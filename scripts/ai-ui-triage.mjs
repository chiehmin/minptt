#!/usr/bin/env node
// Tier 1 / Tier 2 token-efficient AI UI screenshot triage & contact-sheet builder.
//
// Zero external npm dependencies (uses `scripts/lib/png-codec.mjs` built on `node:zlib`,
// with optional `ffmpeg` fallback only for 16-bit or interlaced PNGs).
//
// What it does:
//   - Tier 1 (0 AI vision tokens):
//       1. `blank-or-solid`: catches white/black/flat screens & ErrorBoundary blanks.
//       2. `repeated-horizontal-band`: catches WebView GPU/Skia tile-aliasing bugs
//          (e.g. a real textured section duplicated verbatim further down the screen)
//          while ignoring solid backgrounds, hairline dividers, and uniform strips.
//       3. `pixel-diff` vs `--baseline <dir>`: skips unchanged PNGs completely and
//          records change ratio + bounding box (ignoring optional dynamic status-bar
//          and home-indicator strips on native iOS/Android screenshots).
//   - Tier 2 (minimal vision tokens, ~10-50x savings):
//       Packs ONLY `flagged | changed | new | unsupported` (optionally scoped by
//       `--diff-base <git-ref>` or `--files`) into compact labeled contact sheets
//       (`A1`, `A2`, ...) readable at `MediaResolution: "medium"` in a single
//       `read_file` call, plus optional `BEFORE | AFTER | DIFF` triptychs.
//
// Usage:
//   node scripts/ai-ui-triage.mjs --dir artifacts/ui-verify --out artifacts/ui-triage --strict
//   node scripts/ai-ui-triage.mjs --dir artifacts/ui-verify --baseline artifacts/ui-verify-before --triptychs
//   node scripts/ai-ui-triage.mjs --dir artifacts/ui-verify --diff-base origin/main
//   node scripts/ai-ui-triage.mjs --dir artifacts/verify-android --ignore-top-pct 0.055 --ignore-bottom-pct 0.03 --strict

import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeChangeImpact, matchesScreenshotScope } from './lib/change-impact.mjs';
import {
  blitRgba,
  decodePng,
  drawText,
  encodePng,
  fillRect,
  resizeRgba,
  strokeRect,
} from './lib/png-codec.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

// Approximate vision-token cost per `read_file` image (used strictly for relative reporting).
const EST_NAIVE_TOKENS_PER_SHOT = 1_600;
const EST_SHEET_TOKENS_MEDIUM = 400;
const EST_TRIPTYCH_TOKENS_MEDIUM = 450;

function lumaAt(rgba, idx) {
  return (77 * rgba[idx] + 150 * rgba[idx + 1] + 29 * rgba[idx + 2]) >>> 8;
}

/**
 * Detect blank, solid-color, or nearly featureless screens (ignoring optional top/bottom
 * status-bar/home-indicator strips).
 */
export function detectBlankScreen(img, opts = {}) {
  const { width, height, rgba } = img;
  const ignoreTop = Math.floor(height * (opts.ignoreTopPct ?? 0.06));
  const ignoreBottom = Math.floor(height * (opts.ignoreBottomPct ?? 0.04));
  const y0 = Math.min(height - 1, Math.max(0, ignoreTop));
  const y1 = Math.max(y0 + 1, height - ignoreBottom);
  const stepX = Math.max(1, Math.floor(width / 120));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 160));

  let n = 0;
  let sum = 0;
  let sumSq = 0;
  const buckets = new Map();
  let maxBucket = 0;

  for (let y = y0; y < y1; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4;
      const lum = lumaAt(rgba, i);
      sum += lum;
      sumSq += lum * lum;
      const key = ((rgba[i] >>> 4) << 8) | ((rgba[i + 1] >>> 4) << 4) | (rgba[i + 2] >>> 4);
      const count = (buckets.get(key) || 0) + 1;
      buckets.set(key, count);
      if (count > maxBucket) maxBucket = count;
      n++;
    }
  }
  if (n === 0) return { blank: true, stddev: 0, dominantRatio: 1 };
  const mean = sum / n;
  const variance = Math.max(0, sumSq / n - mean * mean);
  const stddev = Math.sqrt(variance);
  const dominantRatio = maxBucket / n;
  const blank = stddev < 2.0 || dominantRatio >= 0.996;
  return {
    blank,
    stddev: Number(stddev.toFixed(2)),
    dominantRatio: Number(dominantRatio.toFixed(4)),
    uniqueBuckets: buckets.size,
  };
}

/**
 * Detect verbatim duplicated textured horizontal bands separated vertically (the signature
 * of WebView Skia/GPU tile aliasing, e.g. a section card stamped 2-3x down a Settings pane).
 *
 * Uses strict full-width RGB MAE and horizontal-texture/complexity gating so uniform card
 * backgrounds, hairline dividers, skeleton bars, repeated radio/toggle icons, and solid
 * margins do NOT trigger false positives.
 */
export function detectRepeatedHorizontalBands(img, opts = {}) {
  const { width, height, rgba } = img;
  if (width < 120 || height < 240) return [];

  const ignoreTop = Math.floor(height * (opts.ignoreTopPct ?? 0.06));
  const ignoreBottom = Math.floor(height * (opts.ignoreBottomPct ?? 0.04));
  const yStart = Math.max(0, ignoreTop);
  const yEnd = Math.min(height, height - ignoreBottom);
  const xStart = Math.floor(width * 0.04);
  const xEnd = Math.ceil(width * 0.96);
  const spanW = xEnd - xStart;
  if (spanW < 80 || yEnd - yStart < 120) return [];

  const cols = 64;
  const colStep = spanW / cols;
  const rowSig = new Uint8Array(height * cols);
  const rowTextured = new Uint8Array(height);
  const rowHash = new Uint32Array(height);
  const rowBucket = new Int32Array(height).fill(-1);

  for (let y = yStart; y < yEnd; y++) {
    const base = y * cols;
    let prevL = 0;
    let activity = 0;
    let transitions = 0;
    let minL = 255;
    let maxL = 0;
    let leftActive = cols;
    let rightActive = -1;
    let h = 2166136261 >>> 0;

    // Sample bg estimate from edges of this row
    const edgeL =
      (lumaAt(rgba, (y * width + xStart) * 4) + lumaAt(rgba, (y * width + (xEnd - 1)) * 4)) >>> 1;

    for (let c = 0; c < cols; c++) {
      const sx = Math.min(width - 1, Math.floor(xStart + (c + 0.5) * colStep));
      const lum = lumaAt(rgba, (y * width + sx) * 4);
      rowSig[base + c] = lum;
      if (lum < minL) minL = lum;
      if (lum > maxL) maxL = lum;
      if (Math.abs(lum - edgeL) >= 16) {
        if (c < leftActive) leftActive = c;
        if (c > rightActive) rightActive = c;
      }
      if (c > 0) {
        const diff = Math.abs(lum - prevL);
        activity += diff;
        if (diff >= 12) transitions++;
      }
      prevL = lum;
      const q = lum >>> 4;
      h = Math.imul(h ^ q, 16777619) >>> 0;
    }

    // Must contain real horizontal visual detail (text/icons), not a flat bar or 2-edge divider.
    const activeWidthCols = rightActive >= leftActive ? rightActive - leftActive + 1 : 0;
    if (maxL - minL >= 28 && transitions >= 5 && activity >= 140 && activeWidthCols >= 10) {
      rowTextured[y] = 1;
      rowHash[y] = h;
      rowBucket[y] = h & 0x3fff;
    }
  }

  // Group candidate textured rows by quantized hash (always stride 1 so odd-pixel vertical
  // offsets on Retina/mobile shots are never missed; flat rows are already filtered out).
  const minBandH = opts.minBandHeightPx ?? Math.max(44, Math.round(height * 0.055));
  const minDist = opts.minDistancePx ?? Math.max(minBandH + 16, Math.round(height * 0.07));
  const maxMae = opts.maxMae ?? 2.2;
  const minTexturedRows = opts.minTexturedRows ?? Math.max(10, Math.round(minBandH * 0.22));

  const bucketMap = new Map();
  for (let y = yStart; y < yEnd; y++) {
    if (!rowTextured[y]) continue;
    const key = rowHash[y];
    let list = bucketMap.get(key);
    if (!list) {
      list = [];
      bucketMap.set(key, list);
    }
    list.push(y);
  }

  // Quick exact-row RGB MAE helper across dense horizontal samples.
  const verifySamples = 96;
  const verifyStep = spanW / verifySamples;
  const rowMae = (y1, y2) => {
    let total = 0;
    for (let s = 0; s < verifySamples; s++) {
      const sx = Math.min(width - 1, Math.floor(xStart + (s + 0.5) * verifyStep));
      const i1 = (y1 * width + sx) * 4;
      const i2 = (y2 * width + sx) * 4;
      total +=
        Math.abs(rgba[i1] - rgba[i2]) +
        Math.abs(rgba[i1 + 1] - rgba[i2 + 1]) +
        Math.abs(rgba[i1 + 2] - rgba[i2 + 2]);
    }
    return total / (verifySamples * 3);
  };

  // Deduplicate candidate offsets (delta = y2 - y1) by tracking already-verified `(delta, y)` runs.
  const seenDeltaRuns = new Map();
  const findings = [];

  for (const list of bucketMap.values()) {
    if (list.length < 2 || list.length > 48) continue;
    for (let a = 0; a < list.length; a++) {
      const y1 = list[a];
      for (let b = a + 1; b < list.length; b++) {
        const y2 = list[b];
        const delta = y2 - y1;
        if (delta < minDist) continue;
        if (y1 - yStart + (yEnd - y2) < minBandH) continue;

        let ranges = seenDeltaRuns.get(delta);
        if (ranges && ranges.some(([r0, r1]) => y1 >= r0 && y1 <= r1)) continue;

        if (rowMae(y1, y2) > maxMae) continue;

        // Expand upward and downward to find the full contiguous duplicated band.
        let top = y1;
        let bot = y1;
        while (top > yStart && rowMae(top - 1, top - 1 + delta) <= maxMae) top--;
        while (bot + 1 + delta < yEnd && rowMae(bot + 1, bot + 1 + delta) <= maxMae) bot++;

        if (!ranges) {
          ranges = [];
          seenDeltaRuns.set(delta, ranges);
        }
        ranges.push([top, bot]);

        // Trim flat/untextured margins from both ends so we only measure duplicated textured height.
        let tTop = top;
        let tBot = bot;
        while (tTop <= tBot && !rowTextured[tTop]) tTop++;
        while (tBot >= tTop && !rowTextured[tBot]) tBot--;
        const bandH = tBot - tTop + 1;
        if (bandH < minBandH) continue;

        let texturedCount = 0;
        const distinctRowHashes = new Set();
        for (let y = tTop; y <= tBot; y++) {
          if (rowTextured[y]) {
            texturedCount++;
            distinctRowHashes.add(rowHash[y]);
          }
        }
        // Require genuinely varied vertical content (not a solid pattern or identical 2-row repeating stripe).
        if (texturedCount < minTexturedRows || distinctRowHashes.size < 8) continue;

        // Confirm tight full-width RGB match (no single column chunk diverged, e.g. different row labels on left with identical icons on right).
        let sumMae = 0;
        let worstMae = 0;
        let checks = 0;
        const fullStep = Math.max(1, Math.floor(bandH / 24));
        for (let y = tTop; y <= tBot; y += fullStep) {
          const m = rowMae(y, y + delta);
          sumMae += m;
          if (m > worstMae) worstMae = m;
          checks++;
        }
        const avgMae = checks > 0 ? sumMae / checks : 99;
        if (avgMae <= maxMae && worstMae <= maxMae * 1.5) {
          findings.push({
            y1: tTop,
            y2: tTop + delta,
            height: bandH,
            distance: delta,
            texturedRows: texturedCount,
            mae: Number(avgMae.toFixed(2)),
          });
          if (findings.length >= 4) return findings;
        }
      }
    }
  }

  return findings;
}

/**
 * Compute pixel diff between `base` and `curr` images, ignoring optional top/bottom
 * dynamic strips (e.g. OS status bar clock & home indicator).
 */
export function diffImages(base, curr, opts = {}) {
  if (base.width !== curr.width || base.height !== curr.height) {
    return {
      changed: true,
      sizeMismatch: true,
      baseSize: `${base.width}x${base.height}`,
      currSize: `${curr.width}x${curr.height}`,
      changedPixels: curr.width * curr.height,
      totalPixels: curr.width * curr.height,
      ratio: 1,
      bbox: { x: 0, y: 0, w: curr.width, h: curr.height },
      diffRgba: null,
    };
  }
  const { width, height } = curr;
  const ignoreTop = Math.floor(height * (opts.ignoreTopPct ?? 0));
  const ignoreBottom = Math.floor(height * (opts.ignoreBottomPct ?? 0));
  const y0 = Math.max(0, ignoreTop);
  const y1 = Math.max(y0 + 1, height - ignoreBottom);
  const threshold = opts.channelThreshold ?? 8;
  const minDiffRatio = opts.minDiffRatio ?? 0.0008;
  const buildDiffOverlay = Boolean(opts.buildDiffOverlay);
  const diffRgba = buildDiffOverlay ? new Uint8Array(width * height * 4) : null;

  let changedPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  if (diffRgba) {
    // Dim the unchanged base image so magenta diff pixels pop clearly.
    for (let i = 0; i < curr.rgba.length; i += 4) {
      diffRgba[i] = curr.rgba[i] >>> 2;
      diffRgba[i + 1] = curr.rgba[i + 1] >>> 2;
      diffRgba[i + 2] = curr.rgba[i + 2] >>> 2;
      diffRgba[i + 3] = 255;
    }
  }

  for (let y = y0; y < y1; y++) {
    let i = y * width * 4;
    for (let x = 0; x < width; x++) {
      const dr = Math.abs(base.rgba[i] - curr.rgba[i]);
      const dg = Math.abs(base.rgba[i + 1] - curr.rgba[i + 1]);
      const db = Math.abs(base.rgba[i + 2] - curr.rgba[i + 2]);
      const delta = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
      if (delta > threshold) {
        changedPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (diffRgba) {
          diffRgba[i] = 244;
          diffRgba[i + 1] = 63;
          diffRgba[i + 2] = 165;
          diffRgba[i + 3] = 255;
        }
      }
      i += 4;
    }
  }

  const totalPixels = width * (y1 - y0);
  const ratio = totalPixels > 0 ? changedPixels / totalPixels : 0;
  const changed = ratio >= minDiffRatio;
  return {
    changed,
    sizeMismatch: false,
    changedPixels,
    totalPixels,
    ratio: Number(ratio.toFixed(5)),
    bbox: maxX >= minX ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null,
    diffRgba: diffRgba ? { width, height, rgba: diffRgba } : null,
  };
}

function tryDecodePngWithFallback(filePath) {
  const buf = readFileSync(filePath);
  try {
    return decodePng(buf);
  } catch (err) {
    if (err?.code !== 'UNSUPPORTED_PNG') throw err;
    const tmp = mkdtempSync(join(tmpdir(), 'minptt-png-conv-'));
    const outPath = join(tmp, 'converted.png');
    try {
      const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', filePath, '-pix_fmt', 'rgba', outPath], {
        stdio: 'ignore',
      });
      if (ff.status === 0 && existsSync(outPath)) {
        return decodePng(readFileSync(outPath));
      }
      throw err;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

function collectPngFiles(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  const walk = (cur) => {
    for (const entry of readdirSync(cur).sort()) {
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (extname(entry).toLowerCase() === '.png') results.push(full);
    }
  };
  walk(dir);
  return results;
}

/**
 * Compose compact labeled contact sheets from escalated triage items (only items with
 * decoded images). Splits portrait vs landscape automatically for optimal legibility.
 */
export function composeContactSheets(items, opts = {}) {
  const groups = [
    { kind: 'portrait', cols: opts.cols ?? 3, rows: opts.rows ?? 2, tileW: 340, tileH: 680, list: [] },
    { kind: 'landscape', cols: 2, rows: 2, tileW: 560, tileH: 380, list: [] },
  ];

  for (const item of items) {
    if (!item.img) continue;
    if (item.img.width > item.img.height * 1.1) groups[1].list.push(item);
    else groups[0].list.push(item);
  }

  const sheets = [];
  const pad = 12;
  const headerH = 34;

  for (const g of groups) {
    const perSheet = g.cols * g.rows;
    const sheetCount = Math.ceil(g.list.length / perSheet);
    for (let s = 0; s < sheetCount; s++) {
      const slice = g.list.slice(s * perSheet, (s + 1) * perSheet);
      const actualCols = Math.min(g.cols, slice.length);
      const actualRows = Math.ceil(slice.length / g.cols);
      const cellW = g.tileW;
      const cellH = g.tileH + headerH;
      const sheetW = pad + actualCols * (cellW + pad);
      const sheetH = pad + actualRows * (cellH + pad);
      const canvas = { width: sheetW, height: sheetH, rgba: new Uint8Array(sheetW * sheetH * 4) };
      fillRect(canvas, 0, 0, sheetW, sheetH, [15, 23, 42, 255]);

      const sheetLetter = String.fromCharCode(65 + (sheets.length % 26));
      const tiles = [];

      slice.forEach((item, idx) => {
        const col = idx % g.cols;
        const row = Math.floor(idx / g.cols);
        const cx = pad + col * (cellW + pad);
        const cy = pad + row * (cellH + pad);
        const code = `${sheetLetter}${idx + 1}`;
        item.tileCode = code;

        const isFlagged = item.status === 'flagged';
        const isChanged = item.status === 'changed';
        const borderColor = isFlagged
          ? [239, 68, 68, 255]
          : isChanged
            ? [245, 158, 11, 255]
            : [56, 189, 248, 255];

        fillRect(canvas, cx, cy, cellW, cellH, [30, 41, 59, 255]);
        fillRect(canvas, cx, cy, cellW, headerH, isFlagged ? [127, 29, 29, 255] : [30, 41, 59, 255]);

        const tag = isFlagged
          ? `${code} ${item.anomalies.map((a) => a.kind.toUpperCase().slice(0, 5)).join('+')}`
          : isChanged
            ? `${code} DIFF ${(item.diff.ratio * 100).toFixed(1)}%`
            : `${code} ${item.status.toUpperCase()}`;
        const shortName = item.relName.replace(/\.png$/i, '').slice(-22);
        drawText(canvas, tag.slice(0, 26), cx + 8, cy + 6, 2, [248, 250, 252, 255]);
        drawText(canvas, shortName, cx + 8, cy + 20, 1, [148, 163, 184, 255]);

        // Fit image inside (cellW, g.tileH) preserving aspect ratio.
        const scale = Math.min(g.tileW / item.img.width, g.tileH / item.img.height);
        const dw = Math.max(1, Math.round(item.img.width * scale));
        const dh = Math.max(1, Math.round(item.img.height * scale));
        const ox = cx + Math.floor((g.tileW - dw) / 2);
        const oy = cy + headerH + Math.floor((g.tileH - dh) / 2);
        const thumb = resizeRgba(item.img, dw, dh);
        blitRgba(canvas, thumb, ox, oy);

        // Draw highlight box for diff or repeated-band anomalies.
        if (item.diff?.bbox && !item.diff.sizeMismatch) {
          const b = item.diff.bbox;
          strokeRect(
            canvas,
            ox + b.x * scale,
            oy + b.y * scale,
            Math.max(4, b.w * scale),
            Math.max(4, b.h * scale),
            2,
            [244, 63, 165, 255],
          );
        }
        for (const a of item.anomalies) {
          if (a.kind === 'repeated-horizontal-band' && a.detail) {
            strokeRect(canvas, ox + 2, oy + a.detail.y1 * scale, dw - 4, Math.max(4, a.detail.height * scale), 2, [239, 68, 68, 255]);
            strokeRect(canvas, ox + 2, oy + a.detail.y2 * scale, dw - 4, Math.max(4, a.detail.height * scale), 2, [239, 68, 68, 255]);
          }
        }

        strokeRect(canvas, cx, cy, cellW, cellH, isFlagged ? 3 : 2, borderColor);
        tiles.push({ code, relName: item.relName, file: item.file, status: item.status });
      });

      const filename = `sheet-${String(sheets.length + 1).padStart(2, '0')}-${g.kind}.png`;
      sheets.push({ filename, kind: g.kind, width: sheetW, height: sheetH, tiles, canvas });
    }
  }
  return sheets;
}

/**
 * Compose a `BEFORE | AFTER | DIFF` side-by-side triptych for a single changed screenshot.
 */
export function composeDiffTriptych(baseImg, currImg, diffOverlay, label) {
  const tileW = currImg.width > currImg.height ? 440 : 320;
  const tileH = currImg.width > currImg.height ? 300 : 640;
  const pad = 10;
  const headerH = 28;
  const panels = [
    { title: 'BEFORE', img: baseImg },
    { title: 'AFTER', img: currImg },
    { title: 'DIFF', img: diffOverlay || currImg },
  ];
  const w = pad + panels.length * (tileW + pad);
  const h = pad + headerH + tileH + pad;
  const canvas = { width: w, height: h, rgba: new Uint8Array(w * h * 4) };
  fillRect(canvas, 0, 0, w, h, [15, 23, 42, 255]);
  panels.forEach((p, idx) => {
    const cx = pad + idx * (tileW + pad);
    const cy = pad;
    fillRect(canvas, cx, cy, tileW, headerH, [30, 41, 59, 255]);
    drawText(canvas, `${p.title} ${idx === 1 ? String(label).slice(0, 14) : ''}`, cx + 8, cy + 8, 2, [248, 250, 252, 255]);
    const scale = Math.min(tileW / p.img.width, tileH / p.img.height);
    const dw = Math.max(1, Math.round(p.img.width * scale));
    const dh = Math.max(1, Math.round(p.img.height * scale));
    blitRgba(canvas, resizeRgba(p.img, dw, dh), cx + Math.floor((tileW - dw) / 2), cy + headerH + Math.floor((tileH - dh) / 2));
    strokeRect(canvas, cx, cy, tileW, headerH + tileH, 2, idx === 2 ? [244, 63, 165, 255] : [71, 85, 105, 255]);
  });
  return canvas;
}

function getGitChangedFiles(diffBase) {
  const ref = String(diffBase || '').trim();
  if (!ref || ref.startsWith('-')) {
    throw new Error(`Invalid --diff-base ref: "${diffBase}"`);
  }
  const out = execFileSync('git', ['diff', '--name-only', ref, '--'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return [...out.split(/\r?\n/), ...untracked.split(/\r?\n/)].map((s) => s.trim()).filter(Boolean);
}

export function triageDirectory(opts) {
  const requestedDirs = opts.dirs || [];
  const missingDirs = requestedDirs.filter((d) => !existsSync(d));
  const dirs = requestedDirs.filter((d) => existsSync(d));
  const baselineDir = opts.baselineDir && existsSync(opts.baselineDir) ? opts.baselineDir : null;
  const ignoreTopPct = opts.ignoreTopPct ?? 0;
  const ignoreBottomPct = opts.ignoreBottomPct ?? 0;
  const minDiffRatio = opts.minDiffRatio ?? 0.0008;
  const impact = opts.changedFiles ? analyzeChangeImpact(opts.changedFiles) : null;

  const entries = [];
  for (const dir of dirs) {
    for (const file of collectPngFiles(dir)) {
      const rel = relative(dir, file);
      const base = basename(file);
      // Skip stale contact sheets or previous triage outputs if pointed at a parent folder.
      if (base.startsWith('sheet-') || base.startsWith('triptych-')) continue;
      const relName = dirs.length > 1 ? `${basename(dir)}/${rel}` : rel;
      entries.push({ dir, file, relName, rel, baseRel: relName });
    }
  }

  const items = [];
  for (const entry of entries) {
    const anomalies = [];
    let img = null;
    try {
      img = tryDecodePngWithFallback(entry.file);
    } catch (err) {
      items.push({
        file: entry.file,
        rel: entry.rel,
        relName: entry.relName,
        baseRel: entry.baseRel,
        status: 'unsupported',
        escalated: true,
        anomalies: [{ kind: 'decode-error', message: err?.message || String(err) }],
        diff: null,
        img: null,
      });
      continue;
    }

    const blankRes = detectBlankScreen(img, {
      ignoreTopPct: Math.max(ignoreTopPct, 0.06),
      ignoreBottomPct: Math.max(ignoreBottomPct, 0.04),
    });
    if (blankRes.blank) {
      anomalies.push({ kind: 'blank-or-solid', detail: blankRes });
    }

    const bands = detectRepeatedHorizontalBands(img, {
      ignoreTopPct: Math.max(ignoreTopPct, 0.06),
      ignoreBottomPct: Math.max(ignoreBottomPct, 0.04),
    });
    for (const b of bands) {
      anomalies.push({ kind: 'repeated-horizontal-band', detail: b });
    }

    let diff = null;
    let baseImg = null;
    let status = 'new';
    if (baselineDir) {
      const basePath = join(baselineDir, entry.baseRel);
      if (existsSync(basePath)) {
        try {
          baseImg = tryDecodePngWithFallback(basePath);
          diff = diffImages(baseImg, img, {
            ignoreTopPct,
            ignoreBottomPct,
            minDiffRatio,
            buildDiffOverlay: Boolean(opts.triptychs),
          });
          status = diff.changed ? 'changed' : 'unchanged';
        } catch {
          status = 'new';
        }
      } else {
        status = 'new';
      }
    } else if (impact && !matchesScreenshotScope(entry.relName, impact.screenshotScope)) {
      status = 'unchanged';
    }

    if (anomalies.length > 0) {
      status = 'flagged';
    }

    const escalated = status !== 'unchanged';
    items.push({
      file: entry.file,
      rel: entry.rel,
      relName: entry.relName,
      baseRel: entry.baseRel,
      width: img.width,
      height: img.height,
      status,
      escalated,
      anomalies,
      diff: diff
        ? {
            changed: diff.changed,
            sizeMismatch: diff.sizeMismatch,
            ratio: diff.ratio,
            changedPixels: diff.changedPixels,
            bbox: diff.bbox,
          }
        : null,
      _baseImg: opts.triptychs && status === 'changed' ? baseImg : null,
      _diffOverlay: opts.triptychs && status === 'changed' ? diff?.diffRgba || null : null,
      img: escalated ? img : null,
    });
  }

  let telemetry = null;
  if (opts.telemetryPath && existsSync(opts.telemetryPath)) {
    try {
      telemetry = JSON.parse(readFileSync(opts.telemetryPath, 'utf8'));
    } catch {
      telemetry = null;
    }
  }

  // Sort flagged first, then changed (largest diff first), then new, then unchanged.
  const rank = { flagged: 0, unsupported: 1, changed: 2, new: 3, unchanged: 4 };
  items.sort((a, b) => {
    const r = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
    if (r !== 0) return r;
    if (a.status === 'changed' && b.status === 'changed') {
      return (b.diff?.ratio || 0) - (a.diff?.ratio || 0);
    }
    return a.relName.localeCompare(b.relName);
  });

  const escalatedItems = items.filter((i) => i.escalated);
  const sheets = composeContactSheets(escalatedItems, { cols: opts.cols, rows: opts.rows });
  const triptychs = [];

  if (opts.triptychs) {
    for (const item of escalatedItems) {
      if (item.status === 'changed' && item._baseImg && item.img) {
        const slug = item.relName.replace(/\.png$/i, '').replace(/[^a-z0-9_-]+/gi, '_');
        triptychs.push({
          filename: `triptych-${slug}.png`,
          relName: item.relName,
          canvas: composeDiffTriptych(item._baseImg, item.img, item._diffOverlay, item.tileCode || slug),
        });
      }
    }
  }

  const counts = {
    total: items.length,
    flagged: items.filter((i) => i.status === 'flagged').length,
    unsupported: items.filter((i) => i.status === 'unsupported').length,
    changed: items.filter((i) => i.status === 'changed').length,
    new: items.filter((i) => i.status === 'new').length,
    unchanged: items.filter((i) => i.status === 'unchanged').length,
    escalated: escalatedItems.length,
    sheets: sheets.length,
    triptychs: triptychs.length,
  };

  const naiveTokens = counts.total * EST_NAIVE_TOKENS_PER_SHOT;
  const triagedTokens =
    counts.sheets * EST_SHEET_TOKENS_MEDIUM + counts.triptychs * EST_TRIPTYCH_TOKENS_MEDIUM;
  const savedPct = naiveTokens > 0 ? Number((((naiveTokens - triagedTokens) / naiveTokens) * 100).toFixed(1)) : 0;

  return {
    generatedAt: new Date().toISOString(),
    baselineUsed: Boolean(baselineDir),
    impactFiltered: Boolean(impact && !baselineDir),
    missingDirs,
    counts,
    tokenEstimate: {
      naive: naiveTokens,
      triaged: triagedTokens,
      savedPct,
    },
    telemetry,
    sheets,
    triptychs,
    items: items.map(({ img: _i, _baseImg: _b, _diffOverlay: _d, ...rest }) => rest),
  };
}

function parseArgs(argv) {
  const opts = {
    dirs: [],
    baselineDir: null,
    updateBaseline: null,
    outDir: join(REPO_ROOT, 'artifacts/ui-triage'),
    telemetryPath: null,
    diffBase: null,
    files: null,
    ignoreTopPct: 0,
    ignoreBottomPct: 0,
    minDiffRatio: 0.0008,
    cols: 3,
    rows: 2,
    triptychs: false,
    strict: false,
    force: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' && i + 1 < argv.length) {
      for (const part of argv[++i].split(',')) {
        if (part.trim()) opts.dirs.push(resolve(part.trim()));
      }
    } else if (a === '--baseline' && i + 1 < argv.length) opts.baselineDir = resolve(argv[++i]);
    else if (a === '--update-baseline' && i + 1 < argv.length) opts.updateBaseline = resolve(argv[++i]);
    else if (a === '--out' && i + 1 < argv.length) opts.outDir = resolve(argv[++i]);
    else if (a === '--telemetry' && i + 1 < argv.length) opts.telemetryPath = resolve(argv[++i]);
    else if (a === '--diff-base' && i + 1 < argv.length) opts.diffBase = argv[++i];
    else if (a === '--files' && i + 1 < argv.length) opts.files = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--ignore-top-pct' && i + 1 < argv.length) opts.ignoreTopPct = Number(argv[++i]);
    else if (a === '--ignore-bottom-pct' && i + 1 < argv.length) opts.ignoreBottomPct = Number(argv[++i]);
    else if (a === '--min-diff-ratio' && i + 1 < argv.length) opts.minDiffRatio = Number(argv[++i]);
    else if (a === '--cols' && i + 1 < argv.length) opts.cols = Math.max(1, Number(argv[++i]));
    else if (a === '--rows' && i + 1 < argv.length) opts.rows = Math.max(1, Number(argv[++i]));
    else if (a === '--triptychs') opts.triptychs = true;
    else if (a === '--strict') opts.strict = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--json') opts.json = true;
  }
  if (opts.dirs.length === 0) {
    opts.dirs.push(join(REPO_ROOT, 'artifacts/ui-verify'));
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const changedFiles = opts.files ?? (opts.diffBase ? getGitChangedFiles(opts.diffBase) : null);
  const result = triageDirectory({ ...opts, changedFiles });

  if (existsSync(opts.outDir)) {
    for (const entry of readdirSync(opts.outDir)) {
      if (/^(?:sheet-|triptych-|report\.json|summary\.md)/.test(entry)) {
        rmSync(join(opts.outDir, entry), { force: true });
      }
    }
  }
  mkdirSync(opts.outDir, { recursive: true });

  const sheetMeta = [];
  for (const s of result.sheets) {
    const outPath = join(opts.outDir, s.filename);
    writeFileSync(outPath, encodePng(s.width, s.height, s.canvas.rgba));
    sheetMeta.push({ filename: s.filename, path: outPath, kind: s.kind, width: s.width, height: s.height, tiles: s.tiles });
  }
  const triptychMeta = [];
  for (const t of result.triptychs) {
    const outPath = join(opts.outDir, t.filename);
    writeFileSync(outPath, encodePng(t.canvas.width, t.canvas.height, t.canvas.rgba));
    triptychMeta.push({ filename: t.filename, path: outPath, relName: t.relName });
  }

  const serializable = {
    generatedAt: result.generatedAt,
    baselineUsed: result.baselineUsed,
    impactFiltered: result.impactFiltered,
    counts: result.counts,
    tokenEstimate: result.tokenEstimate,
    telemetry: result.telemetry?.summary ?? null,
    sheets: sheetMeta,
    triptychs: triptychMeta,
    items: result.items,
  };
  writeFileSync(join(opts.outDir, 'report.json'), `${JSON.stringify(serializable, null, 2)}\n`, 'utf8');

  const lines = [
    '# AI UI Triage Summary',
    '',
    `- Screenshots: **${result.counts.total}** total (` +
      `**${result.counts.flagged}** flagged, **${result.counts.changed}** changed, ` +
      `**${result.counts.new}** new, **${result.counts.unchanged}** skipped unchanged, ` +
      `**${result.counts.unsupported}** unsupported)`,
    `- Escalated sheets: **${sheetMeta.length}** contact sheet(s)` +
      (triptychMeta.length ? `, **${triptychMeta.length}** diff triptych(s)` : ''),
    `- Est. vision tokens: ~${result.tokenEstimate.naive.toLocaleString()} naive -> ~${result.tokenEstimate.triaged.toLocaleString()} triaged (**${result.tokenEstimate.savedPct}% saved**)`,
  ];
  if (result.telemetry?.summary) {
    const ts = result.telemetry.summary;
    lines.push(
      `- Tier 0 telemetry: screens=${ts.screens}, overflow=${ts.overflowCount}, clippedPanes=${ts.clippedPaneCount}, truncatedPlaceholders=${ts.truncatedPlaceholderCount}, truncatedPills=${ts.truncatedPillCount}, smallTouchTargets=${ts.smallTouchTargetCount}, lingeringAnimations=${ts.lingeringAnimationCount}`,
    );
  }
  if (result.missingDirs?.length > 0) {
    lines.push('', '## Missing Input Directories');
    for (const d of result.missingDirs) lines.push(`- \`${d}\``);
  }
  if (result.counts.flagged > 0) {
    lines.push('', '## Flagged Anomalies');
    for (const item of result.items.filter((i) => i.status === 'flagged')) {
      const desc = item.anomalies.map((a) => `${a.kind} (${JSON.stringify(a.detail)})`).join('; ');
      lines.push(`- \`[${item.tileCode || '?'}]\` **${item.relName}** (\`${item.file}\`): ${desc}`);
    }
  }
  if (result.counts.unsupported > 0) {
    lines.push('', '## Unsupported / Corrupt PNGs');
    for (const item of result.items.filter((i) => i.status === 'unsupported')) {
      const desc = item.anomalies.map((a) => a.message || a.kind).join('; ');
      lines.push(`- **${item.relName}** (\`${item.file}\`): ${desc}`);
    }
  }
  if (sheetMeta.length > 0) {
    lines.push('', '## Contact Sheets (inspect with `read_file` at `MediaResolution: "medium"`)');
    for (const s of sheetMeta) {
      const tileList = s.tiles.map((t) => `${t.code}=${t.relName} (\`${t.file}\`)`).join(', ');
      lines.push(`- \`${s.path}\` (${s.width}x${s.height}): ${tileList}`);
    }
  }
  if (triptychMeta.length > 0) {
    lines.push('', '## Diff Triptychs (`BEFORE | AFTER | DIFF`)');
    for (const t of triptychMeta) {
      lines.push(`- \`${t.path}\` (${t.relName})`);
    }
  }
  const summaryMd = `${lines.join('\n')}\n`;
  writeFileSync(join(opts.outDir, 'summary.md'), summaryMd, 'utf8');

  const tier0HardFail =
    (result.telemetry?.summary?.overflowCount || 0) > 0 ||
    (result.telemetry?.summary?.clippedPaneCount || 0) > 0 ||
    (result.telemetry?.summary?.truncatedPlaceholderCount || 0) > 0;
  const inputOrDecodeFail =
    result.counts.unsupported > 0 ||
    result.counts.total === 0 ||
    (result.missingDirs?.length || 0) > 0;

  if (opts.updateBaseline) {
    if ((result.counts.flagged > 0 || inputOrDecodeFail || tier0HardFail) && !opts.force) {
      console.error('[ai-ui-triage] Refusing to update baseline while anomalies, Tier 0 hard failures, or missing/unsupported/empty inputs exist (pass --force to override).');
      process.exit(2);
    }
    mkdirSync(opts.updateBaseline, { recursive: true });
    for (const item of result.items) {
      const dest = join(opts.updateBaseline, item.baseRel || item.rel || basename(item.file));
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(item.file, dest);
    }
    console.log(`[ai-ui-triage] Updated baseline (${result.items.length} PNGs) -> ${opts.updateBaseline}`);
  }

  if (opts.json) {
    console.log(JSON.stringify(serializable, null, 2));
  } else {
    console.log(summaryMd.trim());
  }

  if (opts.strict && (result.counts.flagged > 0 || inputOrDecodeFail || tier0HardFail)) {
    process.exit(2);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

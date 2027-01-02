#!/usr/bin/env node
// Generates all Web/PWA, Landing Site, iOS AppIcon (1024x1024 opaque), and Android Adaptive
// Icon mipmap PNGs (legacy, round, foreground, monochrome) directly from public/favicon.svg
// using local headless Chrome CDP (zero extra deps).

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CdpClient,
  delay as sleep,
  findChrome,
  launchChrome,
  setViewport,
  waitForDebugger,
} from './lib/cdp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = findChrome();

if (!CHROME) {
  console.error(
    'Error: Could not find Chrome or Chromium. Set CHROME_PATH or install google-chrome / chromium.',
  );
  process.exit(1);
}
const BG_HEX = '#090E1A';
const BG_RGBA = { r: 9, g: 14, b: 26, a: 1 };

const svgSource = readFileSync(join(ROOT, 'public/favicon.svg'), 'utf8');

// Full-bleed opaque variant (for iOS AppIcon, apple-touch-icon, maskable, round launcher)
const fullBleedSvg = svgSource.replace(/rx="116"/g, 'rx="0"');

// Foreground-only variant for Android Adaptive Icons (transparent bg, scaled comfortably inside 66% safe circle)
const foregroundSvg = svgSource
  .replace(/<!-- Strictly flat deep midnight-obsidian squircle canvas -->[\s\S]*?<\/g>/, '')
  .replace(/<g id="bg">[\s\S]*?<\/g>/, '')
  .replace(
    /id="emblem"[^>]*>/,
    'id="emblem" transform="translate(256 256) scale(0.76) translate(-256 -256)">',
  );

// Monochrome silhouette variant for Android 13+ Material You themed icons (solid white inside 66% safe circle)
const monochromeSvg = foregroundSvg.replace(/fill="url\([^)]+\)"/g, 'fill="#FFFFFF"');

const tempDir = mkdtempSync(join(tmpdir(), 'minptt-icons-'));
const { proc: chrome, port } = await launchChrome(CHROME, tempDir);

async function renderSvgToPng(cdp, svg, size, outRelPath, opts = {}) {
  const { transparent = false, circle = false, paddingPct = 0 } = opts;
  await setViewport(cdp, size, size, 1, false);
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
    color: transparent ? { r: 0, g: 0, b: 0, a: 0 } : BG_RGBA,
  });

  const pad = Math.round((size * paddingPct) / 100);
  const inner = size - pad * 2;
  const bodyBg = transparent ? 'transparent' : BG_HEX;
  const wrapBg = circle ? BG_HEX : 'transparent';
  const html = `<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:${bodyBg};overflow:hidden;"><div style="width:${size}px;height:${size}px;display:grid;place-items:center;background:${wrapBg};overflow:hidden;${circle ? 'border-radius:50%;' : ''}">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" style="display:block;" `)}</div></body></html>`;

  await cdp.send('Page.setDocumentContent', {
    frameId: (await cdp.send('Page.getFrameTree')).frameTree.frame.id,
    html,
  });
  await sleep(60);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    omitBackground: transparent,
  });
  const outPath = join(ROOT, outRelPath);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(data, 'base64'));
  console.log(`  ✓ ${outRelPath} (${size}x${size})`);
}

async function renderSplashToPng(cdp, svg, width, height, outRelPath) {
  await setViewport(cdp, width, height, 1, false);
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: BG_RGBA });
  const iconSize = Math.round(Math.min(width, height) * 0.34);
  const html = `<!doctype html><html><body style="margin:0;width:${width}px;height:${height}px;display:grid;place-items:center;background:${BG_HEX};overflow:hidden;">${svg.replace('<svg ', `<svg width="${iconSize}" height="${iconSize}" style="display:block;" `)}</body></html>`;
  await cdp.send('Page.setDocumentContent', {
    frameId: (await cdp.send('Page.getFrameTree')).frameTree.frame.id,
    html,
  });
  await sleep(60);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    omitBackground: false,
  });
  const outPath = join(ROOT, outRelPath);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(data, 'base64'));
  console.log(`  ✓ ${outRelPath} (${width}x${height})`);
}

let cdp = null;
try {
  const target = await waitForDebugger(port);
  cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');

  const extensionOnly = process.argv.includes('--extension-only');

  console.log(
    extensionOnly
      ? 'Generating Chrome extension icons from public/favicon.svg...'
      : 'Generating MinPtt flat dark ribbon icons from public/favicon.svg...',
  );

  // Chrome MV3 extension icons (128x128 uses 16px transparent margin around 96x96 artwork per CWS guideline)
  for (const size of [16, 32, 48, 128]) {
    await renderSvgToPng(cdp, svgSource, size, `extension/icons/icon-${size}.png`, {
      transparent: true,
      paddingPct: size === 128 ? 12.5 : 0,
    });
  }

  if (!extensionOnly) {
    // Keep landing site favicon.svg synced with master SVG
    writeFileSync(join(ROOT, 'site/favicon.svg'), svgSource, 'utf8');
    console.log('  ✓ site/favicon.svg (synced from public/favicon.svg)');

    // Web / PWA / Landing Site icons
    await renderSvgToPng(cdp, svgSource, 512, 'public/icons/icon-512.png', { transparent: true });
    await renderSvgToPng(cdp, svgSource, 192, 'public/icons/icon-192.png', { transparent: true });
    await renderSvgToPng(cdp, fullBleedSvg, 180, 'public/icons/apple-touch-icon.png', { transparent: false });
    await renderSvgToPng(cdp, fullBleedSvg, 512, 'public/icons/icon-maskable-512.png', {
      transparent: false,
      paddingPct: 8,
    });

  // iOS AppIcon (1024x1024 opaque full-bleed)
  await renderSvgToPng(
    cdp,
    fullBleedSvg,
    1024,
    'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png',
    { transparent: false },
  );

  // Android launcher, adaptive foreground & Material You monochrome icons
  const densities = [
    ['mdpi', 48, 108],
    ['hdpi', 72, 162],
    ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324],
    ['xxxhdpi', 192, 432],
  ];
  for (const [d, legacyPx, fgPx] of densities) {
    await renderSvgToPng(
      cdp,
      svgSource,
      legacyPx,
      `android/app/src/main/res/mipmap-${d}/ic_launcher.png`,
      { transparent: true },
    );
    await renderSvgToPng(
      cdp,
      fullBleedSvg,
      legacyPx,
      `android/app/src/main/res/mipmap-${d}/ic_launcher_round.png`,
      { transparent: true, circle: true, paddingPct: 4 },
    );
    await renderSvgToPng(
      cdp,
      foregroundSvg,
      fgPx,
      `android/app/src/main/res/mipmap-${d}/ic_launcher_foreground.png`,
      { transparent: true },
    );
    await renderSvgToPng(
      cdp,
      monochromeSvg,
      fgPx,
      `android/app/src/main/res/mipmap-${d}/ic_launcher_monochrome.png`,
      { transparent: true },
    );
  }

  // Android dark splash screens (replaces default Capacitor white/blue template)
  const androidSplashes = [
    ['android/app/src/main/res/drawable/splash.png', 480, 320],
    ['android/app/src/main/res/drawable-port-mdpi/splash.png', 320, 480],
    ['android/app/src/main/res/drawable-port-hdpi/splash.png', 480, 800],
    ['android/app/src/main/res/drawable-port-xhdpi/splash.png', 720, 1280],
    ['android/app/src/main/res/drawable-port-xxhdpi/splash.png', 960, 1600],
    ['android/app/src/main/res/drawable-port-xxxhdpi/splash.png', 1280, 1920],
    ['android/app/src/main/res/drawable-land-mdpi/splash.png', 480, 320],
    ['android/app/src/main/res/drawable-land-hdpi/splash.png', 800, 480],
    ['android/app/src/main/res/drawable-land-xhdpi/splash.png', 1280, 720],
    ['android/app/src/main/res/drawable-land-xxhdpi/splash.png', 1600, 960],
    ['android/app/src/main/res/drawable-land-xxxhdpi/splash.png', 1920, 1280],
  ];
  for (const [relPath, w, h] of androidSplashes) {
    await renderSplashToPng(cdp, foregroundSvg, w, h, relPath);
  }

  }

  console.log('Done!');
} finally {
  cdp?.close();
  chrome.kill('SIGKILL');
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {}
}

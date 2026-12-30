#!/usr/bin/env node
// Generates all Web/PWA, Landing Site, iOS AppIcon (1024x1024 opaque), and Android Adaptive
// Icon mipmap PNGs (legacy, round, foreground, monochrome) directly from public/favicon.svg
// using local headless Chrome CDP (zero extra deps).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function findExecutableOnPath(name) {
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
].filter(Boolean);

const CHROME = CHROME_CANDIDATES.map((c) =>
  c.includes('/') ? (existsSync(c) ? c : null) : findExecutableOnPath(c),
).find(Boolean);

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForDebugger(port, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {}
    await sleep(120);
  }
  throw new Error('Chrome debugger timeout');
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

const tempDir = mkdtempSync(join(tmpdir(), 'minptt-icons-'));
const port = 9298;
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--force-color-profile=srgb',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${tempDir}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function renderSvgToPng(cdp, svg, size, outRelPath, opts = {}) {
  const { transparent = false, circle = false, paddingPct = 0 } = opts;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: size,
    height: size,
    deviceScaleFactor: 1,
    mobile: false,
  });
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

try {
  const target = await waitForDebugger(port);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');

  console.log('Generating MinPtt flat dark ribbon icons from public/favicon.svg...');

  // Keep landing site favicon.svg synced with master SVG
  writeFileSync(join(ROOT, 'site/favicon.svg'), svgSource, 'utf8');
  console.log('  ✓ site/favicon.svg (synced from public/favicon.svg)');

  // Web / PWA / Landing Site / AltStore icons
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

  ws.close();
  console.log('Done!');
} finally {
  chrome.kill('SIGKILL');
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {}
}

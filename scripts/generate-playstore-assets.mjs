#!/usr/bin/env node
// Generates all Google Play Store visual assets into `docs/screenshots/playstore/`:
//   - app-icon-512.png              (512x512 full-bleed opaque PNG, zero rounded transparency)
//   - feature-graphic-1024x500.png  (1024x500 opaque PNG, zh-TW)
//   - feature-graphic-en-1024x500.png (1024x500 opaque PNG, en-US)
//   - phone/01..05-*.png            (828x1620 Android-clean screenshots, no iOS chrome)
//   - tablet/01..02-*.png           (1920x1206 10-inch tablet screenshots)

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CdpClient,
  delay as sleep,
  findChrome,
  launchChrome,
  waitForDebugger,
} from './lib/cdp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'docs/screenshots/playstore');
const CHROME = findChrome();
if (!CHROME) {
  console.error('No Chrome/Chromium binary found. Install Chromium/Chrome or set CHROME_PATH.');
  process.exit(1);
}

const svgSource = readFileSync(join(ROOT, 'public/favicon.svg'), 'utf8');
const fullBleedSvg = svgSource.replace(/rx="116"/g, 'rx="0"');

function pngDataUri(relPath) {
  const buf = readFileSync(join(ROOT, relPath));
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function buildFeatureGraphicHtml({ locale }) {
  const isEn = locale === 'en';
  const badge = isEn ? '100% OPEN SOURCE · ZERO ADS' : '開源免費 · 完全零廣告';
  const headline = isEn ? 'Clean, Fast PTT<br/>Built for Everyday Reading' : '純淨順手的<br/>現代 PTT 閱讀體驗';
  const sub = isEn
    ? 'Direct connection · 80-col ANSI Board Mode · Live comments'
    : '直連批踢踢官方站台 · 80 欄 ANSI 看板模式 · 即時推文';
  const pills = isEn
    ? ['No Login to Browse', '80-Col ANSI', 'Hardware Keystore']
    : ['免登入即瀏覽', '80 欄原色看板', '本機硬體加密'];

  const boardModeShot = pngDataUri('docs/screenshots/mobile-board-mode.png');
  const listShot = pngDataUri('docs/screenshots/mobile-list.png');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1024px;
    height: 500px;
    overflow: hidden;
    background:
      radial-gradient(circle at 18% 22%, rgba(52, 211, 153, 0.22), transparent 46%),
      radial-gradient(circle at 82% 78%, rgba(56, 189, 248, 0.22), transparent 50%),
      linear-gradient(135deg, #090e1a 0%, #0d1526 55%, #090f1d 100%);
    color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 54px;
    position: relative;
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(148, 163, 184, 0.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.05) 1px, transparent 1px);
    background-size: 32px 32px;
    mask-image: linear-gradient(90deg, rgba(0,0,0,0.8), rgba(0,0,0,0.2));
  }
  .left {
    position: relative;
    z-index: 2;
    width: 500px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .icon-box {
    width: 54px;
    height: 54px;
    border-radius: 14px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
    flex-shrink: 0;
  }
  .brand-name {
    font-size: 28px;
    font-weight: 800;
    letter-spacing: -0.02em;
    color: #ffffff;
  }
  .badge {
    display: inline-block;
    margin-top: 2px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #34d399;
  }
  h1 {
    font-size: ${isEn ? '36px' : '42px'};
    font-weight: 800;
    line-height: 1.22;
    letter-spacing: -0.02em;
    color: #f8fafc;
  }
  .sub {
    font-size: ${isEn ? '16px' : '17px'};
    line-height: 1.5;
    color: #cbd5e1;
  }
  .pills {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 4px;
  }
  .pill {
    font-size: 13px;
    font-weight: 600;
    color: #e2e8f0;
    background: rgba(15, 23, 42, 0.72);
    border: 1px solid rgba(52, 211, 153, 0.32);
    padding: 7px 14px;
    border-radius: 999px;
  }
  .right {
    position: relative;
    z-index: 2;
    width: 400px;
    height: 500px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .phone {
    position: absolute;
    border-radius: 26px;
    overflow: hidden;
    border: 5px solid #1e293b;
    background: #0b0f17;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  }
  .phone img {
    display: block;
    width: 100%;
    height: auto;
  }
  .phone-back {
    width: 214px;
    height: 418px;
    left: 6px;
    top: 52px;
    transform: rotate(-4deg);
    opacity: 0.94;
  }
  .phone-front {
    width: 230px;
    height: 448px;
    right: 0;
    top: 28px;
    transform: rotate(2.5deg);
    border-color: #334155;
  }
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="left">
    <div class="brand-row">
      <div class="icon-box">${fullBleedSvg.replace('<svg ', '<svg width="54" height="54" style="display:block;" ')}</div>
      <div>
        <div class="brand-name">MinPtt</div>
        <div class="badge">${badge}</div>
      </div>
    </div>
    <h1>${headline}</h1>
    <p class="sub">${sub}</p>
    <div class="pills">
      ${pills.map((p) => `<span class="pill">${p}</span>`).join('')}
    </div>
  </div>
  <div class="right">
    <div class="phone phone-back"><img src="${listShot}" alt="" /></div>
    <div class="phone phone-front"><img src="${boardModeShot}" alt="" /></div>
  </div>
</body>
</html>`;
}

function ensureOpaquePng(filePath) {
  const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', filePath], {
    encoding: 'utf8',
  });
  const hasAlpha = /hasAlpha:\s*yes/i.test(info);
  if (hasAlpha) {
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '100', filePath, '--out', `${filePath}.tmp.jpg`]);
    execFileSync('sips', ['-s', 'format', 'png', `${filePath}.tmp.jpg`, '--out', filePath]);
    rmSync(`${filePath}.tmp.jpg`, { force: true });
  }
  const finalInfo = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', filePath], {
    encoding: 'utf8',
  });
  const width = Number(/pixelWidth:\s*(\d+)/.exec(finalInfo)?.[1] ?? 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(finalInfo)?.[1] ?? 0);
  const alpha = /hasAlpha:\s*yes/i.test(finalInfo);
  return { width, height, alpha };
}

async function renderHtmlToPng(cdp, html, width, height, outPath) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
    color: { r: 9, g: 14, b: 26, a: 1 },
  });
  await cdp.send('Page.setDocumentContent', {
    frameId: (await cdp.send('Page.getFrameTree')).frameTree.frame.id,
    html,
  });
  await sleep(180);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    omitBackground: false,
  });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(data, 'base64'));
  const stats = ensureOpaquePng(outPath);
  console.log(`  ✓ ${outPath.slice(ROOT.length + 1)} (${stats.width}×${stats.height}, alpha=${stats.alpha ? 'yes' : 'no'})`);
}

const tempDir = mkdtempSync(join(tmpdir(), 'minptt-playstore-'));
const { proc: chrome, port } = await launchChrome(CHROME, tempDir);

let cdp = null;
try {
  const target = await waitForDebugger(port);
  cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');

  console.log('Generating Google Play Store assets...');

  // 1. 512x512 full-bleed opaque App Icon
  const iconHtml = `<!doctype html><html><body style="margin:0;width:512px;height:512px;background:#090E1A;overflow:hidden;display:grid;place-items:center;">${fullBleedSvg.replace('<svg ', '<svg width="512" height="512" style="display:block;" ')}</body></html>`;
  await renderHtmlToPng(cdp, iconHtml, 512, 512, join(OUT_DIR, 'app-icon-512.png'));

  // 2. 1024x500 Feature Graphics (zh-TW & en-US)
  await renderHtmlToPng(
    cdp,
    buildFeatureGraphicHtml({ locale: 'zh-TW' }),
    1024,
    500,
    join(OUT_DIR, 'feature-graphic-1024x500.png'),
  );
  await renderHtmlToPng(
    cdp,
    buildFeatureGraphicHtml({ locale: 'en' }),
    1024,
    500,
    join(OUT_DIR, 'feature-graphic-en-1024x500.png'),
  );

  // 3. Stage Android-clean Phone & Tablet screenshots
  const phoneDir = join(OUT_DIR, 'phone');
  const tabletDir = join(OUT_DIR, 'tablet');
  mkdirSync(phoneDir, { recursive: true });
  mkdirSync(tabletDir, { recursive: true });

  const phoneMap = [
    ['docs/screenshots/mobile-list.png', '01-hot-feed-dark.png'],
    ['docs/screenshots/mobile-boards.png', '02-boards-favorites.png'],
    ['docs/screenshots/mobile-board-mode.png', '03-board-mode-80col.png'],
    ['docs/screenshots/mobile-reader-dark.png', '04-reader-dark.png'],
    ['docs/screenshots/mobile-reader-light.png', '05-reader-light.png'],
  ];
  for (const [src, dest] of phoneMap) {
    const outPath = join(phoneDir, dest);
    copyFileSync(join(ROOT, src), outPath);
    const st = ensureOpaquePng(outPath);
    console.log(`  ✓ docs/screenshots/playstore/phone/${dest} (${st.width}×${st.height}, alpha=${st.alpha ? 'yes' : 'no'})`);
  }

  const tabletMap = [
    ['docs/screenshots/desktop.png', '01-tablet-dark.png'],
    ['docs/screenshots/desktop-light.png', '02-tablet-light.png'],
  ];
  for (const [src, dest] of tabletMap) {
    const outPath = join(tabletDir, dest);
    copyFileSync(join(ROOT, src), outPath);
    const st = ensureOpaquePng(outPath);
    console.log(`  ✓ docs/screenshots/playstore/tablet/${dest} (${st.width}×${st.height}, alpha=${st.alpha ? 'yes' : 'no'})`);
  }

  console.log('Done!');
} finally {
  cdp?.close();
  chrome.kill('SIGKILL');
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {}
}

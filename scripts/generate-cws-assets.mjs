#!/usr/bin/env node
// Generates Chrome Web Store visual assets into `docs/screenshots/chrome-webstore/`
// (100% offline, 0 formal PTT hits):
//   - store-icon-128.png         (128x128 PNG with alpha: 96x96 artwork + 16px transparent padding)
//   - promo-small-440x280.png    (440x280 opaque 24-bit PNG, no alpha)
//   - promo-marquee-1400x560.png (1400x560 opaque 24-bit PNG, no alpha)
//   - 01-desktop-dark.png        (1280x800 opaque 24-bit PNG, full-bleed)
//   - 02-desktop-light.png       (1280x800 opaque 24-bit PNG, full-bleed)
//   - 03-desktop-board-mode.png  (1280x800 opaque 24-bit PNG, real dist-extension/ ANSI 80-col)
//   - 04-desktop-boards.png      (1280x800 opaque 24-bit PNG, real dist-extension/ board directory)
//   - 05-desktop-settings.png    (1280x800 opaque 24-bit PNG, real dist-extension/ settings)

import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

import {
  CdpClient,
  delay as sleep,
  findChrome,
  launchChrome,
  waitForDebugger,
} from './lib/cdp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'docs/screenshots/chrome-webstore');
const EXT_DIR = join(ROOT, 'dist-extension');
const CHROME = findChrome();

if (!CHROME) {
  console.error('No Chrome/Chromium binary found. Install Chromium/Chrome or set CHROME_PATH.');
  process.exit(1);
}

const svgSource = readFileSync(join(ROOT, 'public/favicon.svg'), 'utf8');
const fullBleedSvg = svgSource.replace(/rx="116"/g, 'rx="0"');

function pngDataUri(absPath) {
  return `data:image/png;base64,${readFileSync(absPath).toString('base64')}`;
}

function readImageInfo(filePath) {
  const info = execFileSync(
    'sips',
    ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', filePath],
    { encoding: 'utf8' },
  );
  return {
    width: Number(/pixelWidth:\s*(\d+)/.exec(info)?.[1] ?? 0),
    height: Number(/pixelHeight:\s*(\d+)/.exec(info)?.[1] ?? 0),
    alpha: /hasAlpha:\s*yes/i.test(info),
  };
}

function ensureOpaquePng(filePath, expectedW, expectedH) {
  let stats = readImageInfo(filePath);
  if (stats.alpha) {
    const tmpJpg = `${filePath}.tmp.jpg`;
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '100', filePath, '--out', tmpJpg]);
    execFileSync('sips', ['-s', 'format', 'png', tmpJpg, '--out', filePath]);
    rmSync(tmpJpg, { force: true });
    stats = readImageInfo(filePath);
  }
  if (stats.width !== expectedW || stats.height !== expectedH || stats.alpha) {
    throw new Error(
      `Invalid CWS asset ${filePath}: got ${stats.width}x${stats.height} alpha=${stats.alpha}, expected ${expectedW}x${expectedH} alpha=false`,
    );
  }
  console.log(`  ✓ ${filePath.slice(ROOT.length + 1)} (${stats.width}×${stats.height}, alpha=no)`);
}

function buildCoverShotHtml(srcDataUri, width, height, bg = '#090e1a') {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: ${bg}; }
  img { display: block; width: ${width}px; height: ${height}px; object-fit: cover; object-position: center center; }
</style>
</head>
<body><img src="${srcDataUri}" alt="" /></body>
</html>`;
}

function buildSmallPromoHtml(desktopUri) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 440px;
    height: 280px;
    overflow: hidden;
    background:
      radial-gradient(circle at 20% 20%, rgba(52, 211, 153, 0.28), transparent 52%),
      radial-gradient(circle at 86% 84%, rgba(56, 189, 248, 0.24), transparent 54%),
      linear-gradient(135deg, #090e1a 0%, #0d1629 58%, #090f1d 100%);
    color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif;
    position: relative;
    padding: 24px 26px;
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(148, 163, 184, 0.06) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.06) 1px, transparent 1px);
    background-size: 24px 24px;
    mask-image: linear-gradient(180deg, rgba(0,0,0,0.85), rgba(0,0,0,0.15));
  }
  .top {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 8px 22px rgba(0, 0, 0, 0.48);
    flex-shrink: 0;
  }
  .brand { font-size: 24px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.05; }
  .tag { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #34d399; margin-top: 3px; }
  .sub {
    position: relative;
    z-index: 2;
    margin-top: 12px;
    font-size: 17px;
    font-weight: 700;
    line-height: 1.3;
    color: #f1f5f9;
  }
  .window {
    position: absolute;
    left: 26px;
    right: -18px;
    bottom: -18px;
    height: 152px;
    border-radius: 12px;
    overflow: hidden;
    border: 2px solid #263449;
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.72);
    background: #0b0f17;
    z-index: 2;
  }
  .window img {
    display: block;
    width: 100%;
    height: auto;
  }
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="top">
    <div class="icon">${fullBleedSvg.replace('<svg ', '<svg width="44" height="44" style="display:block;" ')}</div>
    <div>
      <div class="brand">MinPtt</div>
      <div class="tag">ZERO ADS · OPEN SOURCE</div>
    </div>
  </div>
  <div class="sub">純淨、零伺服器的 Chrome PTT 閱讀器</div>
  <div class="window"><img src="${desktopUri}" alt="" /></div>
</body>
</html>`;
}

function buildMarqueePromoHtml(desktopUri, lightUri) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1400px;
    height: 560px;
    overflow: hidden;
    background:
      radial-gradient(circle at 14% 22%, rgba(52, 211, 153, 0.24), transparent 44%),
      radial-gradient(circle at 86% 78%, rgba(56, 189, 248, 0.24), transparent 48%),
      linear-gradient(135deg, #090e1a 0%, #0d1629 55%, #090f1d 100%);
    color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 68px;
    position: relative;
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(148, 163, 184, 0.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.05) 1px, transparent 1px);
    background-size: 32px 32px;
    mask-image: linear-gradient(90deg, rgba(0,0,0,0.85), rgba(0,0,0,0.2));
  }
  .left {
    position: relative;
    z-index: 2;
    width: 540px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .brand-row { display: flex; align-items: center; gap: 16px; }
  .icon-box {
    width: 60px;
    height: 60px;
    border-radius: 15px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
    flex-shrink: 0;
  }
  .brand-name { font-size: 32px; font-weight: 800; letter-spacing: -0.02em; }
  .badge { font-size: 13px; font-weight: 700; letter-spacing: 0.08em; color: #34d399; margin-top: 2px; }
  h1 { font-size: 46px; font-weight: 800; line-height: 1.2; letter-spacing: -0.02em; }
  .sub { font-size: 19px; line-height: 1.5; color: #cbd5e1; }
  .pills { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; }
  .pill {
    font-size: 14px;
    font-weight: 600;
    color: #e2e8f0;
    background: rgba(15, 23, 42, 0.78);
    border: 1px solid rgba(52, 211, 153, 0.34);
    padding: 8px 15px;
    border-radius: 999px;
  }
  .right {
    position: relative;
    z-index: 2;
    width: 690px;
    height: 560px;
  }
  .frame {
    position: absolute;
    border-radius: 16px;
    overflow: hidden;
    border: 3px solid #263449;
    background: #0b0f17;
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.68);
  }
  .frame img { display: block; width: 100%; height: auto; }
  .frame-back {
    width: 520px;
    right: -12px;
    top: 42px;
    opacity: 0.92;
    transform: rotate(1.5deg);
    border-color: #334155;
  }
  .frame-front {
    width: 610px;
    left: 0;
    bottom: 44px;
    transform: rotate(-1deg);
  }
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="left">
    <div class="brand-row">
      <div class="icon-box">${fullBleedSvg.replace('<svg ', '<svg width="60" height="60" style="display:block;" ')}</div>
      <div>
        <div class="brand-name">MinPtt</div>
        <div class="badge">CHROME EXTENSION · ZERO ADS · MIT</div>
      </div>
    </div>
    <h1>在瀏覽器裡<br/>純淨順手逛 PTT</h1>
    <p class="sub">免架設中繼伺服器，直連批踢踢官方站台。支援雙欄閱讀、80 欄 ANSI 看板模式與即時推文。</p>
    <div class="pills">
      <span class="pill">零伺服器直連</span>
      <span class="pill">80 欄原色看板</span>
      <span class="pill">不儲存明文密碼</span>
      <span class="pill">零追蹤統計</span>
    </div>
  </div>
  <div class="right">
    <div class="frame frame-back"><img src="${lightUri}" alt="" /></div>
    <div class="frame frame-front"><img src="${desktopUri}" alt="" /></div>
  </div>
</body>
</html>`;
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
  await sleep(220);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    omitBackground: false,
  });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(data, 'base64'));
  ensureOpaquePng(outPath, width, height);
}

class PipeCdp {
  constructor(proc) {
    this.proc = proc;
    this.in = proc.stdio[3];
    this.out = proc.stdio[4];
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    this.buf = '';
    this.decoder = new StringDecoder('utf8');
    this.out.on('data', (chunk) => {
      this.buf += this.decoder.write(chunk);
      let idx;
      while ((idx = this.buf.indexOf('\0')) >= 0) {
        const raw = this.buf.slice(0, idx);
        this.buf = this.buf.slice(idx + 1);
        if (!raw) continue;
        const msg = JSON.parse(raw);
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (!entry) continue;
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        } else {
          for (const fn of this.listeners) fn(msg);
        }
      }
    });
  }
  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.in.write(`${JSON.stringify(payload)}\0`);
    });
  }
  onEvent(fn) {
    this.listeners.push(fn);
  }
}

function buildCleanNbaBoardHtml() {
  const rows = [
    ['爆', 'f1', '[BOX ] Nuggets 116:108 Warriors', '/bbs/NBA/M.1798265140.A.C62.html', 'boxbot', '12/26'],
    ['86', 'f3', '[情報] Jokic 單季大三元場次再創新高', '/bbs/NBA/M.1798264001.A.A01.html', 'statfan', '12/26'],
    ['54', 'f3', '[花邊] 賽後記者會談第四節防守調整', '/bbs/NBA/M.1798263200.A.A02.html', 'hoops88', '12/26'],
    ['42', 'f3', '[討論] 本季西區前六排名競爭走勢分析', '/bbs/NBA/M.1798262100.A.A03.html', 'courtview', '12/26'],
    ['37', 'f3', '[BOX ] Suns 109:117 Mavericks', '/bbs/NBA/M.1798261000.A.A04.html', 'boxbot', '12/26'],
    ['29', 'f3', '[Live] 太陽 @ 獨行俠 賽後集中討論', '/bbs/NBA/M.1798260100.A.A05.html', 'gameday', '12/26'],
    ['21', 'f3', '[外電] 教練團稱讚替補陣容能量十足', '/bbs/NBA/M.1798259000.A.A06.html', 'nbawire', '12/26'],
    ['18', 'f3', '[心得] 近五場三分出手選擇與命中率觀察', '/bbs/NBA/M.1798258000.A.A07.html', 'arc3pt', '12/26'],
    ['14', 'f3', '[情報] 明日賽程與各隊先發預告整理', '/bbs/NBA/M.1798257000.A.A08.html', 'schedule', '12/26'],
    ['11', 'f3', '[討論] 新秀本週表現最讓人驚豔的是誰', '/bbs/NBA/M.1798256000.A.A09.html', 'draft26', '12/26'],
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><title>看板 NBA 文章列表 - 批踢踢實業坊</title></head><body>
    <div id="topbar"><a class="board" href="/bbs/NBA/index.html"><span class="board-label">看板 </span>NBA</a></div>
    <div class="action-bar"><div class="btn-group btn-group-paging">
      <a class="btn wide" href="/bbs/NBA/index1.html">最舊</a>
      <a class="btn wide" href="/bbs/NBA/index6500.html">‹ 上頁</a>
      <a class="btn wide disabled">下頁 ›</a>
      <a class="btn wide" href="/bbs/NBA/index.html">最新</a>
    </div></div>
    <div class="r-list-container action-bar-margin bbs-screen">
      ${[...rows]
        .reverse()
        .map(
          ([nrec, cls, title, href, author, date]) =>
            `<div class="r-ent"><div class="nrec"><span class="hl ${cls}">${nrec}</span></div><div class="title"><a href="${href}">${title}</a></div><div class="meta"><div class="author">${author}</div><div class="date">${date}</div></div></div>`,
        )
        .join('\n')}
    </div>
  </body></html>`;
}

function buildCleanHotboardsHtml() {
  const boards = [
    ['C_Chat', '12350', '閒談', '◎[希洽] 歡迎來到 C_Chat'],
    ['NBA', '6840', '籃球', '◎[NBA] 26-27 例行賽'],
    ['Baseball', '5120', '棒球', '◎[棒球] 歡迎光臨棒球板'],
    ['Japan_Travel', '2410', '旅遊', '◎[日旅] 日本自助旅遊板'],
    ['MobileComm', '1980', '資訊', '◎[通訊] 行動通訊討論板'],
    ['movie', '1650', '影視', '◎[電影] 電影討論與心得板'],
    ['Soft_Job', '1420', '資訊', '◎[軟工] One Last Kiss'],
    ['PC_Shopping', '1310', '硬體', '◎[電蝦] 電腦硬體採購討論'],
    ['MacShop', '1140', '硬體', '◎[麥克] Apple 產品交流板'],
    ['NSwitch', '890', '主機', '◎[NS] Nintendo Switch'],
    ['Coffee', '620', '美食', '◎[咖啡] 手沖與義式交流'],
    ['cookclub', '540', '美食', '◎[烹飪] 家常料理分享板'],
  ];
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    ${boards
      .map(
        ([name, nuser, cls, title]) =>
          `<div class="b-ent"><a class="board" href="/bbs/${name}/index.html"><div class="board-name">${name}</div><div class="board-nuser"><span class="hl f2">${nuser}</span></div><div class="board-class">${cls}</div><div class="board-title">${title}</div></a></div>`,
      )
      .join('\n')}
  </body></html>`;
}

async function captureLiveExtensionShots() {
  if (!existsSync(join(EXT_DIR, 'manifest.json'))) {
    console.log('→ Building dist-extension/ first...');
    execFileSync('npm', ['run', 'build:extension', '--', '--skip-tsc'], { cwd: ROOT, stdio: 'inherit' });
  }
  const ansiArticleHtml = readFileSync(
    join(ROOT, 'scripts/fixtures/ui-golden/html/nba-metaline-stripped-real.html'),
    'utf8',
  );
  const nbaBoardHtml = buildCleanNbaBoardHtml();
  const hotboardsHtml = buildCleanHotboardsHtml();

  const profileDir = mkdtempSync(join(tmpdir(), 'minptt-cws-ext-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const cdp = new PipeCdp(chrome);
  try {
    const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    await cdp.send(
      'Fetch.enable',
      { patterns: [{ urlPattern: 'https://*' }, { urlPattern: 'http://*' }] },
      sessionId,
    );
    cdp.onEvent((msg) => {
      if (msg.sessionId !== sessionId || msg.method !== 'Fetch.requestPaused') return;
      const { requestId, request } = msg.params;
      const url = request.url;
      let body = '';
      if (url.includes('/bbs/hotboards.html')) {
        body = hotboardsHtml;
      } else if (url.includes('M.1798265140.A.C62.html')) {
        body = ansiArticleHtml;
      } else if (url.includes('/bbs/NBA/index')) {
        body = nbaBoardHtml;
      } else {
        body = '<!doctype html><html><body></body></html>';
      }
      void cdp
        .send(
          'Fetch.fulfillRequest',
          {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
            body: Buffer.from(body, 'utf8').toString('base64'),
          },
          sessionId,
        )
        .catch(() => {});
    });

    const evalJs = async (expression) => {
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.text || 'evaluate error');
      }
      return res.result?.value;
    };

    const waitForText = async (needle, timeoutMs = 8000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const ok = await evalJs(`(document.body?.innerText || '').includes(${JSON.stringify(needle)})`);
        if (ok) return;
        await sleep(120);
      }
      throw new Error(`Timed out waiting for text: ${needle}`);
    };

    const snap = async (filename) => {
      await sleep(320);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const outPath = join(OUT_DIR, filename);
      writeFileSync(outPath, Buffer.from(data, 'base64'));
      ensureOpaquePng(outPath, 1280, 800);
    };

    // Navigate directly to NBA board inside the real Chrome extension
    await cdp.send(
      'Page.navigate',
      { url: `chrome-extension://${extId}/index.html` },
      sessionId,
    );
    await waitForText('看板');

    // Open 看板 -> 熱門 tab -> capture 04-desktop-boards.png
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '看板');
      btn?.click();
    })()`);
    await waitForText('熱門');
    await evalJs(`(() => {
      const tabs = [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === '熱門');
      tabs[tabs.length - 1]?.click();
    })()`);
    await waitForText('Japan_Travel');
    await snap('04-desktop-boards.png');

    // Enter NBA board and open [BOX ] Nuggets 116:108 Warriors (auto 80-col ANSI board mode)
    await evalJs(`(() => {
      const leaf = [...document.querySelectorAll('span, div, button')].find(
        (n) => n.children.length === 0 && n.textContent?.trim() === 'NBA',
      );
      leaf?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    await waitForText('Nuggets 116:108 Warriors');
    await evalJs(`(() => {
      const leaf = [...document.querySelectorAll('span, div, h3, p, button')].find(
        (n) => n.children.length === 0 && n.textContent?.includes('Nuggets 116:108 Warriors'),
      );
      leaf?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    await waitForText('1x');
    await sleep(300);
    await snap('03-desktop-board-mode.png');

    // Open Settings tab -> capture 05-desktop-settings.png
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '設定');
      btn?.click();
    })()`);
    await waitForText('顯示網址預覽卡片');
    await snap('05-desktop-settings.png');
  } finally {
    chrome.kill('SIGKILL');
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {}
  }
}

mkdirSync(OUT_DIR, { recursive: true });
console.log('Generating Chrome Web Store assets...');

// 1. 128x128 store icon (96x96 artwork + 16px transparent padding) — refresh & copy from extension/icons/icon-128.png
execFileSync('node', ['scripts/generate-icons.mjs', '--extension-only'], { cwd: ROOT, stdio: 'inherit' });
const storeIconPath = join(OUT_DIR, 'store-icon-128.png');
copyFileSync(join(ROOT, 'extension/icons/icon-128.png'), storeIconPath);
const iconInfo = readImageInfo(storeIconPath);
if (iconInfo.width !== 128 || iconInfo.height !== 128 || !iconInfo.alpha) {
  throw new Error(`Invalid store icon: ${JSON.stringify(iconInfo)}`);
}
console.log(`  ✓ docs/screenshots/chrome-webstore/store-icon-128.png (128×128, alpha=yes)`);

// 2. Compose 01/02 desktop screenshots (1280x800) + promo tiles (440x280, 1400x560)
const desktopDarkUri = pngDataUri(join(ROOT, 'docs/screenshots/desktop.png'));
const desktopLightUri = pngDataUri(join(ROOT, 'docs/screenshots/desktop-light.png'));

const tempDir = mkdtempSync(join(tmpdir(), 'minptt-cws-compose-'));
const { proc: composeChrome, port } = await launchChrome(CHROME, tempDir);
let composeCdp = null;
try {
  const target = await waitForDebugger(port);
  composeCdp = new CdpClient(target.webSocketDebuggerUrl);
  await composeCdp.connect();
  await composeCdp.send('Page.enable');

  await renderHtmlToPng(
    composeCdp,
    buildCoverShotHtml(desktopDarkUri, 1280, 800, '#090e1a'),
    1280,
    800,
    join(OUT_DIR, '01-desktop-dark.png'),
  );
  await renderHtmlToPng(
    composeCdp,
    buildCoverShotHtml(desktopLightUri, 1280, 800, '#f8fafc'),
    1280,
    800,
    join(OUT_DIR, '02-desktop-light.png'),
  );
  await renderHtmlToPng(
    composeCdp,
    buildSmallPromoHtml(desktopDarkUri),
    440,
    280,
    join(OUT_DIR, 'promo-small-440x280.png'),
  );
  await renderHtmlToPng(
    composeCdp,
    buildMarqueePromoHtml(desktopDarkUri, desktopLightUri),
    1400,
    560,
    join(OUT_DIR, 'promo-marquee-1400x560.png'),
  );
} finally {
  composeCdp?.close();
  composeChrome.kill('SIGKILL');
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {}
}

// 3. Capture 03/04/05 directly from the real Chrome MV3 extension (offline golden fixtures)
await captureLiveExtensionShots();
console.log('Done! All Chrome Web Store assets ready in docs/screenshots/chrome-webstore/.');

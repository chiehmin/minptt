#!/usr/bin/env node
// Builds and verifies the standalone Chrome Manifest V3 extension into `dist-extension/`
// (and optionally `dist-extension.zip` with `--zip`).
//
// Reads the version directly from `package.json` so `scripts/sync-version.mjs` stays
// untouched at its 9 tracked files. Fails closed on any CSP inline-script, permission,
// smoke-harness, self-update, or analytics leak.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'dist-extension');
const ZIP_PATH = join(ROOT, 'dist-extension.zip');

export const EXPECTED_PERMISSIONS = ['declarativeNetRequestWithHostAccess'];
export const EXPECTED_HOST_PERMISSIONS = [
  'https://www.ptt.cc/*',
  'wss://ws.ptt.cc/*',
  'https://freeimage.host/*',
  'https://catbox.moe/*',
  'https://is.gd/*',
  'https://tinyurl.com/*',
];
export const EXPECTED_OPTIONAL_HOST_PERMISSIONS = ['https://*/*'];
export const EXPECTED_EXTENSION_CSP = "script-src 'self'; object-src 'none'";
const ICON_SIZES = [16, 32, 48, 128];

const FORBIDDEN_BUNDLE_PATTERNS = [
  { label: 'native smoke harness', re: /MINPTT_NATIVE_SMOKE_/ },
  { label: 'GitHub self-update API', re: /api\.github\.com/i },
  { label: 'static latest-release feed', re: /latest-release\.json/i },
  { label: 'Umami primary analytics endpoint', re: /gateway\.umami\.is/i },
  { label: 'Umami proxy analytics endpoint', re: /mp-edge\.chiehmin18\.workers\.dev/i },
  { label: 'VitePWA service worker registration', re: /\/sw\.js\b/ },
  { label: 'PWA install prompt event', re: /\bbeforeinstallprompt\b/ },
  { label: 'self-hosted WS relay UI copy', re: /自訂 BBS WebSocket 中繼/ },
  { label: 'loopback host in production extension', re: /localhost:\d+|127\.0\.0\.1:\d+/i },
];

export function isValidChromeVersion(version) {
  if (typeof version !== 'string') return false;
  const parts = version.split('.');
  if (parts.length < 1 || parts.length > 4) return false;
  let anyNonZero = false;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d*)$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n > 65535) return false;
    if (n > 0) anyNonZero = true;
  }
  return anyNonZero;
}

export function buildChromeManifest(pkgVersion) {
  const fullVersion = String(pkgVersion || '').trim().replace(/^v/i, '');
  const numericVersion = fullVersion.split(/[-+]/)[0];
  if (!isValidChromeVersion(numericVersion)) {
    throw new Error(`Invalid package.json version for Chrome manifest: "${pkgVersion}"`);
  }
  return {
    manifest_version: 3,
    name: 'MinPtt — 純淨無廣告 PTT',
    short_name: 'MinPtt',
    version: numericVersion,
    ...(fullVersion !== numericVersion ? { version_name: fullVersion } : {}),
    description: '零廣告、零伺服器、開源跨平台 PTT 閱讀與互動擴充功能（直連 PTT，不儲存明文密碼）。',
    icons: Object.fromEntries(ICON_SIZES.map((s) => [String(s), `icons/icon-${s}.png`])),
    action: {
      default_title: '開啟 MinPtt',
      default_icon: Object.fromEntries(ICON_SIZES.map((s) => [String(s), `icons/icon-${s}.png`])),
    },
    background: {
      service_worker: 'background.js',
    },
    permissions: [...EXPECTED_PERMISSIONS],
    host_permissions: [...EXPECTED_HOST_PERMISSIONS],
    optional_host_permissions: [...EXPECTED_OPTIONAL_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages: EXPECTED_EXTENSION_CSP,
    },
  };
}

const RAW_OR_RCDATA_TAGS = new Set([
  'title',
  'textarea',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
]);

function toAsciiLower(input) {
  return input.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

/**
 * Returns the index immediately after an HTML5 comment starting with `<!--` at `start`,
 * handling abruptly closed comments (`<!-->`, `<!--->`) as well as `-->` and `--!>`.
 */
function findCommentEnd(html, start) {
  const after = start + 4;
  if (html[after] === '>') return after + 1;
  if (html.startsWith('->', after)) return after + 2;
  const endNormal = html.indexOf('-->', after);
  const endBang = html.indexOf('--!>', after);
  if (endNormal >= 0 && (endBang < 0 || endNormal < endBang)) return endNormal + 3;
  if (endBang >= 0) return endBang + 4;
  return html.length;
}

/**
 * Finds the end of a tag's attribute list (starting right after its tag name), matching
 * HTML5 attribute-value tokenization (quotes open only immediately after `=` and optional
 * ASCII whitespace, so unquoted `'`/`"` in names or values cannot swallow subsequent tags).
 * Returns `null` if unclosed before EOF.
 */
function findTagOpenEnd(html, start) {
  let i = start;
  let state = 'beforeAttrName';
  while (i < html.length) {
    const ch = html[i];
    if (state === 'single') {
      if (ch === "'") state = 'beforeAttrName';
    } else if (state === 'double') {
      if (ch === '"') state = 'beforeAttrName';
    } else if (ch === '>') {
      return {
        openEnd: i,
        selfClosing: state === 'beforeAttrName' && i > start && html[i - 1] === '/',
      };
    } else if (state === 'beforeAttrName' || state === 'afterAttrName') {
      if (ch === '=' && state === 'afterAttrName') {
        state = 'beforeAttrValue';
      } else if (ch === '/') {
        state = 'beforeAttrName';
      } else if (!/[\t\n\f\r ]/.test(ch)) {
        state = 'attrName';
      }
    } else if (state === 'attrName') {
      if (ch === '=') state = 'beforeAttrValue';
      else if (ch === '/') state = 'beforeAttrName';
      else if (/[\t\n\f\r ]/.test(ch)) state = 'afterAttrName';
    } else if (state === 'beforeAttrValue') {
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (!/[\t\n\f\r ]/.test(ch)) state = 'unquoted';
    } else if (state === 'unquoted') {
      if (/[\t\n\f\r ]/.test(ch)) state = 'beforeAttrName';
    }
    i += 1;
  }
  return null;
}

/**
 * Finds the index immediately after an end tag (`</name ...>`), bogus comment (`</...`),
 * markup declaration (`<!...`), or processing instruction (`<?...`) starting at `lt`.
 */
function findCloseOrMarkupDeclEnd(html, lt) {
  if (html[lt + 1] === '/' && /[A-Za-z]/.test(html[lt + 2] || '')) {
    let nameEnd = lt + 2;
    while (nameEnd < html.length && !/[\t\n\f\r />]/.test(html[nameEnd])) {
      nameEnd += 1;
    }
    const open = findTagOpenEnd(html, nameEnd);
    return open ? open.openEnd + 1 : html.length;
  }
  const gt = html.indexOf('>', lt + 2);
  return gt < 0 ? html.length : gt + 1;
}

/**
 * Finds the matching `</tagName` closing tag in ASCII-lowercased HTML starting at `from`.
 */
function findRawTagClose(lower, tagName, from) {
  const needle = `</${tagName}`;
  let idx = from;
  while (idx < lower.length) {
    const found = lower.indexOf(needle, idx);
    if (found < 0) return null;
    const afterName = found + needle.length;
    const ch = lower[afterName];
    if (ch !== undefined && /[\t\n\f\r />]/.test(ch)) {
      const open = findTagOpenEnd(lower, afterName);
      if (!open) return null;
      return { bodyEnd: found, end: open.openEnd + 1 };
    }
    idx = afterName;
  }
  return null;
}

/**
 * Tag- and quote-aware HTML5 `<script>` scanner (handles HTML5 comments, skips quoted
 * attribute values and RCDATA/rawtext bodies, avoids naive regex bypasses like `data-src=`,
 * `title=">"`, `src = "/x"`, or `</script >`, and uses ASCII-only lowercasing so UTF-16
 * index offsets never shift). Throws on malformed, self-closing, or unclosed `<script>`.
 */
export function scanHtmlScripts(html) {
  const scripts = [];
  const lower = toAsciiLower(html);
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      pos = findCommentEnd(html, lt);
      continue;
    }
    const next = html[lt + 1];
    if (!next) break;
    if (next === '!' || next === '?' || next === '/') {
      pos = findCloseOrMarkupDeclEnd(html, lt);
      continue;
    }
    if (!/[A-Za-z]/.test(next)) {
      pos = lt + 1;
      continue;
    }
    let nameEnd = lt + 1;
    while (nameEnd < html.length && !/[\t\n\f\r />]/.test(html[nameEnd])) {
      nameEnd += 1;
    }
    const tagName = lower.slice(lt + 1, nameEnd);
    const open = findTagOpenEnd(html, nameEnd);
    if (!open) {
      if (tagName === 'script') {
        throw new Error('Malformed unclosed <script> opening tag in HTML');
      }
      break;
    }
    if (tagName === 'script') {
      if (open.selfClosing) {
        throw new Error('Malformed self-closing <script .../> tag in HTML (not void in HTML5)');
      }
      const attrs = parseTagAttributes(html.slice(nameEnd, open.openEnd));
      const srcAttr = attrs.find((a) => a.name === 'src') ?? null;
      const close = findRawTagClose(lower, 'script', open.openEnd + 1);
      if (!close) {
        throw new Error('Malformed unclosed <script> element in HTML');
      }
      scripts.push({
        start: lt,
        end: close.end,
        src: srcAttr ? srcAttr.value : null,
        body: html.slice(open.openEnd + 1, close.bodyEnd),
      });
      pos = close.end;
      continue;
    }
    if (RAW_OR_RCDATA_TAGS.has(tagName) && !open.selfClosing) {
      const close = findRawTagClose(lower, tagName, open.openEnd + 1);
      pos = close ? close.end : html.length;
      continue;
    }
    pos = open.openEnd + 1;
  }
  return scripts;
}

function parseTagAttributes(attrSlice) {
  const attrs = [];
  let i = 0;
  const len = attrSlice.length;
  while (i < len) {
    while (i < len && /[\s/]/.test(attrSlice[i])) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrSlice[i])) i += 1;
    const name = attrSlice.slice(nameStart, i).toLowerCase();
    while (i < len && /\s/.test(attrSlice[i])) i += 1;
    let value = '';
    if (attrSlice[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(attrSlice[i])) i += 1;
      if (attrSlice[i] === '"' || attrSlice[i] === "'") {
        const q = attrSlice[i++];
        const valStart = i;
        while (i < len && attrSlice[i] !== q) i += 1;
        value = attrSlice.slice(valStart, i);
        if (i < len) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrSlice[i])) i += 1;
        value = attrSlice.slice(valStart, i);
      }
    }
    if (name) attrs.push({ name, value });
  }
  return attrs;
}

function assertNoInlineHandlersOrJsUris(html) {
  const lower = toAsciiLower(html);
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      i = findCommentEnd(html, i);
      continue;
    }
    if (html[i] !== '<' || !/[A-Za-z]/.test(html[i + 1] || '')) {
      if (html[i] === '<' && (html[i + 1] === '!' || html[i + 1] === '?' || html[i + 1] === '/')) {
        i = findCloseOrMarkupDeclEnd(html, i);
        continue;
      }
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < html.length && !/[\t\n\f\r />]/.test(html[j])) j += 1;
    const tagName = lower.slice(i + 1, j);
    const open = findTagOpenEnd(html, j);
    const openEnd = open ? open.openEnd : html.length;
    const attrs = parseTagAttributes(html.slice(j, openEnd));
    for (const attr of attrs) {
      if (/^on[a-z]+$/.test(attr.name)) {
        throw new Error(`MV3 CSP violation: inline event handler "${attr.name}" found in HTML`);
      }
      if (/^\s*javascript\s*:/i.test(attr.value)) {
        throw new Error(`MV3 CSP violation: javascript: URI found in "${attr.name}" attribute`);
      }
    }
    if (!open) break;
    if ((tagName === 'script' || RAW_OR_RCDATA_TAGS.has(tagName)) && !open.selfClosing) {
      const close = findRawTagClose(lower, tagName, openEnd + 1);
      i = close ? close.end : html.length;
      continue;
    }
    i = openEnd + 1;
  }
}

export function extractSingleInlineThemeScript(html) {
  const scripts = scanHtmlScripts(html);
  const inline = scripts.filter((s) => s.src === null);
  if (inline.length !== 1) {
    throw new Error(
      `Expected exactly 1 inline <script> in dist-extension/index.html, found ${inline.length}`,
    );
  }
  const target = inline[0];
  const updatedHtml =
    html.slice(0, target.start) + '<script src="/theme-init.js"></script>' + html.slice(target.end);
  return { scriptBody: target.body.trim(), updatedHtml };
}

function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function assertEqualJson(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label} mismatch.\nExpected: ${JSON.stringify(expected)}\nActual:   ${JSON.stringify(actual)}`,
    );
  }
}

export function verifyExtensionOutput(outDir = OUT_DIR) {
  const resolvedOut = resolve(outDir);
  const indexPath = join(resolvedOut, 'index.html');
  const themeInitPath = join(resolvedOut, 'theme-init.js');
  const manifestPath = join(resolvedOut, 'manifest.json');
  const bgPath = join(resolvedOut, 'background.js');

  for (const required of [indexPath, themeInitPath, manifestPath, bgPath]) {
    if (!existsSync(required)) {
      throw new Error(`Missing required extension output: ${required}`);
    }
  }

  for (const entry of readdirSync(resolvedOut)) {
    if (entry === 'sw.js' || entry === 'manifest.webmanifest' || /^workbox-.*\.js$/i.test(entry)) {
      throw new Error(`Forbidden PWA artifact found in extension output: ${entry}`);
    }
  }

  const indexHtml = readFileSync(indexPath, 'utf8');
  const scripts = scanHtmlScripts(indexHtml);
  for (const script of scripts) {
    if (script.src === null) {
      throw new Error('MV3 CSP violation: inline <script> tag found in dist-extension/index.html');
    }
    if (script.body.trim().length > 0) {
      throw new Error('MV3 CSP violation: external <script> tag contains non-empty inline body');
    }
    const src = script.src.trim();
    if (!/^(?:\/(?!\/)|\.\/)/.test(src)) {
      throw new Error(`MV3 CSP violation: non-local script src "${src}" in index.html`);
    }
  }
  assertNoInlineHandlersOrJsUris(indexHtml);
  if (!scripts.some((s) => s.src?.trim() === '/theme-init.js')) {
    throw new Error('dist-extension/index.html is missing external <script src="/theme-init.js">');
  }
  const themeInitJs = readFileSync(themeInitPath, 'utf8').trim();
  if (!themeInitJs || !themeInitJs.includes('minptt_theme_v1')) {
    throw new Error('dist-extension/theme-init.js is empty or invalid');
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }
  if (!isValidChromeVersion(manifest.version)) {
    throw new Error(`Invalid manifest.version: ${manifest.version}`);
  }
  if (manifest.background?.service_worker !== 'background.js') {
    throw new Error(`Unexpected manifest.background.service_worker: ${JSON.stringify(manifest.background)}`);
  }
  if (manifest.content_security_policy?.extension_pages !== EXPECTED_EXTENSION_CSP) {
    throw new Error(
      `Unexpected manifest CSP: ${JSON.stringify(manifest.content_security_policy)}`,
    );
  }
  for (const forbiddenField of ['web_accessible_resources', 'content_scripts', 'externally_connectable']) {
    if (forbiddenField in manifest) {
      throw new Error(`Unexpected manifest field "${forbiddenField}"`);
    }
  }
  assertEqualJson(manifest.permissions, EXPECTED_PERMISSIONS, 'manifest.permissions');
  assertEqualJson(manifest.host_permissions, EXPECTED_HOST_PERMISSIONS, 'manifest.host_permissions');
  assertEqualJson(
    manifest.optional_host_permissions,
    EXPECTED_OPTIONAL_HOST_PERMISSIONS,
    'manifest.optional_host_permissions',
  );
  for (const size of ICON_SIZES) {
    const iconFile = join(resolvedOut, `icons/icon-${size}.png`);
    if (!existsSync(iconFile)) {
      throw new Error(`Missing extension icon: icons/icon-${size}.png`);
    }
  }

  const assetFiles = collectFiles(resolvedOut).filter((f) => /\.(?:js|mjs|css|html|json)$/i.test(f));
  for (const file of assetFiles) {
    const rel = relative(resolvedOut, file);
    const content = readFileSync(file, 'utf8');
    for (const { label, re } of FORBIDDEN_BUNDLE_PATTERNS) {
      if (re.test(content)) {
        throw new Error(`Forbidden ${label} leaked into dist-extension/${rel}`);
      }
    }
  }

  // Confirm extension adapter actually got compiled into the extension bundle.
  const hasLockSymbol = assetFiles.some(
    (f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes('minptt_ext_bbs_ws_lock'),
  );
  if (!hasLockSymbol) {
    throw new Error('Extension adapter appears missing from dist-extension JS bundle');
  }
}

function runBin(cmd, args, env) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  if (res.error) {
    const err = new Error(`Failed to execute ${cmd}: ${res.error.message}`);
    err.exitCode = 1;
    throw err;
  }
  if (res.status !== 0) {
    const err = new Error(`${cmd} ${args.join(' ')} exited with status ${res.status ?? 1}`);
    err.exitCode = res.status ?? 1;
    throw err;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const skipTsc = args.has('--skip-tsc') || process.env.MINPTT_SKIP_TSC === '1';
  const makeZip = args.has('--zip');

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  if (!skipTsc) {
    console.log('→ Typechecking (tsc --noEmit)...');
    try {
      runBin(npxCmd, ['tsc', '--noEmit'], process.env);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(typeof err?.exitCode === 'number' ? err.exitCode : 1);
    }
  }

  console.log('→ Building Vite bundle for Chrome MV3 extension...');
  const buildEnv = { ...process.env };
  for (const key of Object.keys(buildEnv)) {
    if (key.startsWith('VITE_NATIVE_SMOKE')) delete buildEnv[key];
  }
  delete buildEnv.VITE_MOBILE_BUILD;
  delete buildEnv.VITE_APP_VERSION;
  delete buildEnv.VITE_NIGHTLY_BUILD;
  delete buildEnv.VITE_DEMO_CHANNEL;
  buildEnv.VITE_EXTENSION_BUILD = '1';
  buildEnv.VITE_DISTRIBUTION_CHANNEL = 'web';
  buildEnv.VITE_ENABLE_SELF_UPDATE = 'false';
  buildEnv.VITE_DISABLE_ANALYTICS = 'true';
  buildEnv.VITE_DEMO_MODE = 'false';
  buildEnv.VITE_BASE_PATH = '/';
  buildEnv.VITE_OUT_DIR = 'dist-extension';

  try {
    runBin(npxCmd, ['vite', 'build'], buildEnv);

    console.log('→ Extracting inline theme-init script for MV3 CSP...');
    const builtIndexPath = join(OUT_DIR, 'index.html');
    const builtHtml = readFileSync(builtIndexPath, 'utf8');
    const { scriptBody, updatedHtml } = extractSingleInlineThemeScript(builtHtml);
    writeFileSync(join(OUT_DIR, 'theme-init.js'), `${scriptBody}\n`, 'utf8');
    writeFileSync(builtIndexPath, updatedHtml, 'utf8');

    console.log('→ Writing manifest.json, background.js, and icons...');
    const manifest = buildChromeManifest(pkg.version);
    writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    copyFileSync(join(ROOT, 'extension/background.js'), join(OUT_DIR, 'background.js'));
    mkdirSync(join(OUT_DIR, 'icons'), { recursive: true });
    for (const size of ICON_SIZES) {
      const src = join(ROOT, `extension/icons/icon-${size}.png`);
      if (!existsSync(src)) {
        throw new Error(`Missing ${src}. Run: node scripts/generate-icons.mjs --extension-only`);
      }
      copyFileSync(src, join(OUT_DIR, `icons/icon-${size}.png`));
    }

    console.log('→ Verifying extension CSP, manifest permissions, and DCE invariants...');
    verifyExtensionOutput(OUT_DIR);

    if (makeZip) {
      rmSync(ZIP_PATH, { force: true });
      execFileSync('zip', ['-rq', ZIP_PATH, '.'], { cwd: OUT_DIR, stdio: 'inherit' });
      console.log(`✓ Packaged ${ZIP_PATH}`);
    }

    console.log(`✓ Chrome MV3 extension ready in dist-extension/ (v${manifest.version})`);
  } catch (err) {
    rmSync(OUT_DIR, { recursive: true, force: true });
    if (makeZip) {
      rmSync(ZIP_PATH, { force: true });
    }
    console.error(err instanceof Error ? err.message : String(err));
    const exitCode =
      typeof err?.exitCode === 'number'
        ? err.exitCode
        : typeof err?.status === 'number'
          ? err.status
          : 1;
    process.exit(exitCode);
  }
}

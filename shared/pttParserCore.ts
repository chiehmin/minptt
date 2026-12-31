import type { ArticleLine, BoardClassEntry, RichSegment } from './types.js';
import { isValidBoardName } from './aid.js';
import { tokenizeFloorRefs } from './nestComments.js';

export const URL_REGEX = /(https?:\/\/(?:[^\s<>"'()[\]{}]|\([^\s<>"'()[\]{}]*\))+)/gi;
export const DIRECT_IMAGE_REGEX =
  /(?:\.(?:jpe?g|png|gif|webp)(?:\?.*)?$|^https?:\/\/pbs\.twimg\.com\/media\/[A-Za-z0-9_-]+(?:\?.*)?$)/i;
export const IMGUR_SINGLE_REGEX =
  /^https?:\/\/(?:www\.|m\.)?imgur\.com\/([A-Za-z0-9]{5,10})(?:\/)?(?:\?.*)?$/i;
export const IMGUR_APEX_DIRECT_REGEX =
  /^https?:\/\/(?:www\.|m\.)?imgur\.com\/([A-Za-z0-9]{5,10})\.(jpe?g|png|gif|webp)(?:\?.*)?$/i;
export const IMGUR_GIFV_REGEX =
  /^https?:\/\/(?:i\.|www\.|m\.)?imgur\.com\/([A-Za-z0-9]+)\.gifv(?:\?.*)?$/i;
export const IMGUR_DIRECT_REGEX =
  /^https?:\/\/i\.imgur\.com\/([A-Za-z0-9]+)\.(?:jpe?g|png|gif|webp)(?:\?.*)?$/i;
export const MEEE_DIRECT_REGEX =
  /^https?:\/\/(?:www\.)?meee\.com\.tw\/([A-Za-z0-9]{5,12})\.(jpe?g|png|gif|webp)(?:\?.*)?$/i;
export const MEEE_PAGE_REGEX =
  /^https?:\/\/(?:www\.)?meee\.com\.tw\/([A-Za-z0-9]{5,12})(?:\/)?(?:\?.*)?$/i;
export const DUK_PAGE_REGEX =
  /^https?:\/\/(?:www\.)?duk\.tw\/([A-Za-z0-9]{4,12})(?:\/)?(?:\?.*)?$/i;
export const VERB_VIEW_DIRECT_REGEX =
  /^https?:\/\/img\.verb\.tw\/view\/([A-Za-z0-9]{4,16})\.(jpe?g|png|gif|webp)(?:\?.*)?$/i;
export const VERB_VIEW_PAGE_REGEX =
  /^https?:\/\/img\.verb\.tw\/view\/([A-Za-z0-9]{4,16})(?:\/)?(?:\?.*)?$/i;
export const VERB_I_PAGE_REGEX =
  /^https?:\/\/i\.verb\.tw\/([A-Za-z0-9]{4,16})(?:\/)?(?:\?.*)?$/i;
export const YOUTUBE_REGEX =
  /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;

export const KNOWN_HTTPS_IMAGE_HOSTS = new Set([
  'i.imgur.com',
  'imgur.com',
  'www.imgur.com',
  'm.imgur.com',
  'i.meee.com.tw',
  'meee.com.tw',
  'www.meee.com.tw',
  'pbs.twimg.com',
  'iili.io',
  'files.catbox.moe',
  'i.redd.it',
  'preview.redd.it',
  'i.ibb.co',
  'i.postimg.cc',
  'upload.cc',
  'i.ytimg.com',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'duk.tw',
  'www.duk.tw',
  'i.verb.tw',
  'img.verb.tw',
]);

/**
 * Image hosts whose documented hotlink protection requires an HTTP `Referer` header
 * whenever the browser/WebView attaches `Sec-Fetch-Dest: image` (e.g. `img.verb.tw/home/developers/`).
 */
export const REFERER_REQUIRED_IMAGE_HOSTS = new Set(['i.verb.tw', 'img.verb.tw']);

export type ImageReferrerPolicy = 'no-referrer' | 'strict-origin-when-cross-origin';

/**
 * Returns `'no-referrer'` by default (privacy + compatibility with hosts that reject
 * `localhost` referrers), switching to `'strict-origin-when-cross-origin'` (origin-only,
 * never leaking article paths or downgrading `https -> http`) for hosts in
 * `REFERER_REQUIRED_IMAGE_HOSTS`.
 */
export function getImageReferrerPolicy(url?: string | null): ImageReferrerPolicy {
  if (!url || typeof url !== 'string') return 'no-referrer';
  try {
    const parsed = new URL(url.trim());
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      REFERER_REQUIRED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return 'strict-origin-when-cross-origin';
    }
  } catch {
    // invalid URL
  }
  return 'no-referrer';
}

const RESERVED_IMAGE_HOST_PATHS = new Set([
  'about',
  'terms',
  'privacy',
  'upload',
  'login',
  'register',
  'signin',
  'albums',
  'gallery',
  'api',
  'static',
  'assets',
  'search',
  'explore',
  'faq',
  'contact',
  'report',
]);

const MAX_IMAGE_FALLBACK_CANDIDATES = 4;
const EXTENSIONLESS_FALLBACK_EXTENSIONS = ['.png', '.webp', '.gif'] as const;

export const ALLOWED_ANSI_CLASSES = new Set([
  'f0',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'b0',
  'b1',
  'b2',
  'b3',
  'b4',
  'b5',
  'b6',
  'b7',
  'hl',
]);

export const SKIP_BODY_TAGS = new Set(['script', 'style']);

const PTT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const PTT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const ANSI_BLOCK_ART_REGEX = /[█▉▊▋▌▍▎▏▄▀▆▇▅▃▂▁▓▒░◢◣◤◥]/g;
const ANSI_BOX_STRUCTURE_REGEX = /[╭╮╰╯┌┐└┘├┤┬┴┼│║╔╗╚╝╠╣╦╩╬╞╟╡╢╤╥╧╨╪╫]/g;
const ANSI_BOX_JUNCTION_REGEX = /[┬┴┼╦╩╬╤╥╧╨╪╫]/g;
const HORIZONTAL_RULE_ONLY_REGEX = /^[\s─═\-_=~～*]+$/;
const ANSI_BG_PADDING_REGEX = / {3,}|\t/;
export const ANSI_BG_COLOR_REGEX = /\bb[1-7]\b/;
const ANSI_F2_REGEX = /\bf2\b/;
const CROSSPOST_META_REGEX = /^※\s*[A-Za-z0-9_]+:轉錄至看板\s/;

export type PushOriginToken =
  | 'origin'
  | 'originUrl'
  | 'selfUrl'
  | 'forwarder'
  | 'push'
  | 'other';

export function hasAnsiF2Class(colorClass?: string): boolean {
  return Boolean(colorClass && ANSI_F2_REGEX.test(colorClass));
}

export function classifyOriginScanLine(
  trimmedLine: string,
  hasF2: boolean,
  articleId: string,
): PushOriginToken {
  if (!hasF2) return 'other';
  if (trimmedLine.startsWith('※ 發信站:')) return 'origin';
  if (trimmedLine.startsWith('※ 轉錄者:')) return 'forwarder';
  if (trimmedLine.startsWith('※ 文章網址:')) {
    const cleanId = articleId.replace(/\.html$/i, '').trim().toLowerCase();
    if (cleanId && trimmedLine.toLowerCase().includes(`/${cleanId}.html`)) {
      return 'selfUrl';
    }
    return 'originUrl';
  }
  return 'other';
}

/**
 * Given an ordered stream of non-blank line/push markers extracted from `#main-content`,
 * returns the 0-based index of the official `f2` PTT origin marker separating body/signature
 * from real pushes — or `-1` when no such marker exists (e.g. edited posts with stripped
 * origin footer or minimal snippets).
 *
 * `www.ptt.cc` highlights any ANSI push-formatted line (including lines inside signature
 * files or quoted body text) as `<div class="push">`; any `.push` appearing before the
 * returned index belongs to the article body/signature rather than the push section.
 *
 * Priority:
 * 1. Last `selfUrl` (`※ 文章網址:` referencing the current `articleId`).
 * 2. Last non-crosspost `origin` (`※ 發信站:` not immediately followed by `※ 轉錄者:`),
 *    so `Fw:` crossposts keep their source-board pushes while pasted older footers are skipped.
 * 3. Last `originUrl` (`※ 文章網址:`) when `※ 發信站:` itself was removed.
 */
export function findPushOriginBoundaryIndex(tokens: readonly PushOriginToken[]): number {
  let lastSelfUrl = -1;
  let lastOrigin = -1;
  let lastOriginUrl = -1;
  let hasPush = false;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'push') {
      hasPush = true;
    } else if (tok === 'selfUrl') {
      lastSelfUrl = i;
    } else if (tok === 'originUrl') {
      lastOriginUrl = i;
    } else if (tok === 'origin' && tokens[i + 1] !== 'forwarder') {
      lastOrigin = i;
    }
  }
  if (!hasPush) return -1;
  if (lastSelfUrl >= 0) return lastSelfUrl;
  if (lastOrigin >= 0) return lastOrigin;
  return lastOriginUrl;
}

export function createOriginLineScanner(articleId: string) {
  const tokens: PushOriginToken[] = [];
  let curText = '';
  let curHasNonWs = false;
  let curHasF2 = false;

  const flush = () => {
    if (curHasNonWs) {
      tokens.push(classifyOriginScanLine(curText.trim(), curHasF2, articleId));
      curText = '';
      curHasNonWs = false;
      curHasF2 = false;
    } else if (curText.length > 0) {
      curText = '';
    }
  };

  const pushText = (raw: string, colorClass?: string) => {
    if (!raw) return;
    const normalized = raw.includes('\r') ? raw.replace(/\r/g, '') : raw;
    if (!normalized.includes('\n')) {
      if (!curHasNonWs && normalized.trim().length > 0) {
        curHasNonWs = true;
        curHasF2 = hasAnsiF2Class(colorClass);
      }
      curText += normalized;
      return;
    }
    const parts = normalized.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) flush();
      const part = parts[i];
      if (!curHasNonWs && part.trim().length > 0) {
        curHasNonWs = true;
        curHasF2 = hasAnsiF2Class(colorClass);
      }
      curText += part;
    }
  };

  const pushMarker = (token: 'push' | 'other'): number => {
    flush();
    const idx = tokens.length;
    tokens.push(token);
    return idx;
  };

  const finish = (): number => {
    flush();
    return findPushOriginBoundaryIndex(tokens);
  };

  return { flush, pushText, pushMarker, finish };
}

/**
 * Inserts a single space when flattening a pre-origin `<div class="push">` into a body line
 * whose `.push-ipdatetime` had its leading padding stripped (www.ptt.cc floats it right).
 */
export function ensureSpaceBeforeInlineToken(line: ArticleLine, nextText: string): void {
  if (nextText.trim().length === 0 || /^\s/.test(nextText)) return;
  const plain = getLinePlainText(line);
  if (plain.length > 0 && !/\s$/.test(plain)) {
    line.segments.push({ type: 'text', text: ' ' });
  }
}

export function isSameUserId(a?: string | null, b?: string | null): boolean {
  const na = a?.trim().toLowerCase();
  const nb = b?.trim().toLowerCase();
  return Boolean(na && nb && na === nb);
}

export function filterAnsiClass(rawClass?: string | null): string | undefined {
  if (!rawClass) return undefined;
  const kept = rawClass
    .split(/\s+/)
    .filter((token) => ALLOWED_ANSI_CLASSES.has(token));
  return kept.length > 0 ? kept.join(' ') : undefined;
}

export function mergeAnsiClass(inherited?: string, own?: string): string | undefined {
  if (!own) return inherited;
  if (!inherited) return own;
  let fg: string | undefined;
  let bg: string | undefined;
  let hl = false;
  for (const token of inherited.split(/\s+/)) {
    if (token.startsWith('f')) fg = token;
    else if (token.startsWith('b')) bg = token;
    else if (token === 'hl') hl = true;
  }
  for (const token of own.split(/\s+/)) {
    if (token.startsWith('f')) fg = token;
    else if (token.startsWith('b')) bg = token;
    else if (token === 'hl') hl = true;
  }
  const merged = [fg, bg, hl ? 'hl' : undefined].filter(Boolean);
  return merged.length > 0 ? merged.join(' ') : undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cleanFallbackTitle(raw: string | undefined | null, board: string): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  // Strip trailing PTT site & board suffixes (allowing hyphens/dots in board names like Boy-Girl)
  cleaned = cleaned.replace(/\s*-\s*看板\s+[A-Za-z0-9_.-]+?\s*-\s*批踢踢實業坊\s*$/i, '').trim();
  cleaned = cleaned.replace(/\s*-\s*批踢踢實業坊\s*$/i, '').trim();
  // Strip leading PTT site / board prefixes (never stripping article categories like [BOX ] or [問卦])
  cleaned = cleaned.replace(/^批踢踢實業坊\s*[-–—:|]\s*/i, '').trim();
  cleaned = cleaned.replace(/^看板\s+[A-Za-z0-9_.-]+\s*[-–—:|]\s*/i, '').trim();
  if (board) {
    const boardPrefixRe = new RegExp(`^${escapeRegExp(board)}\\s*看板\\s*[-–—:|]\\s*`, 'i');
    cleaned = cleaned.replace(boardPrefixRe, '').trim();
  }
  // Reject PTT's generic placeholders for metaline-stripped articles
  if (
    !cleaned ||
    cleaned === '閱讀文章' ||
    cleaned === '批踢踢實業坊' ||
    cleaned === '看板' ||
    cleaned === '(無標題)' ||
    cleaned === '無標題' ||
    (board && cleaned.toLowerCase() === `看板 ${board.toLowerCase()}`)
  ) {
    return '';
  }
  return cleaned;
}

export function formatPttTimestamp(articleId: string): string {
  const m = /^[MG]\.(\d+)\.A(?:\.[0-9A-Fa-f]{1,3})?$/.exec(articleId);
  if (!m) return '';
  const ts = parseInt(m[1], 10);
  if (!Number.isFinite(ts) || ts < 946684800 || ts > 4102444800) return '';
  // PTT operates in Asia/Taipei (fixed UTC+8, no DST)
  const d = new Date((ts + 8 * 3600) * 1000);
  const dow = PTT_DAYS[d.getUTCDay()];
  const mon = PTT_MONTHS[d.getUTCMonth()];
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${dow} ${mon} ${day} ${hh}:${mm}:${ss} ${d.getUTCFullYear()}`;
}

export function getLinePlainText(line: ArticleLine): string {
  return line.segments
    .map((s) =>
      s.type === 'text'
        ? s.text
        : s.type === 'floorRef'
          ? s.raw
          : s.type === 'link'
            ? s.label
            : s.url,
    )
    .join('');
}

export function getLineRawText(line: ArticleLine): string {
  return line.segments
    .map((s) =>
      s.type === 'text'
        ? s.text
        : s.type === 'floorRef'
          ? s.raw
          : s.type === 'image'
            ? s.originalUrl
            : s.url,
    )
    .join('');
}

export function getDisplayColumns(text: string): number {
  let cols = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    cols += cp <= 0x7f ? 1 : 2;
  }
  return cols;
}

export function detectHasAnsiArt(lines: ArticleLine[]): boolean {
  let blockChars = 0;
  let blockLines = 0;
  let curBlockRun = 0;
  let maxBlockRun = 0;

  let boxTableChars = 0;
  let boxTableLines = 0;
  let boxJunctions = 0;

  let bgLayoutLines = 0;

  let tableRunLen = 0;
  let tableRunWide45 = 0;
  let tableRunCols4 = 0;
  let tableRunWidePad = 0;
  let tableRunMaxCols = 0;
  let hasWideTable = false;

  let nonBlankBodyLines = 0;
  let structuredLines = 0;
  let bodyImageCount = 0;

  const flushTableRun = () => {
    if (
      (tableRunLen >= 4 &&
        tableRunWide45 >= 4 &&
        (tableRunCols4 >= 4 || (tableRunLen >= 6 && tableRunWidePad >= 4))) ||
      (tableRunLen >= 8 && tableRunCols4 >= 8 && tableRunMaxCols >= 44)
    ) {
      hasWideTable = true;
    }
    tableRunLen = 0;
    tableRunWide45 = 0;
    tableRunCols4 = 0;
    tableRunWidePad = 0;
    tableRunMaxCols = 0;
  };

  for (const line of lines) {
    if (line.isMeta || line.isSignature) continue;

    let hasBgLayout = false;
    let hasImageSeg = false;
    let hasUrlSeg = false;
    let bgSegCount = 0;
    let bgColors: Set<string> | null = null;
    for (const seg of line.segments) {
      if (seg.type === 'image') {
        hasImageSeg = true;
        hasUrlSeg = true;
        continue;
      }
      if (seg.type === 'link' || seg.type === 'youtube') {
        hasUrlSeg = true;
        continue;
      }
      if (seg.type === 'text' && seg.colorClass && ANSI_BG_COLOR_REGEX.test(seg.colorClass)) {
        bgSegCount++;
        if (
          (seg.text.length >= 2 && seg.text.trim().length === 0) ||
          ANSI_BG_PADDING_REGEX.test(seg.text)
        ) {
          hasBgLayout = true;
        }
        if (!bgColors) bgColors = new Set();
        bgColors.add(seg.colorClass);
      }
    }
    if (!hasBgLayout && bgSegCount >= 3 && (bgColors?.size ?? 0) >= 2) {
      hasBgLayout = true;
    }
    if (hasImageSeg) bodyImageCount++;

    const plain = getLinePlainText(line);
    const trimmed = plain.trim();

    if (hasBgLayout) {
      bgLayoutLines++;
    }

    if (!trimmed) {
      if (hasBgLayout) {
        nonBlankBodyLines++;
        structuredLines++;
      }
      continue;
    }

    nonBlankBodyLines++;
    let lineStructured = hasBgLayout;

    // Pure horizontal rule lines (e.g. ──────────) are never ANSI art; allow them inside table runs.
    if (HORIZONTAL_RULE_ONLY_REGEX.test(trimmed)) {
      if (lineStructured) structuredLines++;
      continue;
    }

    const blockCount = plain.match(ANSI_BLOCK_ART_REGEX)?.length ?? 0;
    if (blockCount > 0) {
      blockChars += blockCount;
      blockLines++;
      curBlockRun++;
      if (curBlockRun > maxBlockRun) maxBlockRun = curBlockRun;
      lineStructured = true;
    } else {
      curBlockRun = 0;
    }

    const cols = getDisplayColumns(plain.trimEnd());

    // Multi-column box-drawing tables only (>= 3 structural chars & width >= 32),
    // excluding 1-column decorative frames and pasted PTT `Q` AID info boxes.
    const boxCount = plain.match(ANSI_BOX_STRUCTURE_REGEX)?.length ?? 0;
    if (boxCount >= 3 && cols >= 32) {
      boxTableChars += boxCount;
      boxTableLines++;
      boxJunctions += plain.match(ANSI_BOX_JUNCTION_REGEX)?.length ?? 0;
      lineStructured = true;
    }

    // Contiguous wide aligned plain-text table / boxscore runs (excluding quotes and URL lines).
    let isTableRow = false;
    if (!line.isQuote && !hasUrlSeg && cols >= 30 && !/^https?:\/\//i.test(trimmed)) {
      const columns = trimmed.split(/ {2,}|\t+/).filter(Boolean);
      if (columns.length >= 3) {
        isTableRow = true;
        tableRunLen++;
        if (cols >= 45) tableRunWide45++;
        if (columns.length >= 4) tableRunCols4++;
        if (ANSI_BG_PADDING_REGEX.test(trimmed)) tableRunWidePad++;
        if (cols > tableRunMaxCols) tableRunMaxCols = cols;
        if (cols >= 45 || columns.length >= 4) lineStructured = true;
      }
    }
    if (!isTableRow) {
      flushTableRun();
    }

    if (lineStructured) {
      structuredLines++;
    }
  }

  flushTableRun();

  const hasBlockArt = blockChars >= 20 && blockLines >= 3 && maxBlockRun >= 3;
  const hasBoxTable = boxTableLines >= 4 && boxJunctions >= 2 && boxTableChars >= 12;
  const hasBgCanvas = bgLayoutLines >= 5;

  if (!hasBlockArt && !hasBoxTable && !hasBgCanvas && !hasWideTable) {
    return false;
  }

  // Keep image-heavy articles (e.g. photo unboxings with one small spec table) in Reading Mode
  // so inline images remain visible; readers can still tap the header 看板 toggle when needed.
  if (
    bodyImageCount >= 6 &&
    blockChars < 40 &&
    nonBlankBodyLines > 0 &&
    structuredLines / nonBlankBodyLines < 0.35
  ) {
    return false;
  }

  // Avoid shrinking long prose essays/rules into 80-col Board Mode for one tiny embedded table.
  if (structuredLines < 8 && nonBlankBodyLines >= 80 && blockChars < 40 && bgLayoutLines < 8) {
    return false;
  }

  return true;
}

export function isFooterMetaLine(trimmed: string): boolean {
  return (
    trimmed.startsWith('※ 發信站:') ||
    trimmed.startsWith('※ 文章網址:') ||
    trimmed.startsWith('※ 編輯:') ||
    trimmed.startsWith('※ 轉錄者:') ||
    CROSSPOST_META_REGEX.test(trimmed)
  );
}

export function isLineBlank(line: ArticleLine): boolean {
  if (line.segments.length === 0) return true;
  return line.segments.every(
    (seg) =>
      seg.type === 'text' &&
      seg.text.trim().length === 0 &&
      !(seg.colorClass && ANSI_BG_COLOR_REGEX.test(seg.colorClass)),
  );
}

export function parsePositiveIntAttr(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^[~#]+/, '').replace(/[Ff]$/, '').trim();
  if (!/^[1-9]\d*$/.test(cleaned)) return undefined;
  const n = parseInt(cleaned, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function parseIntAttr(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return undefined;
  const n = parseInt(trimmed, 10);
  return Number.isSafeInteger(n) ? n : undefined;
}

export function parsePushScore(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  if (s === '爆') return 100;
  if (s === 'XX') return -100;
  if (s.startsWith('X')) {
    const n = parseInt(s.slice(1), 10);
    return Number.isFinite(n) ? -n * 10 : -10;
  }
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

const OVER18_FORM_REGEX = /<form\b[^<>]*\baction\s*=\s*["'][^"']*\/ask\/over18/i;
const OVER18_META_REFRESH_REGEX =
  /<meta\b[^<>]*\bhttp-equiv\s*=\s*["']?refresh["']?[^<>]*\/ask\/over18/i;

function hasOver18ScriptGate(html: string): boolean {
  const lower = html.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const start = lower.indexOf('<script', pos);
    if (start < 0) return false;
    const nextCh = lower[start + 7];
    if (nextCh && nextCh !== '>' && !/\s/.test(nextCh)) {
      pos = start + 7;
      continue;
    }
    const tagEnd = lower.indexOf('>', start + 7);
    if (tagEnd < 0) return false;
    const close = lower.indexOf('</script', tagEnd + 1);
    if (close < 0) return false;
    const body = lower.slice(tagEnd + 1, close);
    if (body.includes('/ask/over18') && (body.includes('location') || body.includes('over18='))) {
      return true;
    }
    pos = close + 8;
  }
  return false;
}

export function isOver18Html(html: string): boolean {
  if (html.includes('class="over18-notice"') || html.includes('name="yes" value="yes"')) {
    return true;
  }
  if (!/\/ask\/over18/i.test(html)) {
    return false;
  }
  return (
    OVER18_FORM_REGEX.test(html) ||
    OVER18_META_REFRESH_REGEX.test(html) ||
    hasOver18ScriptGate(html)
  );
}

export function extractPageNumberFromHref(
  href: string | null | undefined,
  isSearch: boolean,
): number | null {
  if (!href) return null;
  if (isSearch) {
    const m = /[?&]page=(\d+)/.exec(href);
    return m ? parseInt(m[1], 10) : null;
  }
  const m = /index(\d+)\.html/.exec(href);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * Upgrades `http://` to `https://` for known HTTPS-capable image hosts so
 * iOS ATS and Android HTTPS WebView do not block cleartext image requests.
 */
export function upgradeKnownHttpsImageUrl(url: string): string {
  if (typeof url !== 'string' || !url) return url;
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === 'http:' &&
      !parsed.port &&
      KNOWN_HTTPS_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return url;
}

function isExtensionlessNormalizedImagePage(originalUrl?: string): boolean {
  if (!originalUrl || typeof originalUrl !== 'string') return false;
  const trimmed = originalUrl.trim();
  const meeeMatch = MEEE_PAGE_REGEX.exec(trimmed);
  if (meeeMatch && !RESERVED_IMAGE_HOST_PATHS.has(meeeMatch[1].toLowerCase())) {
    return true;
  }
  const dukMatch = DUK_PAGE_REGEX.exec(trimmed);
  if (dukMatch && !RESERVED_IMAGE_HOST_PATHS.has(dukMatch[1].toLowerCase())) {
    return true;
  }
  const verbViewMatch = VERB_VIEW_PAGE_REGEX.exec(trimmed);
  if (verbViewMatch && !RESERVED_IMAGE_HOST_PATHS.has(verbViewMatch[1].toLowerCase())) {
    return true;
  }
  const verbIMatch = VERB_I_PAGE_REGEX.exec(trimmed);
  if (verbIMatch && !RESERVED_IMAGE_HOST_PATHS.has(verbIMatch[1].toLowerCase())) {
    return true;
  }
  return false;
}

/**
 * Builds a deterministic, deduplicated, bounded (max 4) list of safe `http(s)`
 * candidate image URLs:
 * 1. If `url` is `http://` (without a custom port), tries `https://` first so
 *    iOS ATS / Android HTTPS WebView load cleanly, then falls back to `http://`.
 * 2. If `originalUrl` was an extensionless `meee.com.tw/<id>` or `duk.tw/<id>`
 *    page link normalized to `.jpg`, appends `.png`, `.webp`, `.gif` candidates.
 */
export function getImageFallbackCandidates(url: string, originalUrl?: string): string[] {
  if (typeof url !== 'string') return [];
  const trimmed = url.trim();
  if (!trimmed) return [];

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return [];
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return [];
  }

  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    if (candidates.length >= MAX_IMAGE_FALLBACK_CANDIDATES) return;
    try {
      const p = new URL(candidate);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') return;
      const href = p.href;
      if (!seen.has(href)) {
        seen.add(href);
        candidates.push(href);
      }
    } catch {
      // ignore invalid candidate
    }
  };

  let primary = parsed;
  if (parsed.protocol === 'http:' && !parsed.port) {
    const upgraded = new URL(parsed.href);
    upgraded.protocol = 'https:';
    add(upgraded.href);
    primary = upgraded;
    if (!isExtensionlessNormalizedImagePage(originalUrl)) {
      add(parsed.href);
    }
  } else {
    add(parsed.href);
  }

  if (
    isExtensionlessNormalizedImagePage(originalUrl) &&
    /\.jpg$/i.test(primary.pathname)
  ) {
    for (const ext of EXTENSIONLESS_FALLBACK_EXTENSIONS) {
      const alt = new URL(primary.href);
      alt.pathname = primary.pathname.replace(/\.jpg$/i, ext);
      add(alt.href);
    }
  }

  if (parsed.protocol === 'http:' && !parsed.port) {
    add(parsed.href);
  }

  return candidates;
}

function trimTrailingUrlPunctuation(rawUrl: string): string {
  let url = rawUrl;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (
      last === '.' ||
      last === ',' ||
      last === ';' ||
      last === ':' ||
      last === '!' ||
      last === '?'
    ) {
      url = url.slice(0, -1);
    } else if (last === ')') {
      let open = 0;
      let close = 0;
      for (let i = 0; i < url.length; i++) {
        if (url[i] === '(') open++;
        else if (url[i] === ')') close++;
      }
      if (close > open) {
        url = url.slice(0, -1);
      } else {
        break;
      }
    } else {
      break;
    }
  }
  return url;
}

export function classifyUrl(rawUrl: string): RichSegment {
  const url = trimTrailingUrlPunctuation(rawUrl);
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { type: 'text', text: rawUrl };
    }
  } catch {
    return { type: 'text', text: rawUrl };
  }

  const ytMatch = YOUTUBE_REGEX.exec(url);
  if (ytMatch) {
    return { type: 'youtube', videoId: ytMatch[1], url };
  }

  const imgurApexDirect = IMGUR_APEX_DIRECT_REGEX.exec(url);
  if (imgurApexDirect) {
    const [, id, ext] = imgurApexDirect;
    return {
      type: 'image',
      url: `https://i.imgur.com/${id}.${ext.toLowerCase()}`,
      originalUrl: url,
    };
  }

  const imgurGifv = IMGUR_GIFV_REGEX.exec(url);
  if (imgurGifv) {
    return {
      type: 'image',
      url: `https://i.imgur.com/${imgurGifv[1]}.gif`,
      originalUrl: url,
    };
  }

  const meeeDirect = MEEE_DIRECT_REGEX.exec(url);
  if (meeeDirect) {
    const [, id, ext] = meeeDirect;
    return {
      type: 'image',
      url: `https://i.meee.com.tw/${id}.${ext.toLowerCase()}`,
      originalUrl: url,
    };
  }

  // `img.verb.tw/view/<id>.<ext>` serves an HTML viewer page even with an image extension;
  // resolve it to the documented direct image host `i.verb.tw/<id>.<ext>` before DIRECT_IMAGE_REGEX.
  const verbViewDirect = VERB_VIEW_DIRECT_REGEX.exec(url);
  if (verbViewDirect) {
    const [, id, ext] = verbViewDirect;
    return {
      type: 'image',
      url: `https://i.verb.tw/${id}.${ext.toLowerCase()}`,
      originalUrl: url,
    };
  }

  if (IMGUR_DIRECT_REGEX.test(url) || DIRECT_IMAGE_REGEX.test(url)) {
    return { type: 'image', url: upgradeKnownHttpsImageUrl(url), originalUrl: url };
  }

  const imgurSingle = IMGUR_SINGLE_REGEX.exec(url);
  if (imgurSingle) {
    const id = imgurSingle[1];
    if (!RESERVED_IMAGE_HOST_PATHS.has(id.toLowerCase())) {
      return {
        type: 'image',
        url: `https://i.imgur.com/${id}.jpg`,
        originalUrl: url,
      };
    }
  }

  const meeePage = MEEE_PAGE_REGEX.exec(url);
  if (meeePage) {
    const id = meeePage[1];
    if (!RESERVED_IMAGE_HOST_PATHS.has(id.toLowerCase())) {
      return {
        type: 'image',
        url: `https://i.meee.com.tw/${id}.jpg`,
        originalUrl: url,
      };
    }
  }

  const dukPage = DUK_PAGE_REGEX.exec(url);
  if (dukPage) {
    const id = dukPage[1];
    if (!RESERVED_IMAGE_HOST_PATHS.has(id.toLowerCase())) {
      return {
        type: 'image',
        url: `https://duk.tw/${id}.jpg`,
        originalUrl: url,
      };
    }
  }

  const verbPage = VERB_VIEW_PAGE_REGEX.exec(url) ?? VERB_I_PAGE_REGEX.exec(url);
  if (verbPage) {
    const id = verbPage[1];
    if (!RESERVED_IMAGE_HOST_PATHS.has(id.toLowerCase())) {
      return {
        type: 'image',
        url: `https://i.verb.tw/${id}.jpg`,
        originalUrl: url,
      };
    }
  }

  return { type: 'link', url, label: url };
}

export function tokenizeTextWithUrls(text: string, colorClass?: string): RichSegment[] {
  if (!text) return [];
  if (!text.includes('://')) {
    return [{ type: 'text', text, ...(colorClass ? { colorClass } : {}) }];
  }
  const segments: RichSegment[] = [];
  let lastIdx = 0;

  URL_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_REGEX.exec(text)) !== null) {
    if (match.index > lastIdx) {
      segments.push({
        type: 'text',
        text: text.slice(lastIdx, match.index),
        ...(colorClass ? { colorClass } : {}),
      });
    }
    const rawUrl = match[1];
    const cleanUrl = trimTrailingUrlPunctuation(rawUrl);
    const trailing = rawUrl.slice(cleanUrl.length);
    segments.push(classifyUrl(cleanUrl));
    if (trailing) {
      segments.push({
        type: 'text',
        text: trailing,
        ...(colorClass ? { colorClass } : {}),
      });
    }
    lastIdx = match.index + rawUrl.length;
  }

  if (lastIdx < text.length) {
    segments.push({
      type: 'text',
      text: text.slice(lastIdx),
      ...(colorClass ? { colorClass } : {}),
    });
  }
  return segments;
}

export function tokenizeCommentText(text: string, colorClass?: string): RichSegment[] {
  return tokenizeFloorRefs(tokenizeTextWithUrls(text, colorClass));
}

export const PTT_ROOT_CLASS_ID = 1;
const MAX_PTT_CLASS_ID = 1_000_000;
const CLS_HREF_REGEX = /^\/cls\/(\d+)(?:\/)?$/i;
const BOARD_HREF_REGEX = /^\/bbs\/([^/?#]+)\/index\.html$/i;

export function isValidClassId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= MAX_PTT_CLASS_ID;
}

export function parseBoardNuser(nuserRaw: string): number {
  const nuser = parseInt(nuserRaw, 10);
  if (Number.isFinite(nuser)) return nuser;
  if (nuserRaw === 'HOT') return 100;
  if (nuserRaw === '爆') return 1000;
  return 0;
}

export function parseBoardClassRow(raw: {
  href: string | null | undefined;
  name: string;
  nuserRaw: string;
  className: string;
  title: string;
}): BoardClassEntry | null {
  const href = raw.href?.trim() || '';
  if (!href) return null;

  const clsMatch = CLS_HREF_REGEX.exec(href);
  if (clsMatch) {
    const classId = Number(clsMatch[1]);
    if (!isValidClassId(classId)) return null;
    const name = raw.name.trim();
    const title = raw.title.trim().replace(/^Σ\s*/, '').trim();
    if (!name && !title) return null;
    return {
      kind: 'class',
      classId,
      name: name || `cls_${classId}`,
      className: raw.className.trim(),
      title: title || name || `分類 #${classId}`,
    };
  }

  const boardMatch = BOARD_HREF_REGEX.exec(href);
  if (boardMatch) {
    let decodedBoard = boardMatch[1];
    try {
      decodedBoard = decodeURIComponent(decodedBoard);
    } catch {
      // keep raw path segment
    }
    const name = raw.name.trim() || decodedBoard.trim();
    if (!name || !isValidBoardName(name)) return null;
    const nuserRaw = raw.nuserRaw.trim();
    return {
      kind: 'board',
      name,
      nuser: parseBoardNuser(nuserRaw),
      nuserRaw,
      className: raw.className.trim(),
      title: raw.title.trim(),
    };
  }

  return null;
}

/**
 * Split PTT class title (e.g. `市民廣場     報告站長 PTT咬我` or `人生規劃局 → 人生/理財/考試`)
 * into a concise primary heading and optional secondary description for clean list rendering.
 */
export function formatBoardClassTitle(rawTitle: string): {
  heading: string;
  description: string;
} {
  const cleaned = rawTitle.trim().replace(/^Σ\s*/, '').trim();
  if (!cleaned) return { heading: '', description: '' };

  const arrowIdx = cleaned.indexOf('→');
  if (arrowIdx > 0) {
    const head = cleaned.slice(0, arrowIdx).trim();
    const tail = cleaned.slice(arrowIdx + 1).trim();
    if (head && tail) return { heading: head, description: tail };
  }

  const multiSpace = /^(\S+)\s{2,}(.+)$/.exec(cleaned);
  if (multiSpace) {
    const head = multiSpace[1].trim();
    const tail = multiSpace[2].trim().replace(/\s{2,}/g, ' ');
    if (head && tail) return { heading: head, description: tail };
  }

  return { heading: cleaned.replace(/\s{2,}/g, ' '), description: '' };
}

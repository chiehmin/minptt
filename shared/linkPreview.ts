import { upgradeKnownHttpsImageUrl } from './pttParserCore.js';

export interface LinkPreviewData {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
  domain: string;
}

export const LINK_PREVIEW_MAX_BYTES = 98_304; // 96 KB
const MAX_TITLE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 260;
const MAX_SITE_NAME_LENGTH = 80;

const NON_HTML_EXTENSION_RE =
  /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|mp4|mov|webm|mp3|wav|pdf|zip|rar|7z|tar|gz|apk|ipa|exe|dmg)$/i;

const DIRECT_IMAGE_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
]);

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bull: '\u2022',
  middot: '\u00b7',
  times: '\u00d7',
};

function parseIPv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

export function isBlockedIPv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIPv6Bytes(raw: string): Uint8Array | null {
  let input = raw.trim().toLowerCase();
  if (input.startsWith('[') && input.endsWith(']')) {
    input = input.slice(1, -1);
  }
  const zoneIdx = input.indexOf('%');
  if (zoneIdx !== -1) {
    input = input.slice(0, zoneIdx);
  }
  if (!input.includes(':')) return null;

  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = input.lastIndexOf(':');
  const tail = input.slice(lastColon + 1);
  let ipv4Tail: [number, number, number, number] | null = null;
  if (tail.includes('.')) {
    ipv4Tail = parseIPv4Octets(tail);
    if (!ipv4Tail) return null;
    const hi = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16);
    const lo = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16);
    input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = input.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const parts = segment.split(':');
    const out: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };

  let groups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const parsed = parseGroups(input);
    if (!parsed || parsed.length !== 8) return null;
    groups = parsed;
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    bytes[i * 2] = (groups[i] >> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i] & 0xff;
  }
  return bytes;
}

export function isBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();
  if (!trimmed) return true;

  const v4 = parseIPv4Octets(trimmed);
  if (v4) {
    return isBlockedIPv4Octets(v4[0], v4[1], v4[2], v4[3]);
  }

  const v6 = parseIPv6Bytes(trimmed);
  if (!v6) return true;

  // :: (unspecified) and ::1 (loopback)
  let prefixZero15 = true;
  for (let i = 0; i < 15; i++) {
    if (v6[i] !== 0) {
      prefixZero15 = false;
      break;
    }
  }
  if (prefixZero15 && (v6[15] === 0 || v6[15] === 1)) {
    return true;
  }

  // IPv4-mapped ::ffff:0:0/96
  let isIpv4Mapped = true;
  for (let i = 0; i < 10; i++) {
    if (v6[i] !== 0) {
      isIpv4Mapped = false;
      break;
    }
  }
  if (isIpv4Mapped && v6[10] === 0xff && v6[11] === 0xff) {
    return isBlockedIPv4Octets(v6[12], v6[13], v6[14], v6[15]);
  }

  // Deprecated IPv4-compatible ::/96
  let isIpv4Compat = true;
  for (let i = 0; i < 12; i++) {
    if (v6[i] !== 0) {
      isIpv4Compat = false;
      break;
    }
  }
  if (isIpv4Compat) {
    return isBlockedIPv4Octets(v6[12], v6[13], v6[14], v6[15]);
  }

  // NAT64 well-known prefix 64:ff9b::/96
  if (
    v6[0] === 0x00 &&
    v6[1] === 0x64 &&
    v6[2] === 0xff &&
    v6[3] === 0x9b &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 0 &&
    v6[8] === 0 &&
    v6[9] === 0 &&
    v6[10] === 0 &&
    v6[11] === 0
  ) {
    return isBlockedIPv4Octets(v6[12], v6[13], v6[14], v6[15]);
  }

  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765)
  let isIpv4Translated = true;
  for (let i = 0; i < 8; i++) {
    if (v6[i] !== 0) {
      isIpv4Translated = false;
      break;
    }
  }
  if (isIpv4Translated && v6[8] === 0xff && v6[9] === 0xff && v6[10] === 0 && v6[11] === 0) {
    return true;
  }

  // NAT64 local-use prefix 64:ff9b:1::/48 (RFC 8215)
  if (
    v6[0] === 0x00 &&
    v6[1] === 0x64 &&
    v6[2] === 0xff &&
    v6[3] === 0x9b &&
    v6[4] === 0x00 &&
    v6[5] === 0x01
  ) {
    return true;
  }

  // Teredo 2001::/32
  if (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0x00 && v6[3] === 0x00) return true;
  // Documentation 2001:db8::/32
  if (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0x0d && v6[3] === 0xb8) return true;
  // 6to4 2002::/16
  if (v6[0] === 0x20 && v6[1] === 0x02) return true;

  // ULA fc00::/7
  if ((v6[0] & 0xfe) === 0xfc) return true;
  // Link-local fe80::/10
  if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0x80) return true;
  // Deprecated site-local fec0::/10
  if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0xc0) return true;
  // Multicast ff00::/8
  if (v6[0] === 0xff) return true;
  // Discard-only 100::/64
  if (
    v6[0] === 0x01 &&
    v6[1] === 0x00 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 0
  ) {
    return true;
  }

  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!normalized) return true;

  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === 'local' ||
    normalized.endsWith('.local') ||
    normalized === 'internal' ||
    normalized.endsWith('.internal')
  ) {
    return true;
  }

  const unbracketed =
    normalized.startsWith('[') && normalized.endsWith(']')
      ? normalized.slice(1, -1)
      : normalized;

  if (parseIPv4Octets(unbracketed) || parseIPv6Bytes(unbracketed)) {
    return isBlockedIpAddress(unbracketed);
  }

  // Reject single-label hostnames (e.g. intranet, metadata) that cannot be public domains
  if (!unbracketed.includes('.')) {
    return true;
  }

  return false;
}

export function isSafeLinkPreviewUrlSyntax(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.port) {
    const expectedPort = parsed.protocol === 'https:' ? '443' : '80';
    if (parsed.port !== expectedPort) {
      return false;
    }
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (isBlockedHostname(parsed.hostname)) {
    return false;
  }

  return true;
}

export function isPreviewableUrl(raw: string): boolean {
  if (!isSafeLinkPreviewUrlSyntax(raw)) return false;
  const parsed = new URL(raw.trim());
  const pathname = parsed.pathname.toLowerCase();
  if (NON_HTML_EXTENSION_RE.test(pathname)) {
    return false;
  }
  return true;
}

export function isDirectImageContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  return DIRECT_IMAGE_CONTENT_TYPES.has(mime);
}

export function buildDirectImageLinkPreview(finalUrl: string): LinkPreviewData | null {
  if (!isSafeLinkPreviewUrlSyntax(finalUrl)) return null;
  const parsed = new URL(finalUrl.trim());
  const safeUrl = upgradeKnownHttpsImageUrl(parsed.toString());
  const domain = parsed.hostname.toLowerCase().replace(/^www\./, '');
  return {
    url: safeUrl,
    domain,
    image: safeUrl,
  };
}

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const cp = parseInt(hex, 16);
        if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return match;
          }
        }
        return match;
      }
      if (dec !== undefined) {
        const cp = parseInt(dec, 10);
        if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return match;
          }
        }
        return match;
      }
      if (named !== undefined) {
        const key = named.toLowerCase();
        if (Object.hasOwn(NAMED_HTML_ENTITIES, key)) return NAMED_HTML_ENTITIES[key];
      }
      return match;
    },
  );
}

function normalizeText(raw: string | undefined, maxLen: number): string | undefined {
  if (!raw) return undefined;
  const decoded = decodeHtmlEntities(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!decoded) return undefined;
  if (decoded.length <= maxLen) return decoded;
  const sliced = Array.from(decoded).slice(0, maxLen - 1).join('').trimEnd();
  return `${sliced}\u2026`;
}

function resolveSafeImageUrl(raw: string | undefined, baseUrl: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = decodeHtmlEntities(raw).trim();
  if (!cleaned || /[\u0000-\u001f\u007f]/.test(cleaned)) return undefined;
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return undefined;
    }
    if (resolved.username || resolved.password) {
      return undefined;
    }
    if (isBlockedHostname(resolved.hostname)) {
      return undefined;
    }
    return upgradeKnownHttpsImageUrl(resolved.toString());
  } catch {
    return undefined;
  }
}

function toAsciiLower(input: string): string {
  return input.replace(/[A-Z]+/g, (segment) => segment.toLowerCase());
}

function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function findClosingTag(
  lower: string,
  tagName: string,
  from: number,
): { start: number; end: number } | null {
  const needle = `</${tagName}`;
  const len = lower.length;
  let pos = from;
  while (pos < len) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return null;
    let cur = idx + needle.length;
    while (cur < len && isAsciiWhitespace(lower.charCodeAt(cur))) {
      cur++;
    }
    if (cur < len && lower.charCodeAt(cur) === 62 /* '>' */) {
      return { start: idx, end: cur + 1 };
    }
    pos = cur;
  }
  return null;
}

function extractHeadSlice(html: string): { head: string; lowerHead: string } {
  const bounded = html.length > LINK_PREVIEW_MAX_BYTES ? html.slice(0, LINK_PREVIEW_MAX_BYTES) : html;
  const lower = toAsciiLower(bounded);
  const len = bounded.length;
  // Single linear O(N) scan up to the first real `</head>`: strips comments, `<script>`, and
  // `<style>` while preserving `<title>` (ignoring `</head>` inside RCDATA/quoted attributes)
  // so `<!--` inside `<script>` can never swallow `</head>` and pull `<body>` metadata in.
  const parts: string[] = [];
  let copyFrom = 0;
  let i = 0;
  while (i < len) {
    const lt = bounded.indexOf('<', i);
    if (lt === -1) break;
    if (lower.startsWith('<!--', lt)) {
      parts.push(bounded.slice(copyFrom, lt));
      const end = bounded.indexOf('-->', lt + 4);
      if (end === -1) {
        copyFrom = len;
        break;
      }
      i = end + 3;
      copyFrom = i;
      continue;
    }
    if (lower.startsWith('</head', lt)) {
      let cur = lt + 6;
      while (cur < len && isAsciiWhitespace(lower.charCodeAt(cur))) cur++;
      if (cur < len && lower.charCodeAt(cur) === 62 /* '>' */) {
        parts.push(bounded.slice(copyFrom, cur + 1));
        const head = parts.join('');
        return { head, lowerHead: toAsciiLower(head) };
      }
    }
    const rawTag = lower.startsWith('<script', lt)
      ? 'script'
      : lower.startsWith('<style', lt)
        ? 'style'
        : lower.startsWith('<title', lt)
          ? 'title'
          : null;
    if (rawTag) {
      const afterName = lt + 1 + rawTag.length;
      if (afterName >= len || !isAsciiWordChar(lower.charCodeAt(afterName))) {
        let openEnd = afterName;
        let quote = 0;
        while (openEnd < len) {
          const ch = bounded.charCodeAt(openEnd);
          if (quote !== 0) {
            if (ch === quote) quote = 0;
          } else if (ch === 34 || ch === 39) {
            quote = ch;
          } else if (ch === 62) {
            break;
          }
          openEnd++;
        }
        if (openEnd >= len) {
          if (rawTag !== 'title') {
            parts.push(bounded.slice(copyFrom, lt));
            copyFrom = len;
          }
          break;
        }
        const close = findClosingTag(lower, rawTag, openEnd + 1);
        if (rawTag === 'title') {
          if (!close) break;
          i = close.end;
          continue;
        }
        parts.push(bounded.slice(copyFrom, lt));
        if (!close) {
          copyFrom = len;
          break;
        }
        i = close.end;
        copyFrom = i;
        continue;
      }
    }
    // Skip normal opening/closing tag while respecting quoted attribute values so
    // `content="</head>"` inside `<meta>` cannot terminate the head slice early.
    const nextCode = lt + 1 < len ? lower.charCodeAt(lt + 1) : 0;
    if (
      (nextCode >= 97 && nextCode <= 122) ||
      nextCode === 47 /* '/' */ ||
      nextCode === 33 /* '!' */
    ) {
      let cur = lt + 2;
      let quote = 0;
      while (cur < len) {
        const ch = bounded.charCodeAt(cur);
        if (quote !== 0) {
          if (ch === quote) quote = 0;
        } else if (ch === 34 || ch === 39) {
          quote = ch;
        } else if (ch === 62) {
          cur++;
          break;
        }
        cur++;
      }
      i = cur;
      continue;
    }
    i = lt + 1;
  }
  if (copyFrom === 0) {
    return { head: bounded, lowerHead: lower };
  }
  if (copyFrom < len) {
    parts.push(bounded.slice(copyFrom));
  }
  const head = parts.join('');
  return { head, lowerHead: toAsciiLower(head) };
}

function findMetaTagBodies(head: string, lowerHead: string): string[] {
  const bodies: string[] = [];
  const needle = '<meta';
  const len = head.length;
  let pos = 0;
  while (pos < len) {
    const start = lowerHead.indexOf(needle, pos);
    if (start === -1) break;
    const afterName = start + needle.length;
    if (afterName < len && isAsciiWordChar(lowerHead.charCodeAt(afterName))) {
      pos = afterName;
      continue;
    }
    // Single forward pass honoring quoted attribute values; never backtracks on unclosed quotes/tags
    let i = afterName;
    let quote = 0; // 0 = unquoted, 34 = '"', 39 = "'"
    let foundEnd = false;
    while (i < len) {
      const ch = lowerHead.charCodeAt(i);
      if (quote !== 0) {
        if (ch === quote) quote = 0;
      } else if (ch === 34 || ch === 39) {
        quote = ch;
      } else if (ch === 62 /* '>' */) {
        foundEnd = true;
        break;
      }
      i++;
    }
    if (!foundEnd) break;
    let bodyEnd = i;
    if (bodyEnd > afterName && head.charCodeAt(bodyEnd - 1) === 47 /* '/' */) {
      bodyEnd--;
    }
    bodies.push(head.slice(afterName, bodyEnd));
    pos = i + 1;
  }
  return bodies;
}

function extractTitleText(head: string, lowerHead: string): string | undefined {
  const needle = '<title';
  const len = head.length;
  let pos = 0;
  while (pos < len) {
    const start = lowerHead.indexOf(needle, pos);
    if (start === -1) return undefined;
    const afterName = start + needle.length;
    if (afterName < len && isAsciiWordChar(lowerHead.charCodeAt(afterName))) {
      pos = afterName;
      continue;
    }
    const openEnd = lowerHead.indexOf('>', afterName);
    if (openEnd === -1) return undefined;
    const close = findClosingTag(lowerHead, 'title', openEnd + 1);
    if (!close) return undefined;
    return head.slice(openEnd + 1, close.start);
  }
  return undefined;
}

function parseTagAttributes(attrSource: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrRe =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrSource)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    if (!attrs.has(name)) {
      attrs.set(name, val);
    }
  }
  return attrs;
}

export function parseLinkPreviewHtml(html: string, baseUrl: string): LinkPreviewData | null {
  if (typeof html !== 'string' || typeof baseUrl !== 'string' || !html.trim()) {
    return null;
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(baseUrl.trim());
  } catch {
    return null;
  }
  if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
    return null;
  }

  const { head, lowerHead } = extractHeadSlice(html);
  const metaValues = new Map<string, string[]>();

  for (const attrSource of findMetaTagBodies(head, lowerHead)) {
    const attrs = parseTagAttributes(attrSource);
    const content = attrs.get('content');
    if (content === undefined || !content.trim()) continue;

    const keys = [attrs.get('property'), attrs.get('name')]
      .map((k) => k?.trim().toLowerCase())
      .filter((k): k is string => Boolean(k));

    for (const key of keys) {
      let list = metaValues.get(key);
      if (!list) {
        list = [];
        metaValues.set(key, list);
      }
      list.push(content);
    }
  }

  const firstNormalizedMeta = (maxLen: number, ...keys: string[]): string | undefined => {
    for (const key of keys) {
      const list = metaValues.get(key);
      if (!list) continue;
      for (const item of list) {
        const normalized = normalizeText(item, maxLen);
        if (normalized) return normalized;
      }
    }
    return undefined;
  };

  const title =
    firstNormalizedMeta(MAX_TITLE_LENGTH, 'og:title', 'twitter:title') ??
    normalizeText(extractTitleText(head, lowerHead), MAX_TITLE_LENGTH);
  const description = firstNormalizedMeta(
    MAX_DESCRIPTION_LENGTH,
    'og:description',
    'twitter:description',
    'description',
  );
  const siteName = firstNormalizedMeta(MAX_SITE_NAME_LENGTH, 'og:site_name');

  let image: string | undefined;
  for (const key of ['og:image', 'og:image:secure_url', 'twitter:image', 'twitter:image:src']) {
    const candidates = metaValues.get(key);
    if (!candidates) continue;
    for (const candidate of candidates) {
      const resolved = resolveSafeImageUrl(candidate, parsedBase.toString());
      if (resolved) {
        image = resolved;
        break;
      }
    }
    if (image) break;
  }

  if (!title && !description && !image) {
    return null;
  }

  const domain = parsedBase.hostname.toLowerCase().replace(/^www\./, '');

  return {
    url: parsedBase.toString(),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(siteName ? { siteName } : {}),
    domain,
  };
}

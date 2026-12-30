import { isBlockedHostname, isSafeLinkPreviewUrlSyntax } from './linkPreview.js';

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024;
export const DEFAULT_SHORTEN_MIN_LENGTH = 28;
export const MAX_SHORTEN_URL_LENGTH = 2048;

const ALLOWED_IMAGE_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_IMAGE_MIME_TYPES);

const ALREADY_SHORT_HOSTS: ReadonlySet<string> = new Set([
  'is.gd',
  'v.gd',
  'tinyurl.com',
  'bit.ly',
  'reurl.cc',
  'pse.is',
  'youtu.be',
  't.co',
  'ppt.cc',
  'iili.io',
]);

// Match http(s) URLs while stopping at whitespace, quotes, angle brackets, and fullwidth CJK punctuation.
export const URL_CANDIDATE_RE =
  /https?:\/\/[^\s<>"'\u3000\u3001\u3002\u3008-\u3011\uff01\uff08\uff09\uff0c\uff1a\uff1b\uff1f]+/gi;

const MIME_TO_EXT: Record<AllowedImageMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function isAllowedImageMimeType(mime: string): mime is AllowedImageMimeType {
  return ALLOWED_IMAGE_MIME_SET.has(mime.trim().toLowerCase());
}

export function normalizeImageMimeType(mime: string | undefined): AllowedImageMimeType | null {
  if (!mime) return null;
  const lower = mime.trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  return isAllowedImageMimeType(lower) ? lower : null;
}

export function inferImageMimeFromFilename(filename: string | undefined): AllowedImageMimeType | null {
  if (!filename) return null;
  const lower = filename.trim().toLowerCase();
  if (/\.jpe?g$/.test(lower)) return 'image/jpeg';
  if (/\.png$/.test(lower)) return 'image/png';
  if (/\.webp$/.test(lower)) return 'image/webp';
  if (/\.gif$/.test(lower)) return 'image/gif';
  return null;
}

export function sanitizeUploadFilename(
  filename: string | undefined,
  mimeType: AllowedImageMimeType,
): string {
  const ext = MIME_TO_EXT[mimeType];
  const raw = (filename ?? '').trim();
  const baseName = raw.split(/[\\/]/).pop() ?? '';
  const withoutExt = baseName.replace(/\.[^.]+$/, '');
  const cleaned = withoutExt
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
  return `${cleaned || 'upload'}.${ext}`;
}

export function isSafeHttpsUrl(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SHORTEN_URL_LENGTH) return false;
  if (!trimmed.startsWith('https://')) return false;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) return false;
  if (parsed.username || parsed.password) return false;
  if (isBlockedHostname(parsed.hostname)) return false;
  return true;
}

/**
 * Validates that a URL is a public http(s) URL safe to pass to URL shorteners
 * (rejects credentials, control characters, localhost, .local, .internal, and private/reserved IPs).
 */
export function isValidShortenTargetUrl(raw: string): boolean {
  return isSafeLinkPreviewUrlSyntax(raw);
}

function isAlreadyShortHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '');
  const bare = normalized.startsWith('www.') ? normalized.slice(4) : normalized;
  return ALREADY_SHORT_HOSTS.has(normalized) || ALREADY_SHORT_HOSTS.has(bare);
}

export function isShortenableUrl(raw: string, minLength = DEFAULT_SHORTEN_MIN_LENGTH): boolean {
  if (!isValidShortenTargetUrl(raw)) return false;
  const trimmed = raw.trim();
  if (trimmed.length <= minLength) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (isAlreadyShortHost(parsed.hostname)) {
    return false;
  }

  return true;
}

export function stripTrailingUrlPunctuation(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if ('.,;:!?'.includes(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const opens = (url.match(/\[/g) ?? []).length;
      const closes = (url.match(/\]/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

export function extractShortenableUrls(
  text: string,
  minLength = DEFAULT_SHORTEN_MIN_LENGTH,
): string[] {
  if (typeof text !== 'string' || !text) return [];
  const seen = new Set<string>();
  const results: string[] = [];

  URL_CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_RE.exec(text)) !== null) {
    const cleaned = stripTrailingUrlPunctuation(match[0]);
    if (!cleaned || seen.has(cleaned)) continue;
    if (isShortenableUrl(cleaned, minLength)) {
      seen.add(cleaned);
      results.push(cleaned);
    }
  }
  return results;
}

export function replaceUrlsInText(
  text: string,
  replacements: ReadonlyMap<string, string>,
): string {
  if (typeof text !== 'string' || !text || replacements.size === 0) {
    return text;
  }

  let out = '';
  let lastIndex = 0;

  URL_CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_RE.exec(text)) !== null) {
    const start = match.index;
    const rawToken = match[0];
    const cleanToken = stripTrailingUrlPunctuation(rawToken);
    const trailing = rawToken.slice(cleanToken.length);

    const cleanReplacement = replacements.get(cleanToken);
    if (cleanReplacement !== undefined) {
      out += text.slice(lastIndex, start) + cleanReplacement + trailing;
      lastIndex = start + rawToken.length;
      continue;
    }

    const rawReplacement = replacements.get(rawToken);
    if (rawReplacement !== undefined) {
      out += text.slice(lastIndex, start) + rawReplacement;
      lastIndex = start + rawToken.length;
    }
  }

  if (lastIndex === 0) {
    return text;
  }
  return out + text.slice(lastIndex);
}

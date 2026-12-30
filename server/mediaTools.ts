import {
  isSafeHttpsUrl,
  isValidShortenTargetUrl,
  MAX_IMAGE_UPLOAD_BYTES,
  normalizeImageMimeType,
  sanitizeUploadFilename,
  type AllowedImageMimeType,
} from '../shared/mediaTools.js';

const FREEIMAGE_API_KEY = '6d207e02198a847aa98d0a2a901485a5';
const FREEIMAGE_UPLOAD_ENDPOINT = 'https://freeimage.host/api/1/upload';
const CATBOX_UPLOAD_ENDPOINT = 'https://catbox.moe/user/api.php';

const SHORTEN_TIMEOUT_MS = 6_000;
const UPLOAD_TIMEOUT_MS = 20_000;
const MAX_SHORTEN_CACHE_ENTRIES = 500;
const SHORTEN_CACHE_TTL_MS = 6 * 60 * 60_000; // 6 hours
const MAX_UPSTREAM_RESPONSE_BYTES = 64 * 1024;
const MAX_BASE64_CHARS = Math.ceil((MAX_IMAGE_UPLOAD_BYTES * 4) / 3) + 64;

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

async function readBoundedText(
  res: Response,
  maxBytes = MAX_UPSTREAM_RESPONSE_BYTES,
): Promise<string | null> {
  const contentLength = Number(res.headers.get('content-length') || '');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    const text = await res.text();
    return Buffer.byteLength(text, 'utf8') > maxBytes ? null : text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

async function readBoundedJson<T>(
  res: Response,
  maxBytes = MAX_UPSTREAM_RESPONSE_BYTES,
): Promise<T | null> {
  const text = await readBoundedText(res, maxBytes);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function isAllowedProviderUrl(rawUrl: string, allowedHosts: readonly string[]): boolean {
  if (!isSafeHttpsUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

function toZeroCopyUint8Array(buf: Buffer): Uint8Array<ArrayBuffer> {
  if (buf.buffer instanceof ArrayBuffer) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(buf);
}

export interface ShortenUrlServerResult {
  shortUrl: string;
  provider: string;
}

export interface UploadImageServerInput {
  dataBase64: string;
  filename?: string;
  mimeType: string;
}

export interface UploadImageServerResult {
  url: string;
  provider: string;
}

export interface MediaToolsServerDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
  shortenTimeoutMs?: number;
  uploadTimeoutMs?: number;
}

export class MediaToolsError extends Error {
  readonly status: 400 | 413 | 502;

  constructor(message: string, status: 400 | 413 | 502) {
    super(message);
    this.name = 'MediaToolsError';
    this.status = status;
  }
}

interface ShortenCacheEntry {
  value: ShortenUrlServerResult;
  expiresAt: number;
}

const shortenCache = new Map<string, ShortenCacheEntry>();
const shortenInflight = new Map<string, Promise<ShortenUrlServerResult>>();

function getCachedShorten(key: string, nowFn: () => number): ShortenUrlServerResult | undefined {
  const entry = shortenCache.get(key);
  if (!entry) return undefined;
  if (nowFn() > entry.expiresAt) {
    shortenCache.delete(key);
    return undefined;
  }
  // Refresh LRU order
  shortenCache.delete(key);
  shortenCache.set(key, entry);
  return entry.value;
}

function setCachedShorten(
  key: string,
  value: ShortenUrlServerResult,
  nowFn: () => number,
): void {
  shortenCache.delete(key);
  shortenCache.set(key, {
    value,
    expiresAt: nowFn() + SHORTEN_CACHE_TTL_MS,
  });
  while (shortenCache.size > MAX_SHORTEN_CACHE_ENTRIES) {
    const oldestKey = shortenCache.keys().next().value;
    if (oldestKey === undefined) break;
    shortenCache.delete(oldestKey);
  }
}

export function clearServerMediaToolsCache(): void {
  shortenCache.clear();
  shortenInflight.clear();
}

async function shortenViaIsGd(
  targetUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<ShortenUrlServerResult | null> {
  const endpoint = `https://is.gd/create.php?format=json&url=${encodeURIComponent(targetUrl)}`;
  try {
    const res = await fetchFn(endpoint, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MinPtt/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const data = await readBoundedJson<{ shorturl?: unknown }>(res);
    const shortUrl = typeof data?.shorturl === 'string' ? data.shorturl.trim() : '';
    if (!isAllowedProviderUrl(shortUrl, ['is.gd'])) return null;
    return { shortUrl, provider: 'is.gd' };
  } catch {
    return null;
  }
}

async function shortenViaTinyUrl(
  targetUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<ShortenUrlServerResult | null> {
  const endpoint = `https://tinyurl.com/api-create.php?url=${encodeURIComponent(targetUrl)}`;
  try {
    const res = await fetchFn(endpoint, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'text/plain',
        'User-Agent': 'MinPtt/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const rawText = await readBoundedText(res);
    if (rawText === null) return null;
    const shortUrl = rawText.trim();
    if (!isAllowedProviderUrl(shortUrl, ['tinyurl.com'])) return null;
    return { shortUrl, provider: 'tinyurl.com' };
  } catch {
    return null;
  }
}

export async function shortenUrlServer(
  rawUrl: string,
  deps: MediaToolsServerDeps = {},
): Promise<ShortenUrlServerResult> {
  if (typeof rawUrl !== 'string' || !isValidShortenTargetUrl(rawUrl)) {
    throw new MediaToolsError('無效或不支援的網址', 400);
  }

  const normalizedUrl = new URL(rawUrl.trim()).toString();
  const nowFn = deps.now ?? (() => Date.now());
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = Math.max(1000, Math.min(deps.shortenTimeoutMs ?? SHORTEN_TIMEOUT_MS, 15_000));

  const cached = getCachedShorten(normalizedUrl, nowFn);
  if (cached) {
    return cached;
  }

  const useInflight = !deps.fetchFn;
  if (useInflight) {
    const existing = shortenInflight.get(normalizedUrl);
    if (existing) {
      return existing;
    }
  }

  const promise = (async () => {
    const primary = await shortenViaIsGd(normalizedUrl, fetchFn, timeoutMs);
    if (primary) {
      setCachedShorten(normalizedUrl, primary, nowFn);
      return primary;
    }
    const fallback = await shortenViaTinyUrl(normalizedUrl, fetchFn, timeoutMs);
    if (fallback) {
      setCachedShorten(normalizedUrl, fallback, nowFn);
      return fallback;
    }
    throw new MediaToolsError('縮網址服務暫時無法使用，請稍後再試', 502);
  })().finally(() => {
    if (useInflight) {
      shortenInflight.delete(normalizedUrl);
    }
  });

  if (useInflight) {
    shortenInflight.set(normalizedUrl, promise);
  }

  return promise;
}

function decodeImageBase64(rawBase64: string): Buffer {
  if (typeof rawBase64 !== 'string') {
    throw new MediaToolsError('缺少圖片資料', 400);
  }
  const cleaned = rawBase64.replace(/\s+/g, '');
  if (!cleaned) {
    throw new MediaToolsError('圖片資料為空', 400);
  }
  if (cleaned.length > MAX_BASE64_CHARS) {
    throw new MediaToolsError('圖片超過 10 MB 上限', 413);
  }
  if (cleaned.length % 4 !== 0 || !BASE64_PATTERN.test(cleaned)) {
    throw new MediaToolsError('圖片 Base64 格式無效', 400);
  }

  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.byteLength === 0) {
    throw new MediaToolsError('圖片資料為空', 400);
  }
  if (buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new MediaToolsError('圖片超過 10 MB 上限', 413);
  }
  return buffer;
}

async function uploadViaFreeimage(
  bytes: Buffer,
  filename: string,
  mimeType: AllowedImageMimeType,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<UploadImageServerResult | null> {
  const form = new FormData();
  form.append('key', FREEIMAGE_API_KEY);
  form.append('action', 'upload');
  form.append('format', 'json');
  form.append('source', new Blob([toZeroCopyUint8Array(bytes)], { type: mimeType }), filename);

  try {
    const res = await fetchFn(FREEIMAGE_UPLOAD_ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      body: form,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MinPtt/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const data = await readBoundedJson<{
      status_code?: unknown;
      image?: { url?: unknown };
    }>(res);
    if (data?.status_code !== 200) return null;
    const url = typeof data?.image?.url === 'string' ? data.image.url.trim() : '';
    if (!isAllowedProviderUrl(url, ['iili.io', 'freeimage.host'])) return null;
    return { url, provider: 'freeimage.host' };
  } catch {
    return null;
  }
}

async function uploadViaCatbox(
  bytes: Buffer,
  filename: string,
  mimeType: AllowedImageMimeType,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<UploadImageServerResult | null> {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', new Blob([toZeroCopyUint8Array(bytes)], { type: mimeType }), filename);

  try {
    const res = await fetchFn(CATBOX_UPLOAD_ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      body: form,
      headers: {
        Accept: 'text/plain',
        'User-Agent': 'MinPtt/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const rawText = await readBoundedText(res);
    if (rawText === null) return null;
    const url = rawText.trim();
    if (!isAllowedProviderUrl(url, ['catbox.moe'])) return null;
    return { url, provider: 'catbox.moe' };
  } catch {
    return null;
  }
}

function hasGifMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 && // G
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x38 && // 8
    (bytes[4] === 0x37 || bytes[4] === 0x39) && // 7 or 9
    bytes[5] === 0x61 // a
  );
}

function hasKnownImageMagicBytes(bytes: Uint8Array): boolean {
  if (hasGifMagicBytes(bytes)) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  return false;
}

export async function uploadImageServer(
  input: UploadImageServerInput,
  deps: MediaToolsServerDeps = {},
): Promise<UploadImageServerResult> {
  const mimeType = normalizeImageMimeType(input?.mimeType);
  if (!mimeType) {
    throw new MediaToolsError('不支援的圖片格式，僅支援 JPG、PNG、WebP 與 GIF', 400);
  }

  const bytes = decodeImageBase64(input?.dataBase64);
  if (mimeType === 'image/gif' && !hasGifMagicBytes(bytes)) {
    throw new MediaToolsError('無效的 GIF 圖片格式', 400);
  }
  if (!hasKnownImageMagicBytes(bytes)) {
    throw new MediaToolsError('無效的圖片檔案內容', 400);
  }
  const safeFilename = sanitizeUploadFilename(input?.filename, mimeType);
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = Math.max(2000, Math.min(deps.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS, 30_000));

  const primary = await uploadViaFreeimage(bytes, safeFilename, mimeType, fetchFn, timeoutMs);
  if (primary) {
    return primary;
  }

  const fallback = await uploadViaCatbox(bytes, safeFilename, mimeType, fetchFn, timeoutMs);
  if (fallback) {
    return fallback;
  }

  throw new MediaToolsError('圖片上傳服務暫時無法使用，請稍後再試', 502);
}

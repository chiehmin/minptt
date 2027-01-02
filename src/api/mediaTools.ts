import { createAbortError, isAbortError as isHttpAbortError } from './http';
import {
  DEFAULT_SHORTEN_MIN_LENGTH,
  extractShortenableUrls,
  inferImageMimeFromFilename,
  isSafeHttpsUrl,
  isValidShortenTargetUrl,
  MAX_IMAGE_UPLOAD_BYTES,
  normalizeImageMimeType,
  replaceUrlsInText,
  sanitizeUploadFilename,
  type AllowedImageMimeType,
} from '../../shared/mediaTools';
import { LruTtlCache } from '../../shared/ttlCache';
import { isDemoMode } from '../lib/demoMode';
import { stripGifMetadata, stripImageMetadata } from '../lib/imageMetadataStrip';
import { bytesToBase64, isNativeApp, PttNative } from '../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';

const MAX_RAW_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_GIF_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_EDGE_PX = 1920;
const JPEG_PRIMARY_QUALITY = 0.85;
const JPEG_FALLBACK_QUALITY = 0.72;
const SMALL_PNG_MAX_BYTES = 2 * 1024 * 1024;

const MAX_SHORTEN_CACHE_ENTRIES = 200;
const SHORTEN_CACHE_TTL_MS = 6 * 60 * 60_000;
const SHORTEN_CONCURRENCY = 3;
const SHORTEN_FETCH_TIMEOUT_MS = 14_000;
const UPLOAD_FETCH_TIMEOUT_MS = 45_000;

const METADATA_STRIP_FAILED_MESSAGE = '無法移除圖片 EXIF／中繼資料，為保護隱私已取消上傳';
const GIF_VERIFY_FAILED_MESSAGE = '無法驗證 GIF 圖片格式或清除中繼資料，已取消上傳';
const UPLOAD_ABORTED_MESSAGE = '已取消圖片上傳';
const UPLOAD_TIMEOUT_MESSAGE = '圖片上傳逾時，請稍後再試';
const SHORTEN_ABORTED_MESSAGE = '已取消縮網址';
const SHORTEN_TIMEOUT_MESSAGE = '縮網址逾時，請稍後再試';

export interface PrepareImageOptions {
  signal?: AbortSignal;
}

export interface UploadImageOptions {
  signal?: AbortSignal;
}

export interface ShortenUrlOptions {
  signal?: AbortSignal;
}

export interface PreparedImageUpload {
  dataBase64: string;
  filename: string;
  mimeType: AllowedImageMimeType;
  originalBytes: number;
  finalBytes: number;
}

export interface ShortenUrlResult {
  shortUrl: string;
  provider: string;
}

export interface ShortenUrlsInTextResult {
  text: string;
  shortenedCount: number;
  failedCount: number;
}

export interface UploadImageResult {
  url: string;
  provider: string;
}

interface ShortenInflightEntry {
  promise: Promise<ShortenUrlResult>;
  controller: AbortController | null;
  waiters: number;
}

let uploadRequestSeq = 0;

function createUploadRequestId(): string {
  uploadRequestSeq += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `upload-${crypto.randomUUID()}`;
  }
  return `upload-${Date.now().toString(36)}-${uploadRequestSeq.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const shortenCache = new LruTtlCache<string, ShortenUrlResult>({
  maxEntries: MAX_SHORTEN_CACHE_ENTRIES,
  defaultTtlMs: SHORTEN_CACHE_TTL_MS,
});
const shortenInflight = new Map<string, ShortenInflightEntry>();

function getCachedShorten(key: string): ShortenUrlResult | undefined {
  return shortenCache.get(key);
}

function setCachedShorten(key: string, value: ShortenUrlResult): void {
  shortenCache.set(key, value);
}

export function clearMediaToolsCache(): void {
  shortenCache.clear();
  for (const entry of shortenInflight.values()) {
    entry.controller?.abort();
  }
  shortenInflight.clear();
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('無法讀取圖片資料'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('無法讀取圖片資料'));
    reader.readAsArrayBuffer(blob);
  });
}

function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const b64 = dataUrl.slice(commaIdx + 1);
  try {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function canvasToBytes(
  canvas: HTMLCanvasElement,
  mimeType: AllowedImageMimeType,
  quality?: number,
): Promise<Uint8Array | null> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), mimeType, quality);
      } catch {
        resolve(null);
      }
    });
    if (blob && blob.size > 0) {
      return readBlobBytes(blob);
    }
  }
  if (typeof canvas.toDataURL === 'function') {
    try {
      const dataUrl = canvas.toDataURL(mimeType, quality);
      if (dataUrl.startsWith(`data:${mimeType};base64,`)) {
        return dataUrlToBytes(dataUrl);
      }
    } catch {
      return null;
    }
  }
  return null;
}

function canvasHasTransparency(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  try {
    const { data } = ctx.getImageData(0, 0, width, height);
    // Sample every 16th pixel for fast transparency detection
    for (let i = 3; i < data.length; i += 64) {
      if (data[i] < 255) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function decodeImageForCanvas(
  file: File,
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            if (typeof bitmap.close === 'function') {
              bitmap.close();
            }
          },
        };
      }
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
    } catch {
      // Fall through to HTMLImageElement loader
    }
  }

  if (
    typeof Image !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objectUrl;
      });
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width > 0 && height > 0) {
        return {
          source: img,
          width,
          height,
          cleanup: () => URL.revokeObjectURL(objectUrl),
        };
      }
    } catch {
      URL.revokeObjectURL(objectUrl);
      return null;
    }
    URL.revokeObjectURL(objectUrl);
  }

  return null;
}

function canUseCanvas(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function createTimeoutError(message: string): Error {
  const err = new Error(message);
  err.name = 'TimeoutError';
  return err;
}

function isAbortError(err: unknown): boolean {
  if (isHttpAbortError(err)) return true;
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'TimeoutError',
  );
}

function throwIfAborted(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) {
    throw createAbortError(message);
  }
}

function drawImageOnWhiteBackground(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  width: number,
  height: number,
): void {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
}

async function raceWithSignalAndTimeout<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  abortMessage: string,
  timeoutMessage: string,
  onCancel?: () => void,
): Promise<T> {
  if (signal?.aborted) {
    // Attach rejection handler before throwing so an already-aborted call cannot leak an unhandled rejection
    promise.catch(() => {});
    onCancel?.();
    throw createAbortError(abortMessage);
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      onCancel?.();
      reject(createAbortError(abortMessage));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      onCancel?.();
      reject(createTimeoutError(timeoutMessage));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (signal?.aborted) {
          reject(createAbortError(abortMessage));
        } else if (isAbortError(err)) {
          reject(createTimeoutError(timeoutMessage));
        } else {
          reject(err);
        }
      },
    );
  });
}

export async function prepareImageForUpload(
  file: File,
  options?: PrepareImageOptions,
): Promise<PreparedImageUpload> {
  const signal = options?.signal;
  throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);

  if (!file) {
    throw new Error('請選擇圖片檔案');
  }

  const rawMime = (file.type || '').trim().toLowerCase();
  const normalizedMime = normalizeImageMimeType(rawMime) ?? inferImageMimeFromFilename(file.name);
  const isGenericImage = rawMime.startsWith('image/');

  if (!normalizedMime && !isGenericImage) {
    throw new Error('不支援的檔案格式，請選擇 JPG、PNG、WebP 或 GIF 圖片');
  }

  const originalBytes = file.size;
  if (originalBytes <= 0) {
    throw new Error('圖片檔案為空');
  }
  if (originalBytes > MAX_RAW_IMAGE_BYTES) {
    throw new Error('圖片檔案過大（上限 25 MB）');
  }

  // Validate GIF87a/GIF89a magic bytes and strip non-animation metadata (fail-closed)
  if (normalizedMime === 'image/gif') {
    if (originalBytes > MAX_GIF_BYTES) {
      throw new Error('GIF 動圖超過 8 MB 上限，請壓縮後再上傳');
    }
    const rawBytes = await readBlobBytes(file);
    throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);
    const strippedBytes = stripGifMetadata(rawBytes);
    if (!strippedBytes) {
      throw new Error(GIF_VERIFY_FAILED_MESSAGE);
    }
    return {
      dataBase64: bytesToBase64(strippedBytes),
      filename: sanitizeUploadFilename(file.name, 'image/gif'),
      mimeType: 'image/gif',
      originalBytes,
      finalBytes: strippedBytes.byteLength,
    };
  }

  // Re-encode via canvas when available: shrinks large mobile photos and strips EXIF GPS metadata
  if (canUseCanvas()) {
    const decoded = await decodeImageForCanvas(file);
    if (decoded) {
      try {
        throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);
        const scale = Math.min(1, MAX_IMAGE_EDGE_PX / Math.max(decoded.width, decoded.height));
        const targetW = Math.max(1, Math.round(decoded.width * scale));
        const targetH = Math.max(1, Math.round(decoded.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const mightKeepPng =
            normalizedMime === 'image/png' && originalBytes <= SMALL_PNG_MAX_BYTES;
          let preferPng = false;
          if (mightKeepPng) {
            ctx.drawImage(decoded.source, 0, 0, targetW, targetH);
            preferPng = canvasHasTransparency(ctx, targetW, targetH);
            if (!preferPng) {
              drawImageOnWhiteBackground(ctx, decoded.source, targetW, targetH);
            }
          } else {
            drawImageOnWhiteBackground(ctx, decoded.source, targetW, targetH);
          }

          let outMime: AllowedImageMimeType = preferPng ? 'image/png' : 'image/jpeg';
          let outBytes = await canvasToBytes(
            canvas,
            outMime,
            outMime === 'image/jpeg' ? JPEG_PRIMARY_QUALITY : undefined,
          );
          throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);

          // If PNG still exceeds limit or failed, retry as JPEG over a white background
          if (
            outMime === 'image/png' &&
            (!outBytes || outBytes.byteLength > MAX_IMAGE_UPLOAD_BYTES)
          ) {
            drawImageOnWhiteBackground(ctx, decoded.source, targetW, targetH);
            outMime = 'image/jpeg';
            outBytes = await canvasToBytes(canvas, 'image/jpeg', JPEG_PRIMARY_QUALITY);
            throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);
          }

          // Second pass at lower JPEG quality if still over 10 MB
          if (outBytes && outBytes.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
            outMime = 'image/jpeg';
            outBytes = await canvasToBytes(canvas, 'image/jpeg', JPEG_FALLBACK_QUALITY);
            throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);
          }

          if (outBytes && outBytes.byteLength > 0) {
            if (outBytes.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
              throw new Error('壓縮後圖片仍超過 10 MB 上限');
            }
            return {
              dataBase64: bytesToBase64(outBytes),
              filename: sanitizeUploadFilename(file.name, outMime),
              mimeType: outMime,
              originalBytes,
              finalBytes: outBytes.byteLength,
            };
          }
        }
      } finally {
        decoded.cleanup();
      }
    }
  }

  // Fallback path when canvas encoding fails/is unavailable: strip binary metadata, fail closed
  throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);
  if (!normalizedMime) {
    throw new Error('不支援的圖片格式，請選擇 JPG、PNG、WebP 或 GIF');
  }
  const rawBytes = await readBlobBytes(file);
  throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);
  if (rawBytes.byteLength === 0) {
    throw new Error('圖片檔案為空');
  }

  let stripped: ReturnType<typeof stripImageMetadata>;
  try {
    stripped = stripImageMetadata(rawBytes, normalizedMime);
  } catch {
    throw new Error(METADATA_STRIP_FAILED_MESSAGE);
  }

  if (stripped.bytes.byteLength === 0) {
    throw new Error('圖片檔案為空');
  }
  if (stripped.bytes.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('圖片超過 10 MB 上限，請縮小後再上傳');
  }
  return {
    dataBase64: bytesToBase64(stripped.bytes),
    filename: sanitizeUploadFilename(file.name, stripped.mimeType),
    mimeType: stripped.mimeType,
    originalBytes,
    finalBytes: stripped.bytes.byteLength,
  };
}

async function performShortenUrl(
  normalizedUrl: string,
  signal?: AbortSignal,
): Promise<ShortenUrlResult> {
  throwIfAborted(signal, SHORTEN_ABORTED_MESSAGE);

  if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
    const res = await raceWithSignalAndTimeout(
      PttNative.shortenUrl({ url: normalizedUrl }),
      signal,
      SHORTEN_FETCH_TIMEOUT_MS,
      SHORTEN_ABORTED_MESSAGE,
      SHORTEN_TIMEOUT_MESSAGE,
    );
    const shortUrl = typeof res?.shortUrl === 'string' ? res.shortUrl.trim() : '';
    const provider = typeof res?.provider === 'string' ? res.provider.trim() : '';
    if (!isSafeHttpsUrl(shortUrl)) {
      throw new Error('縮網址回傳格式無效');
    }
    return { shortUrl, provider: provider || 'unknown' };
  }

  const controller = new AbortController();
  let timedOut = false;
  let userAborted = false;
  const onExternalAbort = () => {
    userAborted = true;
    controller.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) {
      throw createAbortError(SHORTEN_ABORTED_MESSAGE);
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SHORTEN_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch('/api/tools/shorten-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: normalizedUrl }),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => null)) as {
      shortUrl?: unknown;
      provider?: unknown;
      error?: unknown;
    } | null;
    if (userAborted || signal?.aborted) {
      throw createAbortError(SHORTEN_ABORTED_MESSAGE);
    }
    if (timedOut) {
      throw createTimeoutError(SHORTEN_TIMEOUT_MESSAGE);
    }
    if (!res.ok) {
      const msg =
        typeof data?.error === 'string' && data.error.trim()
          ? data.error.trim()
          : '縮網址失敗，請稍後再試';
      throw new Error(msg);
    }
    const shortUrl = typeof data?.shortUrl === 'string' ? data.shortUrl.trim() : '';
    const provider = typeof data?.provider === 'string' ? data.provider.trim() : '';
    if (!isSafeHttpsUrl(shortUrl)) {
      throw new Error('縮網址回傳格式無效');
    }
    return { shortUrl, provider: provider || 'unknown' };
  } catch (err) {
    if (userAborted || signal?.aborted) {
      throw createAbortError(SHORTEN_ABORTED_MESSAGE);
    }
    if (timedOut || isAbortError(err)) {
      throw createTimeoutError(SHORTEN_TIMEOUT_MESSAGE);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function shortenUrl(
  url: string,
  options?: ShortenUrlOptions,
): Promise<ShortenUrlResult> {
  if (isDemoMode()) {
    throw new Error('試用模式不支援縮網址，請下載 App 使用');
  }
  const signal = options?.signal;
  throwIfAborted(signal, SHORTEN_ABORTED_MESSAGE);

  if (!isValidShortenTargetUrl(url)) {
    throw new Error('無效或不支援的網址');
  }

  const normalizedUrl = new URL(url.trim()).toString();
  const cached = getCachedShorten(normalizedUrl);
  if (cached) {
    return cached;
  }

  let entry = shortenInflight.get(normalizedUrl);
  if (!entry) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const created: ShortenInflightEntry = {
      promise: Promise.resolve({ shortUrl: '', provider: '' }),
      controller,
      waiters: 0,
    };
    created.promise = performShortenUrl(normalizedUrl, controller?.signal)
      .then((result) => {
        setCachedShorten(normalizedUrl, result);
        return result;
      })
      .finally(() => {
        if (shortenInflight.get(normalizedUrl) === created) {
          shortenInflight.delete(normalizedUrl);
        }
      });
    shortenInflight.set(normalizedUrl, created);
    entry = created;
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;

  if (!signal) {
    return activeEntry.promise;
  }

  return new Promise<ShortenUrlResult>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      activeEntry.waiters -= 1;
      if (activeEntry.waiters <= 0) {
        if (shortenInflight.get(normalizedUrl) === activeEntry) {
          shortenInflight.delete(normalizedUrl);
        }
        activeEntry.controller?.abort(signal.reason);
      }
      reject(createAbortError(SHORTEN_ABORTED_MESSAGE));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    activeEntry.promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function shortenUrlsInText(
  text: string,
  minLength = DEFAULT_SHORTEN_MIN_LENGTH,
  options?: ShortenUrlOptions,
): Promise<ShortenUrlsInTextResult> {
  if (isDemoMode()) {
    throw new Error('試用模式不支援縮網址，請下載 App 使用');
  }
  const signal = options?.signal;
  throwIfAborted(signal, SHORTEN_ABORTED_MESSAGE);

  const targets = extractShortenableUrls(text, minLength);
  if (targets.length === 0) {
    return { text, shortenedCount: 0, failedCount: 0 };
  }

  const replacements = new Map<string, string>();
  let shortenedCount = 0;
  let failedCount = 0;
  let nextIdx = 0;

  const workerCount = Math.min(SHORTEN_CONCURRENCY, targets.length);
  const workers: Array<Promise<void>> = [];

  for (let w = 0; w < workerCount; w++) {
    workers.push(
      (async () => {
        while (nextIdx < targets.length) {
          throwIfAborted(signal, SHORTEN_ABORTED_MESSAGE);
          const target = targets[nextIdx++];
          try {
            const { shortUrl } = await shortenUrl(target, { signal });
            throwIfAborted(signal, SHORTEN_ABORTED_MESSAGE);
            replacements.set(target, shortUrl);
            shortenedCount += 1;
          } catch (err) {
            if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
              throw createAbortError(SHORTEN_ABORTED_MESSAGE);
            }
            failedCount += 1;
          }
        }
      })(),
    );
  }

  await Promise.all(workers);
  throwIfAborted(signal, SHORTEN_ABORTED_MESSAGE);

  return {
    text: replaceUrlsInText(text, replacements),
    shortenedCount,
    failedCount,
  };
}

export async function uploadImageFile(
  file: File,
  options?: UploadImageOptions,
): Promise<UploadImageResult> {
  if (isDemoMode()) {
    throw new Error('試用模式不支援圖床上傳，請下載 App 使用');
  }

  const signal = options?.signal;
  throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);

  const prepared = await prepareImageForUpload(file, { signal });
  throwIfAborted(signal, UPLOAD_ABORTED_MESSAGE);

  if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
    const requestId = createUploadRequestId();
    let cancelSent = false;
    const cancelNativeUpload = () => {
      if (cancelSent) return;
      cancelSent = true;
      try {
        void PttNative.cancelUpload?.({ requestId })?.catch(() => {});
      } catch {
        // Ignore synchronous plugin bridge errors during cancellation
      }
    };
    const res = await raceWithSignalAndTimeout(
      PttNative.uploadImage({
        dataBase64: prepared.dataBase64,
        filename: prepared.filename,
        mimeType: prepared.mimeType,
        requestId,
      }),
      signal,
      UPLOAD_FETCH_TIMEOUT_MS,
      UPLOAD_ABORTED_MESSAGE,
      UPLOAD_TIMEOUT_MESSAGE,
      cancelNativeUpload,
    );
    const url = typeof res?.url === 'string' ? res.url.trim() : '';
    const provider = typeof res?.provider === 'string' ? res.provider.trim() : '';
    if (!isSafeHttpsUrl(url)) {
      throw new Error('圖床回傳網址無效');
    }
    return { url, provider: provider || 'unknown' };
  }

  const controller = new AbortController();
  let timedOut = false;
  let userAborted = false;
  const onExternalAbort = () => {
    userAborted = true;
    controller.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) {
      throw createAbortError(UPLOAD_ABORTED_MESSAGE);
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, UPLOAD_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch('/api/tools/upload-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataBase64: prepared.dataBase64,
        filename: prepared.filename,
        mimeType: prepared.mimeType,
      }),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => null)) as {
      url?: unknown;
      provider?: unknown;
      error?: unknown;
    } | null;
    if (userAborted || signal?.aborted) {
      throw createAbortError(UPLOAD_ABORTED_MESSAGE);
    }
    if (timedOut) {
      throw createTimeoutError(UPLOAD_TIMEOUT_MESSAGE);
    }
    if (!res.ok) {
      const msg =
        typeof data?.error === 'string' && data.error.trim()
          ? data.error.trim()
          : '圖片上傳失敗，請稍後再試';
      throw new Error(msg);
    }
    const url = typeof data?.url === 'string' ? data.url.trim() : '';
    const provider = typeof data?.provider === 'string' ? data.provider.trim() : '';
    if (!isSafeHttpsUrl(url)) {
      throw new Error('圖床回傳網址無效');
    }
    return { url, provider: provider || 'unknown' };
  } catch (err) {
    if (userAborted || signal?.aborted) {
      throw createAbortError(UPLOAD_ABORTED_MESSAGE);
    }
    if (timedOut || isAbortError(err)) {
      throw createTimeoutError(UPLOAD_TIMEOUT_MESSAGE);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

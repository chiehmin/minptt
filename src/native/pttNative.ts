import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isAbortError } from '../../shared/abort';
import { getImageReferrerPolicy } from '../../shared/pttParserCore';
import { createChromeExtensionPttNative } from './chromeExtensionPttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from './extensionEnv';

export interface PttHttpGetOptions {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Optional byte cap (e.g. 49152) to abort reading early for low-data preview fetches */
  maxBytes?: number;
  /** Optional caller-generated identifier used with `cancelHttpRequest` to abort in-flight native calls */
  requestId?: string;
}

export interface PttHttpResponse {
  status: number;
  body: string;
  url: string;
  lastModified?: string;
  etag?: string;
}

export interface PttLinkPreviewOptions {
  url: string;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface PttLinkPreviewResponse {
  status: number;
  body: string;
  url: string;
  contentType?: string;
}

export interface PttShortenUrlResult {
  shortUrl: string;
  provider: string;
}

export interface PttUploadImageOptions {
  dataBase64: string;
  filename?: string;
  mimeType: string;
  requestId?: string;
}

export interface PttUploadImageResult {
  url: string;
  provider: string;
}

export interface PttStoredCredentials {
  username: string | null;
  password: string | null;
}

export interface PttSavedAccountsList {
  accounts: string[];
  activeUsername: string | null;
}

export interface PttWsConnectOptions {
  url: string;
  origin: string;
}

export interface PttWsConnectResult {
  token: number;
}

export interface PttWsOpenEvent {
  token: number;
}

export interface PttWsMessageEvent {
  dataBase64: string;
  token: number;
}

export interface PttWsCloseEvent {
  code: number;
  reason: string;
  token: number;
}

export interface PttWsErrorEvent {
  message: string;
  token: number;
}

export interface NativeDeviceInfo {
  platform: 'ios' | 'android';
  model: string;
  machineId?: string;
  manufacturer?: string;
}

export interface AppLinkStatus {
  supported: boolean;
  linkHandlingAllowed: boolean;
  enabled: boolean;
  allEnabled: boolean;
  enabledDomains: string[];
}

export interface NativeTipProduct {
  id: string;
  title: string;
  description: string;
  displayPrice: string;
  priceMicros?: number;
  currencyCode?: string;
}

export interface NativeTipProductsResult {
  available: boolean;
  products: NativeTipProduct[];
}

export interface NativeTipPurchaseResult {
  status: 'purchased' | 'pending' | 'cancelled';
  productId: string;
  transactionId?: string;
}

export interface PttNativePluginInterface {
  httpGet(options: PttHttpGetOptions): Promise<PttHttpResponse>;
  cancelHttpRequest(options: { requestId: string }): Promise<void>;
  fetchLinkPreview(options: PttLinkPreviewOptions): Promise<PttLinkPreviewResponse>;
  shortenUrl(options: { url: string }): Promise<PttShortenUrlResult>;
  uploadImage(options: PttUploadImageOptions): Promise<PttUploadImageResult>;
  cancelUpload?(options: { requestId: string }): Promise<void>;
  saveCredentials(options: { username: string; password: string }): Promise<void>;
  loadCredentials(options?: { username?: string }): Promise<PttStoredCredentials>;
  clearCredentials(options?: { username?: string; deactivateOnly?: boolean }): Promise<void>;
  listSavedAccounts(): Promise<PttSavedAccountsList>;
  openBrowser(options: { url: string }): Promise<void>;
  getAppLinkStatus?(): Promise<AppLinkStatus>;
  openAppLinkSettings?(): Promise<{ target?: 'open_by_default' | 'app_details' }>;
  share(options: { title?: string; text?: string; url?: string }): Promise<void>;
  copyToClipboard?(options: { text: string }): Promise<{ copied?: boolean }>;
  saveImage?(options: { url: string; filename?: string }): Promise<{ saved?: boolean; filename?: string }>;
  setSystemBarBackground?(options: { color: string }): Promise<void>;
  getDeviceInfo(): Promise<NativeDeviceInfo>;
  getTipProducts?(options: { productIds: string[] }): Promise<NativeTipProductsResult>;
  purchaseTip?(options: { productId: string }): Promise<NativeTipPurchaseResult>;
  wsConnect(options: PttWsConnectOptions): Promise<PttWsConnectResult>;
  wsSend(options: { dataBase64: string }): Promise<void>;
  wsClose(): Promise<void>;
  addListener(
    eventName: 'wsOpen',
    listenerFunc: (event: PttWsOpenEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wsMessage',
    listenerFunc: (event: PttWsMessageEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wsClose',
    listenerFunc: (event: PttWsCloseEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wsError',
    listenerFunc: (event: PttWsErrorEvent) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

// Read `import.meta.env.VITE_EXTENSION_BUILD` directly so Vite/Rollup dead-code-eliminates
// `chromeExtensionPttNative.ts` from all Web, Demo, iOS, Android, and store builds.
export const PttNative: PttNativePluginInterface =
  import.meta.env.VITE_EXTENSION_BUILD === '1'
    ? createChromeExtensionPttNative()
    : registerPlugin<PttNativePluginInterface>('PttNative');

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export function getNativePlatform(): 'ios' | 'android' | 'web' {
  const p = Capacitor.getPlatform();
  if (p === 'ios' || p === 'android') return p;
  return 'web';
}

/**
 * Safely cancels an in-flight native `PttNative.httpGet` call identified by `requestId`.
 * Fire-and-forget; never throws on Web or bridges that do not implement cancellation.
 */
export function cancelNativeHttpRequest(requestId: string): void {
  const trimmed = typeof requestId === 'string' ? requestId.trim() : '';
  if (
    !trimmed ||
    (!isNativeApp() && !(CAN_RUN_EXTENSION_BUILD && isExtensionApp())) ||
    typeof PttNative.cancelHttpRequest !== 'function'
  ) {
    return;
  }
  try {
    void Promise.resolve(PttNative.cancelHttpRequest({ requestId: trimmed })).catch(() => {});
  } catch {
    // Ignore synchronous bridge errors during best-effort cancellation
  }
}

/**
 * Query native hardware device model info on iOS / Android.
 * Returns null safely on Web or if the native bridge call fails.
 */
export async function getNativeDeviceInfo(): Promise<NativeDeviceInfo | null> {
  if (!isNativeApp()) return null;
  try {
    const info = await PttNative.getDeviceInfo();
    const model = typeof info?.model === 'string' ? info.model.trim() : '';
    if (!model) return null;
    const platform = info.platform === 'ios' || info.platform === 'android'
      ? info.platform
      : (getNativePlatform() === 'ios' ? 'ios' : 'android');
    return {
      platform,
      model,
      ...(typeof info.machineId === 'string' && info.machineId.trim()
        ? { machineId: info.machineId.trim() }
        : {}),
      ...(typeof info.manufacturer === 'string' && info.manufacturer.trim()
        ? { manufacturer: info.manufacturer.trim() }
        : {}),
    };
  } catch {
    return null;
  }
}

export function isPttWebUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'www.ptt.cc' || host === 'ptt.cc';
  } catch {
    return false;
  }
}

/**
 * Open an external link cleanly inside the native in-app browser
 * (SFSafariViewController on iOS, Chrome Custom Tabs on Android), or new tab on Web.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (isNativeApp()) {
    try {
      await PttNative.openBrowser({ url });
      return;
    } catch (err) {
      const code =
        err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;
      // Never fall through to unscoped window.open when native rejected as invalid/missing
      // browser, or for a PTT web URL on Android (where unscoped ACTION_VIEW would self-loop).
      if (
        code === 'NO_BROWSER' ||
        code === 'INVALID_URL' ||
        code === 'PRESENTATION_BUSY' ||
        (getNativePlatform() === 'android' && isPttWebUrl(url))
      ) {
        return;
      }
      // Fall through to window.open if native call fails for other non-looping URLs
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Query whether MinPtt is enabled to open `www.ptt.cc` web links on Android 12+ (API 31+).
 * Returns null on iOS, Web, or when the bridge call fails.
 */
export async function getAndroidAppLinkStatus(): Promise<AppLinkStatus | null> {
  if (
    !isNativeApp() ||
    getNativePlatform() !== 'android' ||
    typeof PttNative.getAppLinkStatus !== 'function'
  ) {
    return null;
  }
  try {
    const res = await PttNative.getAppLinkStatus();
    if (!res || typeof res.supported !== 'boolean') return null;
    return {
      supported: res.supported,
      linkHandlingAllowed: Boolean(res.linkHandlingAllowed),
      enabled: Boolean(res.enabled),
      allEnabled: Boolean(res.allEnabled),
      enabledDomains: Array.isArray(res.enabledDomains)
        ? res.enabledDomains.filter((d): d is string => typeof d === 'string')
        : [],
    };
  } catch {
    return null;
  }
}

/**
 * Open Android's "Open by default" settings page for MinPtt (falling back to App Info).
 * Returns the opened screen kind, or null on non-Android platforms / failure.
 */
export async function openAndroidAppLinkSettings(): Promise<
  'open_by_default' | 'app_details' | null
> {
  if (
    !isNativeApp() ||
    getNativePlatform() !== 'android' ||
    typeof PttNative.openAppLinkSettings !== 'function'
  ) {
    return null;
  }
  try {
    const res = await PttNative.openAppLinkSettings();
    return res?.target === 'open_by_default' ? 'open_by_default' : 'app_details';
  } catch {
    return null;
  }
}

/**
 * Share an article via the native OS share sheet on iOS/Android, Web Share API on mobile Web,
 * or clipboard copy as a graceful fallback. Returns 'shared' | 'copied' | 'cancelled'.
 */
export async function shareArticleNative(opts: {
  title: string;
  url: string;
  text?: string;
}): Promise<'shared' | 'copied' | 'cancelled'> {
  if (isNativeApp()) {
    try {
      await PttNative.share({
        title: opts.title,
        text: opts.text ?? opts.title,
        url: opts.url,
      });
      return 'shared';
    } catch (err) {
      const code =
        err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;
      if (code === 'REQUEST_CANCELLED' || code === 'PRESENTATION_BUSY') return 'cancelled';
      // Fallback to clipboard below
    }
  } else if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: opts.title, text: opts.text, url: opts.url });
      return 'shared';
    } catch (err) {
      if (isAbortError(err)) return 'cancelled';
    }
  }
  return (await copyTextNative(`${opts.title}\n${opts.url}`)) ? 'copied' : 'cancelled';
}

/**
 * Copies plain text via native `PttNative.copyToClipboard` on iOS/Android (avoiding
 * `capacitor://` WebView permission issues) and `navigator.clipboard.writeText` on Web.
 * Never calls legacy `document` editing commands (which are forbidden by native-bridge contracts).
 */
export async function copyTextNative(text: string): Promise<boolean> {
  if (isNativeApp() && typeof PttNative.copyToClipboard === 'function') {
    try {
      const res = await PttNative.copyToClipboard({ text });
      if (res?.copied !== false) return true;
    } catch {
      // Fall through to Web Clipboard API below
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

const MAX_WEB_IMAGE_SAVE_BYTES = 20 * 1024 * 1024;
const WEB_SAVABLE_IMAGE_MIME_EXT: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
};

export interface SaveImageResult {
  status: 'saved' | 'opened' | 'cancelled' | 'error';
  filename?: string;
  code?: string;
  message?: string;
}

/**
 * Derive a clean filename candidate (base + optional extension) from an image URL path.
 */
export function deriveImageFilename(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    const segment = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '').trim();
    if (!segment) return undefined;
    const cleaned = segment.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '');
    if (!cleaned) return undefined;
    return cleaned.length > 72 ? cleaned.slice(0, 72) : cleaned;
  } catch {
    return undefined;
  }
}

function mapSaveImageErrorMessage(code: string | undefined): string {
  switch (code) {
    case 'PERMISSION_DENIED':
      return '請至系統「設定」允許 MinPtt 儲存照片';
    case 'IMAGE_TOO_LARGE':
      return '圖片超過 20 MB 大小上限';
    case 'UNSUPPORTED_CONTENT_TYPE':
    case 'INVALID_IMAGE_DATA':
      return '不支援此圖片格式';
    case 'REQUEST_TIMEOUT':
      return '下載逾時，請稍後再試';
    case 'INVALID_URL':
    case 'FORBIDDEN_REDIRECT':
    case 'TOO_MANY_REDIRECTS':
      return '不支援此圖片來源網址';
    case 'PRESENTATION_BUSY':
      return '已有另一個儲存視窗開啟中';
    default:
      return '儲存圖片失敗，請稍後再試';
  }
}

/**
 * Save a remote image to the user's Photos / Gallery on iOS & Android via SSRF-safe native
 * `PttNative.saveImage`, or trigger a CORS-checked blob download on Web (falling back to
 * opening the original image in a new tab when the host blocks cross-origin fetches).
 */
export async function saveImageNative(
  rawUrl: string,
  opts?: { filename?: string },
): Promise<SaveImageResult> {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!/^https?:\/\//i.test(url)) {
    return { status: 'error', code: 'INVALID_URL', message: '不支援的圖片網址' };
  }
  const requestedFilename = opts?.filename?.trim() || deriveImageFilename(url);

  if (isNativeApp()) {
    if (typeof PttNative.saveImage !== 'function') {
      return { status: 'error', code: 'SAVE_FAILED', message: '目前版本不支援儲存圖片' };
    }
    try {
      const res = await PttNative.saveImage({
        url,
        ...(requestedFilename ? { filename: requestedFilename } : {}),
      });
      if (res?.saved === false) {
        return { status: 'error', code: 'SAVE_FAILED', message: mapSaveImageErrorMessage('SAVE_FAILED') };
      }
      return { status: 'saved', filename: res?.filename || requestedFilename };
    } catch (err) {
      const code =
        err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;
      if (code === 'REQUEST_CANCELLED') {
        return { status: 'cancelled' };
      }
      return { status: 'error', code, message: mapSaveImageErrorMessage(code) };
    }
  }

  // Web / PWA: attempt CORS-safe, credential-less fetch into a Blob for direct download
  try {
    if (typeof fetch === 'function' && typeof URL.createObjectURL === 'function') {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30_000);
      try {
        const res = await fetch(url, {
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: getImageReferrerPolicy(url),
          signal: controller.signal,
        });
        if (res.ok) {
          const contentLengthHeader = res.headers.get('content-length');
          const contentLength = contentLengthHeader !== null ? Number(contentLengthHeader) : NaN;
          if (Number.isFinite(contentLength) && contentLength > MAX_WEB_IMAGE_SAVE_BYTES) {
            void res.body?.cancel?.()?.catch?.(() => {});
            return {
              status: 'error',
              code: 'IMAGE_TOO_LARGE',
              message: mapSaveImageErrorMessage('IMAGE_TOO_LARGE'),
            };
          }
          const headerMime = (res.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
          if (
            headerMime &&
            headerMime !== 'application/octet-stream' &&
            !WEB_SAVABLE_IMAGE_MIME_EXT[headerMime]
          ) {
            void res.body?.cancel?.()?.catch?.(() => {});
          } else {
            const blob = await res.blob();
            const blobMime = (blob.type || headerMime).split(';', 1)[0].trim().toLowerCase();
            const ext = WEB_SAVABLE_IMAGE_MIME_EXT[blobMime];
            if (blob.size > MAX_WEB_IMAGE_SAVE_BYTES) {
              return {
                status: 'error',
                code: 'IMAGE_TOO_LARGE',
                message: mapSaveImageErrorMessage('IMAGE_TOO_LARGE'),
              };
            }
            if (ext && blob.size > 0) {
              const base = requestedFilename ? requestedFilename.replace(/\.[A-Za-z0-9]{1,5}$/, '') : '';
              const filename = `${base || `minptt-${Date.now()}`}.${ext}`;
              const objectUrl = URL.createObjectURL(blob);
              const anchor = document.createElement('a');
              anchor.href = objectUrl;
              anchor.download = filename;
              anchor.rel = 'noopener noreferrer';
              document.body.appendChild(anchor);
              anchor.click();
              anchor.remove();
              setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
              return { status: 'saved', filename };
            }
          }
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }
  } catch {
    // CORS-blocked or offline fetch: fall through to opening the original image tab below
  }

  window.open(url, '_blank', 'noopener,noreferrer');
  return { status: 'opened', message: '來源不允許直接下載，已於新分頁開啟原圖' };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

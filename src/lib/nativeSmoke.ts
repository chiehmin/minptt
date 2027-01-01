// Build-time-gated native client verification suite for iOS Simulator and
// Android Emulator / USB device (`npm run verify:ios*` / `npm run verify:android*`).
//
// Imported dynamically from `src/main.tsx` ONLY when `VITE_NATIVE_SMOKE === '1'`
// so Vite completely dead-code-eliminates this module (0 bytes) from every
// normal, Demo, Play Store, and App Store build.
//
// Modes (set via `VITE_NATIVE_SMOKE_MODE`):
//   - `offline`   (default): 0 external network requests, 0 BBS logins.
//   - `live-http`: real www.ptt.cc HTTPS + real `saveImage` PNG download into
//                  Photos/MediaStore, 0 BBS logins, 0 writes.
//   - `live-bbs`:  all `live-http` checks PLUS strictly 1 guarded native BBS login
//                  using a single-use 127.0.0.1 credential handoff (`--scope`
//                  readonly | standard | full), 1.2s pacing, and immediate
//                  circuit-breaker abort on any PTT DDoS/rate-limit/auth warning.

import { Capacitor } from '@capacitor/core';
import { getNativePlatform, isNativeApp, PttNative } from '../native/pttNative';
import { detectPttLoginBlock } from '../bbs/prompts';
import {
  clearCorsImageBlobCacheForTests,
  fetchCorsImageBlob,
  isNonHttpOrigin,
} from './corsImageBlob';
import { stripGifMetadata, stripImageMetadata } from './imageMetadataStrip';

export type NativeSmokeMode = 'offline' | 'live-http' | 'live-bbs' | 'docker-bbs';
export type NativeBbsScope = 'readonly' | 'standard' | 'full';
export type NativeSmokeBlockReason = 'ptt_http' | 'upload_host' | 'ios_photos_daemon';

export interface NativeSmokeCheck {
  name: string;
  ok: boolean;
  ms: number;
  detail?: string;
  blockedBy?: NativeSmokeBlockReason;
}

export interface NativeSmokeReport {
  mode: NativeSmokeMode;
  scope?: NativeBbsScope;
  platform: string;
  isNative: boolean;
  viewport: { width: number; height: number; dpr: number };
  rootFontSizePx: number;
  userAgent: string;
  passed: number;
  failed: number;
  savedImageFilename?: string | null;
  presentedNativeSheet?: boolean;
  bbsBlockedError?: string | null;
  checks: NativeSmokeCheck[];
  uncaughtErrors: string[];
  finishedAt: string;
}

const SMOKE_ACCOUNT = '__minptt_smoke__';
const SMOKE_PASSWORD = 'smoke-test-password-0';
const LIVE_TEST_IMAGE_URL = 'https://cmwang.dev/minptt/apple-touch-icon.png';
const LIVE_TEST_HTML_URL = 'https://cmwang.dev/minptt/';
// Valid 1x1 emerald RGB PNG (69 bytes) for native uploadImage round-trip verification in --live-http.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQ2NkIAAInAUtFCRdxAAAAAElFTkSuQmCC';

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function buildDirtyTwoFrameGif(): Uint8Array {
  const enc = new TextEncoder();
  const commentPayload = enc.encode('SECRET_SMOKE_EXIF');
  const frame0 = new Uint8Array([
    0x21, 0xf9, 0x04, 0x04, 0x0a, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02, 0x02, 0x44, 0x01, 0x00,
  ]);
  const frame1 = new Uint8Array([
    0x21, 0xf9, 0x04, 0x04, 0x0a, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02, 0x02, 0x4c, 0x01, 0x00,
  ]);
  return concatBytes(
    enc.encode('GIF89a'),
    new Uint8Array([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00]),
    new Uint8Array([0x10, 0xb9, 0x81, 0x38, 0xbd, 0xf8]),
    new Uint8Array([0x21, 0xff, 0x0b]),
    enc.encode('NETSCAPE2.0'),
    new Uint8Array([0x03, 0x01, 0x00, 0x00, 0x00]),
    new Uint8Array([0x21, 0xfe, commentPayload.byteLength]),
    commentPayload,
    new Uint8Array([0x00]),
    frame0,
    frame1,
    new Uint8Array([0x3b]),
    enc.encode('TRAILING_SMOKE_BYTES'),
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
const BBS_PACE_MS = 1_200;
const TELNET_NOP = new Uint8Array([0xff, 0xf1]);

const EXTRA_BLOCK_MARKERS = [
  'DDoS/BOT',
  'PTT 防護系統',
  '暫停連線',
  '暫時限制連線',
  '暫停登入',
  '疑似不當連續登入',
  '偵測到頻繁連線',
  '登入太頻繁',
  '請勿頻繁登入',
  '帳號已被砍除',
  '帳號已停權',
  '已被停權',
  '停權中',
  '退註',
  '禁止登入',
  '拒絕連線',
  '違規停權',
  '帳號鎖定',
  '異常登入',
  '請重新認證',
  '錯誤次數過多',
  'IP 已被封鎖',
  '已被封鎖',
  '密碼不對',
  '無此帳號',
  '代號錯誤',
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(onTimeout());
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function waitUntil<T>(
  predicate: () => T | null | undefined | false,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await delay(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code ?? '');
  }
  return '';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message ?? '');
  }
  return String(err);
}

function getErrorData(err: unknown): Record<string, unknown> | null {
  if (!err || typeof err !== 'object' || !('data' in err)) return null;
  const raw = (err as { data?: unknown }).data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export class UpstreamBlockError extends Error {
  readonly blockedBy: NativeSmokeBlockReason;

  constructor(blockedBy: NativeSmokeBlockReason, message: string) {
    super(message);
    this.name = 'UpstreamBlockError';
    this.blockedBy = blockedBy;
  }
}

export function isPttHttpBlockStatus(status: number): boolean {
  return status === 403 || status === 429 || status === 503 || (status >= 520 && status <= 526);
}

export function isUploadHttpBlockStatus(status: number): boolean {
  return (
    status === 403 ||
    status === 412 ||
    status === 429 ||
    status === 451 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 526)
  );
}

function isUploadRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isUploadProviderBlockReason(reason: unknown, status: unknown): boolean {
  if (typeof status === 'number' && Number.isFinite(status) && isUploadHttpBlockStatus(status)) {
    return true;
  }
  if (typeof reason !== 'string') return false;
  const match = /^(?:http|api)_(\d{3})$/.exec(reason.trim());
  return Boolean(match && isUploadHttpBlockStatus(Number(match[1])));
}

function isUploadProviderRedirectReason(reason: unknown, status: unknown): boolean {
  if (typeof status === 'number' && Number.isFinite(status) && isUploadRedirectStatus(status)) {
    return true;
  }
  if (typeof reason !== 'string') return false;
  const match = /^http_(\d{3})$/.exec(reason.trim());
  return Boolean(match && isUploadRedirectStatus(Number(match[1])));
}

function formatProviderDiag(provider: unknown, reason: unknown, status: unknown): string | null {
  const p = typeof provider === 'string' && provider.trim() ? provider.trim() : '';
  const r = typeof reason === 'string' && reason.trim() ? reason.trim() : '';
  const s = typeof status === 'number' && Number.isFinite(status) ? status : null;
  if (!p && !r && s === null) return null;
  const label = p || 'provider';
  if (r) {
    if (s !== null && r !== `http_${s}`) {
      return `${label}=${r} (HTTP ${s})`;
    }
    return `${label}=${r}`;
  }
  return `${label}=http_${s}`;
}

export function formatUploadErrorDiagnostics(err: unknown): string {
  const data = getErrorData(err);
  if (!data) return '';
  const parts = [
    formatProviderDiag(data.primaryProvider, data.primaryReason, data.primaryStatus),
    formatProviderDiag(data.fallbackProvider, data.fallbackReason, data.fallbackStatus),
  ].filter((part): part is string => Boolean(part));
  return parts.join(', ');
}

export function isUploadHostBlockError(err: unknown): boolean {
  if (getErrorCode(err) !== 'UPLOAD_FAILED') return false;
  const data = getErrorData(err);
  if (!data) return false;
  const primaryBlock = isUploadProviderBlockReason(data.primaryReason, data.primaryStatus);
  const fallbackBlock = isUploadProviderBlockReason(data.fallbackReason, data.fallbackStatus);
  const primaryRedirect = isUploadProviderRedirectReason(data.primaryReason, data.primaryStatus);
  const fallbackRedirect = isUploadProviderRedirectReason(data.fallbackReason, data.fallbackStatus);
  // Require both providers to report a block/outage, or a redirect-ban paired with an explicit
  // block on the other provider (e.g. freeimage.host HTTP 301 + catbox.moe HTTP 412 on Azure IPs).
  // Dual redirects, 4xx client errors, or invalid_url/response remain hard failures.
  return (
    (primaryBlock || primaryRedirect) &&
    (fallbackBlock || fallbackRedirect) &&
    (primaryBlock || fallbackBlock)
  );
}

function rethrowUploadError(err: unknown): never {
  const base = getErrorMessage(err);
  const diag = formatUploadErrorDiagnostics(err);
  const detail = diag ? `${base} [${diag}]` : base;
  if (isUploadHostBlockError(err)) {
    throw new UpstreamBlockError('upload_host', detail);
  }
  throw new Error(detail);
}

const HTTP_BLOCK_STATUS_RE =
  /(?:Unexpected server response|HTTP(?:\s+status)?|狀態碼)\s*:?\s*\(?\s*(403|429|503)\b/i;

function detectBlockMessage(text: string): string | null {
  if (!text) return null;
  const hit = detectPttLoginBlock(text);
  if (hit) return hit.message;
  for (const marker of EXTRA_BLOCK_MARKERS) {
    if (text.includes(marker)) return marker;
  }
  const httpMatch = HTTP_BLOCK_STATUS_RE.exec(text);
  if (httpMatch) return httpMatch[0];
  return null;
}

async function expectReject(
  fn: () => Promise<unknown>,
  label: string,
  expectedCodes?: readonly string[],
): Promise<string> {
  try {
    await fn();
  } catch (err) {
    const code = getErrorCode(err);
    const msg = getErrorMessage(err);
    if (expectedCodes && expectedCodes.length > 0 && code && !expectedCodes.includes(code)) {
      throw new Error(`${label}: expected code in [${expectedCodes.join(', ')}], got "${code}" (${msg})`);
    }
    return code || msg || 'rejected';
  }
  throw new Error(`${label}: expected rejection, but call resolved`);
}

function checkNoOverflow(label: string): string {
  const sw = document.documentElement.scrollWidth;
  const cw = document.documentElement.clientWidth;
  const bsw = document.body.scrollWidth;
  const bcw = document.body.clientWidth;
  const clippedPanes: string[] = [];
  for (const el of Array.from(
    document.querySelectorAll('[data-testid$="-pane"], [data-testid="settings-panel-root"]'),
  )) {
    if (el.getAttribute('aria-hidden') === 'true') continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.transform !== 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && (r.right > cw + 1 || r.left < -1)) {
      clippedPanes.push(
        `${el.getAttribute('data-testid')}:${Math.round(r.left)}..${Math.round(r.right)}/${cw}`,
      );
    }
  }
  assert(
    sw <= cw + 1 && bsw <= bcw + 1 && clippedPanes.length === 0,
    `[${label}] horizontal overflow: doc ${sw}/${cw}, body ${bsw}/${bcw}${clippedPanes.length ? `, clippedPanes=${clippedPanes.join(',')}` : ''}`,
  );
  return `${sw}/${cw}`;
}

function findNavButton(label: string): HTMLButtonElement | null {
  const navs = Array.from(
    document.querySelectorAll('[data-testid="mobile-bottom-nav"], [data-testid="desktop-nav-rail"]'),
  );
  for (const nav of navs) {
    const buttons = Array.from(nav.querySelectorAll('button'));
    const hit = buttons.find((b) => (b.textContent || '').includes(label));
    if (hit) return hit;
  }
  return null;
}

async function requestScreenshot(name: string): Promise<void> {
  if (import.meta.env.VITE_NATIVE_SMOKE_SKIP_SHOTS === '1') return;
  await delay(250);
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  console.log(`MINPTT_NATIVE_SMOKE_SHOT:${name}`);
  // Give the host simctl/adb driver time to capture before navigating away (~400-500ms typical).
  await delay(1_000);
}

async function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  el.focus();
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await delay(50);
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
}

function clickButtonByText(root: ParentNode, text: string, exact = false): void {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => {
    const t = (b.textContent || '').trim();
    return exact ? t === text : t.includes(text);
  });
  assert(btn && !btn.disabled, `Button "${text}" not found or disabled`);
  btn.click();
}

function resolveMode(): NativeSmokeMode {
  const raw = (import.meta.env.VITE_NATIVE_SMOKE_MODE || 'offline').trim();
  if (raw === 'live-http' || raw === 'live-bbs' || raw === 'docker-bbs') return raw;
  return 'offline';
}

function resolveScope(): NativeBbsScope {
  // Automated write scopes (standard/full) are permanently disabled to avoid PTT DDoS/BOT lockouts.
  return 'readonly';
}

function redactSecrets(input: string, secrets: readonly string[]): string {
  let out = input;
  for (const secret of secrets) {
    if (secret && secret.length >= 2) {
      const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), '[REDACTED]');
    }
  }
  return out;
}

export async function runNativeSmokeSuite(): Promise<void> {
  const mode = resolveMode();
  const scope = resolveScope();
  const isLiveHttp = mode === 'live-http' || mode === 'live-bbs';
  const isDockerBbs = mode === 'docker-bbs';
  const secretsToRedact: string[] = [];
  let savedImageFilename: string | null = null;
  let presentedNativeSheet = false;
  let bbsBlockedError: string | null = null;
  let pttHttpBlockedStatus: number | null = null;

  const uncaughtErrors: string[] = [];
  const onError = (ev: ErrorEvent) => {
    uncaughtErrors.push(`error: ${ev.message || String(ev.error)}`);
  };
  const onRejection = (ev: PromiseRejectionEvent) => {
    uncaughtErrors.push(`unhandledrejection: ${getErrorMessage(ev.reason)}`);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  const checks: NativeSmokeCheck[] = [];
  const runCheck = async (name: string, fn: () => Promise<string | void> | string | void) => {
    const start = Date.now();
    try {
      const detail = await fn();
      checks.push({
        name,
        ok: true,
        ms: Date.now() - start,
        ...(detail ? { detail: redactSecrets(detail, secretsToRedact) } : {}),
      });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        ms: Date.now() - start,
        detail: redactSecrets(getErrorMessage(err), secretsToRedact),
        ...(err instanceof UpstreamBlockError ? { blockedBy: err.blockedBy } : {}),
      });
    }
  };

  try {
    // Allow React root & Capacitor bridge to settle after initial mount.
    await delay(200);

    const platform = getNativePlatform();

    await runCheck('capacitor-native-runtime', () => {
      assert(Capacitor.isNativePlatform(), 'Capacitor.isNativePlatform() returned false');
      assert(isNativeApp(), 'isNativeApp() returned false');
      assert(platform === 'ios' || platform === 'android', `Unexpected platform: ${platform}`);
      const attr = document.documentElement.getAttribute('data-platform');
      assert(attr === platform, `Expected data-platform="${platform}", got "${attr}"`);
      if (platform === 'ios') {
        const kb = document.documentElement.getAttribute('data-native-keyboard');
        assert(kb === 'ios', `Expected data-native-keyboard="ios", got "${kb}"`);
        const fontPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
        assert(fontPx >= 15 && fontPx <= 28, `Unexpected iOS root fontSize: ${fontPx}px`);
        return `platform=${platform} rootFont=${fontPx}px mode=${mode}`;
      }
      return `platform=${platform} mode=${mode}`;
    });

    await runCheck('ptt-native-getDeviceInfo', async () => {
      const info = await PttNative.getDeviceInfo();
      assert(info && info.platform === platform, `Unexpected device info platform: ${JSON.stringify(info)}`);
      assert(typeof info.model === 'string' && info.model.trim().length > 0, 'Empty device model');
      return `${info.platform} / ${info.model}`;
    });

    if (platform === 'android') {
      await runCheck('ptt-native-app-link-status', async () => {
        assert(typeof PttNative.getAppLinkStatus === 'function', 'Missing getAppLinkStatus bridge');
        const status = await PttNative.getAppLinkStatus();
        assert(
          typeof status?.supported === 'boolean' &&
            typeof status?.enabled === 'boolean' &&
            typeof status?.linkHandlingAllowed === 'boolean' &&
            Array.isArray(status?.enabledDomains),
          `Unexpected app link status: ${JSON.stringify(status)}`,
        );
        return `supported=${status.supported} allowed=${status.linkHandlingAllowed} enabled=${status.enabled} domains=${status.enabledDomains.join(',') || 'none'}`;
      });
    }

    await runCheck('ptt-native-httpGet-allowlist', async () => {
      const c1 = await expectReject(
        () => PttNative.httpGet({ url: 'https://evil.example/bbs/NBA/index.html' }),
        'httpGet evil host',
        ['INVALID_URL'],
      );
      const c2 = await expectReject(
        () => PttNative.httpGet({ url: 'http://www.ptt.cc/bbs/NBA/index.html' }),
        'httpGet plaintext',
        ['INVALID_URL'],
      );
      const c3 = await expectReject(
        () => PttNative.httpGet({ url: 'https://user:pass@www.ptt.cc/bbs/NBA/index.html' }),
        'httpGet userinfo',
        ['INVALID_URL'],
      );
      return `${c1}, ${c2}, ${c3}`;
    });

    await runCheck('ptt-native-wsConnect-allowlist-and-origin', async () => {
      const c1 = await expectReject(
        () => PttNative.wsConnect({ url: 'wss://evil.example/bbs', origin: 'https://term.ptt.cc' }),
        'wsConnect evil host',
        ['INVALID_URL'],
      );
      const c2 = await expectReject(
        () => PttNative.wsConnect({ url: 'ws://ws.ptt.cc/bbs', origin: 'https://term.ptt.cc' }),
        'wsConnect plaintext',
        ['INVALID_URL'],
      );
      const c3 = await expectReject(
        () => PttNative.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: 'https://evil.example' }),
        'wsConnect wrong origin',
        ['INVALID_URL'],
      );
      return `${c1}, ${c2}, ${c3}`;
    });

    await runCheck('ptt-native-ssrf-and-saveImage-guards', async () => {
      const targets = [
        'http://127.0.0.1/',
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/',
        'https://user:pass@example.com/',
      ];
      for (const url of targets) {
        await expectReject(() => PttNative.fetchLinkPreview({ url }), `fetchLinkPreview(${url})`);
      }
      const blockedShortenUrls = [
        'http://127.0.0.1/secret',
        'ftp://example.com/x',
        'https://user:pass@example.com/x',
      ];
      for (const url of blockedShortenUrls) {
        await expectReject(() => PttNative.shortenUrl({ url }), `shortenUrl(${url})`);
      }
      const blockedImageUrls = [
        'http://127.0.0.1/a.png',
        'http://169.254.169.254/a.png',
        'https://user:pass@example.com/a.png',
        'ftp://example.com/a.png',
        'javascript:alert(1)',
        'file:///etc/passwd',
      ];
      if (PttNative.saveImage) {
        for (const url of blockedImageUrls) {
          await expectReject(
            () => PttNative.saveImage!({ url, filename: 'a.png' }),
            `saveImage(${url})`,
          );
        }
      }
      await expectReject(
        () =>
          PttNative.uploadImage({
            dataBase64: TINY_PNG_BASE64,
            filename: 'bad.html',
            mimeType: 'text/html',
          }),
        'uploadImage text/html MIME',
        ['INVALID_MIME_TYPE'],
      );
      await expectReject(
        () =>
          PttNative.uploadImage({
            dataBase64: TINY_PNG_BASE64,
            filename: 'bad.svg',
            mimeType: 'image/svg+xml',
          }),
        'uploadImage SVG MIME',
        ['INVALID_MIME_TYPE'],
      );
      await expectReject(
        () =>
          PttNative.uploadImage({
            dataBase64: '',
            filename: 'empty.png',
            mimeType: 'image/png',
          }),
        'uploadImage empty base64',
        ['INVALID_IMAGE_DATA'],
      );
      for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/']) {
        await expectReject(
          () => PttNative.openBrowser({ url }),
          `openBrowser(${url})`,
          ['INVALID_URL'],
        );
      }
      await expectReject(
        () => PttNative.share({ title: '', text: '', url: '' }),
        'share empty payload',
        ['INVALID_ARGUMENT'],
      );
      await expectReject(
        () => PttNative.share({ url: 'javascript:alert(1)' }),
        'share unsafe URL only',
        ['INVALID_ARGUMENT'],
      );
      await expectReject(
        () =>
          PttNative.uploadImage({
            dataBase64: '!!!not-valid-base64!!!',
            filename: 'bad.png',
            mimeType: 'image/png',
          }),
        'uploadImage invalid base64',
        ['INVALID_IMAGE_DATA'],
      );
      return `${targets.length + blockedShortenUrls.length + blockedImageUrls.length + 4} SSRF/scheme/upload guards rejected`;
    });

    await runCheck('ptt-native-credential-vault-roundtrip', async () => {
      const smokeAccount2 = '__minptt_smoke_2__';
      const smokePassword2 = 'smoke-test-password-2';
      try {
        await PttNative.clearCredentials({ username: SMOKE_ACCOUNT }).catch(() => {});
        await PttNative.clearCredentials({ username: smokeAccount2 }).catch(() => {});

        await PttNative.saveCredentials({ username: SMOKE_ACCOUNT, password: SMOKE_PASSWORD });
        const loaded = await PttNative.loadCredentials({ username: SMOKE_ACCOUNT });
        assert(
          loaded.username === SMOKE_ACCOUNT && loaded.password === SMOKE_PASSWORD,
          `Vault mismatch: ${JSON.stringify({ u: loaded.username, hasPw: Boolean(loaded.password) })}`,
        );

        await PttNative.saveCredentials({ username: smokeAccount2, password: smokePassword2 });
        const listBoth = await PttNative.listSavedAccounts();
        assert(
          listBoth.accounts.includes(SMOKE_ACCOUNT) && listBoth.accounts.includes(smokeAccount2),
          `Saved account list missing smoke users: ${JSON.stringify(listBoth.accounts)}`,
        );
        assert(
          listBoth.activeUsername === smokeAccount2,
          `Expected activeUsername=${smokeAccount2}, got ${String(listBoth.activeUsername)}`,
        );

        // Switch active account back via saveCredentials on first account.
        await PttNative.saveCredentials({ username: SMOKE_ACCOUNT, password: SMOKE_PASSWORD });
        const afterSwitch = await PttNative.listSavedAccounts();
        assert(
          afterSwitch.activeUsername === SMOKE_ACCOUNT,
          `Expected switched activeUsername=${SMOKE_ACCOUNT}, got ${String(afterSwitch.activeUsername)}`,
        );

        // deactivateOnly must clear active selection while retaining both saved entries.
        await PttNative.clearCredentials({ username: SMOKE_ACCOUNT, deactivateOnly: true });
        const afterDeactivate = await PttNative.listSavedAccounts();
        assert(
          afterDeactivate.activeUsername === null,
          `Expected activeUsername=null after deactivateOnly, got ${String(afterDeactivate.activeUsername)}`,
        );
        assert(
          afterDeactivate.accounts.includes(SMOKE_ACCOUNT) &&
            afterDeactivate.accounts.includes(smokeAccount2),
          `deactivateOnly dropped retained accounts: ${JSON.stringify(afterDeactivate.accounts)}`,
        );
        const retained = await PttNative.loadCredentials({ username: SMOKE_ACCOUNT });
        assert(
          retained.password === SMOKE_PASSWORD,
          'Credential password lost after deactivateOnly',
        );

        // Targeted removal of first account preserves second account.
        await PttNative.clearCredentials({ username: SMOKE_ACCOUNT });
        const afterClear1 = await PttNative.loadCredentials({ username: SMOKE_ACCOUNT });
        assert(afterClear1.password === null, 'Credential remained after clearCredentials');
        const listAfterClear1 = await PttNative.listSavedAccounts();
        assert(
          !listAfterClear1.accounts.includes(SMOKE_ACCOUNT) &&
            listAfterClear1.accounts.includes(smokeAccount2),
          `Targeted clear mismatch: ${JSON.stringify(listAfterClear1.accounts)}`,
        );

        await PttNative.clearCredentials({ username: smokeAccount2 });
        const afterClear2 = await PttNative.loadCredentials({ username: smokeAccount2 });
        assert(afterClear2.password === null, 'Second credential remained after clearCredentials');
        return '2-account save/switch/deactivateOnly/list/clear OK';
      } finally {
        await PttNative.clearCredentials({ username: SMOKE_ACCOUNT }).catch(() => {});
        await PttNative.clearCredentials({ username: smokeAccount2 }).catch(() => {});
      }
    });

    await runCheck('gif-metadata-strip-animated-and-reject-fake', () => {
      const dirty = buildDirtyTwoFrameGif();
      const stripped = stripGifMetadata(dirty);
      assert(stripped !== null, 'stripGifMetadata returned null for valid 2-frame GIF89a');
      const ascii = new TextDecoder('latin1').decode(stripped);
      assert(ascii.startsWith('GIF89a'), 'Stripped GIF lost GIF89a header');
      assert(ascii.includes('NETSCAPE2.0'), 'Stripped GIF lost NETSCAPE2.0 animation loop block');
      assert(!ascii.includes('SECRET_SMOKE_EXIF'), 'Stripped GIF retained Comment metadata');
      assert(!ascii.includes('TRAILING_SMOKE_BYTES'), 'Stripped GIF retained trailing payload');
      assert(stripped[stripped.byteLength - 1] === 0x3b, 'Stripped GIF missing trailer 0x3b');
      let frameCount = 0;
      for (let i = 0; i < stripped.byteLength; i++) {
        if (stripped[i] === 0x2c) frameCount += 1;
      }
      assert(frameCount === 2, `Expected 2 animated GIF frames preserved, got ${frameCount}`);

      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
      let rejectedFake = false;
      try {
        stripImageMetadata(fakeJpeg, 'image/gif');
      } catch {
        rejectedFake = true;
      }
      assert(rejectedFake, 'Expected stripImageMetadata to reject JPEG masquerading as image/gif');
      return `${dirty.byteLength}B -> ${stripped.byteLength}B (2 frames)`;
    });

    if (isLiveHttp) {
      await runCheck('live-http-ptt-hotboards', async () => {
        const res = await PttNative.httpGet({ url: 'https://www.ptt.cc/bbs/hotboards.html' });
        if (isPttHttpBlockStatus(res.status)) {
          pttHttpBlockedStatus = res.status;
          throw new UpstreamBlockError(
            'ptt_http',
            `www.ptt.cc returned HTTP ${res.status} (WAF/rate-limit/Cloudflare block)`,
          );
        }
        assert(res.status === 200, `Expected HTTP 200, got ${res.status}`);
        assert(
          res.body.includes('NBA') || res.body.includes('Gossiping'),
          'hotboards.html missing expected board names',
        );
        return `status=200 bytes=${res.body.length}`;
      });

      await runCheck('live-http-verb-image-load', async () => {
        // Pinned to the permanent Stock/M.1798336220.A.761 golden fixture image (not a Test-board post)
        const verbUrl = 'https://i.verb.tw/WJbbWFLs.jpg';
        const probeImg = (src: string, policy?: ReferrerPolicy): Promise<{ ok: boolean; w: number; h: number }> =>
          new Promise((resolve) => {
            const img = new Image();
            const timer = setTimeout(() => resolve({ ok: false, w: 0, h: 0 }), 12_000);
            if (policy) img.referrerPolicy = policy;
            img.onload = () => {
              clearTimeout(timer);
              resolve({ ok: img.naturalWidth > 0, w: img.naturalWidth, h: img.naturalHeight });
            };
            img.onerror = () => {
              clearTimeout(timer);
              resolve({ ok: false, w: 0, h: 0 });
            };
            img.src = src;
          });

        clearCorsImageBlobCacheForTests();
        const direct = await probeImg(verbUrl, 'strict-origin-when-cross-origin');
        if (isNonHttpOrigin() || !direct.ok) {
          const blobUrl = await fetchCorsImageBlob(verbUrl);
          assert(blobUrl && blobUrl.startsWith('blob:'), `CORS blob fetch failed (direct.ok=${direct.ok}, proto=${window.location.protocol})`);
          const viaBlob = await probeImg(blobUrl);
          clearCorsImageBlobCacheForTests();
          assert(viaBlob.ok, `Blob image failed to decode (direct.ok=${direct.ok})`);
          return `proto=${window.location.protocol} direct=${direct.ok ? 'ok' : 'blocked'} blob=${viaBlob.w}x${viaBlob.h}`;
        }
        return `proto=${window.location.protocol} direct=${direct.w}x${direct.h}`;
      });

      await runCheck('live-http-saveImage-png', async () => {
        assert(typeof PttNative.saveImage === 'function', 'PttNative.saveImage is not available');
        const requested = `minptt-smoke-${Date.now().toString(36)}.png`;
        const saveTimeoutMs = 45_000;
        const res = await withTimeout(
          PttNative.saveImage({ url: LIVE_TEST_IMAGE_URL, filename: requested }),
          saveTimeoutMs,
          () => {
            if (platform === 'ios') {
              return new UpstreamBlockError(
                'ios_photos_daemon',
                `PttNative.saveImage did not settle within ${saveTimeoutMs / 1000}s (past 30s DNS/download caps; likely PHPhotoLibrary daemon stall on headless simulator)`,
              );
            }
            return new Error(`PttNative.saveImage timed out after ${saveTimeoutMs / 1000}s`);
          },
        );
        assert(res && res.saved === true, `Expected saved=true, got ${JSON.stringify(res)}`);
        const savedName = typeof res.filename === 'string' && res.filename ? res.filename : requested;
        assert(savedName.toLowerCase().endsWith('.png'), `Unexpected saved filename: ${savedName}`);
        savedImageFilename = savedName;
        return `saved=${savedName}`;
      });

      await runCheck('live-http-saveImage-reject-html', async () => {
        assert(typeof PttNative.saveImage === 'function', 'PttNative.saveImage is not available');
        const code = await expectReject(
          () => PttNative.saveImage!({ url: LIVE_TEST_HTML_URL, filename: 'bad.png' }),
          'saveImage non-image HTML',
          ['UNSUPPORTED_CONTENT_TYPE'],
        );
        return `rejected (${code})`;
      });

      await runCheck('live-http-shortenUrl', async () => {
        const res = await PttNative.shortenUrl({ url: LIVE_TEST_HTML_URL });
        const shortUrl = typeof res?.shortUrl === 'string' ? res.shortUrl.trim() : '';
        const provider = typeof res?.provider === 'string' ? res.provider.trim() : '';
        assert(shortUrl.startsWith('https://'), `Expected https shortUrl, got ${shortUrl}`);
        const host = new URL(shortUrl).hostname.toLowerCase();
        const allowedHosts = ['is.gd', 'tinyurl.com'];
        assert(
          allowedHosts.includes(host),
          `Unexpected shortenUrl host "${host}" (${shortUrl})`,
        );
        assert(
          allowedHosts.includes(provider),
          `Unexpected shortenUrl provider "${provider}"`,
        );
        return `provider=${provider} url=${shortUrl}`;
      });

      await runCheck('live-http-uploadImage-png', async () => {
        const requestId = `smoke-up-${Date.now().toString(36)}`;
        const res = await PttNative.uploadImage({
          dataBase64: TINY_PNG_BASE64,
          filename: 'minptt-smoke.png',
          mimeType: 'image/png',
          requestId,
        }).catch(rethrowUploadError);
        const uploadedUrl = typeof res?.url === 'string' ? res.url.trim() : '';
        const provider = typeof res?.provider === 'string' ? res.provider.trim() : '';
        assert(uploadedUrl.startsWith('https://'), `Expected https uploaded url, got ${uploadedUrl}`);
        const host = new URL(uploadedUrl).hostname.toLowerCase();
        const allowedHosts = ['iili.io', 'freeimage.host', 'catbox.moe'];
        assert(
          allowedHosts.some((h) => host === h || host.endsWith(`.${h}`)),
          `Unexpected uploadImage host "${host}" (${uploadedUrl})`,
        );
        assert(
          provider === 'freeimage.host' || provider === 'catbox.moe',
          `Unexpected uploadImage provider "${provider}"`,
        );
        return `provider=${provider} url=${uploadedUrl}`;
      });

      await runCheck('live-http-uploadImage-gif', async () => {
        const stripped = stripGifMetadata(buildDirtyTwoFrameGif());
        assert(stripped !== null, 'Failed to build stripped 2-frame GIF');
        const requestId = `smoke-gif-${Date.now().toString(36)}`;
        const res = await PttNative.uploadImage({
          dataBase64: bytesToBase64(stripped),
          filename: 'minptt-smoke-anim.gif',
          mimeType: 'image/gif',
          requestId,
        }).catch(rethrowUploadError);
        const uploadedUrl = typeof res?.url === 'string' ? res.url.trim() : '';
        const provider = typeof res?.provider === 'string' ? res.provider.trim() : '';
        assert(uploadedUrl.startsWith('https://'), `Expected https uploaded GIF url, got ${uploadedUrl}`);
        const host = new URL(uploadedUrl).hostname.toLowerCase();
        const allowedHosts = ['iili.io', 'freeimage.host', 'catbox.moe'];
        assert(
          allowedHosts.some((h) => host === h || host.endsWith(`.${h}`)),
          `Unexpected GIF upload host "${host}" (${uploadedUrl})`,
        );
        return `provider=${provider} bytes=${stripped.byteLength} url=${uploadedUrl}`;
      });

      await runCheck('live-http-fetchLinkPreview', async () => {
        const res = await PttNative.fetchLinkPreview({ url: LIVE_TEST_HTML_URL });
        assert(res.status === 200, `Expected HTTP 200, got ${res.status}`);
        assert(
          typeof res.body === 'string' && res.body.includes('MinPtt'),
          `Expected MinPtt metadata in fetchLinkPreview body (len=${res.body?.length ?? 0})`,
        );
        return `status=200 bytes=${res.body.length}`;
      });
    }

    if (!isDockerBbs) {
    await runCheck('ui-hot-articles-dark', async () => {
      await waitUntil(
        () => findNavButton('熱門') && findNavButton('看板') && findNavButton('設定'),
        10_000,
        '4-tab navigation',
      );
      if (isLiveHttp && pttHttpBlockedStatus !== null) {
        throw new UpstreamBlockError(
          'ptt_http',
          `skipped live hot articles wait (www.ptt.cc returned HTTP ${pttHttpBlockedStatus})`,
        );
      }
      await waitUntil(
        () => document.querySelectorAll('[data-testid="article-list-scroll"] button').length > 0,
        isLiveHttp ? 20_000 : 12_000,
        isLiveHttp ? 'live hot articles' : 'hot articles rendered from bundled offline snapshot',
      );
      const overflow = checkNoOverflow('hot-dark');
      await requestScreenshot('01-hot-dark');
      return overflow;
    });

    await runCheck('ui-boards-tab', async () => {
      const btn = findNavButton('看板');
      assert(btn, 'Missing 看板 tab button');
      btn.click();
      await waitUntil(
        () => (document.body.textContent || '').includes('最愛') && (document.body.textContent || '').includes('NBA'),
        8_000,
        'BoardsPanel content',
      );
      return checkNoOverflow('boards-dark');
    });

    await runCheck('ui-input-focus-no-zoom', async () => {
      const input = document.querySelector(
        '[data-testid="boards-pane"] input[type="text"]',
      ) as HTMLInputElement | null;
      assert(input, 'Missing BoardsPanel search input');
      input.focus();
      await delay(350);
      const scaleFocused = window.visualViewport?.scale ?? 1;
      const scrollYFocused = window.scrollY;
      const docScrollTop = document.documentElement.scrollTop;
      const vvOffsetTop = window.visualViewport?.offsetTop ?? 0;
      const rootOverflowY = getComputedStyle(document.documentElement).overflowY;
      assert(scaleFocused <= 1.02, `Expected no WebView auto-zoom on focus, got scale=${scaleFocused}`);
      assert(
        rootOverflowY === 'clip',
        `Expected html overflow-y=clip to block focus scroll, got "${rootOverflowY}"`,
      );
      assert(
        scrollYFocused === 0 && docScrollTop === 0 && vvOffsetTop <= 1,
        `Expected locked outer WebView viewport scroll (scrollY=${scrollYFocused}, docScrollTop=${docScrollTop}, vvOffsetTop=${vvOffsetTop})`,
      );
      const overflowFocused = checkNoOverflow('boards-input-focused');
      input.blur();
      await delay(200);
      const scaleBlurred = window.visualViewport?.scale ?? 1;
      assert(scaleBlurred <= 1.02, `Expected scale <= 1.02 after blur, got ${scaleBlurred}`);
      return `scale=${scaleFocused.toFixed(2)} scrollY=${scrollYFocused} ${overflowFocused}`;
    });

    await runCheck('ui-board-search-sheet', async () => {
      if (window.matchMedia('(min-width: 768px)').matches) {
        return 'skipped: >= 768px uses inline search bar';
      }
      if (isLiveHttp && pttHttpBlockedStatus !== null) {
        throw new UpstreamBlockError(
          'ptt_http',
          `skipped live board search sheet check (www.ptt.cc returned HTTP ${pttHttpBlockedStatus})`,
        );
      }
      const searchBoard = isLiveHttp ? 'NBA' : 'C_Chat';
      window.location.hash = `#/${searchBoard}`;
      const trigger = await waitUntil(
        () =>
          document.querySelector(
            '[data-testid="board-mobile-search-trigger"]',
          ) as HTMLButtonElement | null,
        isLiveHttp ? 15_000 : 10_000,
        `board-mobile-search-trigger on ${searchBoard}`,
      );
      trigger.click();
      const sheet = await waitUntil(
        () =>
          document.querySelector(
            '[data-testid="board-search-sheet"]',
          ) as HTMLElement | null,
        5_000,
        'board-search-sheet open',
      );
      await delay(300);
      assert(sheet.parentElement === document.body, 'Expected board-search-sheet portaled to document.body');
      const input = sheet.querySelector('input') as HTMLInputElement | null;
      assert(input, 'Missing input inside board-search-sheet');
      assert(
        input.placeholder === '搜尋標題或 #AID',
        `Unexpected board-search-sheet placeholder: "${input.placeholder}"`,
      );
      const scrollYOpen = window.scrollY;
      const docScrollTopOpen = document.documentElement.scrollTop;
      const vvOffsetTopOpen = window.visualViewport?.offsetTop ?? 0;
      assert(
        scrollYOpen === 0 && docScrollTopOpen === 0 && vvOffsetTopOpen <= 1,
        `Expected locked outer scroll with BoardSearchSheet open (scrollY=${scrollYOpen}, docScrollTop=${docScrollTopOpen}, vvOffsetTop=${vvOffsetTopOpen})`,
      );
      const overflowOpen = checkNoOverflow('board-search-sheet');
      await requestScreenshot('01b-board-search-sheet');
      const cancelBtn = Array.from(sheet.querySelectorAll('button')).find(
        (b) => (b.textContent || '').trim() === '取消',
      );
      assert(cancelBtn, 'Missing 取消 button inside board-search-sheet');
      cancelBtn.click();
      await waitUntil(
        () => !document.querySelector('[data-testid="board-search-sheet"]'),
        5_000,
        'board-search-sheet closed',
      );
      await delay(200);

      if (!isLiveHttp) {
        // #88: Confirm sr-only read-status badge is mounted on article rows (TalkBack / VoiceOver)
        const readStatus = document.querySelector(
          'button[data-article-key] [data-testid="article-row-read-status"]',
        ) as HTMLElement | null;
        assert(readStatus, 'Missing article-row-read-status sr-only badge (#88)');
        const rsStyle = getComputedStyle(readStatus);
        assert(
          (readStatus.textContent === '未讀，' || readStatus.textContent === '已讀，') &&
            rsStyle.position === 'absolute' &&
            rsStyle.display !== 'none',
          `Invalid article-row-read-status: text="${readStatus.textContent}" pos=${rsStyle.position} display=${rsStyle.display}`,
        );

        // #94: Confirm deduplicated board & global recent search history inside native WebView
        try {
          const now = Date.now();
          localStorage.setItem(
            'minptt_search_history_v1',
            JSON.stringify({
              version: 1,
              boards: { [searchBoard.toLowerCase()]: [{ query: '測試關鍵字', updatedAt: now }] },
              global: [
                { query: '測試關鍵字', updatedAt: now },
                { query: '跨板紀錄', updatedAt: now - 1000 },
              ],
              directory: [],
              reader: [],
            }),
          );
          const reopenTrigger = await waitUntil(
            () =>
              document.querySelector(
                '[data-testid="board-mobile-search-trigger"]',
              ) as HTMLButtonElement | null,
            4_000,
            'reopen board-mobile-search-trigger',
          );
          reopenTrigger.click();
          await waitUntil(
            () => document.querySelector('[data-testid="board-search-history-local-chip"]'),
            4_000,
            'board-search-history-local-chip',
          );
          const localTexts = Array.from(
            document.querySelectorAll('[data-testid="board-search-history-local-chip"]'),
          ).map((b) => (b.textContent || '').trim());
          const globalTexts = Array.from(
            document.querySelectorAll('[data-testid="board-search-history-global-chip"]'),
          ).map((b) => (b.textContent || '').trim());
          assert(
            localTexts.join(',') === '測試關鍵字' && globalTexts.join(',') === '跨板紀錄',
            `Unexpected native search history chips: local=${JSON.stringify(localTexts)} global=${JSON.stringify(globalTexts)}`,
          );
          checkNoOverflow('board-search-history');
          (
            document.querySelector(
              '[data-testid="board-search-history-local-remove"]',
            ) as HTMLButtonElement
          ).click();
          await waitUntil(
            () => !document.querySelector('[data-testid="board-search-history-local"]'),
            3_000,
            'local history removed',
          );
          const closeBtn = Array.from(
            document.querySelectorAll('[data-testid="board-search-sheet"] button'),
          ).find((b) => (b.textContent || '').trim() === '取消') as HTMLButtonElement | undefined;
          closeBtn?.click();
          await waitUntil(
            () => !document.querySelector('[data-testid="board-search-sheet"]'),
            4_000,
            'board-search-sheet closed after history check',
          );
        } finally {
          const strayCancel = Array.from(
            document.querySelectorAll('[data-testid="board-search-sheet"] button'),
          ).find((b) => (b.textContent || '').trim() === '取消') as HTMLButtonElement | undefined;
          strayCancel?.click();
          localStorage.removeItem('minptt_search_history_v1');
        }

        // #79: Board header More sheet -> hide board -> non-blocking banner -> unblock
        try {
          const moreBtn = await waitUntil(
            () =>
              document.querySelector(
                '[data-testid="board-header-more"]',
              ) as HTMLButtonElement | null,
            4_000,
            'board-header-more button',
          );
          moreBtn.click();
          const toggleBlock = await waitUntil(
            () =>
              document.querySelector(
                '[data-testid="board-more-toggle-block"]',
              ) as HTMLButtonElement | null,
            3_000,
            'board-more-toggle-block',
          );
          toggleBlock.click();
          const unblockBtn = await waitUntil(
            () =>
              document.querySelector(
                '[data-testid="blocked-board-banner-unblock"]',
              ) as HTMLButtonElement | null,
            3_000,
            'blocked-board-banner-unblock',
          );
          checkNoOverflow('blocked-board-banner');
          unblockBtn.click();
          await waitUntil(
            () => !document.querySelector('[data-testid="blocked-board-banner"]'),
            3_000,
            'blocked-board-banner removed',
          );
        } finally {
          (
            document.querySelector('button[aria-label="關閉看板更多功能"]') as HTMLButtonElement | null
          )?.click();
          (
            document.querySelector(
              '[data-testid="blocked-board-banner-unblock"]',
            ) as HTMLButtonElement | null
          )?.click();
          try {
            const raw = localStorage.getItem('minptt_state_v1');
            if (raw) {
              const parsed = JSON.parse(raw) as { blockedBoards?: unknown };
              if (Array.isArray(parsed.blockedBoards)) {
                parsed.blockedBoards = parsed.blockedBoards.filter(
                  (b) => typeof b === 'string' && b.toLowerCase() !== 'c_chat',
                );
                localStorage.setItem('minptt_state_v1', JSON.stringify(parsed));
              }
            }
          } catch {
            // ignore storage parse failures during cleanup
          }
        }
      }
      return `scrollY=${scrollYOpen} ${overflowOpen}`;
    });

    await runCheck('ui-nba-auto-board-mode', async () => {
      if (isLiveHttp && pttHttpBlockedStatus !== null) {
        throw new UpstreamBlockError(
          'ptt_http',
          `skipped live NBA Board Mode wait (www.ptt.cc returned HTTP ${pttHttpBlockedStatus})`,
        );
      }
      window.location.hash = '#/_hot/NBA/M.1798265140.A.C62';
      await waitUntil(
        () => {
          const el = document.querySelector('.ptt-board-mode');
          if (!el || el.getBoundingClientRect().height <= 100) return null;
          if (!isLiveHttp) {
            const h1 = document.querySelector('article h1');
            if (!(h1?.textContent || '').includes('Nuggets')) return null;
          }
          return el;
        },
        isLiveHttp ? 20_000 : 12_000,
        isLiveHttp ? 'NBA 80-col auto Board Mode (live HTTPS)' : 'NBA 80-col auto Board Mode (offline golden title)',
      );
      const overflow = checkNoOverflow('nba-board-mode');
      await requestScreenshot('02-nba-board-mode');
      return overflow;
    });

    await runCheck('ui-reader-in-article-search', async () => {
      if (isLiveHttp) return 'skipped: offline fixture search';
      const setNativeVal = (el: HTMLInputElement, val: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      try {
        const moreBtn = await waitUntil(
          () => {
            const bottom = document.querySelector(
              '[data-testid="reader-bottom-more"]',
            ) as HTMLButtonElement | null;
            if (bottom && bottom.getBoundingClientRect().width > 0) return bottom;
            const header = document.querySelector(
              '[data-testid="reader-header-more"]',
            ) as HTMLButtonElement | null;
            return header && header.getBoundingClientRect().width > 0 ? header : null;
          },
          5_000,
          'reader more button',
        );
        moreBtn.click();
        const searchMenuItem = await waitUntil(
          () =>
            document.querySelector(
              '[data-testid="reader-more-search-article"]',
            ) as HTMLButtonElement | null,
          4_000,
          'reader-more-search-article',
        );
        searchMenuItem.click();
        await waitUntil(
          () => document.querySelector('[data-testid="reader-search-bar"]'),
          4_000,
          'reader-search-bar',
        );
        const hintBtn = await waitUntil(
          () =>
            document.querySelector(
              '[data-testid="reader-search-boardmode-hint"] button',
            ) as HTMLButtonElement | null,
          4_000,
          'board-mode hint switch button',
        );
        hintBtn.click();
        await waitUntil(
          () => !document.querySelector('[data-testid="reader-search-boardmode-hint"]'),
          4_000,
          'switched out of board mode',
        );
        const input = document.querySelector(
          '[data-testid="reader-search-input"]',
        ) as HTMLInputElement;
        assert(input, 'Missing reader-search-input');
        setNativeVal(input, 'Nuggets');
        input.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        const countEl = await waitUntil(
          () => {
            const el = document.querySelector('[data-testid="reader-search-count"]');
            return el && /^1 \/ \d+/.test(el.textContent || '') ? el : null;
          },
          4_000,
          'reader search match count for Nuggets',
        );
        const matchedCountText = countEl.textContent || '';
        assert(
          document.querySelectorAll('mark[data-reader-search-mark="active"]').length === 1,
          'Expected 1 active <mark> highlight in reader search',
        );
        await delay(400);
        const overflow = checkNoOverflow('reader-search');
        await requestScreenshot('02b-reader-search');

        (
          document.querySelector('[data-testid="reader-search-mode-user"]') as HTMLButtonElement
        ).click();
        setNativeVal(input, 'zzz_no_such_user');
        input.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await waitUntil(
          () =>
            (document.querySelector('[data-testid="reader-search-count"]')?.textContent || '') ===
            '0 / 0',
          4_000,
          'reader search user 0 / 0',
        );
        (
          document.querySelector('[data-testid="reader-search-close"]') as HTMLButtonElement
        ).click();
        await waitUntil(
          () => !document.querySelector('[data-testid="reader-search-bar"]'),
          4_000,
          'reader-search-bar closed',
        );
        return `count=${matchedCountText} ${overflow}`;
      } finally {
        (
          document.querySelector('[data-testid="reader-search-close"]') as HTMLButtonElement | null
        )?.click();
        (
          (document.querySelector('button[aria-label="關閉更多功能選單"]') ??
            document.querySelector('[role="dialog"][aria-label="文章更多功能"]')) as HTMLElement | null
        )?.click();
        localStorage.removeItem('minptt_search_history_v1');
      }
    });

    await runCheck('ui-settings-light-and-bug-report-sheet', async () => {
      const backBtn = document.querySelector(
        'button[aria-label="返回列表"], button[aria-label="返回"]',
      ) as HTMLButtonElement | null;
      if (backBtn) backBtn.click();
      await delay(250);
      if (!findNavButton('設定')) {
        window.location.hash = '#/_hot';
      }
      const settingsBtn = await waitUntil(() => findNavButton('設定'), 6_000, '設定 tab button');
      settingsBtn.click();
      await waitUntil(
        () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('清爽淺色')),
        10_000,
        'SettingsPanel lazy load',
      );
      const lightBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        (b.textContent || '').includes('清爽淺色'),
      ) as HTMLButtonElement;
      lightBtn.click();
      await waitUntil(
        () => document.documentElement.dataset.theme === 'light',
        4_000,
        'light theme applied',
      );
      const overflowSettings = checkNoOverflow('settings-light');
      const expectedVersion = (import.meta.env.VITE_APP_VERSION || '').trim();
      if (expectedVersion) {
        const footerText = document.body.textContent || '';
        assert(
          footerText.includes(`v${expectedVersion}`),
          `Settings footer missing expected version v${expectedVersion}`,
        );
      }
      await requestScreenshot('03-settings-light');

      const reportBtn = document.querySelector(
        '[data-testid="settings-bug-report-btn"]',
      ) as HTMLButtonElement | null;
      assert(reportBtn, 'Missing settings-bug-report-btn');
      reportBtn.scrollIntoView({ block: 'center' });
      reportBtn.click();
      await waitUntil(
        () =>
          document.querySelector('[data-testid="bug-report-sheet"]') &&
          document.documentElement.dataset.sheetOpen === 'true',
        5_000,
        'bug-report-sheet open',
      );
      const preview =
        document.querySelector('[data-testid="bug-report-diagnostics-preview"]')?.textContent ?? '';
      if (isLiveHttp) {
        assert(!preview.includes('線上試用 Demo'), `Live build should not report Demo platform: ${preview}`);
        assert(
          preview.includes('iOS') || preview.includes('iPadOS') || preview.includes('Android'),
          `Expected native platform in preview: ${preview}`,
        );
      } else {
        assert(preview.includes('線上試用 Demo'), `Unexpected bug report preview: ${preview}`);
      }
      await requestScreenshot('04-bug-report-light');

      try {
        if (getNativePlatform() === 'android') {
          // Exercise the real Android hardware KEYCODE_BACK -> LIFO BottomSheet dismiss stack.
          console.log('MINPTT_NATIVE_SMOKE_ACTION:back-bug-report');
        } else {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
        await waitUntil(
          () =>
            !document.querySelector('[data-testid="bug-report-sheet"]') &&
            (document.documentElement.dataset.sheetOpen || '') === '',
          5_000,
          getNativePlatform() === 'android'
            ? 'bug-report-sheet Android KEYCODE_BACK close'
            : 'bug-report-sheet Escape close',
        );
      } finally {
        if (document.querySelector('[data-testid="bug-report-sheet"]')) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await delay(200);
        }
        const darkBtn = Array.from(document.querySelectorAll('button')).find((b) =>
          (b.textContent || '').includes('深邃暗黑'),
        ) as HTMLButtonElement | undefined;
        darkBtn?.click();
        findNavButton('熱門')?.click();
      }
      return overflowSettings;
    });
    } // end !isDockerBbs

    // Run clipboard check after UI screenshots so Android's system clipboard overlay doesn't cover the nav bar.
    await runCheck('ptt-native-clipboard', async () => {
      if (!PttNative.copyToClipboard) return 'not exposed (skipped)';
      const res = await PttNative.copyToClipboard({ text: 'minptt-smoke' });
      assert(res && res.copied !== false, `copyToClipboard returned ${JSON.stringify(res)}`);
      return 'copied OK';
    });

    if (isDockerBbs) {
      const controlUrl = (import.meta.env.VITE_NATIVE_SMOKE_CONTROL_URL || '').trim();
      const controlToken = (import.meta.env.VITE_NATIVE_SMOKE_CONTROL_TOKEN || '').trim();
      const testPort = (import.meta.env.VITE_NATIVE_SMOKE_TEST_PORT || '').trim();
      if (controlToken) secretsToRedact.push(controlToken);
      const { pttBbsSession } = await import('../bbs/session');
      const controlHeaders = { 'X-Test-Site-Token': controlToken, 'Content-Type': 'application/json' };

      const getControl = async <T,>(path: string): Promise<T> => {
        const res = await fetch(`${controlUrl}${path}`, { headers: controlHeaders, cache: 'no-store' });
        assert(res.ok, `Control GET ${path} failed (${res.status})`);
        return (await res.json()) as T;
      };
      const patchControl = async (patch: Record<string, unknown>): Promise<void> => {
        const res = await fetch(`${controlUrl}/state`, {
          method: 'POST',
          headers: controlHeaders,
          body: JSON.stringify(patch),
          cache: 'no-store',
        });
        assert(res.ok, `Control POST /state failed (${res.status})`);
      };

      let testUser = '';
      let testPass = '';
      let testProfile = 'classic';
      let isMock = false;
      let realWeb = false;
      let publishedId = '';
      const publishedTitle = '原生測試站發文';
      const bodyLine1 = '原生第一行內文';
      const bodyLine2 = '原生第二行內文';
      const pushText = '原生即時推文一';

      try {
        await runCheck('docker-bbs-loopback-isolation-guards', async () => {
          assert(controlUrl.startsWith('http://127.0.0.1:'), 'Missing loopback control URL');
          assert(/^\d+$/.test(testPort) && Number(testPort) >= 1024, `Invalid testPort: ${testPort}`);
          // Even with debug loopback active, direct 127.0.0.1 calls remain strictly rejected!
          await expectReject(
            () => PttNative.httpGet({ url: `http://127.0.0.1:${testPort}/bbs/hotboards.html` }),
            'direct loopback httpGet',
            ['INVALID_URL'],
          );
          await expectReject(
            () => PttNative.wsConnect({ url: `ws://127.0.0.1:${testPort}/bbs`, origin: 'https://term.ptt.cc' }),
            'direct loopback wsConnect',
            ['INVALID_URL'],
          );
          await expectReject(
            () => PttNative.httpGet({ url: 'https://www.ptt.cc/__control/redirect-evil' }),
            'redirect to evil.example',
            ['FORBIDDEN_REDIRECT'],
          );
          await expectReject(
            () => PttNative.httpGet({ url: 'https://www.ptt.cc/__control/redirect-other-port' }),
            'redirect to 127.0.0.1:9999',
            ['FORBIDDEN_REDIRECT'],
          );
          const absRedir = await PttNative.httpGet({ url: 'https://www.ptt.cc/__control/redirect-ptt-abs' });
          assert(absRedir.status === 200, `Expected 200 from abs redirect, got ${absRedir.status}`);
          assert(
            absRedir.url === 'https://www.ptt.cc/bbs/hotboards.html',
            `Expected restored logical URL, got ${absRedir.url}`,
          );
          return `port=${testPort} direct loopback & evil/other-port redirects blocked`;
        });

        await runCheck('docker-bbs-http-hotboards-and-over18', async () => {
          const hot = await PttNative.httpGet({ url: 'https://www.ptt.cc/bbs/hotboards.html' });
          assert(hot.status === 200 && hot.body.includes('TestClassic'), 'hotboards.html missing TestClassic');
          assert(hot.url === 'https://www.ptt.cc/bbs/hotboards.html', `Unexpected hot URL: ${hot.url}`);

          const gated = await PttNative.httpGet({ url: 'https://www.ptt.cc/bbs/TestOver18/index.html' });
          assert(gated.status === 200 && gated.body.includes('over18-notice'), 'Expected Over-18 notice page');
          assert(
            gated.url.startsWith('https://www.ptt.cc/ask/over18'),
            `Expected restored Over-18 URL, got ${gated.url}`,
          );

          const unlocked = await PttNative.httpGet({
            url: 'https://www.ptt.cc/bbs/TestOver18/index.html',
            headers: { Cookie: 'over18=1' },
          });
          assert(unlocked.status === 200 && unlocked.body.includes('Over18 已通過測試'), 'Over-18 cookie failed');
          return 'hotboards + Over-18 redirect & cookie OK';
        });

        await runCheck('docker-bbs-ui-over18-gate', async () => {
          await waitUntil(() => findNavButton('設定') && findNavButton('看板'), 10_000, '4-tab navigation');
          window.location.hash = '#/TestOver18';
          await waitUntil(
            () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('我已年滿 18 歲')),
            10_000,
            'TestOver18 gate button',
          );
          clickButtonByText(document, '我已年滿 18 歲');
          await waitUntil(
            () => (document.querySelector('[data-testid="article-list-scroll"]')?.textContent || '').includes('Over18 已通過測試'),
            10_000,
            'TestOver18 unlocked row',
          );
          return checkNoOverflow('docker-over18');
        });

        await runCheck('docker-bbs-ui-login-and-origin-pin', async () => {
          const cfg = await getControl<{ username: string; password: string; profile: string; isMock: boolean; realWeb?: boolean }>('/config');
          testUser = cfg.username;
          testPass = cfg.password;
          if (testPass) secretsToRedact.push(testPass);
          testProfile = cfg.profile;
          isMock = Boolean(cfg.isMock);
          realWeb = Boolean(cfg.realWeb);

          const settingsBtn = await waitUntil(() => findNavButton('設定'), 8_000, '設定 tab');
          settingsBtn.click();
          await waitUntil(
            () => (document.body.textContent || '').includes('尚未登入 PTT'),
            10_000,
            'Settings logged-out state',
          );
          assert(
            !document.querySelector('[data-testid="settings-daily-auto-login-row"]'),
            'Daily auto-login row must stay hidden while logged out',
          );
          clickButtonByText(document, '登入', true);
          const userInput = await waitUntil(
            () => document.querySelector('input[placeholder="輸入你的 PTT 帳號"]') as HTMLInputElement | null,
            8_000,
            'LoginModal username input',
          );
          const loginDlgText = document.querySelector('[role="dialog"]')?.textContent || '';
          assert(
            loginDlgText.includes('記住帳號密碼') && !loginDlgText.includes('記住帳密並自動登入'),
            'LoginModal missing updated remember-credentials copy (#97)',
          );
          let passInput = document.querySelector('input[placeholder="輸入密碼"]') as HTMLInputElement | null;
          assert(passInput, 'Missing password input');
          await setReactInputValue(userInput, testUser);
          const cb = document.querySelector('[data-testid="login-accept-terms-checkbox"]') as HTMLInputElement | null;
          if (cb && !cb.checked) {
            cb.click();
            await delay(40);
          }

          // Wrong password fast error
          await setReactInputValue(passInput, 'badpw99');
          clickButtonByText(document, '登入 PTT');
          await waitUntil(() => {
            const dlg = document.querySelector('[role="dialog"]');
            const submit = Array.from(document.querySelectorAll('button')).find((b) =>
              (b.textContent || '').includes('登入 PTT'),
            );
            return Boolean(dlg && submit && !submit.disabled && /密碼不對|密碼錯誤|無此帳號|登入失敗/.test(dlg.textContent || ''));
          }, 15_000, 'wrong-password error');

          // Valid login (re-query password input after LoginModal error re-render)
          passInput = document.querySelector('input[placeholder="輸入密碼"]') as HTMLInputElement | null;
          assert(passInput, 'Missing password input after wrong-password error');
          await setReactInputValue(passInput, testPass);
          assert(passInput.value === testPass, 'Password input did not update before submit');
          clickButtonByText(document, '登入 PTT');
          await waitUntil(
            () =>
              !document.querySelector('input[placeholder="輸入你的 PTT 帳號"]') &&
              (document.body.textContent || '').includes(testUser) &&
              pttBbsSession.getSnapshot().isAuthenticated,
            20_000,
            `authenticated native UI state (status=${pttBbsSession.getSnapshot().status})`,
          ).catch((err) => {
            const snap = pttBbsSession.getSnapshot();
            throw new Error(`${getErrorMessage(err)} [status=${snap.status} lastError=${snap.lastError || 'none'}]`);
          });

          const st = await getControl<{ counters: { wsConnections: number }; wsOrigins: string[] }>('/state');
          assert(st.counters.wsConnections >= 1, 'No WS connection recorded by test site');
          assert(
            st.wsOrigins.every((o) => o === 'https://term.ptt.cc'),
            `Unexpected WS Origin header(s): ${JSON.stringify(st.wsOrigins)}`,
          );
          const connectedSnap = pttBbsSession.getSnapshot();
          assert(
            typeof connectedSnap.lastConnectedAt === 'number' && connectedSnap.lastConnectedAt > 0,
            'Expected lastConnectedAt after real login (#97)',
          );
          await waitUntil(
            () =>
              (document.querySelector('[data-testid="settings-ptt-last-connected"]')?.textContent || '').includes('上次連線：'),
            8_000,
            'Settings last-connected timestamp',
          );
          const dailyToggle = await waitUntil(
            () => document.querySelector('[data-testid="settings-daily-auto-login-toggle"]') as HTMLButtonElement | null,
            8_000,
            'Settings daily auto-login toggle',
          );
          assert(
            dailyToggle.getAttribute('aria-checked') === 'false',
            `Expected daily auto-login default OFF, got ${dailyToggle.getAttribute('aria-checked')}`,
          );
          return `backend=${isMock ? 'mock-tcp' : `docker-${testProfile}`} web=${realWeb ? 'pttweb' : 'synthetic'} wsConnections=${st.counters.wsConnections} origin=https://term.ptt.cc`;
        });

        await runCheck('docker-bbs-post-404-push-200-dedup', async () => {
          window.location.hash = '#/TestClassic';
          const composeBtn = await waitUntil(() => {
            const btn = document.querySelector('button[title="在 TestClassic 板發表文章"]') as HTMLButtonElement | null;
            return btn && btn.getBoundingClientRect().width > 0 ? btn : null;
          }, 10_000, 'compose button on TestClassic');
          composeBtn.click();
          const titleInput = await waitUntil(() => {
            const dlg = document.querySelector('[role="dialog"]');
            if (!dlg || !(dlg.textContent || '').includes('發表文章 · TestClassic')) return null;
            return dlg.querySelector('input[placeholder="輸入文章標題..."]') as HTMLInputElement | null;
          }, 8_000, 'PostComposerModal title input for TestClassic');
          const bodyInput = document.querySelector('textarea[placeholder^="輸入文章內文"]') as HTMLTextAreaElement | null;
          assert(bodyInput, 'Missing body textarea');
          await setReactInputValue(titleInput, publishedTitle);
          await setReactInputValue(bodyInput, `${bodyLine1}\n${bodyLine2}`);
          const dialog = document.querySelector('[role="dialog"]');
          assert(dialog, 'Missing composer dialog');
          clickButtonByText(dialog, '發表');

          const row = await waitUntil(() => {
            if (document.querySelector('input[placeholder="輸入文章標題..."]')) return null;
            return Array.from(document.querySelectorAll('[data-article-key^="TestClassic:"]')).find((r) =>
              (r.textContent || '').includes(publishedTitle),
            ) as HTMLElement | null;
          }, 25_000, 'optimistic post row in TestClassic').catch((err) => {
            const dlgTxt = (document.querySelector('[role="dialog"]')?.textContent || '').replace(/\s+/g, ' ').slice(0, 160);
            const keys = Array.from(document.querySelectorAll('[data-article-key]')).map((e) => e.getAttribute('data-article-key'));
            const snap = pttBbsSession.getSnapshot();
            throw new Error(
              `${getErrorMessage(err)} [status=${snap.status} msg=${snap.statusMessage || 'none'} err=${snap.lastError || 'none'} keys=${keys.join(',')} dlg=${dlgTxt || 'closed'}]`,
            );
          });
          publishedId = (row.getAttribute('data-article-key') || '').replace(/^TestClassic:/, '');
          assert(/^M\.\d+\.A\.[0-9A-F]{3}$/.test(publishedId), `Unexpected article id: ${publishedId}`);
          if (realWeb) {
            await patchControl({ force404Paths: [`/bbs/TestClassic/${publishedId}.html`] });
          }
          try {
            row.click();
            await waitUntil(
              () => (document.querySelector('article')?.textContent || '').includes(bodyLine1),
              12_000,
              'optimistic body while 404',
            );
            assert(!(document.body.textContent || '').includes('文章不存在或已被刪除'), 'False 404 shown');

            const pushInput = await waitUntil(
              () => document.querySelector('[data-testid="quick-push-input"], [data-testid="nest-comment-input"]') as HTMLTextAreaElement | HTMLInputElement | null,
              8_000,
              'quick push input',
            );
            await setReactInputValue(pushInput, pushText);
            await delay(40);
            const submitBtn = document.querySelector('[data-testid="quick-push-submit"], [data-testid="nest-comment-submit"]') as HTMLButtonElement | null;
            assert(submitBtn, 'Missing push submit button');
            submitBtn.click();
            await waitUntil(() => {
              const container = document.querySelector('[data-testid="push-list-container"]');
              return Boolean(pushInput.value === '' && container && (container.textContent || '').includes(pushText));
            }, 25_000, 'immediate push rendered');
            await requestScreenshot('01-docker-optimistic-404');
          } finally {
            if (realWeb) {
              await patchControl({ force404Paths: [] }).catch(() => {});
            }
          }

          // Flip test-site to HTTP 200 (real pttweb already cleared force404Paths; synthetic injects article) -> refresh -> zero duplicates.
          if (!realWeb) {
            await patchControl({
              articleMode: '200',
              boardArticles: [
                { id: publishedId, title: publishedTitle, author: testUser, date: ' 1/01', pushRaw: '1', isDeleted: false },
              ],
              articles: {
                [`testclassic:${publishedId}`]: {
                  title: publishedTitle,
                  author: `${testUser} (Tester12)`,
                  bodyLines: [bodyLine1, bodyLine2],
                  pushes: [{ tag: '→', userId: testUser, content: pushText, ipDatetime: '127.0.0.1 01/01 12:00' }],
                },
              },
            });
          }
          const before = (await getControl<{ counters: { articleFetches: number } }>('/state')).counters.articleFetches;
          const refreshBtn = document.querySelector('[data-testid="reader-bottom-refresh"]') as HTMLButtonElement | null;
          assert(refreshBtn, 'Missing reader-bottom-refresh');
          refreshBtn.click();
          const deadline = Date.now() + 8_000;
          let refreshed = false;
          while (Date.now() < deadline) {
            const cur = (await getControl<{ counters: { articleFetches: number } }>('/state')).counters.articleFetches;
            if (cur > before) {
              refreshed = true;
              break;
            }
            await delay(100);
          }
          assert(refreshed, `Expected reader-bottom-refresh to fetch article (articleFetches stayed ${before})`);
          await delay(300);
          const pushesTxt = document.querySelector('[data-testid="push-list-container"]')?.textContent || '';
          const matches = pushesTxt.split(pushText).length - 1;
          assert(matches === 1, `Expected push exactly once after 200 refresh, got ${matches}`);
          assert((document.querySelector('article')?.textContent || '').includes(bodyLine1), 'Body missing after 200 refresh');
          return `id=${publishedId} dedup=1 web=${realWeb ? 'pttweb' : 'synthetic'} ${checkNoOverflow('docker-reader')}`;
        });

        if (realWeb) {
          await runCheck('docker-bbs-real-pttweb-search-cls-and-poll', async () => {
            const cls = await PttNative.httpGet({ url: 'https://www.ptt.cc/cls/5' });
            assert(cls.status === 200 && cls.body.includes('TestClassic'), 'Real pttweb /cls/5 missing TestClassic');

            const search = await PttNative.httpGet({
              url: `https://www.ptt.cc/bbs/TestClassic/search?q=${encodeURIComponent(publishedTitle)}`,
            });
            assert(search.status === 200 && search.body.includes(publishedId), 'Real pttweb /search missing published post');

            const art = await PttNative.httpGet({ url: `https://www.ptt.cc/bbs/TestClassic/${publishedId}.html` });
            assert(art.status === 200, `Expected real pttweb 200 article, got ${art.status}`);
            const tagM = /<div\b[^>]*\bid=["']article-polling["'][^>]*>/i.exec(art.body);
            assert(tagM, 'Real pttweb article missing #article-polling');
            const pollM = /\bdata-pollurl=["']([^"']+)["']/i.exec(tagM[0]);
            const lpM = /\bdata-longpollurl=["']([^"']+)["']/i.exec(tagM[0]);
            const offM = /\bdata-offset=["'](\d+)["']/i.exec(tagM[0]);
            assert(pollM && lpM && offM, 'Incomplete #article-polling attributes');
            const pollUrl = pollM[1].replace(/&amp;/g, '&');
            const longPollUrl = lpM[1].replace(/&amp;/g, '&');
            const prevOffset = Number.parseInt(offM[1], 10);

            const pushText2 = '原生即時推文二';
            const pushInput = await waitUntil(
              () => document.querySelector('[data-testid="quick-push-input"], [data-testid="nest-comment-input"]') as HTMLTextAreaElement | HTMLInputElement | null,
              8_000,
              'quick push input for 2nd push',
            );
            await setReactInputValue(pushInput, pushText2);
            await delay(40);
            const submitBtn = document.querySelector('[data-testid="quick-push-submit"], [data-testid="nest-comment-submit"]') as HTMLButtonElement | null;
            assert(submitBtn, 'Missing push submit button for 2nd push');
            submitBtn.click();
            await waitUntil(() => {
              const container = document.querySelector('[data-testid="push-list-container"]');
              return Boolean(pushInput.value === '' && container && (container.textContent || '').includes(pushText2));
            }, 25_000, '2nd push rendered');

            const lpRes = await PttNative.httpGet({ url: `https://www.ptt.cc${longPollUrl}` });
            assert(lpRes.status === 200, `Expected /v1/longpoll 200, got ${lpRes.status}`);
            const lp = JSON.parse(lpRes.body) as { size: number; sig: string };
            assert(lp.size > prevOffset, `Expected longpoll size ${lp.size} > ${prevOffset}`);

            const deltaRes = await PttNative.httpGet({
              url: `https://www.ptt.cc${pollUrl}&size=${encodeURIComponent(String(lp.size))}&size-sig=${encodeURIComponent(lp.sig)}`,
            });
            assert(deltaRes.status === 200, `Expected real pttweb /poll 200, got ${deltaRes.status}`);
            const delta = JSON.parse(deltaRes.body) as { success?: boolean; contentHtml?: string };
            assert(delta.success === true && (delta.contentHtml || '').includes(pushText2), 'Real pttweb /poll delta missing 2nd push');
            return `/cls/5 + /search + /poll delta (${prevOffset}->${lp.size}) OK`;
          });
        }

        await runCheck('docker-bbs-edit-delete-tombstone', async () => {
          if (!isMock) {
            const moreBtn = document.querySelector('[data-testid="reader-bottom-more"]') as HTMLButtonElement | null;
            assert(moreBtn, 'Missing reader-bottom-more');
            moreBtn.click();
            await waitUntil(
              () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '編輯文章'),
              6_000,
              '編輯文章 button',
            );
            clickButtonByText(document, '編輯文章', true);
            const editTitle = await waitUntil(
              () => document.querySelector('[role="dialog"] input[placeholder="文章標題"]') as HTMLInputElement | null,
              15_000,
              'edit title input',
            );
            const editBody = await waitUntil(
              () => document.querySelector('[role="dialog"] textarea[placeholder="輸入修改後的文章內文..."]:not(:disabled)') as HTMLTextAreaElement | null,
              15_000,
              'edit body textarea',
            );
            await setReactInputValue(editTitle, '原生編輯後標題');
            await setReactInputValue(editBody, '原生編輯後第一行');
            clickButtonByText(document.querySelector('[role="dialog"]')!, '儲存修改');
            await waitUntil(
              () =>
                !document.querySelector('[role="dialog"] input[placeholder="文章標題"]') &&
                (document.querySelector('article')?.textContent || '').includes('原生編輯後標題'),
              25_000,
              'edited title rendered',
            );
          }

          const moreBtn = document.querySelector('[data-testid="reader-bottom-more"]') as HTMLButtonElement | null;
          assert(moreBtn, 'Missing reader-bottom-more for delete');
          moreBtn.click();
          await waitUntil(
            () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '刪除文章'),
            6_000,
            '刪除文章 button',
          );
          clickButtonByText(document, '刪除文章', true);
          await waitUntil(
            () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '確認刪除'),
            6_000,
            '確認刪除 button',
          );
          clickButtonByText(document, '確認刪除', true);
          await waitUntil(
            () => Boolean(document.querySelector('[data-testid="article-list-scroll"]')) && !document.querySelector('article'),
            25_000,
            'return to list after delete',
          );
          await delay(250);
          const listText = document.querySelector('[data-testid="article-list-scroll"]')?.textContent || '';
          assert(listText.includes('(本文已被刪除)'), 'Missing immediate tombstone after delete');
          if (realWeb) {
            const idx = await PttNative.httpGet({ url: 'https://www.ptt.cc/bbs/TestClassic/index.html' });
            assert(idx.status === 200 && idx.body.includes('已被刪除'), 'Real pttweb index missing deleted tombstone');
            const gone = await PttNative.httpGet({ url: `https://www.ptt.cc/bbs/TestClassic/${publishedId}.html` });
            assert(gone.status === 404, `Expected real pttweb 404 after delete, got ${gone.status}`);
          }
          await requestScreenshot('02-docker-tombstone');
          return isMock
            ? 'delete+tombstone OK (mock-tcp)'
            : realWeb
              ? 'edit+delete+tombstone OK (real pttbbs + pttweb)'
              : 'edit+delete+tombstone OK (real pttbbs)';
        });

        await runCheck('docker-bbs-favorites-and-mail', async () => {
          const favs = await pttBbsSession.fetchFavoriteTree({ force: true });
          assert(Array.isArray(favs.boards), 'Invalid favorites tree');
          const mails = await pttBbsSession.fetchMailList(1);
          assert(Array.isArray(mails), 'Invalid mail list');
          if (!isMock) {
            await pttBbsSession.addFavoriteBoard('TestFavA');
            const afterAdd = await pttBbsSession.fetchFavoriteTree({ force: true });
            assert(afterAdd.boards.includes('TestFavA'), 'TestFavA missing after addFavoriteBoard');
            await pttBbsSession.removeFavoriteBoard('TestFavA');
            const subj = `NativeMail ${Date.now().toString(36).slice(-5)}`;
            await pttBbsSession.sendMail({ to: testUser, subject: subj, body: 'Native test-site mail.', saveCopy: false });
            const inbox = await pttBbsSession.fetchMailList(1);
            const hit = inbox.find((m) => m.title.includes(subj));
            assert(hit, `Self-mail "${subj}" not found`);
            await pttBbsSession.deleteMail(hit.index, { author: hit.author, title: hit.title });
            return `favs CRUD + mail CRUD OK (base favs=${favs.boards.length}, mails=${mails.length})`;
          }
          return `favs=${favs.boards.length} mails=${mails.length} (mock-tcp)`;
        });

        await runCheck('docker-bbs-daily-auto-login', async () => {
          const {
            DAILY_LOGIN_STORAGE_KEY,
            clearAllDailyLoginState,
            evaluateDailyAutoLogin,
            readDailyLoginState,
          } = await import('./bbsDailyLogin');
          const { pttBbsSession: bbsProxy } = await import('../backend/bbsSessionProxy');
          const readWsCount = async () =>
            (await getControl<{ counters: { wsConnections: number } }>('/state')).counters.wsConnections;
          const userKey = testUser.trim().toLowerCase();
          const clearAutoLoginGuardForUser = () => {
            const guards = (
              pttBbsSession as unknown as { autoLoginGuards?: Map<string, unknown> }
            ).autoLoginGuards;
            guards?.delete(userKey);
            try {
              window.localStorage.removeItem('minptt_bbs_autologin_guard_v1');
            } catch {
              // ignore
            }
          };

          const settingsBtn = await waitUntil(() => findNavButton('設定'), 8_000, '設定 tab');
          settingsBtn.click();
          const toggle = await waitUntil(
            () => document.querySelector('[data-testid="settings-daily-auto-login-toggle"]') as HTMLButtonElement | null,
            8_000,
            'daily auto-login toggle',
          );
          const overflowBefore = checkNoOverflow('docker-settings-daily-login');
          const wsBeforeToggle = await readWsCount();
          try {
            // 1. Toggle ON -> persists in minptt_state_v1 and does NOT open a new WS while connected.
            if (toggle.getAttribute('aria-checked') !== 'true') {
              toggle.click();
            }
            await waitUntil(
              () => toggle.getAttribute('aria-checked') === 'true',
              4_000,
              'daily auto-login toggled ON',
            );
            await waitUntil(() => {
              const persisted = JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}') as {
                settings?: { dailyAutoLogin?: boolean };
              };
              return persisted.settings?.dailyAutoLogin === true;
            }, 4_000, 'dailyAutoLogin persisted to minptt_state_v1');
            await requestScreenshot('03-docker-settings-daily-login');
            assert((await readWsCount()) === wsBeforeToggle, 'Toggling dailyAutoLogin opened an unexpected WS');

            // 2. While connected -> tryDailyAutoLogin returns false with 0 new WS.
            assert((await bbsProxy.tryDailyAutoLogin()) === false, 'Expected skip while already connected');
            assert((await readWsCount()) === wsBeforeToggle, 'Unexpected WS while already connected');

            // 3. Simulate remote idle socket close -> offline_ready while retaining Keychain credentials.
            const closeRes = await fetch(`${controlUrl}/close-ws`, {
              method: 'POST',
              headers: controlHeaders,
              body: '{}',
              cache: 'no-store',
            });
            assert(closeRes.ok, `Control POST /close-ws failed (${closeRes.status})`);
            await waitUntil(
              () => bbsProxy.getSnapshot().accountState === 'offline_ready',
              12_000,
              `offline_ready after remote WS close (got ${bbsProxy.getSnapshot().accountState})`,
            );

            // 4. Same UTC+8 day -> skipped with 0 new WS.
            assert((await bbsProxy.tryDailyAutoLogin()) === false, 'Expected same-day skip');
            assert((await readWsCount()) === wsBeforeToggle, 'Unexpected WS on same UTC+8 day');

            // 5. Yesterday UTC+8, but another account logged in 5m ago -> 30m cross-account cooldown skips without burning slot.
            clearAllDailyLoginState();
            const now = Date.now();
            const yesterday = now - 26 * 3_600_000;
            window.localStorage.setItem(
              DAILY_LOGIN_STORAGE_KEY,
              JSON.stringify({
                version: 1,
                lastAnyLoginAt: now - 5 * 60_000,
                lastAnyLoginUser: '__other__',
                users: { [userKey]: { lastConnectedAt: yesterday } },
              }),
            );
            assert((await bbsProxy.tryDailyAutoLogin()) === false, 'Expected cross-account cooldown skip');
            assert((await readWsCount()) === wsBeforeToggle, 'Unexpected WS during cross-account cooldown');
            const afterCrossSkip = JSON.parse(window.localStorage.getItem(DAILY_LOGIN_STORAGE_KEY) || '{}') as {
              users?: Record<string, { lastAttemptAt?: number }>;
            };
            assert(
              afterCrossSkip.users?.[userKey]?.lastAttemptAt === undefined,
              'Cross-account cooldown must not consume target account daily slot',
            );

            // 6. Yesterday UTC+8 & cooldown clear -> reconnects once via real Keychain/Keystore + test-site mbbsd.
            clearAllDailyLoginState();
            clearAutoLoginGuardForUser();
            window.localStorage.setItem(
              DAILY_LOGIN_STORAGE_KEY,
              JSON.stringify({
                version: 1,
                lastAnyLoginAt: yesterday,
                lastAnyLoginUser: userKey,
                users: { [userKey]: { lastConnectedAt: yesterday } },
              }),
            );
            const beforeReconnectAt = Date.now();
            const ok = await bbsProxy.tryDailyAutoLogin({ isForeground: () => true });
            assert(
              ok === true,
              `Expected tryDailyAutoLogin() to succeed (status=${bbsProxy.getSnapshot().status} err=${bbsProxy.getSnapshot().lastError || 'none'})`,
            );
            const wsAfter = await readWsCount();
            assert(wsAfter === wsBeforeToggle + 1, `Expected wsConnections=${wsBeforeToggle + 1}, got ${wsAfter}`);
            const afterSnap = bbsProxy.getSnapshot();
            assert(afterSnap.isAuthenticated && afterSnap.accountState === 'connected', 'Expected connected after daily login');
            assert(
              typeof afterSnap.lastConnectedAt === 'number' && afterSnap.lastConnectedAt >= beforeReconnectAt,
              'Expected lastConnectedAt refreshed after daily login',
            );
            assert(
              evaluateDailyAutoLogin(readDailyLoginState(), userKey).reason === 'already_connected_today',
              'Expected daily login state to record already_connected_today after reconnect',
            );
            assert((await bbsProxy.tryDailyAutoLogin()) === false, 'Expected post-reconnect same-day skip');
            assert((await readWsCount()) === wsAfter, 'Unexpected WS on post-reconnect same-day skip');
            await waitUntil(
              () =>
                (document.querySelector('[data-testid="settings-ptt-last-connected"]')?.textContent || '').includes('上次連線：'),
              6_000,
              'Updated last-connected row after daily login',
            );
            return `toggle + same-day skip + cross-account cooldown + Keychain reconnect OK (ws ${wsBeforeToggle}->${wsAfter}) ${overflowBefore}`;
          } finally {
            const currentToggle = document.querySelector('[data-testid="settings-daily-auto-login-toggle"]') as HTMLButtonElement | null;
            if (currentToggle && currentToggle.getAttribute('aria-checked') === 'true') {
              currentToggle.click();
              await waitUntil(() => {
                const persisted = JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}') as {
                  settings?: { dailyAutoLogin?: boolean };
                };
                return persisted.settings?.dailyAutoLogin !== true;
              }, 4_000, 'dailyAutoLogin reset to false').catch(() => {});
            }
            clearAllDailyLoginState();
            clearAutoLoginGuardForUser();
          }
        });

        if (testProfile === 'nest' && !isMock) {
          await runCheck('docker-bbs-nest-multiline-and-rating', async () => {
            const nestTitle = '原生巢狀留言測試';
            window.location.hash = '#/TestNest';
            const composeBtn = await waitUntil(() => {
              const btn = document.querySelector('button[title="在 TestNest 板發表文章"]') as HTMLButtonElement | null;
              return btn && btn.getBoundingClientRect().width > 0 ? btn : null;
            }, 10_000, 'TestNest compose button');
            composeBtn.click();
            const titleInput = await waitUntil(() => {
              const dlg = document.querySelector('[role="dialog"]');
              if (!dlg || !(dlg.textContent || '').includes('發表文章 · TestNest')) return null;
              return dlg.querySelector('input[placeholder="輸入文章標題..."]') as HTMLInputElement | null;
            }, 8_000, 'Nest title input');
            const bodyInput = document.querySelector('textarea[placeholder^="輸入文章內文"]') as HTMLTextAreaElement | null;
            assert(bodyInput, 'Missing Nest body textarea');
            await setReactInputValue(titleInput, nestTitle);
            await setReactInputValue(bodyInput, '驗證原生巢狀留言與評分。');
            clickButtonByText(document.querySelector('[role="dialog"]')!, '發表');
            const row = await waitUntil(
              () =>
                !document.querySelector('input[placeholder="輸入文章標題..."]')
                  ? (Array.from(document.querySelectorAll('[data-article-key^="TestNest:"]')).find((r) =>
                      (r.textContent || '').includes(nestTitle),
                    ) as HTMLElement | null)
                  : null,
              25_000,
              'optimistic TestNest row',
            );
            const nestId = (row.getAttribute('data-article-key') || '').replace(/^TestNest:/, '');
            await patchControl({
              articleMode: '200',
              articles: {
                [`testnest:${nestId}`]: {
                  title: nestTitle,
                  author: `${testUser} (Tester12)`,
                  bodyLines: ['驗證原生巢狀留言與評分。'],
                  commentMode: 'nest',
                  rating: { upvotes: 0, downvotes: 0, score: 0 },
                },
              },
            });
            row.click();
            const nestInput = await waitUntil(
              () => document.querySelector('[data-testid="nest-comment-input"]') as HTMLTextAreaElement | null,
              15_000,
              'nest-comment-input',
            );
            await setReactInputValue(nestInput, '原生巢狀第一行\n原生巢狀第二行');
            await delay(40);
            (document.querySelector('[data-testid="nest-comment-submit"]') as HTMLButtonElement | null)?.click();
            await waitUntil(
              () =>
                nestInput.value === '' &&
                (document.querySelector('[data-testid="push-list-container"]')?.textContent || '').includes('原生巢狀第二行'),
              25_000,
              'nest multiline comment rendered',
            );
            (document.querySelector('[data-testid="rating-upvote-btn"]') as HTMLButtonElement | null)?.click();
            await waitUntil(
              () => document.querySelector('[data-testid="rating-upvote-btn"]')?.getAttribute('aria-pressed') === 'true',
              15_000,
              'nest upvote aria-pressed',
            );
            (document.querySelector('[data-testid="reader-bottom-more"]') as HTMLButtonElement | null)?.click();
            await waitUntil(
              () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '刪除文章'),
              6_000,
              'Nest delete button',
            );
            clickButtonByText(document, '刪除文章', true);
            await waitUntil(
              () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '確認刪除'),
              6_000,
              'Nest confirm delete',
            );
            clickButtonByText(document, '確認刪除', true);
            await waitUntil(
              () => !document.querySelector('article'),
              25_000,
              'return to TestNest list',
            );
            return `id=${nestId} multiline + rating upvote + delete OK`;
          });
        }
      } finally {
        if (testUser) {
          await pttBbsSession.removeSavedAccount(testUser).catch(() => {});
        }
        pttBbsSession.disconnect(false);
        if (testUser) {
          try {
            if (window.localStorage.getItem('minptt_last_username') === testUser) {
              window.localStorage.removeItem('minptt_last_username');
            }
          } catch {
            // ignore storage errors
          }
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await delay(80);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await delay(80);
        window.location.hash = '#/_hot';
        findNavButton('熱門')?.click();
        await delay(150);
      }
    }

    if (mode === 'live-bbs') {
      const credsUrl = (import.meta.env.VITE_NATIVE_SMOKE_CREDS_URL || '').trim();
      const { pttBbsSession } = await import('../bbs/session');
      const runToken = `ns${Date.now().toString(36).slice(-6)}`;
      let username = '';
      let password = '';
      let createdAid: string | null = null;
      let createdMailSubject: string | null = null;
      let wsConnectCount = 0;
      let wsConnectToken: number | null = null;

      const tripIfBlocked = (errOrText: unknown): string | null => {
        const msg = typeof errOrText === 'string' ? errOrText : getErrorMessage(errOrText);
        const hit = detectBlockMessage(msg);
        if (hit && !bbsBlockedError) {
          bbsBlockedError = msg;
          pttBbsSession.disconnect(false);
        }
        return bbsBlockedError;
      };

      const unsub = pttBbsSession.subscribe((snap) => {
        if (snap.lastError) tripIfBlocked(snap.lastError);
        if (snap.statusMessage) tripIfBlocked(snap.statusMessage);
      });

      const runBbsCheck = async (name: string, fn: () => Promise<string | void>) => {
        if (bbsBlockedError) {
          checks.push({ name, ok: false, ms: 0, detail: `SKIPPED (PTT block active)` });
          return;
        }
        await runCheck(name, async () => {
          try {
            return await fn();
          } catch (err) {
            tripIfBlocked(err);
            throw err;
          }
        });
      };

      try {
        await runBbsCheck('live-bbs-fetch-onetime-creds', async () => {
          assert(credsUrl.startsWith('http://127.0.0.1:'), 'Missing loopback credential handoff URL');
          const res = await fetch(credsUrl, { cache: 'no-store' });
          assert(res.ok, `Credential handoff failed with HTTP ${res.status}`);
          const data = (await res.json()) as { username?: string; password?: string };
          assert(data.username && data.password, 'Empty credential handoff payload');
          username = data.username.trim();
          password = data.password;
          secretsToRedact.push(username, password);
          return 'handoff OK (single-use)';
        });

        // Enforce strictly 1 native BBS connection and assert finite numeric C1 token on wsOpen.
        // Note: Capacitor 8's `registerPlugin` Proxy has no `set` trap and always builds a fresh
        // wrapper inside `get`, so intercepting `PttNative.wsConnect` directly silently no-ops.
        const sessionInternals = pttBbsSession as unknown as {
          connectNative?: (...args: unknown[]) => unknown;
        };
        const origConnectNative =
          typeof sessionInternals.connectNative === 'function'
            ? sessionInternals.connectNative.bind(pttBbsSession)
            : null;
        let wrapped = false;
        let wsOpenCount = 0;
        let wsOpenHandle: { remove: () => Promise<void> } | null = null;
        if (origConnectNative) {
          sessionInternals.connectNative = (...args: unknown[]) => {
            if (wsConnectCount >= 1) {
              throw new Error('Anti-DDoS hard cap: native BBS connect attempted more than once');
            }
            wsConnectCount += 1;
            return origConnectNative(...args);
          };
          wrapped = true;
        }
        try {
          wsOpenHandle = await PttNative.addListener('wsOpen', (ev) => {
            wsOpenCount += 1;
            if (typeof ev?.token === 'number') {
              wsConnectToken = ev.token;
            }
          });
        } catch {
          // ignore listener setup error; login() will surface any bridge failure
        }

        try {
          if (username && password && !bbsBlockedError) {
            await runBbsCheck('live-bbs-login-single-session', async () => {
              const pw = password;
              password = '';
              await pttBbsSession.login(username, pw, {
                remember: false,
                autoKeepDuplicate: true,
              });
              const snap = pttBbsSession.getSnapshot();
              assert(snap.isAuthenticated, `Expected authenticated, got ${snap.status}`);
              if (wrapped) {
                assert(wsConnectCount === 1, `Expected wsConnectCount=1, got ${wsConnectCount}`);
              }
              if (wsOpenHandle) {
                assert(wsOpenCount === 1, `Expected wsOpenCount=1, got ${wsOpenCount}`);
                assert(
                  wsConnectToken !== null && Number.isFinite(wsConnectToken),
                  `Expected finite numeric C1 wsOpen token, got ${String(wsConnectToken)}`,
                );
              }
              return `authenticated (token=${wsConnectToken}, wsOpens=${wsOpenCount || wsConnectCount})`;
            });

            await runBbsCheck('live-bbs-readonly-keepalive-favorites-mail', async () => {
              assert(pttBbsSession.getSnapshot().isAuthenticated, 'Not authenticated');
              pttBbsSession.sendBytes(TELNET_NOP);
              await delay(400);
              assert(pttBbsSession.getSnapshot().isAuthenticated, 'Dropped after TELNET_NOP');

              const favs = await pttBbsSession.fetchFavoriteTree({ force: true });
              assert(Array.isArray(favs.boards), 'Invalid favorites tree');
              await delay(BBS_PACE_MS);

              const mails = await pttBbsSession.fetchMailList(1);
              assert(Array.isArray(mails), 'Invalid mail list');
              if (mails.length > 0) {
                const newest = mails[0];
                const detail = await pttBbsSession.fetchMailDetail(
                  newest.index,
                  { author: newest.author, title: newest.title, date: newest.date },
                  true,
                );
                assert(detail.index === newest.index, 'Mail detail index mismatch');
              }
              return `favs=${favs.boards.length} mails=${mails.length}`;
            });

            if (scope === 'standard' || scope === 'full') {
              await runBbsCheck('live-bbs-standard-test-board-crud', async () => {
                await delay(BBS_PACE_MS);
                const published = await pttBbsSession.postArticle({
                  board: 'Test',
                  category: '測試',
                  title: `MinPtt Native ${runToken}`,
                  body: `Native ${platform} live smoke (${runToken}).`,
                });
                assert(published.aid, 'postArticle returned no AID');
                createdAid = published.aid;

                await delay(BBS_PACE_MS);
                const pushed = await pttBbsSession.pushArticle(
                  'Test',
                  createdAid,
                  'arrow',
                  `native push ${runToken}`,
                );
                assert(pushed >= 1, 'pushArticle returned 0');

                await delay(BBS_PACE_MS);
                await pttBbsSession.editArticleTitle({
                  board: 'Test',
                  aid: createdAid,
                  title: `[測試] Native Edited ${runToken}`,
                });

                await delay(BBS_PACE_MS);
                await pttBbsSession.editArticleBody({
                  board: 'Test',
                  aid: createdAid,
                  body: `Edited on ${platform} (${runToken}).`,
                });

                await delay(BBS_PACE_MS);
                await pttBbsSession.deleteArticle('Test', createdAid);
                createdAid = null;
                return `post/push/editTitle/editBody/delete OK (${runToken})`;
              });
            }

            if (scope === 'full') {
              await runBbsCheck('live-bbs-full-self-mail-crud', async () => {
                await delay(BBS_PACE_MS);
                const subject = `MinPtt NativeMail ${runToken}`;
                createdMailSubject = subject;
                await pttBbsSession.sendMail({
                  to: username,
                  subject,
                  body: `Native ${platform} self-mail smoke (${runToken}).`,
                });
                await delay(2_500);
                const mails = await pttBbsSession.fetchMailList(1);
                const hit = mails.find((m) => m.title.includes(runToken));
                assert(hit, `Self-mail containing ${runToken} not found in inbox`);
                await delay(BBS_PACE_MS);
                await pttBbsSession.deleteMail(hit.index, {
                  author: hit.author,
                  title: hit.title,
                });
                createdMailSubject = null;
                return `sendMail/verify/deleteMail OK (${runToken})`;
              });
            }
          }
        } finally {
          password = '';
          if (!bbsBlockedError && pttBbsSession.getSnapshot().isAuthenticated) {
            if (createdAid) {
              await pttBbsSession.deleteArticle('Test', createdAid).catch(() => {});
            }
            if (createdMailSubject) {
              const mails = await pttBbsSession.fetchMailList(1).catch(() => []);
              const hit = mails.find((m) => m.title.includes(runToken));
              if (hit) {
                await pttBbsSession
                  .deleteMail(hit.index, { author: hit.author, title: hit.title })
                  .catch(() => {});
              }
            }
          }
          pttBbsSession.disconnect(false);
          if (wsOpenHandle) {
            await wsOpenHandle.remove().catch(() => {});
          }
          if (wrapped) {
            delete sessionInternals.connectNative;
          }
        }
      } finally {
        unsub();
      }
    }

    if (mode === 'offline') {
      // Text-only share sheet presentation (0 external network requests); run after all UI screenshots.
      await runCheck('ptt-native-share-present', async () => {
        await PttNative.share({ title: 'MinPtt', text: 'MinPtt native smoke test' });
        presentedNativeSheet = true;
        return 'presented OK';
      });
    } else if (mode === 'live-http') {
      await runCheck('live-http-openBrowser-present', async () => {
        await PttNative.openBrowser({ url: LIVE_TEST_HTML_URL });
        presentedNativeSheet = true;
        return `presented ${LIVE_TEST_HTML_URL}`;
      });
    }

    await runCheck('zero-uncaught-errors', () => {
      assert(uncaughtErrors.length === 0, uncaughtErrors.join(' | '));
      return '0 errors';
    });
  } finally {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  }

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  const report: NativeSmokeReport = {
    mode,
    ...(mode === 'live-bbs' ? { scope } : {}),
    platform: getNativePlatform(),
    isNative: isNativeApp(),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    },
    rootFontSizePx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 0,
    userAgent: navigator.userAgent,
    passed,
    failed,
    ...(savedImageFilename ? { savedImageFilename } : {}),
    ...(presentedNativeSheet ? { presentedNativeSheet: true } : {}),
    ...(bbsBlockedError ? { bbsBlockedError: redactSecrets(bbsBlockedError, secretsToRedact) } : {}),
    checks,
    uncaughtErrors: uncaughtErrors.map((e) => redactSecrets(e, secretsToRedact)),
    finishedAt: new Date().toISOString(),
  };

  if (mode !== 'live-bbs') {
    try {
      window.localStorage.setItem('minptt_native_smoke_last', JSON.stringify(report));
    } catch {
      // ignore storage errors
    }
  }

  console.log(`MINPTT_NATIVE_SMOKE_RESULT:${JSON.stringify(report)}`);
}

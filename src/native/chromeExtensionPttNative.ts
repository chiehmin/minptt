import type { PluginListenerHandle } from '@capacitor/core';
import { isBlockedHostname, isSafeLinkPreviewUrlSyntax } from '../../shared/linkPreview.js';
import {
  isSafeHttpsUrl,
  isValidShortenTargetUrl,
  MAX_IMAGE_UPLOAD_BYTES,
  normalizeImageMimeType,
  sanitizeUploadFilename,
  type AllowedImageMimeType,
} from '../../shared/mediaTools.js';
import { EXTENSION_LINK_PREVIEW_ORIGIN } from './extensionEnv';
import type {
  NativeDeviceInfo,
  PttHttpGetOptions,
  PttHttpResponse,
  PttLinkPreviewOptions,
  PttLinkPreviewResponse,
  PttNativePluginInterface,
  PttSavedAccountsList,
  PttShortenUrlResult,
  PttStoredCredentials,
  PttUploadImageOptions,
  PttUploadImageResult,
  PttWsCloseEvent,
  PttWsConnectOptions,
  PttWsConnectResult,
  PttWsErrorEvent,
  PttWsMessageEvent,
  PttWsOpenEvent,
} from './pttNative';

export const PTT_HTTP_HOST = 'www.ptt.cc';
export const PTT_WS_HOST = 'ws.ptt.cc';
export const PTT_WS_PATH = '/bbs';
export const PTT_REQUIRED_ORIGIN = 'https://term.ptt.cc';

// Public anonymous upload key shared with `server/mediaTools.ts` and `PttNativeUrlGuards.java`.
const FREEIMAGE_API_KEY = '6d207e02198a847aa98d0a2a901485a5';
const FREEIMAGE_UPLOAD_ENDPOINT = 'https://freeimage.host/api/1/upload';
const CATBOX_UPLOAD_ENDPOINT = 'https://catbox.moe/user/api.php';

const DEFAULT_HTTP_TIMEOUT_MS = 12_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_HTTP_TIMEOUT_MS = 30_000;
// Match iOS (`PttNativePlugin+Http.swift`) and Android (`PttNativeHttpManager.java`) 8 MiB ceiling.
const MAX_HTTP_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_PREVIEW_TIMEOUT_MS = 8_000;
const MAX_PREVIEW_TIMEOUT_MS = 10_000;
const DEFAULT_PREVIEW_MAX_BYTES = 98_304;
const MAX_PREVIEW_MAX_BYTES = 131_072; // 128 KiB parity with iOS/Android
const MAX_MEDIA_RESPONSE_BYTES = 64 * 1024;
const MAX_BASE64_CHARS = Math.ceil((MAX_IMAGE_UPLOAD_BYTES * 4) / 3) + 64;
const MAX_WS_BASE64_CHARS = Math.ceil((1024 * 1024 * 4) / 3) + 4;
const SHORTEN_TIMEOUT_MS = 6_000;
const UPLOAD_PROVIDER_TIMEOUT_MS = 20_000;
export const MAX_WS_MESSAGE_BYTES = 1024 * 1024; // 1 MiB parity with iOS/Android

const DNR_RULE_WS_ORIGIN_ID = 1;
const DNR_RULE_PTT_NO_COOKIE_ID = 2;
const DNR_RULE_OVER18_BASE_ID = 1000;
const DNR_RULE_OVER18_MAX_ID = 29999;

export const EXTENSION_WS_LOCK_NAME = 'minptt_ext_bbs_ws_lock';
const EXTENSION_DNR_LOCK_NAME = 'minptt_ext_dnr_over18_lock';
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

const FORBIDDEN_FETCH_HEADERS = new Set([
  'cookie',
  'cookie2',
  'user-agent',
  'origin',
  'host',
  'referer',
  'content-length',
]);

const ALLOWED_PREVIEW_HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const ALLOWED_PREVIEW_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
]);

interface DnrHeaderModification {
  header: string;
  operation: 'set' | 'remove';
  value?: string;
}

export interface DnrRule {
  id: number;
  priority: number;
  action: {
    type: 'modifyHeaders';
    requestHeaders?: DnrHeaderModification[];
    responseHeaders?: DnrHeaderModification[];
  };
  condition: {
    urlFilter?: string;
    isUrlFilterCaseSensitive?: boolean;
    requestDomains?: string[];
    initiatorDomains?: string[];
    tabIds?: number[];
    resourceTypes: string[];
  };
}

export interface ChromeExtensionApi {
  runtime: {
    id: string;
  };
  declarativeNetRequest: {
    getSessionRules(): Promise<DnrRule[]>;
    updateSessionRules(options: {
      removeRuleIds?: number[];
      addRules?: DnrRule[];
    }): Promise<void>;
  };
  tabs?: {
    getCurrent(): Promise<{ id?: number } | undefined>;
  };
  permissions?: {
    contains(permissions: { origins: string[] }): Promise<boolean>;
  };
}

export interface WebLocksLike {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown | null) => Promise<T>,
  ): Promise<T>;
}

export interface ChromeExtensionAdapterDeps {
  chrome?: ChromeExtensionApi;
  fetchFn?: typeof fetch;
  WebSocketCtor?: typeof WebSocket;
  locks?: WebLocksLike | null;
  pageTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  maxOver18RuleId?: number;
}

type WsEventMap = {
  wsOpen: PttWsOpenEvent;
  wsMessage: PttWsMessageEvent;
  wsClose: PttWsCloseEvent;
  wsError: PttWsErrorEvent;
};

type WsEventName = keyof WsEventMap;

function codedError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function isCodedError(err: unknown): err is Error & { code: string } {
  return Boolean(
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string',
  );
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

function bytesToBase64Local(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeImageBase64(rawBase64: string): Uint8Array<ArrayBuffer> {
  if (typeof rawBase64 !== 'string') {
    throw codedError('INVALID_IMAGE_DATA', '缺少圖片資料');
  }
  const cleaned = rawBase64.replace(/\s+/g, '');
  if (!cleaned) {
    throw codedError('INVALID_IMAGE_DATA', '圖片資料為空');
  }
  if (cleaned.length > MAX_BASE64_CHARS) {
    throw codedError('IMAGE_TOO_LARGE', '圖片超過 10 MB 上限');
  }
  if (cleaned.length % 4 !== 0 || !BASE64_PATTERN.test(cleaned)) {
    throw codedError('INVALID_IMAGE_DATA', '圖片 Base64 格式無效');
  }
  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    throw codedError('INVALID_IMAGE_DATA', '圖片 Base64 格式無效');
  }
  if (binary.length === 0) {
    throw codedError('INVALID_IMAGE_DATA', '圖片資料為空');
  }
  if (binary.length > MAX_IMAGE_UPLOAD_BYTES) {
    throw codedError('IMAGE_TOO_LARGE', '圖片超過 10 MB 上限');
  }
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeWsBase64(rawBase64: string): Uint8Array<ArrayBuffer> {
  if (typeof rawBase64 !== 'string') {
    throw codedError('INVALID_ARGUMENT', '缺少連線資料');
  }
  if (rawBase64 === '') {
    return new Uint8Array(new ArrayBuffer(0));
  }
  if (rawBase64.length > MAX_WS_BASE64_CHARS) {
    throw codedError('INVALID_ARGUMENT', '傳送資料超過 1 MiB 上限');
  }
  if (rawBase64.length % 4 !== 0 || !BASE64_PATTERN.test(rawBase64)) {
    throw codedError('INVALID_ARGUMENT', '連線資料 Base64 格式無效');
  }
  let binary: string;
  try {
    binary = atob(rawBase64);
  } catch {
    throw codedError('INVALID_ARGUMENT', '連線資料 Base64 格式無效');
  }
  if (binary.length > MAX_WS_MESSAGE_BYTES) {
    throw codedError('INVALID_ARGUMENT', '傳送資料超過 1 MiB 上限');
  }
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function hasControlChars(raw: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(raw);
}

function hasRawUserInfo(rawUrl: string): boolean {
  const schemeIdx = rawUrl.indexOf('://');
  if (schemeIdx < 0) return true;
  const rest = rawUrl.slice(schemeIdx + 3);
  if (!rest || rest[0] === '/' || rest[0] === '\\') return true;
  const authorityEnd = rest.search(/[/?#\\]/);
  const authority = authorityEnd < 0 ? rest : rest.slice(0, authorityEnd);
  return authority.includes('@');
}

function isAllowedPttHttpUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlChars(trimmed)) return null;
  if (!/^https:\/\//i.test(trimmed) || hasRawUserInfo(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname.toLowerCase() !== PTT_HTTP_HOST) return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (parsed.username || parsed.password) return null;
  return parsed;
}

function isAllowedPttWsUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512 || hasControlChars(trimmed)) return null;
  if (!/^wss:\/\//i.test(trimmed) || hasRawUserInfo(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'wss:') return null;
  if (parsed.hostname.toLowerCase() !== PTT_WS_HOST) return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (parsed.pathname !== PTT_WS_PATH) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.username || parsed.password) return null;
  return parsed;
}

/**
 * Validates `fetchLinkPreview` targets. Note: browser `fetch()` cannot inspect resolved DNS
 * IPs (unlike iOS/Android native sockets), so domains that resolve to private IPs cannot be
 * filtered here; we use `redirect: 'error'` to prevent blind SSRF redirect hops.
 */
function isAllowedLinkPreviewUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!/^https:\/\//i.test(trimmed) || hasControlChars(trimmed) || hasRawUserInfo(trimmed)) {
    return null;
  }
  if (!isSafeLinkPreviewUrlSyntax(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (parsed.username || parsed.password) return null;
  if (isBlockedHostname(parsed.hostname)) return null;
  return parsed;
}

function isAllowedProviderUrl(rawUrl: string, allowedHosts: readonly string[]): boolean {
  if (
    typeof rawUrl !== 'string' ||
    !/^https:\/\//i.test(rawUrl) ||
    hasControlChars(rawUrl) ||
    hasRawUserInfo(rawUrl) ||
    !isSafeHttpsUrl(rawUrl)
  ) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.port && parsed.port !== '443') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

/**
 * Escapes DNR `urlFilter` wildcard/anchor metacharacters (`*`, `^`, `|`) in the canonical
 * URL path/query so both `fetch()` and the exact-URL `|...|` rule match identically without
 * over-matching sibling URLs. Strips any URL fragment (never sent over HTTP).
 */
export function normalizeExactDnrRequestUrl(parsed: URL): string {
  const withoutHash = new URL(parsed.toString());
  withoutHash.hash = '';
  return withoutHash
    .toString()
    .replace(/\*/g, '%2A')
    .replace(/\^/g, '%5E')
    .replace(/\|/g, '%7C');
}

function extractOver18AndSafeHeaders(rawHeaders?: Record<string, string>): {
  over18: boolean;
  headers: Record<string, string>;
} {
  let over18 = false;
  const headers: Record<string, string> = {};
  if (!rawHeaders) return { over18, headers };
  for (const [rawKey, rawVal] of Object.entries(rawHeaders)) {
    const key = rawKey.trim();
    if (!key || typeof rawVal !== 'string') continue;
    const lower = key.toLowerCase();
    if (lower === 'cookie') {
      if (/(?:^|;\s*)over18=1(?:\s*;|$)/.test(rawVal)) {
        over18 = true;
      }
      continue;
    }
    if (FORBIDDEN_FETCH_HEADERS.has(lower) || lower.startsWith('sec-') || lower.startsWith('proxy-')) {
      continue;
    }
    headers[key] = rawVal;
  }
  return { over18, headers };
}

async function readBoundedUtf8(
  res: Response,
  maxBytes: number,
  rejectOnOverflow: boolean,
): Promise<string> {
  if (rejectOnOverflow) {
    const contentLength = Number(res.headers.get('content-length') || '');
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw codedError('RESPONSE_TOO_LARGE', '回應超過大小上限');
    }
  }
  if (!res.body) {
    const raw = await res.text();
    const encoded = new TextEncoder().encode(raw);
    if (encoded.byteLength > maxBytes) {
      if (rejectOnOverflow) {
        throw codedError('RESPONSE_TOO_LARGE', '回應超過大小上限');
      }
      return new TextDecoder('utf-8').decode(encoded.subarray(0, maxBytes), { stream: true });
    }
    return raw;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        if (rejectOnOverflow) {
          await reader.cancel().catch(() => {});
          throw codedError('RESPONSE_TOO_LARGE', '回應超過大小上限');
        }
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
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
  // When truncated mid-stream, `stream: true` omits any trailing incomplete multibyte UTF-8 sequence.
  return new TextDecoder('utf-8').decode(merged, { stream: truncated });
}

function getDefaultChromeApi(): ChromeExtensionApi {
  const g = globalThis as typeof globalThis & { chrome?: ChromeExtensionApi };
  const api = g.chrome;
  if (!api?.runtime?.id || !api.declarativeNetRequest?.updateSessionRules) {
    throw codedError('EXTENSION_UNAVAILABLE', 'Chrome 擴充功能執行環境不可用');
  }
  return api;
}

function getDefaultWebLocks(): WebLocksLike | null {
  const nav = (globalThis as typeof globalThis & { navigator?: { locks?: WebLocksLike } }).navigator;
  if (nav?.locks && typeof nav.locks.request === 'function') {
    return nav.locks;
  }
  return null;
}

function createLinkedAttemptSignal(
  outerSignal: AbortSignal,
  timeoutMs: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  if (outerSignal.aborted) {
    controller.abort();
  } else {
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      outerSignal.removeEventListener('abort', onOuterAbort);
    },
  };
}

interface InFlightUrlSlot {
  over18: boolean;
  count: number;
  ruleId: number | null;
  ready: boolean;
  releasing: boolean;
  waiters: Array<() => void>;
}

type WsLockResult =
  | { status: 'acquired'; release: () => void; done: Promise<void> }
  | { status: 'busy' }
  | { status: 'cancelled' }
  | { status: 'unavailable' };

/**
 * Pure factory implementing `PttNativePluginInterface` for the Chrome Manifest V3 extension.
 * Has zero module-level side effects so Rollup/Vite cleanly tree-shakes it out of all
 * non-extension builds (Web, Demo, iOS, Android, Play Store, App Store).
 */
export function createChromeExtensionPttNative(
  deps: ChromeExtensionAdapterDeps = {},
): PttNativePluginInterface {
  const fetchFn: typeof fetch = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  const getChrome = (): ChromeExtensionApi => deps.chrome ?? getDefaultChromeApi();
  const getWsCtor = (): typeof WebSocket => deps.WebSocketCtor ?? globalThis.WebSocket;
  const locks: WebLocksLike | null =
    deps.locks !== undefined ? deps.locks : getDefaultWebLocks();
  const pageTarget =
    deps.pageTarget !== undefined
      ? deps.pageTarget
      : typeof window !== 'undefined'
        ? window
        : null;
  const maxOver18RuleId = clampInt(
    deps.maxOver18RuleId,
    DNR_RULE_OVER18_MAX_ID,
    DNR_RULE_OVER18_BASE_ID,
    DNR_RULE_OVER18_MAX_ID,
  );

  let dnrQueue: Promise<void> = Promise.resolve();
  let baseRulesInstalledForExtId: string | null = null;
  let purgedOrphansForTabId: number | null = null;
  let cachedTabId: number | null | undefined;
  const activeOver18RuleIds = new Set<number>();
  const failedRemoveRuleIds = new Map<number, string>();
  let nextOver18RuleId = DNR_RULE_OVER18_BASE_ID;
  const inFlightUrls = new Map<string, InFlightUrlSlot>();

  const inFlightHttp = new Map<string, AbortController>();
  const inFlightUploads = new Map<string, AbortController>();

  const listeners: { [K in WsEventName]: Set<(event: WsEventMap[K]) => void> } = {
    wsOpen: new Set(),
    wsMessage: new Set(),
    wsClose: new Set(),
    wsError: new Set(),
  };

  let nextWsToken = 0;
  let activeWsToken = 0;
  let activeWs: WebSocket | null = null;
  let releaseWsLock: (() => void) | null = null;
  let activeWsLockDone: Promise<void> | null = null;
  let pageHideBound = false;

  const syncPageHideBinding = (): void => {
    if (!pageTarget) return;
    const needed = activeWs !== null || activeOver18RuleIds.size > 0;
    if (needed && !pageHideBound) {
      pageTarget.addEventListener('pagehide', onPageHide);
      pageHideBound = true;
    } else if (!needed && pageHideBound) {
      pageTarget.removeEventListener('pagehide', onPageHide);
      pageHideBound = false;
    }
  };

  const enqueueDnr = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = dnrQueue.then(fn, fn);
    dnrQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  const withCrossTabDnrLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (!locks) {
      return fn();
    }
    return locks.request(EXTENSION_DNR_LOCK_NAME, { ifAvailable: false }, async () => fn());
  };

  const getCurrentTabId = async (chrome: ChromeExtensionApi): Promise<number | null> => {
    if (cachedTabId !== undefined) return cachedTabId;
    if (!chrome.tabs || typeof chrome.tabs.getCurrent !== 'function') {
      cachedTabId = null;
      return null;
    }
    try {
      const tab = await chrome.tabs.getCurrent();
      const id = typeof tab?.id === 'number' && tab.id >= 0 ? tab.id : null;
      if (id !== null) cachedTabId = id;
      return id;
    } catch {
      // Do not permanently cache `null` on a transient error.
      return null;
    }
  };

  const applySessionRuleUpdate = async (
    chrome: ChromeExtensionApi,
    removeRuleIds: number[],
    addRules?: DnrRule[],
  ): Promise<void> => {
    const flushedRetries = [...failedRemoveRuleIds.keys()];
    const mergedRemove = [...new Set([...flushedRetries, ...removeRuleIds])];
    if (mergedRemove.length === 0 && (!addRules || addRules.length === 0)) {
      return;
    }
    await chrome.declarativeNetRequest.updateSessionRules({
      ...(mergedRemove.length > 0 ? { removeRuleIds: mergedRemove } : {}),
      ...(addRules && addRules.length > 0 ? { addRules } : {}),
    });
    if (flushedRetries.length > 0) {
      for (const id of flushedRetries) {
        failedRemoveRuleIds.delete(id);
        activeOver18RuleIds.delete(id);
      }
      syncPageHideBinding();
    }
  };

  const ensureBaseDnrRules = async (): Promise<{ extId: string; tabId: number | null }> => {
    const chrome = getChrome();
    const extId = chrome.runtime.id;
    let tabId = await getCurrentTabId(chrome);
    if (
      baseRulesInstalledForExtId === extId &&
      (tabId === null || purgedOrphansForTabId === tabId)
    ) {
      return { extId, tabId };
    }
    await enqueueDnr(() =>
      withCrossTabDnrLock(async () => {
        if (tabId === null) {
          tabId = await getCurrentTabId(chrome);
        }
        const needBase = baseRulesInstalledForExtId !== extId;
        const canPurge =
          tabId !== null &&
          purgedOrphansForTabId !== tabId &&
          typeof chrome.declarativeNetRequest.getSessionRules === 'function';
        if (!needBase && !canPurge) return;
        const removeIds = needBase ? [DNR_RULE_WS_ORIGIN_ID, DNR_RULE_PTT_NO_COOKIE_ID] : [];
        // Purge any orphaned `over18` rules left behind by a reload of this exact tab.
        if (canPurge) {
          const existing = await chrome.declarativeNetRequest.getSessionRules();
          for (const rule of existing) {
            if (
              typeof rule?.id === 'number' &&
              rule.id >= DNR_RULE_OVER18_BASE_ID &&
              rule.id <= DNR_RULE_OVER18_MAX_ID &&
              !activeOver18RuleIds.has(rule.id) &&
              Array.isArray(rule.condition?.tabIds) &&
              rule.condition.tabIds.includes(tabId as number)
            ) {
              removeIds.push(rule.id);
            }
          }
        }
        const addRules: DnrRule[] | undefined = needBase
          ? [
              {
                id: DNR_RULE_WS_ORIGIN_ID,
                priority: 1,
                action: {
                  type: 'modifyHeaders',
                  requestHeaders: [
                    { header: 'Origin', operation: 'set', value: PTT_REQUIRED_ORIGIN },
                    { header: 'Cookie', operation: 'remove' },
                  ],
                  responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }],
                },
                condition: {
                  urlFilter: `|wss://${PTT_WS_HOST}${PTT_WS_PATH}|`,
                  isUrlFilterCaseSensitive: true,
                  initiatorDomains: [extId],
                  resourceTypes: ['websocket'],
                },
              },
              {
                id: DNR_RULE_PTT_NO_COOKIE_ID,
                priority: 1,
                action: {
                  type: 'modifyHeaders',
                  requestHeaders: [{ header: 'Cookie', operation: 'remove' }],
                  responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }],
                },
                condition: {
                  requestDomains: [PTT_HTTP_HOST],
                  initiatorDomains: [extId],
                  resourceTypes: ['xmlhttprequest', 'other'],
                },
              },
            ]
          : undefined;
        if (needBase || removeIds.length > 0) {
          await applySessionRuleUpdate(chrome, removeIds, addRules);
        }
        if (needBase) baseRulesInstalledForExtId = extId;
        if (canPurge) purgedOrphansForTabId = tabId;
      }),
    );
    return { extId, tabId };
  };

  const installOver18Rule = async (
    chrome: ChromeExtensionApi,
    exactUrl: string,
    extId: string,
    tabId: number,
  ): Promise<number> => {
    return enqueueDnr(() =>
      withCrossTabDnrLock(async () => {
        const taken = new Set<number>([...activeOver18RuleIds, ...failedRemoveRuleIds.keys()]);
        const existing = await chrome.declarativeNetRequest.getSessionRules();
        for (const rule of existing) {
          if (typeof rule?.id === 'number') {
            taken.add(rule.id);
          }
        }
        const span = maxOver18RuleId - DNR_RULE_OVER18_BASE_ID + 1;
        let chosen: number | null = null;
        for (let i = 0; i < span; i++) {
          const candidate = nextOver18RuleId;
          nextOver18RuleId =
            candidate >= maxOver18RuleId ? DNR_RULE_OVER18_BASE_ID : candidate + 1;
          if (!taken.has(candidate)) {
            chosen = candidate;
            break;
          }
        }
        if (chosen === null) {
          throw codedError('RESOURCE_EXHAUSTED', '過多同時進行中的 18+ 請求');
        }
        await applySessionRuleUpdate(
          chrome,
          [chosen],
          [
            {
              id: chosen,
              priority: 2,
              action: {
                type: 'modifyHeaders',
                requestHeaders: [{ header: 'Cookie', operation: 'set', value: 'over18=1' }],
                responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }],
              },
              condition: {
                urlFilter: `|${exactUrl}|`,
                isUrlFilterCaseSensitive: true,
                initiatorDomains: [extId],
                tabIds: [tabId],
                resourceTypes: ['xmlhttprequest', 'other'],
              },
            },
          ],
        );
        activeOver18RuleIds.add(chosen);
        syncPageHideBinding();
        return chosen;
      }),
    );
  };

  const removeOver18Rule = async (
    chrome: ChromeExtensionApi,
    ruleId: number,
    exactUrl: string,
  ): Promise<void> => {
    try {
      await enqueueDnr(() =>
        withCrossTabDnrLock(async () => {
          await applySessionRuleUpdate(chrome, [ruleId]);
          activeOver18RuleIds.delete(ruleId);
          failedRemoveRuleIds.delete(ruleId);
          syncPageHideBinding();
        }),
      );
    } catch {
      // Retain in `activeOver18RuleIds` & `failedRemoveRuleIds` so the ID is never reused
      // while still active, and subsequent `!over18` requests for `exactUrl` flush before sending.
      failedRemoveRuleIds.set(ruleId, exactUrl);
    }
  };

  const hasFailedRemoveForUrl = (exactUrl: string): boolean => {
    for (const url of failedRemoveRuleIds.values()) {
      if (url === exactUrl) return true;
    }
    return false;
  };

  const wakeSlotWaiters = (slot: InFlightUrlSlot): void => {
    const waiters = slot.waiters.splice(0, slot.waiters.length);
    for (const wake of waiters) wake();
  };

  const acquireUrlOver18Lease = async (
    exactUrl: string,
    over18: boolean,
    extId: string,
    tabId: number | null,
    signal: AbortSignal,
  ): Promise<() => Promise<void>> => {
    if (over18) {
      if (tabId === null) {
        throw codedError('EXTENSION_UNAVAILABLE', '無法取得目前分頁識別碼以安全傳送 18+ 請求');
      }
      if (!locks) {
        throw codedError('LOCK_UNAVAILABLE', '無法取得跨分頁規則鎖，請確認瀏覽器儲存空間權限後重試');
      }
      if (typeof getChrome().declarativeNetRequest.getSessionRules !== 'function') {
        throw codedError('EXTENSION_UNAVAILABLE', 'Chrome 規則查詢 API 不可用');
      }
    }
    let acquiredSlot: InFlightUrlSlot;
    while (true) {
      if (signal.aborted) {
        throw codedError('REQUEST_CANCELLED', '請求已取消');
      }
      const existing = inFlightUrls.get(exactUrl);
      if (existing) {
        if (!existing.ready || existing.releasing || existing.over18 !== over18) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              const idx = existing.waiters.indexOf(onDone);
              if (idx >= 0) existing.waiters.splice(idx, 1);
              reject(codedError('REQUEST_CANCELLED', '請求已取消'));
            };
            const onDone = () => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            };
            existing.waiters.push(onDone);
            signal.addEventListener('abort', onAbort, { once: true });
          });
          continue;
        }
        existing.count += 1;
        acquiredSlot = existing;
        break;
      }

      const needsFlushBeforeNonOver18 = !over18 && hasFailedRemoveForUrl(exactUrl);
      const slot: InFlightUrlSlot = {
        over18,
        count: 1,
        ruleId: null,
        ready: !over18 && !needsFlushBeforeNonOver18,
        releasing: false,
        waiters: [],
      };
      inFlightUrls.set(exactUrl, slot);
      if (over18) {
        try {
          const chrome = getChrome();
          slot.ruleId = await installOver18Rule(chrome, exactUrl, extId, tabId as number);
          slot.ready = true;
          wakeSlotWaiters(slot);
        } catch (err) {
          if (inFlightUrls.get(exactUrl) === slot) {
            inFlightUrls.delete(exactUrl);
          }
          wakeSlotWaiters(slot);
          throw err;
        }
      } else if (needsFlushBeforeNonOver18) {
        try {
          const chrome = getChrome();
          await enqueueDnr(async () => {
            if (!hasFailedRemoveForUrl(exactUrl)) return;
            await withCrossTabDnrLock(() => applySessionRuleUpdate(chrome, []));
          });
          if (hasFailedRemoveForUrl(exactUrl)) {
            throw codedError('NETWORK_ERROR', '無法清除殘留的 18+ 規則，已中止請求以防外洩');
          }
          slot.ready = true;
          wakeSlotWaiters(slot);
        } catch (err) {
          if (inFlightUrls.get(exactUrl) === slot) {
            inFlightUrls.delete(exactUrl);
          }
          wakeSlotWaiters(slot);
          throw err;
        }
      }
      acquiredSlot = slot;
      break;
    }

    let released = false;
    return async () => {
      if (released) return;
      released = true;
      acquiredSlot.count -= 1;
      if (acquiredSlot.count > 0) return;
      if (inFlightUrls.get(exactUrl) !== acquiredSlot) return;
      acquiredSlot.releasing = true;
      const ruleId = acquiredSlot.ruleId;
      try {
        if (ruleId !== null) {
          await removeOver18Rule(getChrome(), ruleId, exactUrl);
        }
      } finally {
        if (inFlightUrls.get(exactUrl) === acquiredSlot) {
          inFlightUrls.delete(exactUrl);
        }
        wakeSlotWaiters(acquiredSlot);
      }
    };
  };

  const emitWs = <K extends WsEventName>(name: K, payload: WsEventMap[K]): void => {
    for (const fn of [...listeners[name]]) {
      try {
        fn(payload);
      } catch {
        // Isolate listener failures
      }
    }
  };

  const releaseLockIfHeld = (): void => {
    const fn = releaseWsLock;
    releaseWsLock = null;
    fn?.();
  };

  const closeActiveSocket = (code = 1000, reason = 'Client closed'): void => {
    const ws = activeWs;
    activeWs = null;
    activeWsToken = ++nextWsToken;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState < 2) {
        try {
          ws.close(code, reason);
        } catch {
          try {
            ws.close();
          } catch {
            // ignore close errors
          }
        }
      }
    }
    // Keep `activeWsLockDone` intact until its `finally` settles so subsequent `wsConnect` /
    // `wsClose` calls always wait for Chrome's Web Lock release to complete.
    releaseLockIfHeld();
    syncPageHideBinding();
  };

  const onPageHide = (): void => {
    closeActiveSocket(1000, 'Page hidden');
    if (activeOver18RuleIds.size > 0) {
      const ids = [...activeOver18RuleIds];
      try {
        void getChrome()
          .declarativeNetRequest.updateSessionRules({ removeRuleIds: ids })
          .catch(() => {});
      } catch {
        // Also cleaned up by `background.js` `chrome.tabs.onRemoved` and on reload.
      }
    }
  };

  const acquireCrossTabWsLock = (token: number): Promise<WsLockResult> => {
    if (!locks) {
      return Promise.resolve({ status: 'unavailable' });
    }
    return new Promise<WsLockResult>((resolve) => {
      let settled = false;
      let done!: Promise<void>;
      done = locks
        .request(EXTENSION_WS_LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (!lock) {
            if (!settled) {
              settled = true;
              resolve({ status: 'busy' });
            }
            return;
          }
          if (activeWsToken !== token) {
            if (!settled) {
              settled = true;
              resolve({ status: 'cancelled' });
            }
            return;
          }
          await new Promise<void>((release) => {
            let released = false;
            const releaseOnce = () => {
              if (released) return;
              released = true;
              if (releaseWsLock === releaseOnce) releaseWsLock = null;
              release();
            };
            releaseWsLock = releaseOnce;
            settled = true;
            queueMicrotask(() => resolve({ status: 'acquired', release: releaseOnce, done }));
          });
        })
        .catch(() => {
          if (!settled) {
            settled = true;
            resolve({ status: 'unavailable' });
          }
        });
      // Register `done` synchronously before any caller can await it, and clear only once settled.
      const prev = activeWsLockDone;
      const tracked = prev ? Promise.allSettled([prev, done]).then(() => {}) : done;
      activeWsLockDone = tracked;
      void tracked.finally(() => {
        if (activeWsLockDone === tracked) {
          activeWsLockDone = null;
        }
      });
    });
  };

  const waitForPendingWsLock = async (expectedToken: number): Promise<void> => {
    while (activeWsLockDone && activeWsToken === expectedToken) {
      const current = activeWsLockDone;
      await current.catch(() => {});
    }
  };

  const runHttpGet = async (options: PttHttpGetOptions): Promise<PttHttpResponse> => {
    const initialParsed = isAllowedPttHttpUrl(options?.url);
    if (!initialParsed) {
      throw codedError('INVALID_URL', '僅允許連線至 https://www.ptt.cc');
    }
    const timeoutMs = clampInt(
      options.timeoutMs,
      DEFAULT_HTTP_TIMEOUT_MS,
      MIN_TIMEOUT_MS,
      MAX_HTTP_TIMEOUT_MS,
    );
    const hasExplicitMaxBytes =
      typeof options.maxBytes === 'number' &&
      Number.isFinite(options.maxBytes) &&
      options.maxBytes > 0;
    const maxBytes = hasExplicitMaxBytes
      ? clampInt(options.maxBytes, MAX_HTTP_BODY_BYTES, 1, MAX_HTTP_BODY_BYTES)
      : MAX_HTTP_BODY_BYTES;
    const rejectOnOverflow = !hasExplicitMaxBytes;
    const requestId = typeof options.requestId === 'string' ? options.requestId.trim() : '';
    const { over18, headers } = extractOver18AndSafeHeaders(options.headers);
    const startedAt = Date.now();

    const controller = new AbortController();
    let timedOut = false;
    if (requestId) {
      const prev = inFlightHttp.get(requestId);
      if (prev) prev.abort();
      inFlightHttp.set(requestId, controller);
    }
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        timedOut = true;
        controller.abort();
      }
    }, timeoutMs);

    const assertNotAborted = () => {
      if (timedOut) {
        throw codedError('REQUEST_TIMEOUT', '連線逾時');
      }
      if (controller.signal.aborted) {
        throw codedError('REQUEST_CANCELLED', '請求已取消');
      }
      if (Date.now() - startedAt >= timeoutMs) {
        timedOut = true;
        controller.abort();
        throw codedError('REQUEST_TIMEOUT', '連線逾時');
      }
    };

    let releaseLease: (() => Promise<void>) | null = null;
    try {
      const { extId, tabId } = await ensureBaseDnrRules();
      assertNotAborted();
      let currentUrl = normalizeExactDnrRequestUrl(initialParsed);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        releaseLease = await acquireUrlOver18Lease(
          currentUrl,
          over18,
          extId,
          tabId,
          controller.signal,
        );
        let res: Response;
        try {
          assertNotAborted();
          res = await fetchFn(currentUrl, {
            method: 'GET',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'follow',
            headers,
            signal: controller.signal,
          });
        } finally {
          // Release the `over18` rule as soon as headers arrive (or fetch throws) instead of
          // holding it throughout body streaming.
          if (releaseLease) {
            const rel = releaseLease;
            releaseLease = null;
            await rel();
          }
        }
        if (timedOut || controller.signal.aborted || Date.now() - startedAt >= timeoutMs) {
          await res.body?.cancel().catch(() => {});
          assertNotAborted();
        }
        const finalUrl = res.url || currentUrl;
        const parsedFinal = isAllowedPttHttpUrl(finalUrl);
        if (!parsedFinal) {
          await res.body?.cancel().catch(() => {});
          throw codedError('FORBIDDEN_REDIRECT', '不允許的重導向目標');
        }
        // If a canonical redirect (e.g. `/bbs/Gossiping` -> `/bbs/Gossiping/index.html`) hopped
        // onto a URL not covered by the exact-URL `over18` rule and bounced to `/ask/over18`,
        // retry once directly against the normalized canonical `from` target under the same
        // controller/timer/requestId.
        if (over18 && attempt === 0 && parsedFinal.pathname === '/ask/over18') {
          const from = parsedFinal.searchParams.get('from');
          if (from && from.startsWith('/') && !from.startsWith('//') && !from.includes('\\')) {
            const retryCandidate = isAllowedPttHttpUrl(`https://${PTT_HTTP_HOST}${from}`);
            if (
              retryCandidate &&
              retryCandidate.pathname.startsWith('/bbs/') &&
              !/%2f|%5c/i.test(retryCandidate.pathname)
            ) {
              const retryUrl = normalizeExactDnrRequestUrl(retryCandidate);
              if (retryUrl !== currentUrl) {
                await res.body?.cancel().catch(() => {});
                assertNotAborted();
                currentUrl = retryUrl;
                continue;
              }
            }
          }
        }
        const body = await readBoundedUtf8(res, maxBytes, rejectOnOverflow);
        const lastModified = res.headers.get('last-modified') ?? undefined;
        const etag = res.headers.get('etag') ?? undefined;
        return {
          status: res.status,
          body,
          url: finalUrl,
          ...(lastModified ? { lastModified } : {}),
          ...(etag ? { etag } : {}),
        };
      }
      throw codedError('TOO_MANY_REDIRECTS', '重導向次數過多');
    } catch (err) {
      if (timedOut) {
        throw codedError('REQUEST_TIMEOUT', '連線逾時');
      }
      if (isCodedError(err)) {
        throw err;
      }
      if (controller.signal.aborted) {
        throw codedError('REQUEST_CANCELLED', '請求已取消');
      }
      throw codedError(
        'NETWORK_ERROR',
        err instanceof Error && err.message ? err.message : '網路請求失敗',
      );
    } finally {
      clearTimeout(timer);
      if (requestId && inFlightHttp.get(requestId) === controller) {
        inFlightHttp.delete(requestId);
      }
      if (releaseLease) {
        await releaseLease();
      }
    }
  };

  const shortenViaProvider = async (
    endpoint: string,
    accept: string,
    allowedHosts: readonly string[],
    provider: string,
    isJson: boolean,
  ): Promise<PttShortenUrlResult | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SHORTEN_TIMEOUT_MS);
    try {
      const res = await fetchFn(endpoint, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        headers: { Accept: accept },
        signal: controller.signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const text = await readBoundedUtf8(res, MAX_MEDIA_RESPONSE_BYTES, true);
      let shortUrl = '';
      if (isJson) {
        const data = JSON.parse(text) as { shorturl?: unknown };
        shortUrl = typeof data?.shorturl === 'string' ? data.shorturl.trim() : '';
      } else {
        shortUrl = text.trim();
      }
      if (!isAllowedProviderUrl(shortUrl, allowedHosts)) return null;
      return { shortUrl, provider };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const uploadViaFreeimage = async (
    bytes: Uint8Array<ArrayBuffer>,
    filename: string,
    mimeType: AllowedImageMimeType,
    signal: AbortSignal,
  ): Promise<PttUploadImageResult | null> => {
    const form = new FormData();
    form.append('key', FREEIMAGE_API_KEY);
    form.append('action', 'upload');
    form.append('format', 'json');
    form.append('source', new Blob([bytes], { type: mimeType }), filename);

    const res = await fetchFn(FREEIMAGE_UPLOAD_ENDPOINT, {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      body: form,
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const text = await readBoundedUtf8(res, MAX_MEDIA_RESPONSE_BYTES, true);
    const data = JSON.parse(text) as { status_code?: unknown; image?: { url?: unknown } };
    if (data?.status_code !== 200) return null;
    const url = typeof data?.image?.url === 'string' ? data.image.url.trim() : '';
    if (!isAllowedProviderUrl(url, ['iili.io', 'freeimage.host'])) return null;
    return { url, provider: 'freeimage.host' };
  };

  const uploadViaCatbox = async (
    bytes: Uint8Array<ArrayBuffer>,
    filename: string,
    mimeType: AllowedImageMimeType,
    signal: AbortSignal,
  ): Promise<PttUploadImageResult | null> => {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([bytes], { type: mimeType }), filename);

    const res = await fetchFn(CATBOX_UPLOAD_ENDPOINT, {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      body: form,
      headers: { Accept: 'text/plain' },
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const text = await readBoundedUtf8(res, MAX_MEDIA_RESPONSE_BYTES, true);
    const url = text.trim();
    if (!isAllowedProviderUrl(url, ['catbox.moe'])) return null;
    return { url, provider: 'catbox.moe' };
  };

  return {
    async httpGet(options: PttHttpGetOptions): Promise<PttHttpResponse> {
      return runHttpGet(options);
    },

    async cancelHttpRequest(options: { requestId: string }): Promise<void> {
      const id = typeof options?.requestId === 'string' ? options.requestId.trim() : '';
      if (!id) return;
      const controller = inFlightHttp.get(id);
      if (controller) {
        inFlightHttp.delete(id);
        controller.abort();
      }
    },

    async fetchLinkPreview(options: PttLinkPreviewOptions): Promise<PttLinkPreviewResponse> {
      const parsed = isAllowedLinkPreviewUrl(options?.url);
      if (!parsed) {
        throw codedError('INVALID_URL', '不支援或不允許的預覽網址');
      }
      const targetUrl = parsed.toString();
      const perms = getChrome().permissions;
      let granted = false;
      if (perms && typeof perms.contains === 'function') {
        try {
          granted = Boolean(await perms.contains({ origins: [EXTENSION_LINK_PREVIEW_ORIGIN] }));
        } catch {
          granted = false;
        }
      }
      if (!granted) {
        // Return 403 so `src/api/linkPreview.ts` treats this as non-cacheable until granted.
        return { status: 403, body: '', url: targetUrl };
      }

      const timeoutMs = clampInt(
        options.timeoutMs,
        DEFAULT_PREVIEW_TIMEOUT_MS,
        MIN_TIMEOUT_MS,
        MAX_PREVIEW_TIMEOUT_MS,
      );
      const maxBytes = clampInt(
        options.maxBytes,
        DEFAULT_PREVIEW_MAX_BYTES,
        1,
        MAX_PREVIEW_MAX_BYTES,
      );
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      try {
        // Use `redirect: 'error'` to prevent blind SSRF redirect hops to internal hosts/ports
        // or `http://` targets before `res.url` can be inspected.
        const res = await fetchFn(targetUrl, {
          method: 'GET',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          headers: { Accept: 'text/html,application/xhtml+xml,image/*;q=0.8' },
          signal: controller.signal,
        });
        const finalUrl = res.url || targetUrl;
        if (!isAllowedLinkPreviewUrl(finalUrl)) {
          await res.body?.cancel().catch(() => {});
          throw codedError('FORBIDDEN_REDIRECT', '不允許的預覽重導向目標');
        }
        const rawContentType = res.headers.get('content-type') ?? undefined;
        const mime = rawContentType ? rawContentType.split(';', 1)[0].trim().toLowerCase() : '';
        if (mime && ALLOWED_PREVIEW_IMAGE_TYPES.has(mime)) {
          await res.body?.cancel().catch(() => {});
          return { status: res.status, body: '', url: finalUrl, contentType: rawContentType };
        }
        if (!ALLOWED_PREVIEW_HTML_TYPES.has(mime)) {
          await res.body?.cancel().catch(() => {});
          throw codedError('UNSUPPORTED_CONTENT_TYPE', '不支援的預覽內容類型');
        }
        const body = await readBoundedUtf8(res, maxBytes, false);
        return {
          status: res.status,
          body,
          url: finalUrl,
          ...(rawContentType ? { contentType: rawContentType } : {}),
        };
      } catch (err) {
        if (timedOut) {
          throw codedError('REQUEST_TIMEOUT', '預覽連線逾時');
        }
        if (isCodedError(err)) {
          throw err;
        }
        throw codedError(
          'NETWORK_ERROR',
          err instanceof Error && err.message ? err.message : '預覽請求失敗',
        );
      } finally {
        clearTimeout(timer);
      }
    },

    async shortenUrl(options: { url: string }): Promise<PttShortenUrlResult> {
      const raw = typeof options?.url === 'string' ? options.url.trim() : '';
      if (
        !raw ||
        !/^https?:\/\//i.test(raw) ||
        hasControlChars(raw) ||
        hasRawUserInfo(raw) ||
        !isValidShortenTargetUrl(raw)
      ) {
        throw codedError('INVALID_URL', '無效或不支援的網址');
      }
      const normalized = new URL(raw).toString();
      const encoded = encodeURIComponent(normalized);
      const primary = await shortenViaProvider(
        `https://is.gd/create.php?format=json&url=${encoded}`,
        'application/json',
        ['is.gd'],
        'is.gd',
        true,
      );
      if (primary) return primary;
      const fallback = await shortenViaProvider(
        `https://tinyurl.com/api-create.php?url=${encoded}`,
        'text/plain',
        ['tinyurl.com'],
        'tinyurl.com',
        false,
      );
      if (fallback) return fallback;
      throw codedError('SHORTEN_FAILED', '縮網址服務暫時無法使用，請稍後再試');
    },

    async uploadImage(options: PttUploadImageOptions): Promise<PttUploadImageResult> {
      const mimeType = normalizeImageMimeType(options?.mimeType);
      if (!mimeType) {
        throw codedError('INVALID_MIME_TYPE', '僅支援 JPEG、PNG、WebP 或 GIF 圖片');
      }
      const bytes = decodeImageBase64(options.dataBase64);
      const filename = sanitizeUploadFilename(options.filename || 'image', mimeType);
      const requestId = typeof options.requestId === 'string' ? options.requestId.trim() : '';

      const cancelController = new AbortController();
      if (requestId) {
        const prev = inFlightUploads.get(requestId);
        if (prev) prev.abort();
        inFlightUploads.set(requestId, cancelController);
      }

      let lastTimedOut = false;
      const tryProvider = async (
        fn: (signal: AbortSignal) => Promise<PttUploadImageResult | null>,
      ): Promise<PttUploadImageResult | null> => {
        const attempt = createLinkedAttemptSignal(
          cancelController.signal,
          UPLOAD_PROVIDER_TIMEOUT_MS,
        );
        try {
          return await fn(attempt.signal);
        } catch (err) {
          if (cancelController.signal.aborted) {
            throw err;
          }
          if (attempt.didTimeout()) {
            lastTimedOut = true;
          }
          return null;
        } finally {
          attempt.cleanup();
        }
      };

      try {
        const primary = await tryProvider((sig) =>
          uploadViaFreeimage(bytes, filename, mimeType, sig),
        );
        if (primary) return primary;
        const fallback = await tryProvider((sig) =>
          uploadViaCatbox(bytes, filename, mimeType, sig),
        );
        if (fallback) return fallback;
        if (lastTimedOut) {
          throw codedError('REQUEST_TIMEOUT', '圖片上傳逾時');
        }
        throw codedError('UPLOAD_FAILED', '圖床服務暫時無法使用，請稍後再試');
      } catch (err) {
        if (isCodedError(err)) {
          throw err;
        }
        if (cancelController.signal.aborted) {
          throw codedError('UPLOAD_CANCELLED', '圖片上傳已取消');
        }
        throw codedError('UPLOAD_FAILED', '圖床服務暫時無法使用，請稍後再試');
      } finally {
        if (requestId && inFlightUploads.get(requestId) === cancelController) {
          inFlightUploads.delete(requestId);
        }
      }
    },

    async cancelUpload(options: { requestId: string }): Promise<void> {
      const id = typeof options?.requestId === 'string' ? options.requestId.trim() : '';
      if (!id) return;
      const controller = inFlightUploads.get(id);
      if (controller) {
        inFlightUploads.delete(id);
        controller.abort();
      }
    },

    async saveCredentials(): Promise<void> {
      throw codedError('INVALID_ARGUMENT', 'Chrome 擴充功能不儲存明文密碼，請使用瀏覽器密碼管理員');
    },

    async loadCredentials(): Promise<PttStoredCredentials> {
      return { username: null, password: null };
    },

    async clearCredentials(): Promise<void> {
      // No credential vault exists in the Chrome extension.
    },

    async listSavedAccounts(): Promise<PttSavedAccountsList> {
      return { accounts: [], activeUsername: null };
    },

    async openBrowser(options: { url: string }): Promise<void> {
      const raw = typeof options?.url === 'string' ? options.url.trim() : '';
      if (!raw || !/^https?:\/\//i.test(raw) || hasControlChars(raw)) {
        throw codedError('INVALID_URL', '不允許開啟此網址');
      }
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        throw codedError('INVALID_URL', '不允許開啟此網址');
      }
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
        throw codedError('INVALID_URL', '不允許開啟此網址');
      }
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
      }
    },

    async share(options: { title?: string; text?: string; url?: string }): Promise<void> {
      const content = options?.url || options?.text || options?.title || '';
      if (content && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
      }
    },

    async getDeviceInfo(): Promise<NativeDeviceInfo> {
      throw codedError('INVALID_ARGUMENT', 'Chrome 擴充功能不提供行動裝置資訊');
    },

    async wsConnect(options: PttWsConnectOptions): Promise<PttWsConnectResult> {
      const parsed = isAllowedPttWsUrl(options?.url);
      if (!parsed) {
        throw codedError('INVALID_URL', '僅允許連線至 wss://ws.ptt.cc/bbs');
      }
      const origin = typeof options?.origin === 'string' ? options.origin.trim() : '';
      if (origin !== PTT_REQUIRED_ORIGIN) {
        throw codedError('INVALID_URL', '不允許的 WebSocket Origin');
      }

      // Close any existing socket held by this tab and wait for all outgoing Web Locks from
      // this tab to finish releasing before attempting `ifAvailable: true`.
      closeActiveSocket(1000, 'Reconnect');
      const token = activeWsToken;
      await waitForPendingWsLock(token);
      if (activeWsToken !== token) {
        throw codedError('REQUEST_CANCELLED', '連線已取消');
      }

      const lockResult = await acquireCrossTabWsLock(token);
      if (lockResult.status === 'busy') {
        if (activeWsToken === token) {
          activeWsToken = ++nextWsToken;
        }
        throw codedError(
          'ALREADY_CONNECTED_IN_OTHER_TAB',
          '另一個 MinPtt 分頁已連線至 PTT，請切回該分頁或先關閉後再試',
        );
      }
      if (lockResult.status === 'unavailable') {
        if (activeWsToken === token) {
          activeWsToken = ++nextWsToken;
        }
        throw codedError('LOCK_UNAVAILABLE', '無法取得分頁連線鎖，請確認瀏覽器儲存空間權限後重試');
      }
      if (lockResult.status === 'cancelled' || activeWsToken !== token) {
        if (lockResult.status === 'acquired') {
          lockResult.release();
        }
        throw codedError('REQUEST_CANCELLED', '連線已取消');
      }

      try {
        await ensureBaseDnrRules();
      } catch (err) {
        lockResult.release();
        if (activeWsToken !== token) {
          throw codedError('REQUEST_CANCELLED', '連線已取消');
        }
        activeWsToken = ++nextWsToken;
        if (isCodedError(err)) throw err;
        throw codedError(
          'NETWORK_ERROR',
          err instanceof Error && err.message ? err.message : '無法設定 PTT 連線規則',
        );
      }
      if (activeWsToken !== token) {
        lockResult.release();
        throw codedError('REQUEST_CANCELLED', '連線已取消');
      }

      const WsCtor = getWsCtor();
      let ws: WebSocket;
      try {
        ws = new WsCtor(parsed.toString());
        ws.binaryType = 'arraybuffer';
      } catch (err) {
        lockResult.release();
        activeWsToken = ++nextWsToken;
        throw codedError(
          'NETWORK_ERROR',
          err instanceof Error && err.message ? err.message : '無法建立 PTT 連線',
        );
      }

      activeWs = ws;
      syncPageHideBinding();

      // FIFO queue engaged only while an async `Blob` frame conversion is in flight so
      // 24x80 ANSI/Big5 byte ordering can never be scrambled.
      let incomingQueue: Promise<void> | null = null;

      const failActiveSocket = (message: string, closeReason: string): void => {
        if (activeWsToken !== token) return;
        closeActiveSocket(1000, closeReason);
        emitWs('wsError', { message, token });
      };

      const deliverBytes = (bytes: Uint8Array): void => {
        if (activeWsToken !== token) return;
        if (bytes.byteLength > MAX_WS_MESSAGE_BYTES) {
          failActiveSocket('PTT 回傳封包超過大小上限', 'Message too big');
          return;
        }
        emitWs('wsMessage', { dataBase64: bytesToBase64Local(bytes), token });
      };

      const scheduleDelivery = (task: () => Promise<void> | void): void => {
        if (incomingQueue) {
          const next = incomingQueue.then(task, task);
          incomingQueue = next;
          void next.finally(() => {
            if (incomingQueue === next) incomingQueue = null;
          });
          return;
        }
        const maybePromise = task();
        if (maybePromise) {
          incomingQueue = maybePromise;
          void maybePromise.finally(() => {
            if (incomingQueue === maybePromise) incomingQueue = null;
          });
        }
      };

      ws.onopen = () => {
        if (activeWsToken !== token) return;
        emitWs('wsOpen', { token });
      };

      ws.onmessage = (ev: MessageEvent) => {
        if (activeWsToken !== token) return;
        const data = ev.data;
        if (data instanceof ArrayBuffer) {
          const view = new Uint8Array(data);
          scheduleDelivery(() => deliverBytes(view));
        } else if (ArrayBuffer.isView(data)) {
          const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          scheduleDelivery(() => deliverBytes(view));
        } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
          if (data.size > MAX_WS_MESSAGE_BYTES) {
            scheduleDelivery(() => failActiveSocket('PTT 回傳封包超過大小上限', 'Message too big'));
            return;
          }
          scheduleDelivery(async () => {
            if (activeWsToken !== token) return;
            try {
              const buf = await data.arrayBuffer();
              deliverBytes(new Uint8Array(buf));
            } catch {
              failActiveSocket('無法讀取 PTT 封包', 'Frame read error');
            }
          });
        } else if (typeof data === 'string') {
          if (data.length > MAX_WS_MESSAGE_BYTES) {
            scheduleDelivery(() => failActiveSocket('PTT 回傳封包超過大小上限', 'Message too big'));
            return;
          }
          scheduleDelivery(() => deliverBytes(new TextEncoder().encode(data)));
        }
      };

      ws.onerror = () => {
        failActiveSocket('與 PTT 的連線發生錯誤', 'Socket error');
      };

      ws.onclose = (ev: CloseEvent) => {
        if (activeWsToken !== token) return;
        closeActiveSocket(1000, 'Peer closed');
        emitWs('wsClose', {
          code: typeof ev?.code === 'number' ? ev.code : 1006,
          reason: typeof ev?.reason === 'string' ? ev.reason : '',
          token,
        });
      };

      return { token };
    },

    async wsSend(options: { dataBase64: string }): Promise<void> {
      const ws = activeWs;
      if (!ws || ws.readyState !== 1) {
        throw codedError('NOT_CONNECTED', '尚未連線至 PTT');
      }
      const bytes = decodeWsBase64(options?.dataBase64);
      try {
        ws.send(bytes);
      } catch (err) {
        throw codedError(
          'SEND_FAILED',
          err instanceof Error && err.message ? err.message : '傳送 PTT 資料失敗',
        );
      }
    },

    async wsClose(): Promise<void> {
      closeActiveSocket(1000, 'Client closed');
      await waitForPendingWsLock(activeWsToken);
    },

    async addListener(
      eventName: WsEventName,
      listenerFunc: (event: never) => void,
    ): Promise<PluginListenerHandle> {
      const set = listeners[eventName] as Set<(event: never) => void>;
      set.add(listenerFunc);
      return {
        remove: async () => {
          set.delete(listenerFunc);
        },
      };
    },

    async removeAllListeners(): Promise<void> {
      listeners.wsOpen.clear();
      listeners.wsMessage.clear();
      listeners.wsClose.clear();
      listeners.wsError.clear();
      closeActiveSocket(1000, 'Listeners removed');
      await waitForPendingWsLock(activeWsToken);
    },
  };
}

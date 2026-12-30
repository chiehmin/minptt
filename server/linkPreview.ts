import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  buildDirectImageLinkPreview,
  isBlockedHostname,
  isBlockedIpAddress,
  isDirectImageContentType,
  isPreviewableUrl,
  isSafeLinkPreviewUrlSyntax,
  LINK_PREVIEW_MAX_BYTES,
  parseLinkPreviewHtml,
  type LinkPreviewData,
} from '../shared/linkPreview.js';

const MAX_CACHE_ENTRIES = 300;
const POSITIVE_TTL_MS = 30 * 60_000;
const NEGATIVE_TTL_MS = 5 * 60_000;
const MAX_REDIRECT_HOPS = 4;
const REQUEST_TIMEOUT_MS = 4500;
const MAX_SERVER_INFLIGHT = 64;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

const PREVIEW_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
  'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

interface CacheEntry {
  value: LinkPreviewData | null;
  expiresAt: number;
}

export interface LinkPreviewServerDeps {
  lookup?: (hostname: string) => Promise<Array<{ address: string; family?: number }>>;
  fetchFn?: typeof fetch;
  now?: () => number;
  maxBytes?: number;
  timeoutMs?: number;
}

const serverCache = new Map<string, CacheEntry>();
const serverInflight = new Map<string, Promise<LinkPreviewData | null>>();

function getCached(key: string, nowFn: () => number): LinkPreviewData | null | undefined {
  const entry = serverCache.get(key);
  if (!entry) return undefined;
  if (nowFn() > entry.expiresAt) {
    serverCache.delete(key);
    return undefined;
  }
  serverCache.delete(key);
  serverCache.set(key, entry);
  return entry.value;
}

function setCached(key: string, value: LinkPreviewData | null, nowFn: () => number): void {
  const ttl = value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
  serverCache.delete(key);
  serverCache.set(key, {
    value,
    expiresAt: nowFn() + ttl,
  });
  while (serverCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = serverCache.keys().next().value;
    if (oldestKey === undefined) break;
    serverCache.delete(oldestKey);
  }
}

export function clearServerLinkPreviewCache(): void {
  serverCache.clear();
  serverInflight.clear();
}

export function isHtmlContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes('text/html') || lower.includes('application/xhtml+xml');
}

async function defaultDnsLookup(hostname: string): Promise<Array<{ address: string; family?: number }>> {
  return dns.lookup(hostname, { all: true });
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) {
    return Promise.reject(new Error('timeout'));
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function assertSafePublicHost(
  url: URL,
  lookup: (hostname: string) => Promise<Array<{ address: string; family?: number }>>,
  timeoutMs: number,
): Promise<ResolvedAddress[] | null> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.port) {
    const expectedPort = url.protocol === 'https:' ? '443' : '80';
    if (url.port !== expectedPort) return null;
  }
  if (url.username || url.password) return null;

  const rawHost = url.hostname.trim().toLowerCase();
  const unbracketed =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (isBlockedHostname(unbracketed)) return null;

  // If the hostname is already an IP literal, validate it directly without a DNS lookup
  const ipFamily = net.isIP(unbracketed);
  if (ipFamily !== 0) {
    if (isBlockedIpAddress(unbracketed)) return null;
    return [{ address: unbracketed, family: ipFamily === 6 ? 6 : 4 }];
  }

  try {
    const records = await raceWithTimeout(lookup(unbracketed), timeoutMs);
    if (!records || records.length === 0) return null;
    const validated: ResolvedAddress[] = [];
    for (const record of records) {
      if (!record?.address || isBlockedIpAddress(record.address)) {
        return null;
      }
      const detected = net.isIP(record.address);
      const family: 4 | 6 = record.family === 6 || detected === 6 ? 6 : 4;
      validated.push({ address: record.address, family });
    }
    return validated;
  } catch {
    return null;
  }
}

/**
 * Performs a single non-redirecting HTTP/HTTPS GET pinned directly to a pre-validated
 * public IP address (preventing DNS-rebinding TOCTOU) while preserving the original
 * `Host` header and TLS SNI `servername`, with zero external dependencies.
 * Exported for unit tests targeting raw upstream status/stream edge cases.
 */
export function fetchPinnedResponse(
  url: URL,
  pinned: ResolvedAddress,
  timeoutMs: number,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (timeoutMs <= 0) {
      reject(new Error('timeout'));
      return;
    }

    const isHttps = url.protocol === 'https:';
    const rawHost = url.hostname.trim();
    const unbracketed =
      rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    const port = url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80;
    const pinnedLookup: http.ClientRequestArgs['lookup'] = (
      _hostname,
      options,
      callback,
    ) => {
      if (typeof options === 'object' && options && 'all' in options && options.all) {
        (callback as unknown as (err: null, addrs: Array<{ address: string; family: number }>) => void)(
          null,
          [{ address: pinned.address, family: pinned.family }],
        );
        return;
      }
      callback(null, pinned.address, pinned.family);
    };

    const req = (isHttps ? https : http).request(
      {
        protocol: url.protocol,
        hostname: unbracketed,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          ...PREVIEW_HEADERS,
          Host: url.host,
        },
        lookup: pinnedLookup,
        ...(isHttps && net.isIP(unbracketed) === 0 ? { servername: unbracketed } : {}),
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        const headers = new Headers();
        for (const [k, v] of Object.entries(incoming.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) {
              try {
                headers.append(k, item);
              } catch {
                // ignore invalid upstream header values
              }
            }
          } else {
            try {
              headers.set(k, v);
            } catch {
              // ignore invalid upstream header values
            }
          }
        }

        if (status < 200 || status > 599) {
          clearTimeout(timer);
          incoming.resume();
          incoming.destroy();
          req.destroy();
          reject(new Error(`Invalid HTTP status: ${status}`));
          return;
        }

        if (NULL_BODY_STATUSES.has(status) || REDIRECT_STATUSES.has(status)) {
          clearTimeout(timer);
          incoming.resume();
          incoming.destroy();
          try {
            resolve(new Response(null, { status, headers }));
          } catch (err) {
            req.destroy();
            reject(err);
          }
          return;
        }

        let closed = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            incoming.on('data', (chunk: Buffer) => {
              if (closed) return;
              try {
                controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
              } catch {
                closed = true;
                clearTimeout(timer);
                incoming.destroy();
                req.destroy();
              }
            });
            incoming.once('end', () => {
              if (closed) return;
              closed = true;
              clearTimeout(timer);
              try {
                controller.close();
              } catch {
                // already closed/cancelled
              }
            });
            incoming.once('error', (err) => {
              if (closed) return;
              closed = true;
              clearTimeout(timer);
              try {
                controller.error(err);
              } catch {
                // already closed/cancelled
              }
            });
          },
          cancel() {
            closed = true;
            clearTimeout(timer);
            incoming.destroy();
            req.destroy();
          },
        });

        try {
          resolve(new Response(stream, { status, headers }));
        } catch (err) {
          closed = true;
          clearTimeout(timer);
          incoming.destroy();
          req.destroy();
          reject(err);
        }
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('timeout'));
    }, timeoutMs);
    timer.unref();

    req.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.end();
  });
}

function findHeadCloseBytes(chunks: Uint8Array[], totalLength: number, recentBytes: number): boolean {
  // Decode only the tail window needed to detect </head> across chunk boundaries
  const tailLen = Math.min(totalLength, Math.max(4096, recentBytes + 16));
  const tail = new Uint8Array(tailLen);
  let remaining = tailLen;
  for (let i = chunks.length - 1; i >= 0 && remaining > 0; i--) {
    const chunk = chunks[i];
    const take = Math.min(chunk.byteLength, remaining);
    const destOffset = remaining - take;
    const srcOffset = chunk.byteLength - take;
    tail.set(chunk.subarray(srcOffset, srcOffset + take), destOffset);
    remaining -= take;
  }
  const text = Buffer.from(tail).toString('latin1');
  return /<\/head\s*>/i.test(text);
}

async function readBoundedHtml(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return '';
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - total;
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      total += value.byteLength;

      if (findHeadCloseBytes(chunks, total, value.byteLength)) {
        await reader.cancel().catch(() => {});
        break;
      }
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

  const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('iso-8859-1') || contentType.includes('latin1')) {
    return Buffer.from(merged).toString('latin1');
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

async function fetchAndParseUncached(
  initialUrl: string,
  deps: {
    lookup: (hostname: string) => Promise<Array<{ address: string; family?: number }>>;
    fetchFn?: typeof fetch;
    maxBytes: number;
    timeoutMs: number;
    nowFn: () => number;
  },
): Promise<LinkPreviewData | null> {
  let currentUrl = new URL(initialUrl);
  const { lookup, fetchFn, maxBytes, timeoutMs, nowFn } = deps;
  const deadline = nowFn() + timeoutMs;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const remainingBeforeDns = deadline - nowFn();
    if (remainingBeforeDns <= 0) {
      return null;
    }
    // On hop 0, initialUrl has already passed isPreviewableUrl(); on redirect hops,
    // allow direct image destinations (.jpg/.png/.gif/.webp) while still strictly
    // enforcing scheme/credentials/port/hostname syntax and public-IP DNS checks.
    if (hop === 0 ? !isPreviewableUrl(currentUrl.toString()) : !isSafeLinkPreviewUrlSyntax(currentUrl.toString())) {
      return null;
    }
    const resolved = await assertSafePublicHost(currentUrl, lookup, remainingBeforeDns);
    if (!resolved || resolved.length === 0) {
      return null;
    }

    const remainingBeforeFetch = deadline - nowFn();
    if (remainingBeforeFetch <= 0) {
      return null;
    }

    let res: Response | null = null;
    if (fetchFn) {
      try {
        res = await fetchFn(currentUrl.toString(), {
          method: 'GET',
          headers: PREVIEW_HEADERS,
          redirect: 'manual',
          signal: AbortSignal.timeout(remainingBeforeFetch),
        });
      } catch {
        return null;
      }
    } else {
      for (const pinned of resolved) {
        const remainingForAddr = deadline - nowFn();
        if (remainingForAddr <= 0) {
          return null;
        }
        try {
          res = await fetchPinnedResponse(currentUrl, pinned, remainingForAddr);
          break;
        } catch {
          // Try next validated resolved address within the remaining timeout budget
        }
      }
    }
    if (!res) {
      return null;
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location || hop >= MAX_REDIRECT_HOPS) {
        return null;
      }
      try {
        currentUrl = new URL(location, currentUrl);
      } catch {
        return null;
      }
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    const contentType = res.headers.get('content-type');
    if (isDirectImageContentType(contentType)) {
      await res.body?.cancel().catch(() => {});
      return buildDirectImageLinkPreview(currentUrl.toString());
    }

    if (!isHtmlContentType(contentType)) {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    try {
      const html = await readBoundedHtml(res, maxBytes);
      return parseLinkPreviewHtml(html, currentUrl.toString());
    } catch {
      return null;
    }
  }

  return null;
}

export async function fetchServerLinkPreview(
  rawUrl: string,
  deps: LinkPreviewServerDeps = {},
): Promise<LinkPreviewData | null> {
  if (!isPreviewableUrl(rawUrl)) {
    return null;
  }

  const parsedInitial = new URL(rawUrl.trim());
  parsedInitial.hash = '';
  const normalizedUrl = parsedInitial.toString();
  const nowFn = deps.now ?? (() => Date.now());
  const lookup = deps.lookup ?? defaultDnsLookup;
  const maxBytes = Math.max(8192, Math.min(deps.maxBytes ?? LINK_PREVIEW_MAX_BYTES, 131_072));
  const timeoutMs = Math.max(1000, Math.min(deps.timeoutMs ?? REQUEST_TIMEOUT_MS, 10_000));

  const cached = getCached(normalizedUrl, nowFn);
  if (cached !== undefined) {
    return cached;
  }

  // Only deduplicate concurrent requests when using default production deps
  const useInflight = !deps.fetchFn && !deps.lookup;
  if (useInflight) {
    const existing = serverInflight.get(normalizedUrl);
    if (existing) {
      return existing;
    }
    if (serverInflight.size >= MAX_SERVER_INFLIGHT) {
      return null;
    }
  }

  const promise = fetchAndParseUncached(normalizedUrl, {
    lookup,
    fetchFn: deps.fetchFn,
    maxBytes,
    timeoutMs,
    nowFn,
  })
    .then((result) => {
      setCached(normalizedUrl, result, nowFn);
      return result;
    })
    .catch(() => {
      setCached(normalizedUrl, null, nowFn);
      return null;
    })
    .finally(() => {
      if (useInflight) {
        serverInflight.delete(normalizedUrl);
      }
    });

  if (useInflight) {
    serverInflight.set(normalizedUrl, promise);
  }

  return promise;
}

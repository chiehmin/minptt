import { createAbortError } from '../../../../shared/abort';
import { DEFAULT_FETCH_TIMEOUT_MS } from '../config';
import { compareSemver, formatAssetSize, hasNewerUpdate, isValidSemver, parseSemver } from '../semver';
import type {
  DistributionChannel,
  UpdateCheckContext,
  UpdateInfo,
  UpdatePlatform,
  UpdateProvider,
} from '../types';

export const GITHUB_REPO_SLUG = 'chiehmin/minptt';
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO_SLUG}/releases`;
export const LATEST_RELEASE_FEED_URL = 'https://cmwang.dev/minptt/latest-release.json';
export const ALTSTORE_SOURCE_FEED_URL = 'https://cmwang.dev/minptt/altstore-source.json';
export const MINPTT_BUNDLE_ID = 'dev.cmwang.minptt';

export interface NormalizedReleaseMetadata {
  version: string;
  releaseUrl: string;
  apkUrl: string | null;
  apkSizeBytes: number | null;
  ipaUrl: string | null;
  ipaSizeBytes: number | null;
  releaseNotes: string;
  publishedAt: string | null;
}

function hasSuspiciousPathSegments(rawPathname: string): boolean {
  const segments = rawPathname.split('/');
  for (const seg of segments) {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (decoded === '..' || decoded === '.' || decoded.includes('/') || decoded.includes('\\')) {
      return true;
    }
  }
  return false;
}

function parseTrustedHttpsUrl(url: unknown): URL | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.includes('\\')) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    hasSuspiciousPathSegments(parsed.pathname)
  ) {
    return null;
  }
  return parsed;
}

export function isTrustedGitHubUrl(url: unknown): url is string {
  const parsed = parseTrustedHttpsUrl(url);
  if (!parsed) return false;
  if (parsed.hostname.toLowerCase() !== 'github.com') return false;
  const pathLower = parsed.pathname.toLowerCase();
  return pathLower === '/chiehmin/minptt' || pathLower.startsWith('/chiehmin/minptt/');
}

export function isTrustedUpdateUrl(url: unknown): url is string {
  const parsed = parseTrustedHttpsUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  const pathLower = parsed.pathname.toLowerCase();
  if (host === 'github.com') {
    return pathLower === '/chiehmin/minptt' || pathLower.startsWith('/chiehmin/minptt/');
  }
  if (host === 'cmwang.dev') {
    return pathLower === '/minptt' || pathLower.startsWith('/minptt/');
  }
  return false;
}

export function buildDefaultReleaseTagUrl(version: string): string {
  const clean = version.trim().replace(/^[vV]/, '');
  return `${GITHUB_RELEASES_URL}/tag/v${encodeURIComponent(clean)}`;
}

export function sanitizeReleaseNotesSummary(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned.length > 600 ? `${cleaned.slice(0, 597).trimEnd()}...` : cleaned;
}

export function buildUpdateInfoFromRelease(params: {
  release: NormalizedReleaseMetadata;
  currentVersion: string;
  platform: UpdatePlatform;
  channel: DistributionChannel;
  providerId: string;
}): UpdateInfo | null {
  const { release, currentVersion, platform, channel, providerId } = params;
  if (!hasNewerUpdate(release.version, currentVersion)) {
    return null;
  }

  let downloadUrl = release.releaseUrl;
  let downloadLabel = '前往下載';
  let downloadHint = 'GitHub Releases 已發布最新版本';
  let assetSizeBytes: number | null = null;

  if (platform === 'android') {
    if (release.apkUrl) {
      downloadUrl = release.apkUrl;
      downloadLabel = '下載新版 APK';
      downloadHint = '點此下載簽章版 APK 直接覆蓋升級，資料與設定都會保留';
      assetSizeBytes = release.apkSizeBytes;
    } else {
      downloadLabel = '前往下載';
      downloadHint = '前往 GitHub Releases 下載新版 APK';
    }
  } else if (platform === 'ios') {
    if (release.ipaUrl) {
      downloadUrl = release.ipaUrl;
      downloadLabel = '下載新版 IPA';
      downloadHint = '下載新版 IPA（支援 AltStore / Sideloadly 覆蓋安裝）';
      assetSizeBytes = release.ipaSizeBytes;
    } else {
      downloadLabel = '前往下載';
      downloadHint = '前往 GitHub Releases 下載新版 IPA（支援 AltStore / Sideloadly）';
    }
  } else {
    downloadLabel = '前往查看';
    downloadHint = 'GitHub Releases 已發布最新版本';
  }

  return {
    currentVersion,
    latestVersion: release.version,
    releaseUrl: release.releaseUrl,
    downloadUrl,
    downloadLabel,
    downloadHint,
    assetSizeBytes,
    assetSizeLabel: formatAssetSize(assetSizeBytes),
    releaseNotes: release.releaseNotes,
    publishedAt: release.publishedAt,
    channel,
    providerId,
  };
}

/**
 * Fetches JSON safely on Web and Capacitor iOS/Android WKWebView/WebView:
 * - Binds `globalThis.fetch` explicitly to avoid iOS WKWebView `Illegal Invocation`.
 * - Enforces a bounded timeout while respecting caller `AbortSignal`.
 */
export async function fetchJsonWithTimeout(
  url: string,
  options: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

  const onExternalAbort = () => {
    controller?.abort();
  };

  if (options.signal && controller) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    controller !== null && !controller.signal.aborted
      ? globalThis.setTimeout(() => {
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const init: RequestInit = {
      method: 'GET',
      ...(options.headers ? { headers: options.headers } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    };

    let res: Response;
    if (options.fetchImpl) {
      res = await options.fetchImpl(url, init);
    } else {
      const fn = globalThis.fetch;
      if (typeof fn !== 'function') {
        throw new Error('Fetch API is unavailable');
      }
      res = await fn.call(globalThis, url, init);
    }

    if (!res.ok) {
      return res;
    }

    // Keep the timeout timer and abort listener active until JSON body parsing completes
    const jsonPromise = res.json();
    const payload = controller
      ? await new Promise<unknown>((resolve, reject) => {
          if (controller.signal.aborted) {
            jsonPromise.catch(() => {});
            reject(createAbortError());
            return;
          }
          const onAbort = () => {
            jsonPromise.catch(() => {});
            reject(createAbortError());
          };
          controller.signal.addEventListener('abort', onAbort, { once: true });
          jsonPromise.then(
            (value) => {
              controller.signal.removeEventListener('abort', onAbort);
              resolve(value);
            },
            (err) => {
              controller.signal.removeEventListener('abort', onAbort);
              reject(err);
            },
          );
        })
      : await jsonPromise;

    try {
      Object.defineProperty(res, 'json', {
        value: async () => payload,
        configurable: true,
        writable: true,
      });
      return res;
    } catch {
      return new Response(JSON.stringify(payload), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Parses MinPtt's zero-rate-limit CDN feed (`https://cmwang.dev/minptt/latest-release.json`).
 */
export function parseLatestReleaseFeed(payload: unknown): NormalizedReleaseMetadata | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const rawVersion =
    typeof obj.version === 'string'
      ? obj.version.trim()
      : typeof obj.tag === 'string'
        ? obj.tag.trim()
        : '';
  const version = rawVersion.replace(/^[vV]/, '');
  if (!parseSemver(version)) return null;

  const releaseUrl = isTrustedGitHubUrl(obj.releaseUrl)
    ? obj.releaseUrl.trim()
    : buildDefaultReleaseTagUrl(version);

  const apkVersion =
    typeof obj.apkVersion === 'string' ? obj.apkVersion.trim().replace(/^[vV]/, '') : null;
  const apkMatchesVersion =
    !apkVersion || (isValidSemver(apkVersion) && compareSemver(apkVersion, version) === 0);
  const apkUrl =
    apkMatchesVersion && isTrustedGitHubUrl(obj.apkUrl) ? obj.apkUrl.trim() : null;
  const apkSizeBytes =
    apkUrl && typeof obj.apkSizeBytes === 'number' && obj.apkSizeBytes > 0
      ? obj.apkSizeBytes
      : null;

  const ipaVersion =
    typeof obj.ipaVersion === 'string' ? obj.ipaVersion.trim().replace(/^[vV]/, '') : null;
  const ipaMatchesVersion =
    !ipaVersion || (isValidSemver(ipaVersion) && compareSemver(ipaVersion, version) === 0);
  const ipaUrl =
    ipaMatchesVersion && isTrustedGitHubUrl(obj.ipaUrl) ? obj.ipaUrl.trim() : null;
  const ipaSizeBytes =
    ipaUrl && typeof obj.ipaSizeBytes === 'number' && obj.ipaSizeBytes > 0
      ? obj.ipaSizeBytes
      : null;

  return {
    version,
    releaseUrl,
    apkUrl,
    apkSizeBytes,
    ipaUrl,
    ipaSizeBytes,
    releaseNotes: sanitizeReleaseNotesSummary(obj.releaseNotes ?? obj.notes ?? ''),
    publishedAt: typeof obj.publishedAt === 'string' && obj.publishedAt ? obj.publishedAt : null,
  };
}

/**
 * Parses MinPtt's AltStore CDN feed (`https://cmwang.dev/minptt/altstore-source.json`).
 */
export function parseAltStoreSourceFeed(payload: unknown): NormalizedReleaseMetadata | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const apps = Array.isArray(obj.apps) ? obj.apps : [];
  if (apps.length === 0) return null;

  const appEntry =
    apps.find(
      (item): item is Record<string, unknown> =>
        Boolean(item) &&
        typeof item === 'object' &&
        (item as Record<string, unknown>).bundleIdentifier === MINPTT_BUNDLE_ID,
    ) ??
    (apps[0] && typeof apps[0] === 'object' ? (apps[0] as Record<string, unknown>) : null);

  if (!appEntry) return null;

  const versions = Array.isArray(appEntry.versions) ? appEntry.versions : [];
  const latestEntry =
    versions[0] && typeof versions[0] === 'object'
      ? (versions[0] as Record<string, unknown>)
      : null;

  const rawVersion =
    typeof appEntry.version === 'string' && appEntry.version.trim()
      ? appEntry.version.trim()
      : typeof latestEntry?.version === 'string'
        ? latestEntry.version.trim()
        : '';
  const version = rawVersion.replace(/^[vV]/, '');
  if (!parseSemver(version)) return null;

  const news = Array.isArray(obj.news) ? obj.news : [];
  const firstNews =
    news[0] && typeof news[0] === 'object' ? (news[0] as Record<string, unknown>) : null;
  const newsUrl = firstNews?.url;

  const releaseUrl = isTrustedGitHubUrl(newsUrl)
    ? newsUrl.trim()
    : buildDefaultReleaseTagUrl(version);

  const rawIpaUrl =
    typeof appEntry.downloadURL === 'string'
      ? appEntry.downloadURL
      : typeof latestEntry?.downloadURL === 'string'
        ? latestEntry.downloadURL
        : null;
  const ipaUrl = isTrustedGitHubUrl(rawIpaUrl) ? rawIpaUrl.trim() : null;

  const rawSize =
    typeof appEntry.size === 'number'
      ? appEntry.size
      : typeof latestEntry?.size === 'number'
        ? latestEntry.size
        : null;
  const ipaSizeBytes = ipaUrl && rawSize && rawSize > 0 ? rawSize : null;

  const publishedAt =
    typeof appEntry.versionDate === 'string' && appEntry.versionDate
      ? appEntry.versionDate
      : typeof latestEntry?.date === 'string' && latestEntry.date
        ? latestEntry.date
        : null;

  const notesRaw =
    typeof appEntry.versionDescription === 'string'
      ? appEntry.versionDescription
      : typeof latestEntry?.localizedDescription === 'string'
        ? latestEntry.localizedDescription
        : '';

  return {
    version,
    releaseUrl,
    apkUrl: null, // AltStore feed carries iOS IPA only; Android falls back safely to releaseUrl
    apkSizeBytes: null,
    ipaUrl,
    ipaSizeBytes,
    releaseNotes: sanitizeReleaseNotesSummary(notesRaw),
    publishedAt,
  };
}

export interface StaticFeedProviderOptions {
  id?: string;
  latestReleaseFeedUrl?: string;
  altStoreSourceFeedUrl?: string;
  timeoutMs?: number;
}

/**
 * Zero-rate-limit static CDN provider backed by `https://cmwang.dev/minptt/latest-release.json`
 * with fallback to `https://cmwang.dev/minptt/altstore-source.json`.
 */
export function createStaticFeedProvider(options: StaticFeedProviderOptions = {}): UpdateProvider {
  const id = options.id ?? 'static-feed';
  const latestFeedUrl = options.latestReleaseFeedUrl ?? LATEST_RELEASE_FEED_URL;
  const altStoreUrl = options.altStoreSourceFeedUrl ?? ALTSTORE_SOURCE_FEED_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  return {
    id,
    supportsAutoCheck: true,
    async checkForUpdate(ctx: UpdateCheckContext): Promise<UpdateInfo | null> {
      let lastError: Error | null = null;

      // 1. Primary static feed (has both APK + IPA metadata & sizes)
      try {
        const res = await fetchJsonWithTimeout(latestFeedUrl, {
          headers: { Accept: 'application/json' },
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
          timeoutMs,
        });
        if (!res.ok) {
          throw new Error(`Static release feed returned HTTP ${res.status}`);
        }
        const parsed = parseLatestReleaseFeed(await res.json());
        if (!parsed) {
          throw new Error('Could not parse latest-release.json payload');
        }
        return buildUpdateInfoFromRelease({
          release: parsed,
          currentVersion: ctx.currentVersion,
          platform: ctx.platform,
          channel: ctx.channel,
          providerId: id,
        });
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        lastError = err instanceof Error ? err : new Error(String(err));
      }

      // 2. Secondary static feed (AltStore source manifest — includes release notes & IPA URL)
      try {
        const res = await fetchJsonWithTimeout(altStoreUrl, {
          headers: { Accept: 'application/json' },
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
          timeoutMs,
        });
        if (!res.ok) {
          throw new Error(`AltStore feed returned HTTP ${res.status}`);
        }
        const parsed = parseAltStoreSourceFeed(await res.json());
        if (!parsed) {
          throw new Error('Could not parse altstore-source.json payload');
        }
        return buildUpdateInfoFromRelease({
          release: parsed,
          currentVersion: ctx.currentVersion,
          platform: ctx.platform,
          channel: ctx.channel,
          providerId: id,
        });
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        throw lastError ?? (err instanceof Error ? err : new Error(String(err)));
      }
    },
  };
}

export const staticFeedUpdateProvider: UpdateProvider = createStaticFeedProvider();

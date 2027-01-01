import { DEFAULT_FETCH_TIMEOUT_MS } from '../config';
import { parseSemver } from '../semver';
import type { UpdateCheckContext, UpdateInfo, UpdateProvider } from '../types';
import {
  buildDefaultReleaseTagUrl,
  buildUpdateInfoFromRelease,
  fetchJsonWithTimeout,
  GITHUB_REPO_SLUG,
  isTrustedGitHubUrl,
  sanitizeReleaseNotesSummary,
  staticFeedUpdateProvider,
  type NormalizedReleaseMetadata,
} from './staticFeedProvider';

export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO_SLUG}/releases/latest`;
const RATE_LIMIT_DEFAULT_STICKY_MS = 30 * 60 * 1000;
const RATE_LIMIT_MAX_STICKY_MS = 60 * 60 * 1000;

interface AssetMatch {
  url: string;
  sizeBytes: number | null;
}

function findTrustedReleaseAsset(assets: unknown[], extension: '.apk' | '.ipa'): AssetMatch | null {
  const match = assets.find(
    (item): item is Record<string, unknown> =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>).name === 'string' &&
      ((item as Record<string, unknown>).name as string).toLowerCase().endsWith(extension) &&
      isTrustedGitHubUrl((item as Record<string, unknown>).browser_download_url),
  );
  if (!match) return null;
  return {
    url: (match.browser_download_url as string).trim(),
    sizeBytes: typeof match.size === 'number' && match.size > 0 ? match.size : null,
  };
}

/**
 * Parses a GitHub Releases `/releases/latest` JSON payload into normalized release metadata.
 * Rejects drafts and strips untrusted external download URLs.
 */
export function parseGitHubReleasePayload(payload: unknown): NormalizedReleaseMetadata | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  if (obj.draft === true) return null;

  const tagName = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : '';
  if (!tagName) return null;

  const version = tagName.replace(/^[vV]/, '');
  if (!parseSemver(version)) return null;

  const releaseUrl = isTrustedGitHubUrl(obj.html_url)
    ? obj.html_url.trim()
    : buildDefaultReleaseTagUrl(version);

  const assets = Array.isArray(obj.assets) ? obj.assets : [];
  const apk = findTrustedReleaseAsset(assets, '.apk');
  const ipa = findTrustedReleaseAsset(assets, '.ipa');

  return {
    version,
    releaseUrl,
    apkUrl: apk?.url ?? null,
    apkSizeBytes: apk?.sizeBytes ?? null,
    ipaUrl: ipa?.url ?? null,
    ipaSizeBytes: ipa?.sizeBytes ?? null,
    releaseNotes: sanitizeReleaseNotesSummary(obj.body ?? ''),
    publishedAt: typeof obj.published_at === 'string' && obj.published_at ? obj.published_at : null,
  };
}

export interface GitHubReleaseProviderOptions {
  id?: string;
  apiUrl?: string;
  timeoutMs?: number;
  /** Zero-rate-limit fallback provider invoked transparently on GitHub 403/429/5xx/network failures */
  fallbackProvider?: UpdateProvider | null;
}

let sharedRateLimitedUntil = 0;

export function resetGitHubProviderStateForTests(): void {
  sharedRateLimitedUntil = 0;
}

export function isGitHubApiRateLimited(nowMs = Date.now()): boolean {
  return sharedRateLimitedUntil > nowMs;
}

function recordRateLimitWindow(res: Response, nowMs: number): void {
  const resetHeader = res.headers?.get?.('x-ratelimit-reset');
  const resetSec = resetHeader ? Number(resetHeader) : 0;
  if (Number.isFinite(resetSec) && resetSec * 1000 > nowMs) {
    sharedRateLimitedUntil = Math.min(resetSec * 1000, nowMs + RATE_LIMIT_MAX_STICKY_MS);
  } else {
    sharedRateLimitedUntil = nowMs + RATE_LIMIT_DEFAULT_STICKY_MS;
  }
}

/**
 * Primary sideload/web update provider:
 * 1. Queries GitHub Releases API (`releases/latest`) for zero-lag release notes & asset metadata.
 * 2. Transparently fails over to our zero-rate-limit CDN feed (`cmwang.dev/minptt/latest-release.json`)
 *    whenever GitHub returns HTTP 403/429 (e.g. carrier 5G CGNAT),
 *    5xx, timeout, or network failure.
 */
export function createGitHubReleaseProvider(
  options: GitHubReleaseProviderOptions = {},
): UpdateProvider {
  const id = options.id ?? 'github-release';
  const apiUrl = options.apiUrl ?? GITHUB_LATEST_RELEASE_API;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const fallbackProvider =
    options.fallbackProvider === undefined ? staticFeedUpdateProvider : options.fallbackProvider;

  return {
    id,
    supportsAutoCheck: true,
    async checkForUpdate(ctx: UpdateCheckContext): Promise<UpdateInfo | null> {
      const nowMs = ctx.nowMs ?? Date.now();

      // Skip GitHub API directly during active rate-limit window if fallback CDN is available
      if (fallbackProvider && sharedRateLimitedUntil > nowMs) {
        return fallbackProvider.checkForUpdate(ctx);
      }

      try {
        const res = await fetchJsonWithTimeout(apiUrl, {
          headers: { Accept: 'application/vnd.github+json' },
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
          timeoutMs,
        });

        if (res.status === 403 || res.status === 429) {
          recordRateLimitWindow(res, nowMs);
          throw new Error(`GitHub API rate limited (HTTP ${res.status})`);
        }

        if (!res.ok) {
          throw new Error(`GitHub release check failed (HTTP ${res.status})`);
        }

        const parsed = parseGitHubReleasePayload(await res.json());
        if (!parsed) {
          throw new Error('Could not parse GitHub latest release payload');
        }

        return buildUpdateInfoFromRelease({
          release: parsed,
          currentVersion: ctx.currentVersion,
          platform: ctx.platform,
          channel: ctx.channel,
          providerId: id,
        });
      } catch (primaryErr) {
        if (ctx.signal?.aborted) {
          throw primaryErr;
        }
        if (fallbackProvider) {
          try {
            return await fallbackProvider.checkForUpdate(ctx);
          } catch {
            // Preserve the primary error when both primary and fallback fail
          }
        }
        throw primaryErr;
      }
    },
  };
}

export const githubReleaseUpdateProvider: UpdateProvider = createGitHubReleaseProvider();

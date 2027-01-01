// Fetches published GitHub Releases metadata and writes `latest-release.json`
// so `scripts/build-site.mjs` can bake the latest direct APK / IPA download URLs
// and version badges into the landing page at build time, and the sideload in-app
// update checker can fail over to a zero-rate-limit static CDN feed.
//
// Usage:
//   node scripts/fetch-latest-release.mjs [outputPath]
//
// Environment variables:
//   GITHUB_TOKEN / GH_TOKEN  Optional token for authenticated GitHub API requests in CI
//   RELEASE_REPO             Override repository (default: chiehmin/minptt)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REPO = 'chiehmin/minptt';

function formatIsoDate(value) {
  const ts = value ? Date.parse(String(value)) : Date.now();
  const safeTs = Number.isFinite(ts) ? ts : Date.now();
  return new Date(safeTs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function parseReleaseTimestamp(value) {
  const ts = Date.parse(String(value ?? ''));
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * Strips leading `v` and any prerelease suffix so tags normalize to `MAJOR.MINOR.PATCH`.
 */
export function normalizeSemver(tagOrVersion) {
  const raw = String(tagOrVersion ?? '').trim().replace(/^v/i, '');
  const match = raw.match(/^(\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

/**
 * Strips basic Markdown syntax from GitHub Release notes for plain-text consumers.
 */
export function sanitizeReleaseNotes(markdown) {
  const raw = String(markdown ?? '').trim();
  if (!raw) return '';
  const cleaned = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned.length > 1800 ? `${cleaned.slice(0, 1797).trimEnd()}...` : cleaned;
}

function normalizeRepoSlug(repo) {
  const trimmed = String(repo ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(trimmed)) return null;
  const [owner, name] = trimmed.split('/');
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  return trimmed;
}

function isTrustedRepoUrl(url, repo) {
  const normalizedRepo = normalizeRepoSlug(repo);
  if (!normalizedRepo || typeof url !== 'string' || !url || url.includes('\\') || /["'<>\s]/.test(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'github.com' ||
      parsed.username ||
      parsed.password ||
      parsed.port
    ) {
      return false;
    }
    const segments = parsed.pathname.split('/');
    for (const seg of segments) {
      const decoded = decodeURIComponent(seg);
      if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
        return false;
      }
    }
    return parsed.pathname.toLowerCase().startsWith(`/${normalizedRepo.toLowerCase()}/`);
  } catch {
    return false;
  }
}

/**
 * Picks the `.ipa` asset from a GitHub Release's asset list.
 */
export function findIpaAsset(assets, repo = DEFAULT_REPO) {
  if (!Array.isArray(assets)) return null;
  return (
    assets.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.ipa') &&
        isTrustedRepoUrl(a.browser_download_url, repo),
    ) ?? null
  );
}

/**
 * Picks the `.apk` asset from a GitHub Release's asset list.
 */
export function findApkAsset(assets, repo = DEFAULT_REPO) {
  if (!Array.isArray(assets)) return null;
  return (
    assets.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.apk') &&
        isTrustedRepoUrl(a.browser_download_url, repo),
    ) ?? null
  );
}

function compareSemverDesc(aVer, bVer) {
  const parse = (v) =>
    String(v || '0.0.0')
      .replace(/^[vV]/, '')
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(aVer);
  const pb = parse(bVer);
  for (let i = 0; i < 3; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Extracts direct download URLs for the latest published Android APK and iOS IPA
 * from GitHub Releases (preferring stable releases over prereleases).
 */
export function extractLatestReleaseMeta(releases, repo = DEFAULT_REPO) {
  const safeRepo = normalizeRepoSlug(repo) ?? DEFAULT_REPO;
  const published = (Array.isArray(releases) ? releases : [])
    .filter((rel) => rel && !rel.draft)
    .map((rel) => {
      const version = normalizeSemver(rel.tag_name || rel.name);
      if (!version) return null;
      const rawDate = rel.published_at || rel.created_at || '';
      const date = rawDate ? formatIsoDate(rawDate) : '';
      const tag = String(rel.tag_name || `v${version}`);
      const apk = findApkAsset(rel.assets, safeRepo);
      const ipa = findIpaAsset(rel.assets, safeRepo);
      return {
        prerelease: Boolean(rel.prerelease),
        version,
        tag,
        publishedAt: date,
        releaseUrl: isTrustedRepoUrl(rel.html_url, safeRepo)
          ? rel.html_url
          : `https://github.com/${safeRepo}/releases/tag/${encodeURIComponent(tag)}`,
        releaseNotes: sanitizeReleaseNotes(rel.body),
        apk,
        ipa,
      };
    })
    .filter(Boolean);

  const stable = published.filter((r) => !r.prerelease);
  const pool = stable.length > 0 ? stable : published;
  pool.sort(
    (a, b) =>
      compareSemverDesc(a.version, b.version) ||
      parseReleaseTimestamp(b.publishedAt) - parseReleaseTimestamp(a.publishedAt),
  );

  const latestApkRel = pool.find((r) => r.apk) ?? null;
  const latestIpaRel = pool.find((r) => r.ipa) ?? null;
  const primary = latestApkRel ?? latestIpaRel ?? pool[0] ?? null;

  return {
    version: primary?.version ?? null,
    tag: primary?.tag ?? null,
    publishedAt: primary?.publishedAt ?? null,
    releaseUrl: primary?.releaseUrl ?? `https://github.com/${safeRepo}/releases/latest`,
    releaseNotes: primary?.releaseNotes ?? '',
    apkUrl: latestApkRel?.apk?.browser_download_url ?? null,
    apkName: latestApkRel?.apk?.name ?? null,
    apkVersion: latestApkRel?.version ?? null,
    apkSizeBytes: latestApkRel?.apk ? Number(latestApkRel.apk.size) || null : null,
    ipaUrl: latestIpaRel?.ipa?.browser_download_url ?? null,
    ipaName: latestIpaRel?.ipa?.name ?? null,
    ipaVersion: latestIpaRel?.version ?? null,
    ipaSizeBytes: latestIpaRel?.ipa ? Number(latestIpaRel.ipa.size) || null : null,
  };
}

async function fetchReleasesWithRetry(fetchImpl, repo, token, maxAttempts = 3) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MinPtt-Site-Builder',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const url = `https://api.github.com/repos/${repo}/releases?per_page=100`;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15_000) : null;
    try {
      const res = await fetchImpl(url, { headers, signal: controller?.signal });
      if (!res.ok) {
        throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        throw new Error('GitHub Releases API returned a non-array payload');
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('Failed to fetch GitHub Releases');
}

/**
 * Fetches releases from GitHub REST API and writes `latest-release.json` when `outputPath` is set.
 * In CI (`CI=true` or `options.strict=true`), fails non-zero if GitHub Releases cannot be reached
 * so a transient API error never publishes stale/empty download metadata.
 */
export async function fetchLatestReleaseMeta(options = {}) {
  const repo = options.repo || process.env.RELEASE_REPO || DEFAULT_REPO;
  const token = options.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const strict =
    typeof options.strict === 'boolean'
      ? options.strict
      : process.env.CI === 'true' || process.env.CI === '1';
  const maxAttempts = options.maxAttempts ?? (strict ? 3 : 2);

  let releases = [];
  try {
    releases = await fetchReleasesWithRetry(fetchImpl, repo, token, maxAttempts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (strict) {
      throw new Error(
        `[latest-release] Aborting deploy: failed to fetch GitHub Releases for ${repo} (${msg}). Refusing to publish empty latest-release.json.`,
      );
    }
    console.warn(
      `[latest-release] Warning: could not fetch GitHub Releases (${msg}); falling back to releases/latest (non-CI local build).`,
    );
  }

  const latestRelease = extractLatestReleaseMeta(releases, repo);
  if (options.outputPath) {
    mkdirSync(dirname(options.outputPath), { recursive: true });
    writeFileSync(options.outputPath, `${JSON.stringify(latestRelease, null, 2)}\n`, 'utf8');
  }

  console.log(
    `Resolved latest release metadata (version: ${latestRelease.version ?? 'none'}, apk: ${latestRelease.apkName ?? 'none'}, ipa: ${latestRelease.ipaName ?? 'none'}).`,
  );
  return latestRelease;
}

const isCliEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const outArg = process.argv[2] ? resolve(process.argv[2]) : join(root, '_site/latest-release.json');
  await fetchLatestReleaseMeta({ outputPath: outArg });
}

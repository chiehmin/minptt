// Generates AltStore source manifests (`altstore-source.json`, `altstore-nightly-source.json`)
// and Obtainium import configs (`obtainium-stable.json`, `obtainium-nightly.json`)
// from published GitHub Releases containing Android `.apk` and unsigned ARM64 `.ipa` assets.
//
// Usage:
//   node scripts/generate-altstore-source.mjs [outputPath]
//   node scripts/generate-altstore-source.mjs --nightly [outputPath] --version 0.1.0 --build-version 12 --ipa-size 12345 --sha abcdef0
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REPO = 'chiehmin/minptt';
export const SITE_BASE_URL = 'https://cmwang.dev/minptt';
export const SOURCE_URL = `${SITE_BASE_URL}/altstore-source.json`;
export const NIGHTLY_SOURCE_URL = `${SITE_BASE_URL}/altstore-nightly-source.json`;
export const OBTAINIUM_STABLE_JSON_URL = `${SITE_BASE_URL}/obtainium-stable.json`;
export const OBTAINIUM_NIGHTLY_JSON_URL = `${SITE_BASE_URL}/obtainium-nightly.json`;
export const BUNDLE_ID = 'dev.cmwang.minptt';
export const MIN_OS_VERSION = '15.0';
export const IPHONE_SCREENSHOT_WIDTH = 828;
export const IPHONE_SCREENSHOT_HEIGHT = 1620;
export const CAMERA_USAGE_DESCRIPTION =
  '允許 MinPtt 使用相機拍攝照片，以便插入文章或推文。';
export const PHOTO_LIBRARY_USAGE_DESCRIPTION =
  '允許 MinPtt 存取您的照片圖庫，以便選擇圖片插入文章或推文。';
export const PHOTO_LIBRARY_ADD_USAGE_DESCRIPTION =
  '允許 MinPtt 將圖片儲存至您的照片圖庫。';
export const IOS_PRIVACY_DESCRIPTIONS = {
  NSCameraUsageDescription: CAMERA_USAGE_DESCRIPTION,
  NSPhotoLibraryUsageDescription: PHOTO_LIBRARY_USAGE_DESCRIPTION,
  NSPhotoLibraryAddUsageDescription: PHOTO_LIBRARY_ADD_USAGE_DESCRIPTION,
};

/**
 * Formats a date/ISO timestamp as strict RFC 3339 without fractional seconds
 * (`YYYY-MM-DDTHH:MM:SSZ`) for AltStore Classic compatibility.
 */
export function formatAltStoreIsoDate(value) {
  const ts = value ? Date.parse(String(value)) : Date.now();
  const safeTs = Number.isFinite(ts) ? ts : Date.now();
  return new Date(safeTs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function normalizeIosVersion(tagOrVersion) {
  const raw = String(tagOrVersion ?? '').trim().replace(/^v/i, '');
  const match = raw.match(/^(\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

function parseReleaseTimestamp(value) {
  const ts = Date.parse(String(value ?? ''));
  return Number.isFinite(ts) ? ts : 0;
}

export function sanitizeReleaseNotes(markdown, fallbackVersion) {
  const raw = String(markdown ?? '').trim();
  if (!raw) return `MinPtt v${fallbackVersion} 正式發佈。`;
  const cleaned = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned) return `MinPtt v${fallbackVersion} 正式發佈。`;
  return cleaned.length > 1800 ? `${cleaned.slice(0, 1797).trimEnd()}...` : cleaned;
}

export function findIpaAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return (
    assets.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.ipa') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://github.com/'),
    ) ?? null
  );
}

export function findApkAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return (
    assets.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.apk') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://github.com/'),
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

export function buildObtainiumAppConfig({ nightly = false, repo = DEFAULT_REPO } = {}) {
  const additionalSettings = nightly
    ? {
        includePrereleases: true,
        fallbackToOlderReleases: true,
        filterReleaseTitlesByRegEx: '^Nightly Preview',
        releaseTitleAsVersion: true,
        versionExtractionRegEx: '[0-9]+\\.[0-9]+\\.[0-9]+-nightly\\+[0-9]+',
        versionDetection: true,
        refreshBeforeDownload: true,
        apkFilterRegEx: 'minptt-nightly-android\\.apk$',
      }
    : {
        includePrereleases: false,
        fallbackToOlderReleases: true,
        apkFilterRegEx: 'minptt-[0-9]+\\.[0-9]+\\.[0-9]+-android\\.apk$',
      };

  return {
    id: BUNDLE_ID,
    url: `https://github.com/${repo}`,
    author: repo.split('/')[0] || 'chiehmin',
    name: nightly ? 'MinPtt Nightly' : 'MinPtt',
    additionalSettings: JSON.stringify(additionalSettings),
  };
}

export function buildObtainiumExportJson(options = {}) {
  return {
    apps: [buildObtainiumAppConfig(options)],
  };
}

export function extractLatestReleaseMeta(releases, repo = DEFAULT_REPO) {
  const published = (Array.isArray(releases) ? releases : [])
    .filter((rel) => rel && !rel.draft)
    .map((rel) => {
      const version = normalizeIosVersion(rel.tag_name || rel.name);
      if (!version) return null;
      const rawDate = rel.published_at || rel.created_at || '';
      const date = rawDate ? formatAltStoreIsoDate(rawDate) : '';
      const apk = findApkAsset(rel.assets);
      const ipa = findIpaAsset(rel.assets);
      return {
        prerelease: Boolean(rel.prerelease),
        version,
        tag: String(rel.tag_name || `v${version}`),
        publishedAt: date,
        releaseUrl:
          typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/')
            ? rel.html_url
            : `https://github.com/${repo}/releases/tag/${rel.tag_name}`,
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
    releaseUrl: primary?.releaseUrl ?? `https://github.com/${repo}/releases/latest`,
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

export function buildAltStoreSource(releases, repo = DEFAULT_REPO) {
  const validReleases = (Array.isArray(releases) ? releases : [])
    .filter((rel) => rel && !rel.draft)
    .map((rel) => {
      const ipa = findIpaAsset(rel.assets);
      const version = normalizeIosVersion(rel.tag_name || rel.name);
      if (!ipa || !version) return null;
      const rawDate = rel.published_at || rel.created_at || '';
      const date = rawDate ? formatAltStoreIsoDate(rawDate) : '';
      return {
        prerelease: Boolean(rel.prerelease),
        version,
        date,
        localizedDescription: sanitizeReleaseNotes(rel.body, version),
        downloadURL: ipa.browser_download_url,
        size: Number(ipa.size) || 0,
        minOSVersion: MIN_OS_VERSION,
        releaseUrl:
          typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/')
            ? rel.html_url
            : `https://github.com/${repo}/releases/tag/${rel.tag_name}`,
      };
    })
    .filter(Boolean);

  const stable = validReleases.filter((r) => !r.prerelease);
  const chosen = stable.length > 0 ? stable : validReleases;

  chosen.sort(
    (a, b) =>
      compareSemverDesc(a.version, b.version) ||
      parseReleaseTimestamp(b.date) - parseReleaseTimestamp(a.date),
  );
  const seenVersions = new Set();
  const versions = [];
  for (const item of chosen) {
    if (seenVersions.has(item.version)) continue;
    seenVersions.add(item.version);
    versions.push({
      version: item.version,
      date: item.date,
      localizedDescription: item.localizedDescription,
      downloadURL: item.downloadURL,
      size: item.size,
      minOSVersion: item.minOSVersion,
    });
  }

  const latest = versions[0] ?? null;

  const appEntry = {
    name: 'MinPtt',
    bundleIdentifier: BUNDLE_ID,
    developerName: 'Chieh-Min Wang',
    subtitle: '零廣告、單一獨立、零伺服器直連 PTT 客戶端',
    localizedDescription:
      '純淨無廣告的開源 PTT 客戶端，單一 App 直接連線批踢踢官方伺服器，完全不需要任何中繼主機。\n\n' +
      '• 零伺服器直連：原生直連 www.ptt.cc 與 wss://ws.ptt.cc/bbs，帳密儲存於 iOS Keychain 並支援靜默自動登入\n' +
      '• 全站／最愛熱門文章聚合：支援 6h / 24h / 3天時間篩選與文章縮圖預覽\n' +
      '• 現代化閱讀器：自動分類快篩、同標題串追劇、本文＋推文集中相冊燈箱、Live 15 秒追文與一鍵直達底部看最新推文\n' +
      '• 完整互動：#AID 即時推／噓／→（長推文自動分段）、推文 ID 快捷選單、看板發文／回文（草稿自動保存）與 PTT 站內信箱\n' +
      '• 跨裝置與主題：支援 iPhone 單欄／iPad 雙欄、iOS 動態字級、最近 100 篇瀏覽紀錄、#AID／網址直達，以及暗黑／OLED／高對比淺色三主題\n\n' +
      '100% 開源（MIT），免付費 Apple Developer 帳號即可透過 AltStore 側載使用。',
    iconURL: `${SITE_BASE_URL}/icon-512.png`,
    tintColor: '#10b981',
    category: 'social',
    screenshotURLs: [
      `${SITE_BASE_URL}/screenshots/mobile-list.png`,
      `${SITE_BASE_URL}/screenshots/mobile-reader-dark.png`,
      `${SITE_BASE_URL}/screenshots/mobile-reader-light.png`,
      `${SITE_BASE_URL}/screenshots/mobile-boards.png`,
    ],
    screenshots: {
      iphone: [
        {
          imageURL: `${SITE_BASE_URL}/screenshots/mobile-list.png`,
          width: IPHONE_SCREENSHOT_WIDTH,
          height: IPHONE_SCREENSHOT_HEIGHT,
        },
        {
          imageURL: `${SITE_BASE_URL}/screenshots/mobile-reader-dark.png`,
          width: IPHONE_SCREENSHOT_WIDTH,
          height: IPHONE_SCREENSHOT_HEIGHT,
        },
        {
          imageURL: `${SITE_BASE_URL}/screenshots/mobile-reader-light.png`,
          width: IPHONE_SCREENSHOT_WIDTH,
          height: IPHONE_SCREENSHOT_HEIGHT,
        },
        {
          imageURL: `${SITE_BASE_URL}/screenshots/mobile-boards.png`,
          width: IPHONE_SCREENSHOT_WIDTH,
          height: IPHONE_SCREENSHOT_HEIGHT,
        },
      ],
    },
    ...(latest
      ? {
          version: latest.version,
          versionDate: latest.date,
          versionDescription: latest.localizedDescription,
          downloadURL: latest.downloadURL,
          size: latest.size,
        }
      : {}),
    versions,
    appPermissions: {
      entitlements: [],
      privacy: { ...IOS_PRIVACY_DESCRIPTIONS },
    },
  };

  const news = latest
    ? [
        {
          title: `MinPtt v${latest.version} 已發佈`,
          identifier: `minptt-release-${latest.version}`,
          caption: '點擊即可於 AltStore 直接安裝或更新。',
          date: latest.date,
          tintColor: '#10b981',
          imageURL: `${SITE_BASE_URL}/og-image.png`,
          notify: true,
          appID: BUNDLE_ID,
          url: chosen[0]?.releaseUrl ?? `https://github.com/${repo}/releases/latest`,
        },
      ]
    : [];

  return {
    name: 'MinPtt',
    identifier: `${BUNDLE_ID}.source`,
    sourceURL: SOURCE_URL,
    subtitle: '零廣告、開源、零伺服器直連 PTT iOS App',
    description:
      'MinPtt 官方 AltStore 軟體源。訂閱一次即可在 iPhone / iPad 安裝並自動接收最新版更新。',
    iconURL: `${SITE_BASE_URL}/icon-512.png`,
    headerURL: `${SITE_BASE_URL}/og-image.png`,
    website: `${SITE_BASE_URL}/`,
    tintColor: '#10b981',
    featuredApps: [BUNDLE_ID],
    apps: [appEntry],
    news,
  };
}

export function buildNightlyAltStoreSource({
  version,
  buildVersion,
  ipaSize,
  ipaAssetName,
  sha = '',
  refName = 'main',
  date = new Date().toISOString(),
  repo = DEFAULT_REPO,
  sourceUrl = NIGHTLY_SOURCE_URL,
}) {
  const normalizedVersion = normalizeIosVersion(version) || '0.1.0';
  const normalizedBuild = String(buildVersion ?? '1').replace(/[^0-9]/g, '') || '1';
  const shortSha = String(sha ?? '').trim().slice(0, 7);
  const cleanRef = String(refName ?? 'main').trim() || 'main';
  const cleanDate = formatAltStoreIsoDate(date);
  const assetName = String(ipaAssetName ?? '').trim() || 'minptt-nightly-ios-unsigned.ipa';
  const cacheBuster = shortSha
    ? `build=${normalizedBuild}&sha=${shortSha}`
    : `build=${normalizedBuild}`;
  const downloadURL = `https://github.com/${repo}/releases/download/nightly/${assetName}?${cacheBuster}`;
  const releaseUrl = `https://github.com/${repo}/releases/tag/nightly`;
  const localizedDescription = [
    `Nightly Preview 預覽版，建置自 ${cleanRef}${shortSha ? ` (${shortSha})` : ''} · build #${normalizedBuild}。`,
    '與正式版共用相同的 Bundle ID (dev.cmwang.minptt)，更新可直接覆蓋安裝並保留最愛、書籤與黑名單設定。',
  ].join('\n');

  const versionEntry = {
    version: normalizedVersion,
    buildVersion: normalizedBuild,
    date: cleanDate,
    localizedDescription,
    downloadURL,
    size: Number(ipaSize) || 0,
    minOSVersion: MIN_OS_VERSION,
  };

  return {
    name: 'MinPtt (Nightly)',
    identifier: `${BUNDLE_ID}.source.nightly`,
    sourceURL: sourceUrl || NIGHTLY_SOURCE_URL,
    subtitle: 'MinPtt 每日測試預覽通道（搶先體驗最新功能）',
    description:
      'MinPtt Nightly 軟體源。在 AltStore 下拉更新即可取得 main 分支最新未簽章 iOS 預覽版。',
    iconURL: `${SITE_BASE_URL}/icon-512.png`,
    headerURL: `${SITE_BASE_URL}/og-image.png`,
    website: `${SITE_BASE_URL}/`,
    tintColor: '#f59e0b',
    featuredApps: [BUNDLE_ID],
    apps: [
      {
        name: 'MinPtt (Nightly)',
        bundleIdentifier: BUNDLE_ID,
        developerName: 'Chieh-Min Wang',
        subtitle: 'Pre-release Nightly — 零廣告單一獨立 PTT App',
        localizedDescription:
          'MinPtt 預覽測試通道。\n\n與正式版共用相同 Bundle ID (dev.cmwang.minptt)，不額外佔用免費 Apple ID 的 App ID 名額。',
        iconURL: `${SITE_BASE_URL}/icon-512.png`,
        tintColor: '#f59e0b',
        category: 'social',
        screenshotURLs: [
          `${SITE_BASE_URL}/screenshots/mobile-list.png`,
          `${SITE_BASE_URL}/screenshots/mobile-reader-dark.png`,
          `${SITE_BASE_URL}/screenshots/mobile-reader-light.png`,
          `${SITE_BASE_URL}/screenshots/mobile-boards.png`,
        ],
        screenshots: {
          iphone: [
            {
              imageURL: `${SITE_BASE_URL}/screenshots/mobile-list.png`,
              width: IPHONE_SCREENSHOT_WIDTH,
              height: IPHONE_SCREENSHOT_HEIGHT,
            },
            {
              imageURL: `${SITE_BASE_URL}/screenshots/mobile-reader-dark.png`,
              width: IPHONE_SCREENSHOT_WIDTH,
              height: IPHONE_SCREENSHOT_HEIGHT,
            },
            {
              imageURL: `${SITE_BASE_URL}/screenshots/mobile-reader-light.png`,
              width: IPHONE_SCREENSHOT_WIDTH,
              height: IPHONE_SCREENSHOT_HEIGHT,
            },
            {
              imageURL: `${SITE_BASE_URL}/screenshots/mobile-boards.png`,
              width: IPHONE_SCREENSHOT_WIDTH,
              height: IPHONE_SCREENSHOT_HEIGHT,
            },
          ],
        },
        version: versionEntry.version,
        buildVersion: versionEntry.buildVersion,
        versionDate: versionEntry.date,
        versionDescription: versionEntry.localizedDescription,
        downloadURL: versionEntry.downloadURL,
        size: versionEntry.size,
        versions: [versionEntry],
        appPermissions: {
          entitlements: [],
          privacy: { ...IOS_PRIVACY_DESCRIPTIONS },
        },
      },
    ],
    news: [
      {
        title: `MinPtt Nightly #${normalizedBuild}${shortSha ? ` (${shortSha})` : ''}`,
        identifier: `minptt-nightly-${normalizedBuild}`,
        caption: '在 AltStore 下拉重整即可安裝最新預覽版。',
        date: cleanDate,
        tintColor: '#f59e0b',
        imageURL: `${SITE_BASE_URL}/og-image.png`,
        notify: true,
        appID: BUNDLE_ID,
        url: releaseUrl,
      },
    ],
  };
}

export function buildNightlyAltStoreSourceFromReleases(
  releases,
  { repo = DEFAULT_REPO, fallbackVersion = '0.1.0' } = {},
) {
  const list = Array.isArray(releases) ? releases : [];
  const nightlyRel = list.find((r) => r && !r.draft && String(r.tag_name ?? '') === 'nightly');
  if (!nightlyRel) return null;

  const title = String(nightlyRel.name ?? '');
  const body = String(nightlyRel.body ?? '');
  const titleVerMatch = title.match(/v?(\d+\.\d+\.\d+)-nightly\+(\d+)/i);
  const bodyVerMatch = body.match(/v?(\d+\.\d+\.\d+)-nightly\+(\d+)(?:\.([0-9a-f]{7,}))?/i);
  const runMatch = body.match(/run #(\d+)/i);
  const shaMatch =
    bodyVerMatch?.[3] ||
    title.match(/[·(]\s*([0-9a-f]{7,})\s*\)/i)?.[1] ||
    body.match(/`([0-9a-f]{7,})`/)?.[1] ||
    '';

  const version = titleVerMatch?.[1] || bodyVerMatch?.[1] || fallbackVersion;
  const buildVersion = titleVerMatch?.[2] || bodyVerMatch?.[2] || runMatch?.[1] || '1';

  const assets = Array.isArray(nightlyRel.assets) ? nightlyRel.assets : [];
  const isValidIpaAsset = (a) =>
    Boolean(
      a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.ipa') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://github.com/'),
    );
  const pinnedAssetName = `minptt-nightly-${buildVersion}-ios-unsigned.ipa`;
  const ipa =
    assets.find((a) => isValidIpaAsset(a) && a.name === pinnedAssetName) ??
    assets.find((a) => isValidIpaAsset(a) && a.name === 'minptt-nightly-ios-unsigned.ipa') ??
    findIpaAsset(assets);
  if (!ipa) return null;

  const date =
    ipa.updated_at || nightlyRel.published_at || nightlyRel.created_at || new Date().toISOString();

  return buildNightlyAltStoreSource({
    version,
    buildVersion,
    ipaSize: Number(ipa.size) || 0,
    ipaAssetName: ipa.name,
    sha: shaMatch,
    refName: 'main',
    date,
    repo,
    sourceUrl: NIGHTLY_SOURCE_URL,
  });
}

const GITHUB_API_ORIGIN = 'https://api.github.com';
const RELEASES_PER_PAGE = 100;
const MAX_RELEASE_PAGES = 50;

export function parseNextLinkUrl(linkHeader) {
  if (typeof linkHeader !== 'string' || !linkHeader.trim()) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*(.*)/);
    if (!match) continue;
    const url = match[1].trim();
    const params = match[2];
    if (/(?:^|;)\s*rel="?next"?(?:\s*;|$)/i.test(params)) {
      return url.startsWith(`${GITHUB_API_ORIGIN}/`) ? url : null;
    }
  }
  return null;
}

async function fetchJsonPageWithRetry(fetchImpl, url, token, maxAttempts = 3) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MinPtt-AltStore-Generator',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15_000) : null;
    try {
      const res = await fetchImpl(url, { headers, signal: controller?.signal });
      if (res.status === 404) return { data: null, linkHeader: null };
      if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);
      const linkHeader = typeof res.headers?.get === 'function' ? res.headers.get('link') : null;
      return { data: await res.json(), linkHeader };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) await new Promise((r) => setTimeout(r, attempt * 1000));
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('GitHub API request failed');
}

async function fetchJsonWithRetry(fetchImpl, url, token, maxAttempts = 3) {
  const { data } = await fetchJsonPageWithRetry(fetchImpl, url, token, maxAttempts);
  return data;
}

export async function fetchAllGitHubReleases(
  fetchImpl,
  repo,
  token,
  { maxAttempts = 3, maxPages = MAX_RELEASE_PAGES } = {},
) {
  const allReleases = [];
  const visited = new Set();
  let page = 1;
  let nextUrl = `${GITHUB_API_ORIGIN}/repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=1`;

  while (nextUrl && page <= maxPages && !visited.has(nextUrl)) {
    visited.add(nextUrl);
    const { data, linkHeader } = await fetchJsonPageWithRetry(fetchImpl, nextUrl, token, maxAttempts);
    if (!Array.isArray(data) || data.length === 0) break;
    allReleases.push(...data);

    if (linkHeader !== null && linkHeader !== undefined && String(linkHeader).trim() !== '') {
      nextUrl = parseNextLinkUrl(linkHeader);
    } else if (data.length >= RELEASES_PER_PAGE) {
      nextUrl = `${GITHUB_API_ORIGIN}/repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page + 1}`;
    } else {
      nextUrl = null;
    }
    page += 1;
  }

  return allReleases;
}

export async function generateAltStoreSourceFile(outputPath, options = {}) {
  const repo = options.repo || process.env.ALTSTORE_REPO || DEFAULT_REPO;
  const token = options.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const strict =
    typeof options.strict === 'boolean'
      ? options.strict
      : process.env.CI === 'true' || process.env.CI === '1';

  let releases = [];
  try {
    releases = await fetchAllGitHubReleases(fetchImpl, repo, token, {
      maxAttempts: strict ? 3 : 2,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (strict) {
      throw new Error(`[altstore-source] Failed to fetch releases for ${repo}: ${msg}`);
    }
    console.warn(`[altstore-source] Warning: ${msg}`);
  }

  const manifest = buildAltStoreSource(releases, repo);
  const latestRelease = extractLatestReleaseMeta(releases, repo);

  let nightlyPool = releases;
  if (
    options.nightlyOutputPath &&
    !releases.some((r) => r && !r.draft && String(r.tag_name ?? '') === 'nightly')
  ) {
    try {
      const directNightly = await fetchJsonWithRetry(
        fetchImpl,
        `https://api.github.com/repos/${repo}/releases/tags/nightly`,
        token,
        strict ? 3 : 2,
      );
      if (directNightly && typeof directNightly === 'object') {
        nightlyPool = [...releases, directNightly];
      }
    } catch (err) {
      console.warn(`[altstore-source] Nightly fetch warning: ${err}`);
    }
  }

  const nightlyManifest = buildNightlyAltStoreSourceFromReleases(nightlyPool, {
    repo,
    fallbackVersion: latestRelease.version || '0.1.0',
  });

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  if (options.nightlyOutputPath && nightlyManifest) {
    mkdirSync(dirname(options.nightlyOutputPath), { recursive: true });
    writeFileSync(
      options.nightlyOutputPath,
      `${JSON.stringify(nightlyManifest, null, 2)}\n`,
      'utf8',
    );
  }
  if (options.latestReleaseOutputPath) {
    mkdirSync(dirname(options.latestReleaseOutputPath), { recursive: true });
    writeFileSync(
      options.latestReleaseOutputPath,
      `${JSON.stringify(latestRelease, null, 2)}\n`,
      'utf8',
    );
  }

  const count = manifest.apps[0]?.versions?.length ?? 0;
  const latestVer = manifest.apps[0]?.versions?.[0]?.version ?? 'none yet';
  console.log(
    `Generated ${outputPath} (${count} iOS IPA version(s), latest: ${latestVer}, apk: ${latestRelease.apkName ?? 'none'}).`,
  );
  return { manifest, latestRelease, nightlyManifest };
}

const isCliEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  if (args[0] === '--nightly') {
    const outPath =
      args[1] && !args[1].startsWith('-')
        ? resolve(args[1])
        : join(root, 'nightly-assets/altstore-nightly-source.json');
    const getFlag = (name) => {
      const idx = args.indexOf(name);
      return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
    };
    const manifest = buildNightlyAltStoreSource({
      version: getFlag('--version') || '0.1.0',
      buildVersion: getFlag('--build-version') || '1',
      ipaSize: Number(getFlag('--ipa-size') || '0'),
      ipaAssetName: getFlag('--ipa-asset') || undefined,
      sha: getFlag('--sha'),
      refName: getFlag('--ref') || 'main',
      repo: getFlag('--repo') || process.env.ALTSTORE_REPO || DEFAULT_REPO,
    });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(
      `Generated Nightly AltStore source at ${outPath} (v${manifest.apps[0].version} build ${manifest.apps[0].buildVersion}, ${manifest.apps[0].size} bytes).`,
    );
  } else {
    const outArg = args[0] ? resolve(args[0]) : join(root, '_site/altstore-source.json');
    await generateAltStoreSourceFile(outArg);
  }
}

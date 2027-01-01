import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractLatestReleaseMeta,
  fetchLatestReleaseMeta,
  normalizeSemver,
  sanitizeReleaseNotes,
} from './fetch-latest-release.mjs';

describe('Latest GitHub release metadata helper', () => {
  it('normalizes semver tags to MAJOR.MINOR.PATCH', () => {
    expect(normalizeSemver('v0.5.18')).toBe('0.5.18');
    expect(normalizeSemver('0.6.0-rc.1')).toBe('0.6.0');
    expect(normalizeSemver('nightly')).toBeNull();
  });

  it('sanitizes markdown release notes into clean plain text', () => {
    expect(
      sanitizeReleaseNotes('## 更新\r\n- 修正 **推文** 與 `key` ([PR](https://example.com)) ![img](https://example.com/a.png)'),
    ).toBe('更新\n- 修正 推文 與 key (PR)');
    expect(sanitizeReleaseNotes('')).toBe('');
  });

  it('extracts latest stable Android APK and iOS IPA direct download links while ignoring drafts and prereleases', () => {
    const meta = extractLatestReleaseMeta([
      {
        tag_name: 'v0.5.17',
        draft: false,
        prerelease: false,
        published_at: '2026-12-30T15:30:00Z',
        html_url: 'https://github.com/chiehmin/minptt/releases/tag/v0.5.17',
        body: '## 舊版',
        assets: [
          {
            name: 'minptt-0.5.17-android.apk',
            size: 24_000_000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.17/minptt-0.5.17-android.apk',
          },
          {
            name: 'minptt-0.5.17-ios-unsigned.ipa',
            size: 3_800_000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.17/minptt-0.5.17-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.5.18',
        draft: false,
        prerelease: false,
        published_at: '2026-12-31T07:00:00Z',
        html_url: 'https://github.com/chiehmin/minptt/releases/tag/v0.5.18',
        body: '### 新增\n- 最佳化 **閱讀體驗**',
        assets: [
          {
            name: 'minptt-0.5.18-android.apk',
            size: 25_100_000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.18/minptt-0.5.18-android.apk',
          },
          {
            name: 'minptt-0.5.18-ios-unsigned.ipa',
            size: 3_900_000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.18/minptt-0.5.18-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.5.19',
        draft: true,
        prerelease: false,
        published_at: '2027-01-01T00:00:00Z',
        assets: [
          {
            name: 'minptt-0.5.19-ios-unsigned.ipa',
            size: 4_000_000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.19/minptt-0.5.19-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.6.0-rc.1',
        draft: false,
        prerelease: true,
        published_at: '2027-01-01T01:00:00Z',
        assets: [
          {
            name: 'minptt-0.6.0-rc.1-android.apk',
            size: 26_000_000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.6.0-rc.1/minptt-0.6.0-rc.1-android.apk',
          },
        ],
      },
    ]);

    expect(meta.version).toBe('0.5.18');
    expect(meta.releaseNotes).toBe('新增\n- 最佳化 閱讀體驗');
    expect(meta.apkName).toBe('minptt-0.5.18-android.apk');
    expect(meta.apkUrl).toBe(
      'https://github.com/chiehmin/minptt/releases/download/v0.5.18/minptt-0.5.18-android.apk',
    );
    expect(meta.ipaName).toBe('minptt-0.5.18-ios-unsigned.ipa');
    expect(meta.ipaUrl).toBe(
      'https://github.com/chiehmin/minptt/releases/download/v0.5.18/minptt-0.5.18-ios-unsigned.ipa',
    );
  });

  it('sorts releases safely even when published_at is missing or invalid', () => {
    const meta = extractLatestReleaseMeta([
      {
        tag_name: 'v0.5.1',
        draft: false,
        prerelease: false,
        published_at: '',
        assets: [
          {
            name: 'minptt-0.5.1-android.apk',
            size: 1000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.1/minptt-0.5.1-android.apk',
          },
        ],
      },
      {
        tag_name: 'v0.5.10',
        draft: false,
        prerelease: false,
        published_at: '2026-12-30T12:00:00Z',
        assets: [
          {
            name: 'minptt-0.5.10-android.apk',
            size: 2000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.5.10/minptt-0.5.10-android.apk',
          },
        ],
      },
    ]);
    expect(meta.version).toBe('0.5.10');
    expect(meta.apkVersion).toBe('0.5.10');
  });

  it('falls back cleanly when no releases exist', () => {
    const meta = extractLatestReleaseMeta([]);
    expect(meta.version).toBeNull();
    expect(meta.apkUrl).toBeNull();
    expect(meta.ipaUrl).toBeNull();
    expect(meta.releaseNotes).toBe('');
    expect(meta.releaseUrl).toBe('https://github.com/chiehmin/minptt/releases/latest');
  });

  it('fails non-zero in strict/CI mode when GitHub Releases API is unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'minptt-latest-release-test-'));
    try {
      const failingFetch = async () => new Response('rate limited', { status: 503 });
      await expect(
        fetchLatestReleaseMeta({
          outputPath: join(dir, 'latest-release.json'),
          fetchImpl: failingFetch,
          strict: true,
          maxAttempts: 1,
        }),
      ).rejects.toThrow(/Refusing to publish empty latest-release\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes latest-release.json in non-strict local mode with fallback URL when API fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'minptt-latest-release-local-'));
    try {
      const outPath = join(dir, 'latest-release.json');
      const meta = await fetchLatestReleaseMeta({
        outputPath: outPath,
        fetchImpl: async () => new Response('offline', { status: 503 }),
        strict: false,
        maxAttempts: 1,
      });
      expect(meta.version).toBeNull();
      expect(JSON.parse(readFileSync(outPath, 'utf8')).releaseUrl).toBe(
        'https://github.com/chiehmin/minptt/releases/latest',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

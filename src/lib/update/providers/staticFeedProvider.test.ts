import { describe, expect, it, vi } from 'vitest';
import {
  buildDefaultReleaseTagUrl,
  buildUpdateInfoFromRelease,
  createStaticFeedProvider,
  fetchJsonWithTimeout,
  isTrustedGitHubUrl,
  isTrustedUpdateUrl,
  parseLatestReleaseFeed,
  sanitizeReleaseNotesSummary,
} from './staticFeedProvider';

describe('staticFeedProvider security & parsing contracts', () => {
  it('enforces strict HTTPS repo/site allowlists and blocks userinfo, ports, traversal, and backslashes', () => {
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt/releases/tag/v0.5.12')).toBe(true);
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt')).toBe(true);
    expect(isTrustedGitHubUrl('http://github.com/chiehmin/minptt')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com/evil/minptt')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt-evil')).toBe(false);
    expect(isTrustedGitHubUrl('https://user@github.com/chiehmin/minptt')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com:444/chiehmin/minptt')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt/%2e%2e/evil')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt\\evil')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt/%E0%A4%A')).toBe(false);
    expect(isTrustedGitHubUrl(null)).toBe(false);

    expect(isTrustedUpdateUrl('https://cmwang.dev/minptt/latest-release.json')).toBe(true);
    expect(isTrustedUpdateUrl('https://cmwang.dev/other/file.json')).toBe(false);
    expect(isTrustedUpdateUrl('https://evil.example/minptt/latest-release.json')).toBe(false);
    expect(buildDefaultReleaseTagUrl('v0.5.13')).toBe(
      'https://github.com/chiehmin/minptt/releases/tag/v0.5.13',
    );
  });

  it('strips markdown formatting and truncates overly long release notes', () => {
    const raw = '## 標題\r\n![img](https://x/a.png)\r\n修正 **推文** 與 `key` ([PR](https://x))\n\n\n結束';
    expect(sanitizeReleaseNotesSummary(raw)).toBe('標題\n\n修正 推文 與 key (PR)\n\n結束');
    const long = 'a'.repeat(700);
    const out = sanitizeReleaseNotesSummary(long);
    expect(out.length).toBe(600);
    expect(out.endsWith('...')).toBe(true);
    expect(sanitizeReleaseNotesSummary(123)).toBe('');
  });

  it('parses latest-release.json and drops untrusted or version-mismatched asset URLs', () => {
    expect(parseLatestReleaseFeed(null)).toBeNull();
    expect(parseLatestReleaseFeed({ version: 'not-semver' })).toBeNull();

    const parsed = parseLatestReleaseFeed({
      version: 'v0.5.13',
      releaseUrl: 'https://evil.example/release',
      apkVersion: '0.5.12',
      apkUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.5.12/a.apk',
      apkSizeBytes: 10_000,
      ipaVersion: '0.5.13',
      ipaUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.5.13/a.ipa',
      ipaSizeBytes: 20_000,
      notes: '更新摘要',
      publishedAt: '2026-12-31T00:00:00Z',
    });
    expect(parsed).toEqual({
      version: '0.5.13',
      releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.5.13',
      apkUrl: null,
      apkSizeBytes: null,
      ipaUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.5.13/a.ipa',
      ipaSizeBytes: 20_000,
      releaseNotes: '更新摘要',
      publishedAt: '2026-12-31T00:00:00Z',
    });
  });

  it('builds platform-specific UpdateInfo and returns null when already up to date', () => {
    const release = parseLatestReleaseFeed({
      version: '0.5.13',
      apkUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.5.13/minptt.apk',
      apkSizeBytes: 5_000_000,
      ipaUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.5.13/minptt.ipa',
      ipaSizeBytes: 6_000_000,
    })!;
    expect(
      buildUpdateInfoFromRelease({
        release,
        currentVersion: '0.5.13',
        platform: 'android',
        channel: 'sideload',
        providerId: 'static-feed',
      }),
    ).toBeNull();

    const android = buildUpdateInfoFromRelease({
      release,
      currentVersion: '0.5.12',
      platform: 'android',
      channel: 'sideload',
      providerId: 'static-feed',
    })!;
    expect(android.downloadUrl).toBe(release.apkUrl);
    expect(android.downloadLabel).toBe('下載新版 APK');

    const ios = buildUpdateInfoFromRelease({
      release,
      currentVersion: '0.5.12',
      platform: 'ios',
      channel: 'sideload',
      providerId: 'static-feed',
    })!;
    expect(ios.downloadUrl).toBe(release.ipaUrl);

    const web = buildUpdateInfoFromRelease({
      release,
      currentVersion: '0.5.12',
      platform: 'web',
      channel: 'web',
      providerId: 'static-feed',
    })!;
    expect(web.downloadUrl).toBe(release.releaseUrl);
  });

  it('throws on non-OK primary feed responses and respects external AbortSignal', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('err', { status: 503 }));
    const provider = createStaticFeedProvider({ timeoutMs: 2_000 });
    await expect(
      provider.checkForUpdate({
        currentVersion: '0.5.12',
        platform: 'ios',
        channel: 'sideload',
        fetchImpl,
      }),
    ).rejects.toThrow(/HTTP 503/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const ac = new AbortController();
    ac.abort();
    const abortFetch = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      expect(init?.signal?.aborted).toBe(true);
      throw new DOMException('Aborted', 'AbortError');
    });
    await expect(
      fetchJsonWithTimeout('https://cmwang.dev/minptt/latest-release.json', {
        fetchImpl: abortFetch,
        signal: ac.signal,
      }),
    ).rejects.toThrow();
  });
});

// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDemoModeOverrideForTests } from '../demoMode';
import { setExtensionModeOverrideForTests } from '../../native/extensionEnv';

const openExternalUrlMock = vi.fn<(url: string) => Promise<void>>(async () => {});

vi.mock('../../native/pttNative', () => ({
  isNativeApp: () => false,
  getNativePlatform: () => 'web',
  openExternalUrl: (url: string) => openExternalUrlMock(url),
}));

import {
  GITHUB_LATEST_RELEASE_API,
  LATEST_RELEASE_FEED_URL,
  SNOOZE_DURATION_MS,
  UPDATE_CACHE_KEY,
  UPDATE_DISMISSED_VERSION_KEY,
  UPDATE_LAST_CHECKED_AT_KEY,
  clearUpdateStorage,
  compareSemver,
  createGitHubReleaseProvider,
  createStaticFeedProvider,
  formatAssetSize,
  getDismissedVersion,
  getLastCheckedAt,
  getSnoozedUpdate,
  getUpdateConfig,
  githubReleaseUpdateProvider,
  hasNewerUpdate,
  isGitHubApiRateLimited,
  isNightlyVersion,
  isSelfUpdateEnabled,
  isTrustedGitHubUrl,
  isTrustedUpdateUrl,
  isValidSemver,
  isVersionDismissed,
  noopUpdateProvider,
  parseGitHubReleasePayload,
  parseLatestReleaseFeed,
  parseSemver,
  readCachedUpdate,
  registerUpdateProvider,
  resetAppUpdateStateForTests,
  resetGitHubProviderStateForTests,
  resetUpdateProvidersForTests,
  resolveDistributionChannel,
  resolveUpdateProvider,
  setUpdateConfigOverrideForTests,
  unregisterUpdateProvider,
  useAppUpdate,
  type UpdateInfo,
  type UpdateProvider,
  type UseAppUpdateOptions,
  type UseAppUpdateResult,
} from './index';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeGitHubReleaseJson(version: string, opts?: { includeApk?: boolean; includeIpa?: boolean; notes?: string }) {
  const assets: Array<Record<string, unknown>> = [];
  if (opts?.includeApk !== false) {
    assets.push({
      name: `minptt-${version}-android.apk`,
      size: 3_955_618,
      browser_download_url: `https://github.com/chiehmin/minptt/releases/download/v${version}/minptt-${version}-android.apk`,
    });
  }
  if (opts?.includeIpa !== false) {
    assets.push({
      name: `minptt-${version}-ios-unsigned.ipa`,
      size: 1_572_864,
      browser_download_url: `https://github.com/chiehmin/minptt/releases/download/v${version}/minptt-${version}-ios-unsigned.ipa`,
    });
  }
  return {
    tag_name: `v${version}`,
    html_url: `https://github.com/chiehmin/minptt/releases/tag/v${version}`,
    published_at: '2026-12-27T03:00:00Z',
    body: opts?.notes ?? '## Highlights\n- Faster hot article loading',
    draft: false,
    prerelease: false,
    assets,
  };
}

function makeLatestReleaseFeedJson(version: string) {
  return {
    version,
    tag: `v${version}`,
    publishedAt: '2026-12-27T03:00:00Z',
    releaseUrl: `https://github.com/chiehmin/minptt/releases/tag/v${version}`,
    apkUrl: `https://github.com/chiehmin/minptt/releases/download/v${version}/minptt-${version}-android.apk`,
    apkName: `minptt-${version}-android.apk`,
    apkVersion: version,
    apkSizeBytes: 3_955_618,
    ipaUrl: `https://github.com/chiehmin/minptt/releases/download/v${version}/minptt-${version}-ios-unsigned.ipa`,
    ipaName: `minptt-${version}-ios-unsigned.ipa`,
    ipaVersion: version,
    ipaSizeBytes: 916_575,
  };
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function mountHook(options: UseAppUpdateOptions = {}, strict = false) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  let latest: UseAppUpdateResult | null = null;

  function Harness({ hookOptions }: { hookOptions: UseAppUpdateOptions }) {
    latest = useAppUpdate(hookOptions);
    return null;
  }

  const renderWith = (nextOptions: UseAppUpdateOptions) => {
    const node = createElement(Harness, { hookOptions: nextOptions });
    act(() => {
      root.render(strict ? createElement(StrictMode, null, node) : node);
    });
  };

  renderWith(options);

  return {
    get current(): UseAppUpdateResult {
      if (!latest) throw new Error('Hook did not render');
      return latest;
    },
    rerender: renderWith,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('semver utilities', () => {
  it('parses strict 3-part SemVer strings with optional v-prefix, prerelease, and build metadata', () => {
    expect(parseSemver('0.3.5')).toEqual({
      major: 0,
      minor: 3,
      patch: 5,
      prerelease: null,
      build: null,
    });
    expect(parseSemver('v1.2.3-rc.1+42.abc')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['rc', '1'],
      build: '42.abc',
    });

    expect(isValidSemver('0.3.5')).toBe(true);
    expect(isValidSemver('V2.0.0-beta.2')).toBe(true);
    expect(isValidSemver('')).toBe(false);
    expect(isValidSemver('0.3')).toBe(false);
    expect(isValidSemver('0.3.5.1')).toBe(false);
    expect(isValidSemver('0.3.5-')).toBe(false);
    expect(isValidSemver('0.3.5+')).toBe(false);
    expect(isValidSemver('not-a-version')).toBe(false);
  });

  it('compares SemVer versions accurately including prerelease precedence', () => {
    expect(compareSemver('0.3.6', '0.3.5')).toBe(1);
    expect(compareSemver('v1.0.0', '0.9.9')).toBe(1);
    expect(compareSemver('0.3.5', 'v0.3.5')).toBe(0);
    expect(compareSemver('0.3.4', '0.3.5')).toBe(-1);

    // Stable > prerelease of same core version
    expect(compareSemver('0.3.7', '0.3.7-rc.1')).toBe(1);
    expect(compareSemver('0.3.7-rc.1', '0.3.7')).toBe(-1);

    // Numeric & lexical prerelease ordering
    expect(compareSemver('0.3.7-beta.10', '0.3.7-beta.2')).toBe(1);
    expect(compareSemver('0.3.7-alpha', '0.3.7-beta')).toBe(-1);
    expect(compareSemver('0.3.7-1', '0.3.7-alpha')).toBe(-1);
    expect(compareSemver('0.3.7-alpha.1', '0.3.7-alpha')).toBe(1);

    // Build metadata does not affect precedence
    expect(compareSemver('0.3.5+10', '0.3.5+99')).toBe(0);

    // Invalid inputs return 0 safely
    expect(compareSemver('invalid', '0.3.5')).toBe(0);
  });

  it('handles nightly versions without prompting downgrades to the same base stable version', () => {
    expect(isNightlyVersion('0.3.5-nightly+42.abc1234')).toBe(true);
    expect(isNightlyVersion('v0.3.5-nightly')).toBe(true);
    expect(isNightlyVersion('0.3.5')).toBe(false);
    expect(isNightlyVersion('0.3.5-rc.1')).toBe(false);

    expect(hasNewerUpdate('0.3.5', '0.3.5-nightly+42.abc1234')).toBe(false);
    expect(hasNewerUpdate('0.3.4', '0.3.5-nightly+42.abc1234')).toBe(false);
    expect(hasNewerUpdate('0.3.6', '0.3.5-nightly+42.abc1234')).toBe(true);

    // Normal versions & malformed inputs
    expect(hasNewerUpdate('0.3.6', '0.3.5')).toBe(true);
    expect(hasNewerUpdate('0.3.5', '0.3.5')).toBe(false);
    expect(hasNewerUpdate('bad', '0.3.5')).toBe(false);
    expect(hasNewerUpdate('0.3.6', 'bad')).toBe(false);
  });

  it('formats asset byte sizes cleanly', () => {
    expect(formatAssetSize(3_955_618)).toBe('3.8 MB');
    expect(formatAssetSize(916_575)).toBe('0.9 MB');
    expect(formatAssetSize(51_200)).toBe('50 KB');
    expect(formatAssetSize(0)).toBeNull();
    expect(formatAssetSize(null)).toBeNull();
  });
});

describe('channel gating & pluggable provider registry', () => {
  beforeEach(() => {
    setDemoModeOverrideForTests(null);
    setExtensionModeOverrideForTests(null);
    setUpdateConfigOverrideForTests(null);
    resetUpdateProvidersForTests();
    resetGitHubProviderStateForTests();
  });

  afterEach(() => {
    setDemoModeOverrideForTests(null);
    setExtensionModeOverrideForTests(null);
    setUpdateConfigOverrideForTests(null);
    resetUpdateProvidersForTests();
    resetGitHubProviderStateForTests();
  });

  it('disables self-update automatically on playstore, appstore, and VITE_ENABLE_SELF_UPDATE=false', () => {
    expect(isSelfUpdateEnabled('playstore')).toBe(false);
    expect(isSelfUpdateEnabled('playstore', 'true')).toBe(false);
    expect(isSelfUpdateEnabled('appstore')).toBe(false);
    expect(isSelfUpdateEnabled('appstore', true)).toBe(false);

    expect(isSelfUpdateEnabled('sideload')).toBe(true);
    expect(isSelfUpdateEnabled('web')).toBe(true);
    expect(isSelfUpdateEnabled('sideload', 'false')).toBe(false);
    expect(isSelfUpdateEnabled('sideload', '0')).toBe(false);
    expect(isSelfUpdateEnabled('web', 'false')).toBe(false);
  });

  it('resolves default distribution channels from native/web runtime or explicit env flag and fails closed on unknown values', () => {
    expect(resolveDistributionChannel(undefined, true)).toBe('sideload');
    expect(resolveDistributionChannel(undefined, false)).toBe('web');
    expect(resolveDistributionChannel(null, true)).toBe('sideload');
    expect(resolveDistributionChannel('', true)).toBe('sideload');
    expect(resolveDistributionChannel('   ', false)).toBe('web');
    expect(resolveDistributionChannel('PlayStore', true)).toBe('playstore');
    expect(resolveDistributionChannel('appstore', true)).toBe('appstore');
    expect(resolveDistributionChannel('sideload', false)).toBe('sideload');

    // Explicit non-empty unknown channels fail closed instead of falling back to sideload/web
    const unknownNative = resolveDistributionChannel('unknown-channel', true);
    const typoPlay = resolveDistributionChannel('play-store', false);
    expect(unknownNative).toBe('disabled');
    expect(typoPlay).toBe('disabled');
    expect(isSelfUpdateEnabled(unknownNative)).toBe(false);
    expect(isSelfUpdateEnabled(unknownNative, true)).toBe(false);
    expect(isSelfUpdateEnabled(typoPlay, 'true')).toBe(false);

    setUpdateConfigOverrideForTests({ channel: 'play-store', isNative: true, envFlag: 'true' });
    expect(isSelfUpdateEnabled()).toBe(false);
    expect(getUpdateConfig().enabled).toBe(false);
    expect(resolveUpdateProvider()).toBe(noopUpdateProvider);
  });

  it('short-circuits self-update to false in demo mode regardless of channel or env flag', () => {
    setDemoModeOverrideForTests({ demoMode: true });
    expect(isSelfUpdateEnabled('sideload')).toBe(false);
    expect(isSelfUpdateEnabled('web')).toBe(false);
    expect(isSelfUpdateEnabled('sideload', true)).toBe(false);
    expect(isSelfUpdateEnabled('web', 'true')).toBe(false);
    expect(getUpdateConfig({ channel: 'web' }).enabled).toBe(false);
    expect(resolveUpdateProvider({ channel: 'web', envFlag: 'true' })).toBe(noopUpdateProvider);
    expect(resolveUpdateProvider({ channel: 'sideload' })).toBe(noopUpdateProvider);
  });

  it('short-circuits self-update to false in extension mode regardless of channel or env flag', () => {
    setExtensionModeOverrideForTests(true);
    expect(isSelfUpdateEnabled('sideload')).toBe(false);
    expect(isSelfUpdateEnabled('web')).toBe(false);
    expect(isSelfUpdateEnabled('sideload', true)).toBe(false);
    expect(isSelfUpdateEnabled('web', 'true')).toBe(false);
    expect(getUpdateConfig({ channel: 'web' }).enabled).toBe(false);
    expect(getUpdateConfig({ channel: 'sideload' }).enabled).toBe(false);
    expect(resolveUpdateProvider({ channel: 'web', envFlag: 'true' })).toBe(noopUpdateProvider);
    expect(resolveUpdateProvider({ channel: 'sideload', envFlag: true })).toBe(noopUpdateProvider);

    const customStoreProvider: UpdateProvider = {
      id: 'ext-custom-play',
      supportsAutoCheck: true,
      checkForUpdate: async () => null,
    };
    registerUpdateProvider(customStoreProvider, { channels: ['playstore'] });
    expect(resolveUpdateProvider({ channel: 'playstore' })).toBe(noopUpdateProvider);
    expect(resolveUpdateProvider({ channel: 'playstore', envFlag: 'true' })).toBe(noopUpdateProvider);
    unregisterUpdateProvider('ext-custom-play');
  });

  it('resolves store channels and disabled builds to noopUpdateProvider with zero network calls', async () => {
    const fetchSpy = vi.fn<typeof fetch>();

    const playProvider = resolveUpdateProvider({ channel: 'playstore' });
    const appStoreProvider = resolveUpdateProvider({ channel: 'appstore' });
    const disabledSideload = resolveUpdateProvider({ channel: 'sideload', envFlag: 'false' });

    expect(playProvider).toBe(noopUpdateProvider);
    expect(appStoreProvider).toBe(noopUpdateProvider);
    expect(disabledSideload).toBe(noopUpdateProvider);
    expect(noopUpdateProvider.supportsAutoCheck).toBe(false);

    const r1 = await playProvider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'android',
      channel: 'playstore',
      fetchImpl: fetchSpy,
    });
    const r2 = await appStoreProvider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'ios',
      channel: 'appstore',
      fetchImpl: fetchSpy,
    });

    expect(r1).toBeNull();
    expect(r2).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('supports registering and resolving pluggable custom providers cleanly', () => {
    expect(resolveUpdateProvider({ channel: 'sideload' })).toBe(githubReleaseUpdateProvider);

    const futurePlayProvider: UpdateProvider = {
      id: 'play-in-app-update',
      supportsAutoCheck: true,
      async checkForUpdate() {
        return null;
      },
    };

    registerUpdateProvider(futurePlayProvider, { channels: ['playstore'] });
    expect(resolveUpdateProvider({ channel: 'playstore' })).toBe(futurePlayProvider);
    // Kill switch still overrides even explicitly registered store providers
    expect(resolveUpdateProvider({ channel: 'playstore', envFlag: 'false' })).toBe(
      noopUpdateProvider,
    );

    unregisterUpdateProvider('play-in-app-update');
    expect(resolveUpdateProvider({ channel: 'playstore' })).toBe(noopUpdateProvider);
  });
});

describe('GitHub Releases & zero-rate-limit static feed providers', () => {
  beforeEach(() => {
    resetGitHubProviderStateForTests();
  });

  it('parses GitHub release payloads and selects platform-appropriate download URLs', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(makeGitHubReleaseJson('0.3.7')),
    );

    const androidUpdate = await githubReleaseUpdateProvider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'android',
      channel: 'sideload',
      fetchImpl: mockFetch,
    });
    expect(androidUpdate).not.toBeNull();
    expect(androidUpdate?.latestVersion).toBe('0.3.7');
    expect(androidUpdate?.downloadUrl).toBe(
      'https://github.com/chiehmin/minptt/releases/download/v0.3.7/minptt-0.3.7-android.apk',
    );
    expect(androidUpdate?.downloadLabel).toBe('下載新版 APK');
    expect(androidUpdate?.assetSizeLabel).toBe('3.8 MB');
    expect(androidUpdate?.releaseNotes).toContain('Faster hot article loading');

    const iosUpdate = await githubReleaseUpdateProvider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'ios',
      channel: 'sideload',
      fetchImpl: mockFetch,
    });
    expect(iosUpdate?.downloadUrl).toBe(
      'https://github.com/chiehmin/minptt/releases/download/v0.3.7/minptt-0.3.7-ios-unsigned.ipa',
    );
    expect(iosUpdate?.downloadLabel).toBe('下載新版 IPA');
    expect(iosUpdate?.downloadHint).toContain('Sideloadly');
    expect(iosUpdate?.assetSizeLabel).toBe('1.5 MB');

    const webUpdate = await githubReleaseUpdateProvider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'web',
      channel: 'web',
      fetchImpl: mockFetch,
    });
    expect(webUpdate?.downloadUrl).toBe(
      'https://github.com/chiehmin/minptt/releases/tag/v0.3.7',
    );
    expect(webUpdate?.assetSizeBytes).toBeNull();
  });

  it('falls back to releaseUrl when platform asset is missing and strips untrusted external URLs', () => {
    const parsed = parseGitHubReleasePayload({
      tag_name: 'v0.4.0',
      html_url: 'https://evil.example.com/phish',
      assets: [
        {
          name: 'minptt-0.4.0-android.apk',
          size: 12345,
          browser_download_url: 'https://evil.example.com/malware.apk',
        },
        {
          name: 'minptt-0.4.0-ios-unsigned.ipa',
          size: 12345,
          browser_download_url: 'https://evil.example.com/malware.ipa',
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.releaseUrl).toBe('https://github.com/chiehmin/minptt/releases/tag/v0.4.0');
    expect(parsed?.apkUrl).toBeNull();
    expect(parsed?.ipaUrl).toBeNull();

    // Draft releases are ignored
    expect(
      parseGitHubReleasePayload({ ...makeGitHubReleaseJson('0.4.0'), draft: true }),
    ).toBeNull();
  });

  it('transparently fails over to latest-release.json on GitHub 403 rate limit and skips GitHub while rate-limited', async () => {
    const requestedUrls: string[] = [];
    const t0 = 1_760_000_000_000;
    const resetSec = Math.floor((t0 + 20 * 60_000) / 1000);

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === GITHUB_LATEST_RELEASE_API) {
        return new Response('API rate limit exceeded', {
          status: 403,
          headers: { 'x-ratelimit-reset': String(resetSec) },
        });
      }
      if (url === LATEST_RELEASE_FEED_URL) {
        return jsonResponse(makeLatestReleaseFeedJson('0.3.8'));
      }
      return new Response('Not found', { status: 404 });
    });

    const provider = createGitHubReleaseProvider();
    const first = await provider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'android',
      channel: 'sideload',
      fetchImpl: mockFetch,
      nowMs: t0,
    });

    expect(first).not.toBeNull();
    expect(first?.latestVersion).toBe('0.3.8');
    expect(first?.providerId).toBe('static-feed');
    expect(first?.downloadUrl).toContain('minptt-0.3.8-android.apk');
    expect(requestedUrls).toEqual([GITHUB_LATEST_RELEASE_API, LATEST_RELEASE_FEED_URL]);
    expect(isGitHubApiRateLimited(t0 + 5_000)).toBe(true);

    // During active rate-limit window, goes straight to CDN without hitting GitHub API again
    requestedUrls.length = 0;
    const second = await provider.checkForUpdate({
      currentVersion: '0.3.5',
      platform: 'ios',
      channel: 'sideload',
      fetchImpl: mockFetch,
      nowMs: t0 + 5 * 60_000,
    });
    expect(second?.latestVersion).toBe('0.3.8');
    expect(second?.downloadUrl).toContain('minptt-0.3.8-ios-unsigned.ipa');
    expect(requestedUrls).toEqual([LATEST_RELEASE_FEED_URL]);
  });

  it('surfaces an error when both GitHub API and latest-release.json fail', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === GITHUB_LATEST_RELEASE_API) {
        return new Response('Rate limited', { status: 429 });
      }
      if (url === LATEST_RELEASE_FEED_URL) {
        return new Response('Service unavailable', { status: 503 });
      }
      return new Response('Not found', { status: 404 });
    });

    await expect(
      githubReleaseUpdateProvider.checkForUpdate({
        currentVersion: '0.3.5',
        platform: 'ios',
        channel: 'sideload',
        fetchImpl: mockFetch,
      }),
    ).rejects.toThrow();
    expect(requestedUrls).toEqual([GITHUB_LATEST_RELEASE_API, LATEST_RELEASE_FEED_URL]);
  });

  it('parses static feed payloads directly and guards version-mismatched binary assets', () => {
    const feed = parseLatestReleaseFeed({
      ...makeLatestReleaseFeedJson('0.3.8'),
      apkVersion: '0.3.7', // stale APK from an older tag must not be offered for 0.3.8
    });
    expect(feed?.version).toBe('0.3.8');
    expect(feed?.apkUrl).toBeNull();
    expect(feed?.ipaUrl).toContain('minptt-0.3.8-ios-unsigned.ipa');
  });

  it('does not invoke fallback fetches when aborted by caller signal', async () => {
    const fallbackSpy = vi.fn<UpdateProvider['checkForUpdate']>(async () => null);
    const provider = createGitHubReleaseProvider({
      fallbackProvider: {
        id: 'spy-fallback',
        supportsAutoCheck: true,
        checkForUpdate: fallbackSpy,
      },
    });

    const controller = new AbortController();
    controller.abort();

    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      }
      return jsonResponse(makeGitHubReleaseJson('0.3.9'));
    });

    await expect(
      provider.checkForUpdate({
        currentVersion: '0.3.5',
        platform: 'android',
        channel: 'sideload',
        signal: controller.signal,
        fetchImpl: fetchSpy,
      }),
    ).rejects.toThrow();

    expect(fallbackSpy).not.toHaveBeenCalled();
  });
});

describe('useAppUpdate hook lifecycle, cooldown, dismiss, and store gating', () => {
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    clearUpdateStorage();
    setUpdateConfigOverrideForTests(null);
    resetUpdateProvidersForTests();
    resetGitHubProviderStateForTests();
    resetAppUpdateStateForTests();
    openExternalUrlMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearUpdateStorage();
    setUpdateConfigOverrideForTests(null);
    resetUpdateProvidersForTests();
    resetGitHubProviderStateForTests();
    resetAppUpdateStateForTests();
  });

  it('makes zero network calls and stays disabled on playstore, appstore, and VITE_ENABLE_SELF_UPDATE=false', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn<typeof fetch>();

    for (const testCase of [
      { channel: 'playstore' as const, envFlag: undefined },
      { channel: 'appstore' as const, envFlag: undefined },
      { channel: 'sideload' as const, envFlag: 'false' },
    ]) {
      setUpdateConfigOverrideForTests({
        channel: testCase.channel,
        envFlag: testCase.envFlag,
        platform: testCase.channel === 'appstore' ? 'ios' : 'android',
        currentVersion: '0.3.5',
      });

      const hook = mountHook({ fetchImpl: fetchSpy, startupDelayMs: 500 });
      expect(hook.current.enabled).toBe(false);
      expect(hook.current.status).toBe('idle');
      expect(hook.current.update).toBeNull();
      expect(hook.current.hasUpdate).toBe(false);

      await act(async () => {
        vi.advanceTimersByTime(5_000);
        await Promise.resolve();
      });

      await act(async () => {
        const res = await hook.current.checkNow();
        expect(res).toBeNull();
      });

      hook.unmount();
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('auto-checks after startup delay, respects 6h cooldown, and avoids double-firing in StrictMode', async () => {
    vi.useFakeTimers();
    let nowMs = 1_760_000_000_000;
    const checkSpy = vi.fn<UpdateProvider['checkForUpdate']>(async (ctx) => ({
      currentVersion: ctx.currentVersion,
      latestVersion: '0.3.7',
      releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.3.7',
      downloadUrl:
        'https://github.com/chiehmin/minptt/releases/download/v0.3.7/minptt-0.3.7-android.apk',
      downloadLabel: '下載新版 APK',
      downloadHint: '點此下載簽章版 APK',
      assetSizeBytes: 3_955_618,
      assetSizeLabel: '3.8 MB',
      releaseNotes: 'Bug fixes',
      publishedAt: '2026-12-27T03:00:00Z',
      channel: ctx.channel,
      providerId: 'mock-provider',
    }));

    const provider: UpdateProvider = {
      id: 'mock-provider',
      supportsAutoCheck: true,
      checkForUpdate: checkSpy,
    };

    // Mount inside React.StrictMode to verify zero double-firing
    const hook1 = mountHook(
      {
        channel: 'sideload',
        platform: 'android',
        currentVersion: '0.3.5',
        provider,
        startupDelayMs: 2_500,
        cooldownMs: 6 * 60 * 60 * 1000,
        now: () => nowMs,
      },
      true,
    );

    expect(checkSpy).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2_500);
      await Promise.resolve();
    });

    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(hook1.current.status).toBe('available');
    expect(hook1.current.update?.latestVersion).toBe('0.3.7');
    expect(getLastCheckedAt()).toBe(nowMs);
    expect(memoryStorage.getItem(UPDATE_LAST_CHECKED_AT_KEY)).toBe(String(nowMs));
    hook1.unmount();

    // Re-mount 1 hour later (within 6h cooldown): hydrates cached update with ZERO network calls
    nowMs += 60 * 60 * 1000;
    const hook2 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 2_500,
      cooldownMs: 6 * 60 * 60 * 1000,
      now: () => nowMs,
    });

    expect(hook2.current.status).toBe('available');
    expect(hook2.current.update?.latestVersion).toBe('0.3.7');

    await act(async () => {
      vi.advanceTimersByTime(3_000);
      await Promise.resolve();
    });

    expect(checkSpy).toHaveBeenCalledTimes(1); // still throttled by cooldown
    hook2.unmount();

    // After 7 hours (cooldown expired): auto-check fires again
    nowMs += 7 * 60 * 60 * 1000;
    const hook3 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 2_500,
      cooldownMs: 6 * 60 * 60 * 1000,
      now: () => nowMs,
    });

    await act(async () => {
      vi.advanceTimersByTime(2_500);
      await Promise.resolve();
    });

    expect(checkSpy).toHaveBeenCalledTimes(2);
    hook3.unmount();
  });

  it('snoozes banner for 24 hours on dismiss, keeps hasUpdate=true, re-shows at +24h01m, and immediately unsnoozes on a strictly newer version', async () => {
    vi.useFakeTimers();
    const t0 = 1_760_000_000_000;
    let nowMs = t0;
    let remoteVersion = '0.3.19';

    const provider: UpdateProvider = {
      id: 'versioned-mock',
      supportsAutoCheck: true,
      async checkForUpdate(ctx): Promise<UpdateInfo | null> {
        return {
          currentVersion: ctx.currentVersion,
          latestVersion: remoteVersion,
          releaseUrl: `https://github.com/chiehmin/minptt/releases/tag/v${remoteVersion}`,
          downloadUrl: `https://github.com/chiehmin/minptt/releases/download/v${remoteVersion}/minptt-${remoteVersion}-android.apk`,
          downloadLabel: '下載新版 APK',
          downloadHint: '點此下載簽章版 APK',
          assetSizeBytes: 3_955_618,
          assetSizeLabel: '3.8 MB',
          releaseNotes: '',
          publishedAt: '2026-12-27T03:00:00Z',
          channel: ctx.channel,
          providerId: 'versioned-mock',
        };
      },
    };

    const hook1 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.18',
      provider,
      startupDelayMs: 100,
      cooldownMs: 6 * 60 * 60 * 1000,
      now: () => nowMs,
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
    });

    expect(hook1.current.update?.latestVersion).toBe('0.3.19');
    expect(hook1.current.hasUpdate).toBe(true);
    expect(hook1.current.dismissed).toBe(false);
    expect(hook1.current.snoozedUntil).toBeNull();

    // Dismiss (snooze) 0.3.19 for 24h
    act(() => {
      hook1.current.dismissUpdate();
    });
    const expectedUntil = t0 + SNOOZE_DURATION_MS;
    expect(hook1.current.dismissed).toBe(true);
    expect(hook1.current.hasUpdate).toBe(true); // Settings dot remains lit while snoozed!
    expect(hook1.current.snoozedUntil).toBe(expectedUntil);
    expect(getDismissedVersion(nowMs)).toBe('0.3.19');
    expect(getSnoozedUpdate(nowMs)).toEqual({
      version: '0.3.19',
      snoozedUntil: expectedUntil,
    });
    expect(JSON.parse(memoryStorage.getItem(UPDATE_DISMISSED_VERSION_KEY)!)).toEqual({
      version: '0.3.19',
      snoozedUntil: expectedUntil,
    });
    hook1.unmount();

    // At +23h59m: banner stays suppressed, hasUpdate remains true
    nowMs = t0 + 23 * 60 * 60 * 1000 + 59 * 60 * 1000;
    const hook2 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.18',
      provider,
      startupDelayMs: 100,
      cooldownMs: 6 * 60 * 60 * 1000,
      now: () => nowMs,
    });
    expect(hook2.current.update?.latestVersion).toBe('0.3.19');
    expect(hook2.current.hasUpdate).toBe(true);
    expect(hook2.current.dismissed).toBe(true);
    expect(hook2.current.snoozedUntil).toBe(expectedUntil);

    // Trigger foreground resume at +24h01m (even inside check cooldown!): banner reappears automatically
    nowMs = t0 + 24 * 60 * 60 * 1000 + 60 * 1000;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(hook2.current.update?.latestVersion).toBe('0.3.19');
    expect(hook2.current.hasUpdate).toBe(true);
    expect(hook2.current.dismissed).toBe(false);
    expect(hook2.current.snoozedUntil).toBeNull();

    // Snooze 0.3.19 again, then ship a strictly newer version 0.3.20 during active snooze
    act(() => {
      hook2.current.dismissUpdate();
    });
    expect(hook2.current.dismissed).toBe(true);
    expect(hook2.current.hasUpdate).toBe(true);
    hook2.unmount();

    // 7h later (still well inside the 24h snooze window for 0.3.19!), 0.3.20 arrives -> immediately unsnoozes!
    remoteVersion = '0.3.20';
    nowMs += 7 * 60 * 60 * 1000;
    const hook3 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.18',
      provider,
      startupDelayMs: 100,
      cooldownMs: 6 * 60 * 60 * 1000,
      now: () => nowMs,
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
    });

    expect(hook3.current.update?.latestVersion).toBe('0.3.20');
    expect(hook3.current.hasUpdate).toBe(true);
    expect(hook3.current.dismissed).toBe(false);
    expect(hook3.current.snoozedUntil).toBeNull();
    expect(getSnoozedUpdate(nowMs)).toBeNull();
    hook3.unmount();
  });

  it('reappears at +24h01m on cold reopen and safely migrates legacy permanent-dismiss storage', () => {
    const t0 = 1_760_000_000_000;

    // 1. Legacy plain version string stored by older app versions migrates cleanly without throwing
    memoryStorage.setItem(UPDATE_DISMISSED_VERSION_KEY, '0.3.19');
    expect(isVersionDismissed('0.3.19', t0)).toBe(true);
    expect(isVersionDismissed('0.3.18', t0)).toBe(true); // older than snoozed stays suppressed
    expect(isVersionDismissed('0.3.20', t0)).toBe(false); // strictly newer shows immediately

    // Migrated storage is now a JSON { version, snoozedUntil } record
    const migrated = JSON.parse(memoryStorage.getItem(UPDATE_DISMISSED_VERSION_KEY)!);
    expect(migrated).toEqual({
      version: '0.3.19',
      snoozedUntil: t0 + SNOOZE_DURATION_MS,
    });

    // At +23h59m still snoozed; at +24h01m expired & cleared
    expect(isVersionDismissed('0.3.19', t0 + SNOOZE_DURATION_MS - 60_000)).toBe(true);
    expect(isVersionDismissed('0.3.19', t0 + SNOOZE_DURATION_MS + 60_000)).toBe(false);
    expect(memoryStorage.getItem(UPDATE_DISMISSED_VERSION_KEY)).toBeNull();

    // 2. Legacy v-prefixed string also migrates safely
    memoryStorage.setItem(UPDATE_DISMISSED_VERSION_KEY, 'v0.3.19');
    expect(getSnoozedUpdate(t0)).toEqual({
      version: '0.3.19',
      snoozedUntil: t0 + SNOOZE_DURATION_MS,
    });

    // 3. Corrupted / malformed values never throw and clean themselves up
    for (const bad of ['{not-valid-json', '{"version":123}', '{"version":"0.3.19","snoozedUntil":"nan"}', 'garbage-value']) {
      memoryStorage.setItem(UPDATE_DISMISSED_VERSION_KEY, bad);
      expect(() => isVersionDismissed('0.3.19', t0)).not.toThrow();
      expect(isVersionDismissed('0.3.19', t0)).toBe(false);
      expect(memoryStorage.getItem(UPDATE_DISMISSED_VERSION_KEY)).toBeNull();
    }

    // 4. Cold reopen of useAppUpdate with cached update + expired snooze immediately shows banner
    memoryStorage.setItem(
      UPDATE_CACHE_KEY,
      JSON.stringify({
        checkedAt: t0,
        platform: 'android',
        channel: 'sideload',
        update: {
          currentVersion: '0.3.18',
          latestVersion: '0.3.19',
          releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.3.19',
          downloadUrl:
            'https://github.com/chiehmin/minptt/releases/download/v0.3.19/minptt-0.3.19-android.apk',
          downloadLabel: '下載新版 APK',
          downloadHint: '升級',
          assetSizeBytes: null,
          assetSizeLabel: null,
          releaseNotes: '',
          publishedAt: null,
          channel: 'sideload',
          providerId: 'mock',
        },
      }),
    );
    memoryStorage.setItem(
      UPDATE_DISMISSED_VERSION_KEY,
      JSON.stringify({ version: '0.3.19', snoozedUntil: t0 + SNOOZE_DURATION_MS }),
    );

    const hookBeforeExpiry = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.18',
      autoCheck: false,
      now: () => t0 + SNOOZE_DURATION_MS - 60_000,
    });
    expect(hookBeforeExpiry.current.hasUpdate).toBe(true);
    expect(hookBeforeExpiry.current.dismissed).toBe(true);
    hookBeforeExpiry.unmount();

    const hookAfterExpiry = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.18',
      autoCheck: false,
      now: () => t0 + SNOOZE_DURATION_MS + 60_000,
    });
    expect(hookAfterExpiry.current.hasUpdate).toBe(true);
    expect(hookAfterExpiry.current.dismissed).toBe(false);
    hookAfterExpiry.unmount();
  });

  it('auto-unsnoozes via scheduled timer when app stays open across the 24h boundary', async () => {
    vi.useFakeTimers();
    const t0 = 1_760_000_000_000;
    vi.setSystemTime(t0);

    const provider: UpdateProvider = {
      id: 'timer-mock',
      supportsAutoCheck: true,
      async checkForUpdate(ctx): Promise<UpdateInfo> {
        return {
          currentVersion: ctx.currentVersion,
          latestVersion: '0.3.19',
          releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.3.19',
          downloadUrl:
            'https://github.com/chiehmin/minptt/releases/download/v0.3.19/minptt-0.3.19-android.apk',
          downloadLabel: '下載新版 APK',
          downloadHint: '升級',
          assetSizeBytes: null,
          assetSizeLabel: null,
          releaseNotes: '',
          publishedAt: null,
          channel: ctx.channel,
          providerId: 'timer-mock',
        };
      },
    };

    const hook = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.18',
      provider,
      autoCheck: false,
    });

    await act(async () => {
      await hook.current.checkNow();
    });
    expect(hook.current.hasUpdate).toBe(true);
    expect(hook.current.dismissed).toBe(false);

    act(() => {
      hook.current.dismissUpdate();
    });
    expect(hook.current.dismissed).toBe(true);
    expect(hook.current.hasUpdate).toBe(true);

    // At +23h59m: still snoozed
    await act(async () => {
      vi.advanceTimersByTime(SNOOZE_DURATION_MS - 60_000);
      await Promise.resolve();
    });
    expect(hook.current.dismissed).toBe(true);
    expect(hook.current.hasUpdate).toBe(true);

    // At +24h01m: timer fires and unsnoozes automatically
    await act(async () => {
      vi.advanceTimersByTime(120_000);
      await Promise.resolve();
    });
    expect(hook.current.dismissed).toBe(false);
    expect(hook.current.snoozedUntil).toBeNull();
    expect(hook.current.hasUpdate).toBe(true);

    hook.unmount();
  });

  it('manual checkNow bypasses cooldown & dismissed flag, handles up-to-date and errors cleanly, and opens downloads safely', async () => {
    let nowMs = 1_760_000_000_000;
    let mode: 'update' | 'up-to-date' | 'error' = 'update';

    const checkSpy = vi.fn<UpdateProvider['checkForUpdate']>(async (ctx) => {
      if (mode === 'error') {
        throw new Error('Network unreachable');
      }
      if (mode === 'up-to-date') {
        return null;
      }
      return {
        currentVersion: ctx.currentVersion,
        latestVersion: '0.3.7',
        releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.3.7',
        downloadUrl:
          'https://github.com/chiehmin/minptt/releases/download/v0.3.7/minptt-0.3.7-ios-unsigned.ipa',
        downloadLabel: '下載新版 IPA',
        downloadHint: '下載新版 IPA（可自行以 Sideloadly 覆蓋安裝）',
        assetSizeBytes: 916_575,
        assetSizeLabel: '0.9 MB',
        releaseNotes: 'Fixes',
        publishedAt: '2026-12-27T03:00:00Z',
        channel: ctx.channel,
        providerId: 'manual-mock',
      };
    });

    const provider: UpdateProvider = {
      id: 'manual-mock',
      supportsAutoCheck: true,
      checkForUpdate: checkSpy,
    };

    const hook = mountHook({
      channel: 'sideload',
      platform: 'ios',
      currentVersion: '0.3.5',
      provider,
      autoCheck: false,
      cooldownMs: 6 * 60 * 60 * 1000,
      now: () => nowMs,
    });

    // First manual check discovers 0.3.7
    await act(async () => {
      const info = await hook.current.checkNow();
      expect(info?.latestVersion).toBe('0.3.7');
    });
    expect(hook.current.status).toBe('available');
    expect(hook.current.dismissed).toBe(false);

    // Dismiss 0.3.7
    act(() => {
      hook.current.dismissUpdate();
    });
    expect(hook.current.dismissed).toBe(true);

    // Manual checkNow 10 seconds later bypasses 6h cooldown AND re-shows dismissed update!
    nowMs += 10_000;
    await act(async () => {
      await hook.current.checkNow();
    });
    expect(checkSpy).toHaveBeenCalledTimes(2);
    expect(hook.current.dismissed).toBe(false);
    expect(getDismissedVersion(nowMs)).toBeNull();

    // openDownload opens direct IPA by default, and releaseUrl with 'release'
    await act(async () => {
      await hook.current.openDownload();
      await hook.current.openDownload('release');
    });
    expect(openExternalUrlMock).toHaveBeenNthCalledWith(
      1,
      'https://github.com/chiehmin/minptt/releases/download/v0.3.7/minptt-0.3.7-ios-unsigned.ipa',
    );
    expect(openExternalUrlMock).toHaveBeenNthCalledWith(
      2,
      'https://github.com/chiehmin/minptt/releases/tag/v0.3.7',
    );

    // Up-to-date response clears update and sets status='up-to-date'
    mode = 'up-to-date';
    await act(async () => {
      const res = await hook.current.checkNow();
      expect(res).toBeNull();
    });
    expect(hook.current.status).toBe('up-to-date');
    expect(hook.current.update).toBeNull();

    // Error response sets status='error' without rejecting
    mode = 'error';
    await act(async () => {
      const res = await hook.current.checkNow();
      expect(res).toBeNull();
    });
    expect(hook.current.status).toBe('error');
    expect(hook.current.error).toContain('Network unreachable');

    hook.unmount();
  });

  it('background auto-check fails silently without surfacing error state and respects error backoff', async () => {
    vi.useFakeTimers();
    let nowMs = 1_760_000_000_000;
    const checkSpy = vi.fn<UpdateProvider['checkForUpdate']>(async () => {
      throw new Error('Offline');
    });

    const provider: UpdateProvider = {
      id: 'flaky-mock',
      supportsAutoCheck: true,
      checkForUpdate: checkSpy,
    };

    const hook1 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 100,
      errorBackoffMs: 30 * 60 * 1000,
      now: () => nowMs,
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
    });

    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(hook1.current.status).toBe('idle');
    expect(hook1.current.error).toBeNull();
    hook1.unmount();

    // 5 minutes later (still within 30m error backoff): auto-check does not spam network
    nowMs += 5 * 60 * 1000;
    const hook2 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 100,
      errorBackoffMs: 30 * 60 * 1000,
      now: () => nowMs,
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(checkSpy).toHaveBeenCalledTimes(1);
    hook2.unmount();
  });

  it('auto-clears cached update once the user upgrades to that version', async () => {
    vi.useFakeTimers();
    let nowMs = 1_760_000_000_000;
    const provider: UpdateProvider = {
      id: 'upgrade-mock',
      supportsAutoCheck: true,
      async checkForUpdate(ctx) {
        return {
          currentVersion: ctx.currentVersion,
          latestVersion: '0.3.7',
          releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.3.7',
          downloadUrl:
            'https://github.com/chiehmin/minptt/releases/download/v0.3.7/minptt-0.3.7-android.apk',
          downloadLabel: '下載新版 APK',
          downloadHint: '點此下載簽章版 APK',
          assetSizeBytes: 3_955_618,
          assetSizeLabel: '3.8 MB',
          releaseNotes: '',
          publishedAt: '2026-12-27T03:00:00Z',
          channel: ctx.channel,
          providerId: 'upgrade-mock',
        };
      },
    };

    const hook1 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 100,
      now: () => nowMs,
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
    });
    expect(hook1.current.update?.latestVersion).toBe('0.3.7');
    hook1.unmount();

    // User installs 0.3.7 and re-opens within cooldown: cached 0.3.7 must not display
    nowMs += 60_000;
    const hook2 = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.7',
      provider,
      startupDelayMs: 100,
      now: () => nowMs,
    });
    expect(hook2.current.update).toBeNull();
    expect(hook2.current.status).toBe('idle');
    hook2.unmount();
  });

  it('aborts cleanly on unmount without firing post-unmount state updates', async () => {
    let capturedSignal: AbortSignal | undefined;
    const pendingRef: { resolve?: (v: UpdateInfo | null) => void } = {};

    const provider: UpdateProvider = {
      id: 'slow-mock',
      supportsAutoCheck: true,
      checkForUpdate: (ctx) => {
        capturedSignal = ctx.signal;
        return new Promise((resolve) => {
          pendingRef.resolve = resolve;
        });
      },
    };

    const hook = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      autoCheck: false,
    });

    let pendingPromise: Promise<UpdateInfo | null> | null = null;
    act(() => {
      pendingPromise = hook.current.checkNow();
    });

    expect(capturedSignal?.aborted).toBe(false);
    hook.unmount();
    expect(capturedSignal?.aborted).toBe(true);

    pendingRef.resolve?.(null);
    await pendingPromise;
  });

  it('rejects path traversal, userinfo, custom ports, and untrusted cached update URLs', () => {
    expect(
      isTrustedGitHubUrl(
        'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0.apk',
      ),
    ).toBe(true);
    expect(
      isTrustedGitHubUrl(
        'https://github.com/chiehmin/minptt/../../attacker/repo/releases/download/v9/evil.apk',
      ),
    ).toBe(false);
    expect(
      isTrustedGitHubUrl(
        'https://github.com/chiehmin/minptt/%2e%2e/%2e%2e/attacker/repo/evil.apk',
      ),
    ).toBe(false);
    expect(isTrustedGitHubUrl('https://user@github.com/chiehmin/minptt/releases')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com:8443/chiehmin/minptt/releases')).toBe(false);
    expect(isTrustedGitHubUrl('https://github.com/chiehmin/minptt-evil/releases')).toBe(false);

    expect(isTrustedUpdateUrl('https://cmwang.dev/minptt/latest-release.json')).toBe(true);
    expect(isTrustedUpdateUrl('https://cmwang.dev/minptt/../other/evil.json')).toBe(false);
    expect(isTrustedUpdateUrl('https://evil.example.com/minptt/evil.apk')).toBe(false);

    // Cache must reject poisoned external or traversal URLs
    window.localStorage.setItem(
      UPDATE_CACHE_KEY,
      JSON.stringify({
        checkedAt: Date.now(),
        platform: 'android',
        channel: 'sideload',
        update: {
          currentVersion: '0.3.5',
          latestVersion: '0.4.0',
          releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.0',
          downloadUrl: 'https://github.com/chiehmin/minptt/../../attacker/repo/evil.apk',
          downloadLabel: '下載新版 APK',
          downloadHint: '',
          assetSizeBytes: null,
          assetSizeLabel: null,
          releaseNotes: '',
          publishedAt: null,
          channel: 'sideload',
          providerId: 'static-feed',
        },
      }),
    );
    expect(readCachedUpdate('0.3.5', 'android', 'sideload')).toBeNull();
  });

  it('rejects invalid apkVersion/ipaVersion semver strings in latest-release.json', () => {
    const parsed = parseLatestReleaseFeed({
      version: '0.4.0',
      releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.0',
      apkVersion: 'not-a-semver',
      apkUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0.apk',
      apkSizeBytes: 5_000_000,
      ipaVersion: 'invalid!!!',
      ipaUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0.ipa',
      ipaSizeBytes: 6_000_000,
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.apkUrl).toBeNull();
    expect(parsed?.ipaUrl).toBeNull();
  });

  it('does not abort shared inFlightAutoCheck when one hook instance unmounts', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    let resolveCheck!: (v: UpdateInfo | null) => void;

    const updateInfo: UpdateInfo = {
      currentVersion: '0.3.5',
      latestVersion: '0.4.0',
      releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.0',
      downloadUrl: 'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0.apk',
      downloadLabel: '下載新版 APK',
      downloadHint: '升級',
      assetSizeBytes: null,
      assetSizeLabel: null,
      releaseNotes: 'Fix',
      publishedAt: null,
      channel: 'sideload',
      providerId: 'shared-mock',
    };

    const provider: UpdateProvider = {
      id: 'shared-mock',
      supportsAutoCheck: true,
      checkForUpdate: (ctx) => {
        capturedSignal = ctx.signal;
        return new Promise((resolve) => {
          resolveCheck = resolve;
        });
      },
    };

    const hookA = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 50,
    });
    const hookB = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      startupDelayMs: 50,
    });

    await act(async () => {
      vi.advanceTimersByTime(50);
      await Promise.resolve();
    });

    // Unmounting A must NOT abort the shared auto-check that B is awaiting
    hookA.unmount();
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      resolveCheck(updateInfo);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hookB.current.status).toBe('available');
    expect(hookB.current.update?.latestVersion).toBe('0.4.0');
    hookB.unmount();
  });

  it('transitions manual checkNow out of checking when an internal provider timeout throws AbortError', async () => {
    vi.useFakeTimers();
    const t0 = 1_760_000_000_000;
    const hangingFetch = vi.fn<typeof fetch>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    const staticProvider = createStaticFeedProvider({ timeoutMs: 100 });
    const provider = createGitHubReleaseProvider({
      timeoutMs: 100,
      fallbackProvider: staticProvider,
    });

    const hook = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      fetchImpl: hangingFetch,
      autoCheck: false,
      now: () => t0,
    });

    let pending!: Promise<UpdateInfo | null>;
    act(() => {
      pending = hook.current.checkNow();
    });
    expect(hook.current.status).toBe('checking');

    // Primary GitHub (100ms) + latest-release.json (100ms)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await pending;
    });

    expect(hook.current.status).toBe('error');
    expect(hook.current.error).toBe('檢查更新逾時，請稍後重試');
    expect(hangingFetch).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it('keeps background auto-check silent on internal timeout AbortError and keeps fetch timeout active during res.json()', async () => {
    vi.useFakeTimers();
    let nowMs = 1_760_000_000_000;
    const stalledBodyFetch = vi.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: () => new Promise(() => {}),
    } as unknown as Response));

    const staticProvider = createStaticFeedProvider({ timeoutMs: 100 });
    const provider = createGitHubReleaseProvider({
      timeoutMs: 100,
      fallbackProvider: staticProvider,
    });

    const hook = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider,
      fetchImpl: stalledBodyFetch,
      autoCheck: false,
      now: () => nowMs,
    });

    let pending!: Promise<UpdateInfo | null>;
    act(() => {
      pending = hook.current.checkNow();
    });
    expect(hook.current.status).toBe('checking');

    // Even though headers resolved immediately, stalled res.json() must still time out
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await pending;
    });
    expect(hook.current.status).toBe('error');
    expect(hook.current.error).toBe('檢查更新逾時，請稍後重試');
    expect(stalledBodyFetch).toHaveBeenCalledTimes(2);
    hook.unmount();

    // Auto-check with internal AbortError stays silent (idle) and records error backoff
    clearUpdateStorage();
    resetAppUpdateStateForTests();
    const autoProvider: UpdateProvider = {
      id: 'auto-timeout-mock',
      supportsAutoCheck: true,
      checkForUpdate: vi.fn(async () => {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }),
    };
    const autoHook = mountHook({
      channel: 'sideload',
      platform: 'android',
      currentVersion: '0.3.5',
      provider: autoProvider,
      startupDelayMs: 50,
      errorBackoffMs: 60_000,
      now: () => nowMs,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
    });
    expect(autoHook.current.status).toBe('idle');
    expect(autoHook.current.error).toBeNull();
    autoHook.unmount();
  });

  it('rejects cached update entries with non-string downloadHint/releaseNotes or invalid optional metadata types', () => {
    const baseUpdate = {
      currentVersion: '0.3.5',
      latestVersion: '0.4.0',
      releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.0',
      downloadUrl:
        'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0-android.apk',
      downloadLabel: '下載新版 APK',
      downloadHint: '升級提示',
      assetSizeBytes: 1234,
      assetSizeLabel: '1.2 KB',
      releaseNotes: '- 修正錯誤',
      publishedAt: '2026-12-27T00:00:00Z',
      channel: 'sideload',
      providerId: 'github-release',
    };

    const invalidPatches: Array<Record<string, unknown>> = [
      { downloadHint: 123 },
      { downloadHint: null },
      { releaseNotes: ['not-a-string'] },
      { releaseNotes: { text: 'obj' } },
      { assetSizeLabel: 42 },
      { assetSizeBytes: '1234' },
      { assetSizeBytes: true },
      { publishedAt: 1700000000 },
    ];

    for (const patch of invalidPatches) {
      window.localStorage.setItem(
        UPDATE_CACHE_KEY,
        JSON.stringify({
          checkedAt: Date.now(),
          platform: 'android',
          channel: 'sideload',
          update: { ...baseUpdate, ...patch },
        }),
      );
      expect(readCachedUpdate('0.3.5', 'android', 'sideload'), JSON.stringify(patch)).toBeNull();
    }

    window.localStorage.setItem(
      UPDATE_CACHE_KEY,
      JSON.stringify({
        checkedAt: Date.now(),
        platform: 'android',
        channel: 'sideload',
        update: baseUpdate,
      }),
    );
    expect(readCachedUpdate('0.3.5', 'android', 'sideload')?.update?.latestVersion).toBe('0.4.0');
  });
});

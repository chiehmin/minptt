import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  buildAltStoreSource,
  buildNightlyAltStoreSource,
  buildNightlyAltStoreSourceFromReleases,
  BUNDLE_ID,
  IOS_PRIVACY_DESCRIPTIONS,
  fetchAllGitHubReleases,
  formatAltStoreIsoDate,
  generateAltStoreSourceFile,
  IPHONE_SCREENSHOT_HEIGHT,
  IPHONE_SCREENSHOT_WIDTH,
  NIGHTLY_SOURCE_URL,
  parseNextLinkUrl,
  SITE_BASE_URL,
  SOURCE_URL,
} from './generate-altstore-source.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('generate-altstore-source', () => {
  it('formats strict RFC 3339 date without fractional seconds', () => {
    expect(formatAltStoreIsoDate('2026-12-26T13:50:12.505Z')).toBe('2026-12-26T13:50:12Z');
  });

  it('builds stable AltStore manifest preferring stable releases over prereleases', () => {
    const releases = [
      {
        tag_name: 'nightly',
        name: 'Nightly Preview (v0.1.0-nightly+5 · abc1234)',
        prerelease: true,
        draft: false,
        published_at: '2026-12-26T14:00:00Z',
        body: 'Nightly build',
        assets: [
          {
            name: 'minptt-nightly-5-ios-unsigned.ipa',
            size: 4000000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-5-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.1.0',
        name: 'v0.1.0',
        prerelease: false,
        draft: false,
        published_at: '2026-12-26T13:00:00Z',
        body: 'Initial stable release',
        assets: [
          {
            name: 'minptt-0.1.0-ios-unsigned.ipa',
            size: 3800000,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/v0.1.0/minptt-0.1.0-ios-unsigned.ipa',
          },
        ],
      },
    ];

    const manifest = buildAltStoreSource(releases);
    expect(manifest.sourceURL).toBe(SOURCE_URL);
    expect(manifest.apps).toHaveLength(1);
    expect(manifest.apps[0].bundleIdentifier).toBe(BUNDLE_ID);
    expect(manifest.apps[0].version).toBe('0.1.0');
    expect(manifest.apps[0].versions).toHaveLength(1);
    expect(manifest.apps[0].versions[0].buildVersion).toBeUndefined();
    expect(manifest.apps[0].versions[0].downloadURL).toContain('minptt-0.1.0-ios-unsigned.ipa');
    expect(manifest.apps[0].appPermissions.privacy).toEqual(IOS_PRIVACY_DESCRIPTIONS);
  });

  it('builds build-pinned Nightly AltStore manifest from nightly pre-release', () => {
    const releases = [
      {
        tag_name: 'nightly',
        name: 'Nightly Preview (v0.1.0-nightly+12 · 9f8e7d6)',
        prerelease: true,
        draft: false,
        published_at: '2026-12-26T14:10:00.123Z',
        body: 'Built from main @ `9f8e7d6`, run #12',
        assets: [
          {
            name: 'minptt-nightly-12-ios-unsigned.ipa',
            size: 4123456,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-12-ios-unsigned.ipa',
          },
        ],
      },
    ];
    const nightly = buildNightlyAltStoreSourceFromReleases(releases);
    expect(nightly).not.toBeNull();
    expect(nightly.sourceURL).toBe(NIGHTLY_SOURCE_URL);
    expect(nightly.apps[0].version).toBe('0.1.0');
    expect(nightly.apps[0].buildVersion).toBe('12');
    expect(nightly.apps[0].downloadURL).toContain(
      'minptt-nightly-12-ios-unsigned.ipa?build=12&sha=9f8e7d6',
    );
    expect(nightly.apps[0].versionDate).toBe('2026-12-26T14:10:00Z');
    expect(nightly.apps[0].appPermissions.privacy).toEqual(IOS_PRIVACY_DESCRIPTIONS);
  });

  it('defaults to the single cutting-edge nightly IPA asset with build/sha cache-buster', () => {
    const releases = [
      {
        tag_name: 'nightly',
        name: 'Nightly Preview (v0.4.4-nightly+107 · e920e70)',
        prerelease: true,
        draft: false,
        published_at: '2026-12-28T11:00:00Z',
        body: 'Built from main @ `e920e70`, run #107',
        assets: [
          {
            name: 'minptt-nightly-ios-unsigned.ipa',
            size: 1115793,
            browser_download_url:
              'https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-ios-unsigned.ipa',
          },
        ],
      },
    ];
    const nightly = buildNightlyAltStoreSourceFromReleases(releases);
    expect(nightly).not.toBeNull();
    expect(nightly.apps[0].downloadURL).toContain(
      'minptt-nightly-ios-unsigned.ipa?build=107&sha=e920e70',
    );
  });

  it('generates valid CLI nightly source directly', () => {
    const m = buildNightlyAltStoreSource({
      version: '0.1.0',
      buildVersion: '7',
      ipaSize: 4500000,
      sha: '1234567890',
    });
    expect(m.apps[0].buildVersion).toBe('7');
    expect(m.apps[0].downloadURL).toContain('minptt-nightly-ios-unsigned.ipa?build=7&sha=1234567');
    expect(m.apps[0].size).toBe(4500000);
    expect(m.news[0].imageURL).toBe(`${SITE_BASE_URL}/og-image.png`);
    expect(m.news[0].imageURL).not.toContain('desktop_3pane');
    expect(m.apps[0].appPermissions.privacy).toEqual(IOS_PRIVACY_DESCRIPTIONS);

    // Verify AltStore privacy permissions match ios/App/App/Info.plist verbatim
    const infoPlist = readFileSync(join(root, 'ios/App/App/Info.plist'), 'utf8');
    for (const [key, desc] of Object.entries(IOS_PRIVACY_DESCRIPTIONS)) {
      expect(infoPlist).toContain(`<key>${key}</key>`);
      expect(infoPlist).toContain(`<string>${desc}</string>`);
    }
  });

  it('declares iPhone screenshot dimensions matching the actual PNG assets (828x1620)', () => {
    const stable = buildAltStoreSource([]);
    const nightly = buildNightlyAltStoreSource({ version: '0.4.6', buildVersion: '1', ipaSize: 1 });

    expect(IPHONE_SCREENSHOT_WIDTH).toBe(828);
    expect(IPHONE_SCREENSHOT_HEIGHT).toBe(1620);

    for (const manifest of [stable, nightly]) {
      const shots = manifest.apps[0].screenshots.iphone;
      expect(shots.length).toBe(4);
      for (const shot of shots) {
        expect(shot.width).toBe(828);
        expect(shot.height).toBe(1620);
        const filename = shot.imageURL.split('/').pop();
        const buf = readFileSync(join(root, 'docs/screenshots', filename));
        expect(buf.readUInt32BE(16)).toBe(shot.width);
        expect(buf.readUInt32BE(20)).toBe(shot.height);
      }
    }
  });

  it('paginates GitHub releases via Link rel="next" and ignores non-GitHub-API next links', async () => {
    expect(
      parseNextLinkUrl(
        '<https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=3>; rel="last"',
      ),
    ).toBe('https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=2');
    expect(
      parseNextLinkUrl('<https://evil.example.com/releases?page=2>; rel="next"'),
    ).toBeNull();

    const makeRel = (ver, prerelease = false) => ({
      tag_name: `v${ver}`,
      name: `v${ver}`,
      prerelease,
      draft: false,
      published_at: '2026-12-27T00:00:00Z',
      body: `Release ${ver}`,
      assets: [
        {
          name: `minptt-${ver}-ios-unsigned.ipa`,
          size: 3000000,
          browser_download_url: `https://github.com/chiehmin/minptt/releases/download/v${ver}/minptt-${ver}-ios-unsigned.ipa`,
        },
      ],
    });

    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({
          link: '<https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=2>; rel="last"',
        }),
        json: async () => [makeRel('0.2.0')],
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({
          link: '<https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=1>; rel="prev"',
        }),
        json: async () => [makeRel('0.1.0')],
      });

    const tmpDir = mkdtempSync(join(tmpdir(), 'minptt-altstore-test-'));
    try {
      const outPath = join(tmpDir, 'altstore-source.json');
      const { manifest } = await generateAltStoreSourceFile(outPath, {
        fetchImpl,
        strict: true,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=1',
        expect.anything(),
      );
      expect(fetchImpl).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=2',
        expect.anything(),
      );
      expect(manifest.apps[0].versions.map((v) => v.version)).toEqual(['0.2.0', '0.1.0']);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('falls back to page incrementing when Link header is absent and stops when page has < 100 items', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ tag_name: `v0.1.${i}` }));
    const page2 = [{ tag_name: 'v0.0.1' }];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => page1,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => page2,
      });

    const all = await fetchAllGitHubReleases(fetchImpl, 'chiehmin/minptt', '', { maxAttempts: 1 });
    expect(all).toHaveLength(101);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://api.github.com/repos/chiehmin/minptt/releases?per_page=100&page=2',
      expect.anything(),
    );
  });
});

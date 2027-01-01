import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const RETIRED_DISTRIBUTION_RE =
  /altstore|altserver|obtainium|imranr|sidestore|livecontainer|ios-sideload/i;

function readRepoFile(relPath) {
  return readFileSync(join(root, relPath), 'utf8');
}

describe('Store & direct-download link contracts', () => {
  it('omits retired AltStore, SideStore, LiveContainer, Obtainium, and ios-sideload references across public docs and site files', () => {
    const wikiFiles = readdirSync(join(root, 'docs/wiki'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `docs/wiki/${name}`);

    const files = [
      'site/index.html',
      'site/privacy.html',
      'site/terms.html',
      'site/support.html',
      'README.md',
      'scripts/build-site.mjs',
      'scripts/fetch-latest-release.mjs',
      '.github/workflows/pages.yml',
      '.github/workflows/mobile.yml',
      ...wikiFiles,
    ];

    for (const relPath of files) {
      const content = readRepoFile(relPath);
      expect(RETIRED_DISTRIBUTION_RE.test(content), `Found retired distribution ref in ${relPath}`).toBe(
        false,
      );
    }

    expect(existsSync(join(root, 'docs/ios-sideload.md'))).toBe(false);
    expect(existsSync(join(root, 'scripts/generate-altstore-source.mjs'))).toBe(false);
  });

  it('keeps direct APK and IPA download placeholders in site/index.html and Nightly assets in README.md', () => {
    const siteHtml = readRepoFile('site/index.html');
    expect(siteHtml).toContain('id="android-apk-btn"');
    expect(siteHtml).toContain('id="ios-ipa-link"');
    expect(siteHtml).toContain('__LATEST_APK_URL__');
    expect(siteHtml).toContain('__LATEST_IPA_URL__');
    expect(siteHtml).toContain('__LATEST_APK_VERSION__');
    expect(siteHtml).toContain('__LATEST_IPA_VERSION__');
    expect(siteHtml).toContain('class="hero-alt"');
    expect(siteHtml).toContain('data-latest-apk-link');
    expect(siteHtml).toContain('data-latest-ipa-link');

    const readme = readRepoFile('README.md');
    expect(readme).toContain('https://github.com/chiehmin/minptt/releases/latest');
    expect(readme).toContain('https://github.com/chiehmin/minptt/releases/tag/nightly');
    expect(readme).toContain(
      'https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-android.apk',
    );
    expect(readme).toContain(
      'https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-ios-unsigned.ipa',
    );
  });

  it('keeps the landing page focused and omits retired clutter blocks', () => {
    const siteHtml = readRepoFile('site/index.html');
    expect(siteHtml).not.toContain('id="nightly-channel"');
    expect(siteHtml).not.toContain('store-notice');
    expect(siteHtml).not.toContain('store-tag');
    expect(siteHtml).not.toContain('store-strip');
    expect(siteHtml).not.toContain('ios-tabs');
    expect(siteHtml).not.toContain('class="final"');
    expect(siteHtml).not.toContain('ver-pill');
    expect(siteHtml).not.toContain('mini-steps');
  });

  it('does not expose private testing invite links or unapproved live store links yet', () => {
    const siteHtml = readRepoFile('site/index.html');
    const readme = readRepoFile('README.md');
    for (const content of [siteHtml, readme]) {
      expect(content).not.toContain('play.google.com/apps/internaltest');
      expect(content).not.toContain('testflight.apple.com');
      expect(content).not.toContain('apps.apple.com/app/');
      expect(content).not.toContain('play.google.com/store/apps/details');
    }
  });
});

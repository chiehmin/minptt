import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildRobotsTxt,
  buildSitemapXml,
  extractFaqItems,
  LOCALE_SEO,
  renderLocaleSeoHtml,
  renderRootSeoHtml,
  SITE_BASE_URL,
  stampDemoIndexHtml,
  stampNightlyDemoIndexHtml,
  stripOtherLangElements,
  SUPPORTED_SITE_LOCALES,
} from './build-site.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const siteHtml = readFileSync(join(root, 'site/index.html'), 'utf8');
const siteRobots = readFileSync(join(root, 'site/robots.txt'), 'utf8');
const siteSitemap = readFileSync(join(root, 'site/sitemap.xml'), 'utf8');
const appIndexHtml = readFileSync(join(root, 'index.html'), 'utf8');

const COMPETITOR_RE = new RegExp(
  '\\b(?:' + ['j', 'be', 'mo', 'pi'].map((p) => `${p}ptt`).join('|') + ')\\b',
  'i',
);

function extractVisibleBody(html) {
  const m = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html);
  if (!m) return '';
  return m[1]
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
}

function parseJsonLd(html) {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(html);
  expect(m, 'JSON-LD script tag missing').not.toBeNull();
  return JSON.parse(m[1]);
}

function assertWellFormedSitemap(xml) {
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  expect(xml).toContain('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
  expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  expect(xml).toContain('</urlset>');

  const openUrls = xml.match(/<url>/g) ?? [];
  const closeUrls = xml.match(/<\/url>/g) ?? [];
  expect(openUrls.length).toBeGreaterThanOrEqual(4);
  expect(openUrls.length).toBe(closeUrls.length);

  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  expect(locs).toContain(`${SITE_BASE_URL}/`);
  expect(locs).toContain(`${SITE_BASE_URL}/zh-tw/`);
  expect(locs).toContain(`${SITE_BASE_URL}/en/`);
  expect(locs).toContain(`${SITE_BASE_URL}/demo/`);
  for (const loc of locs) {
    expect(loc.startsWith(`${SITE_BASE_URL}/`)).toBe(true);
    expect(loc).not.toContain('nightly');
  }
  expect(xml).not.toContain('/demo/nightly/');

  const lastmods = [...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
  expect(lastmods).toHaveLength(locs.length);
  for (const d of lastmods) {
    expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }

  expect(xml).toContain(`<loc>${SITE_BASE_URL}/</loc>`);
  expect(xml).toMatch(/<loc>https:\/\/cmwang\.dev\/minptt\/<\/loc>[\s\S]*?<priority>1\.0<\/priority>/);
  expect(xml).toMatch(/<loc>https:\/\/cmwang\.dev\/minptt\/demo\/<\/loc>[\s\S]*?<priority>0\.7<\/priority>/);
  expect(xml).toContain(`xhtml:link rel="alternate" hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/"`);
  expect(xml).toContain(`xhtml:link rel="alternate" hreflang="en" href="${SITE_BASE_URL}/en/"`);
  expect(xml).toContain(`xhtml:link rel="alternate" hreflang="x-default" href="${SITE_BASE_URL}/"`);
}

function assertValidRobots(txt) {
  expect(txt).toContain('User-agent: *');
  expect(txt).toContain('Allow: /');
  expect(txt).toContain('Allow: /minptt/demo/demo-snapshot.json');
  expect(txt).toContain('Disallow: /minptt/demo/nightly/');
  expect(txt).toContain('Disallow: /minptt/*.json$');
  expect(txt).toContain(`Sitemap: ${SITE_BASE_URL}/sitemap.xml`);
}

function assertLandingPageSeo(html, { expectedCanonical, expectedLang, expectedLocale, expectedAltLocale, expectResolvedVersion }) {
  // Canonical & reciprocal hreflang
  expect(html).toContain(`<link rel="canonical" href="${expectedCanonical}" />`);
  expect(html).toContain(`hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/"`);
  expect(html).toContain(`hreflang="zh-TW" href="${SITE_BASE_URL}/zh-tw/"`);
  expect(html).toContain(`hreflang="en" href="${SITE_BASE_URL}/en/"`);
  expect(html).toContain(`hreflang="x-default" href="${SITE_BASE_URL}/"`);

  // Complete Open Graph & Twitter Cards
  expect(html).toContain('<meta property="og:type" content="website" />');
  expect(html).toContain('<meta property="og:site_name" content="MinPtt" />');
  expect(html).toContain(`<meta property="og:url" content="${expectedCanonical}" />`);
  expect(html).toContain(`<meta property="og:locale" content="${expectedLocale}" />`);
  expect(html).toContain(`<meta property="og:locale:alternate" content="${expectedAltLocale}" />`);
  expect(html).toContain(`<meta property="og:image" content="${SITE_BASE_URL}/og-image.png" />`);
  expect(html).toContain('<meta property="og:image:width" content="1200" />');
  expect(html).toContain('<meta property="og:image:height" content="630" />');
  expect(html).toMatch(/<meta[\s\S]*?property="og:image:alt"[\s\S]*?content="[^"]+"/i);
  expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
  expect(html).toContain(`<meta name="twitter:image" content="${SITE_BASE_URL}/og-image.png" />`);
  expect(html).toMatch(/<meta\s+name="twitter:title"\s+content="[^"]+"/i);
  expect(html).toMatch(/<meta[\s\S]*?name="twitter:description"[\s\S]*?content="[^"]+"/i);

  // Semantic HTML: single <h1>, no skipped heading levels, <main> landmark, descriptive alt on all <img>
  const visibleBody = extractVisibleBody(html);
  const h1Matches = visibleBody.match(/<h1\b/gi) ?? [];
  expect(h1Matches).toHaveLength(1);
  expect(visibleBody).toContain('<main>');
  expect(visibleBody).toContain('</main>');
  expect(visibleBody).toMatch(/<footer\b/i);

  const headingLevels = [...visibleBody.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
  expect(headingLevels[0]).toBe(1);
  for (let i = 1; i < headingLevels.length; i++) {
    expect(headingLevels[i] - headingLevels[i - 1]).toBeLessThanOrEqual(1);
  }

  const imgs = [...visibleBody.matchAll(/<img\b([^>]*)>/gi)];
  expect(imgs.length).toBeGreaterThanOrEqual(7);
  for (const [, attrs] of imgs) {
    const altMatch = /\balt="([^"]+)"/i.exec(attrs);
    expect(altMatch, `img missing descriptive alt: ${attrs}`).not.toBeNull();
    expect(altMatch[1].trim().length).toBeGreaterThanOrEqual(6);
  }

  // Valid JSON-LD: SoftwareApplication + FAQPage synced with visible FAQ items
  const ld = parseJsonLd(html);
  expect(ld['@context']).toBe('https://schema.org');
  expect(Array.isArray(ld['@graph'])).toBe(true);

  const app = ld['@graph'].find((n) => n['@type'] === 'SoftwareApplication');
  const faq = ld['@graph'].find((n) => n['@type'] === 'FAQPage');
  expect(app).toBeDefined();
  expect(faq).toBeDefined();

  expect(app.name).toBe('MinPtt');
  expect(app.applicationCategory).toBe('CommunicationApplication');
  expect(app.operatingSystem).toBe('Android, iOS, iPadOS, Web');
  expect(app.offers.price).toBe('0');
  expect(app.offers.priceCurrency).toBe(expectedLang === 'en' ? 'USD' : 'TWD');
  expect(app.url).toBe(expectedCanonical);
  expect(app.downloadUrl).toBe('https://github.com/chiehmin/minptt/releases/latest');
  expect(app.image).toBe(`${SITE_BASE_URL}/icon-512.png`);
  expect(Array.isArray(app.screenshot) && app.screenshot.length).toBeGreaterThanOrEqual(3);
  expect(app.codeRepository).toBe('https://github.com/chiehmin/minptt');
  expect(app.license).toBe('https://github.com/chiehmin/minptt/blob/main/LICENSE');
  expect(app.author?.name).toBe('Chieh-Min Wang');
  expect(app.inLanguage).toBe(expectedLang);

  if (expectResolvedVersion) {
    expect(app.softwareVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(html).not.toMatch(/__LATEST_[A-Z_]+__/);
  }

  expect(faq.inLanguage).toBe(expectedLang);
  expect(faq.mainEntity).toHaveLength(7);
  for (const q of faq.mainEntity) {
    expect(q['@type']).toBe('Question');
    expect(q.name.length).toBeGreaterThan(5);
    expect(q.acceptedAnswer?.['@type']).toBe('Answer');
    expect(q.acceptedAnswer.text.length).toBeGreaterThan(15);
  }
  const signupFaq = faq.mainEntity.find((q) =>
    expectedLang === 'en'
      ? q.name === 'How do I register a new PTT account?'
      : q.name === '還沒有 PTT 帳號怎麼註冊？',
  );
  expect(signupFaq, 'PTT signup FAQ missing from JSON-LD').toBeDefined();
  expect(signupFaq.acceptedAnswer.text).toContain('https://term.ptt.cc/');
  expect(signupFaq.acceptedAnswer.text).toContain('(U)ser → (R)egister');

  // Zero competitor mentions
  expect(COMPETITOR_RE.test(html)).toBe(false);
}

describe('Source SEO assets (site/index.html, site/robots.txt, site/sitemap.xml)', () => {
  it('maintains valid site/robots.txt and site/sitemap.xml matching build generators', () => {
    assertValidRobots(siteRobots);
    expect(siteRobots).toBe(buildRobotsTxt());
    assertWellFormedSitemap(siteSitemap);
  });

  it('keeps site/index.html valid with canonical, hreflang, OG/Twitter, JSON-LD, and clean semantics', () => {
    expect(siteHtml).toMatch(/<html\s+lang="zh-Hant"/i);
    assertLandingPageSeo(siteHtml, {
      expectedCanonical: `${SITE_BASE_URL}/`,
      expectedLang: 'zh-Hant',
      expectedLocale: 'zh_TW',
      expectedAltLocale: 'en_US',
      expectResolvedVersion: false,
    });
    const ld = parseJsonLd(siteHtml);
    const app = ld['@graph'].find((n) => n['@type'] === 'SoftwareApplication');
    expect(app.softwareVersion).toBe('__LATEST_VERSION__');
  });
});

describe('Build-time multilingual SEO generators (scripts/build-site.mjs)', () => {
  it('strips nested tags inside non-active language spans without breaking sibling markup', () => {
    const sample =
      '<body><h1><span lang="zh-TW">把純淨<br /><span class="grad">還給 PTT</span></span>' +
      '<span lang="en">Pure PTT<br /><span class="grad">Daily Reading</span></span></h1></body>';

    expect(stripOtherLangElements(sample, 'zh-TW')).toBe(
      '<body><h1><span lang="zh-TW">把純淨<br /><span class="grad">還給 PTT</span></span></h1></body>',
    );
    expect(stripOtherLangElements(sample, 'en')).toBe(
      '<body><h1><span lang="en">Pure PTT<br /><span class="grad">Daily Reading</span></span></h1></body>',
    );
  });

  it('renders root landing page with resolved version and synced FAQ JSON-LD', () => {
    const baked = siteHtml
      .replaceAll('__LATEST_APK_URL__', 'https://github.com/chiehmin/minptt/releases/latest')
      .replaceAll('__LATEST_IPA_URL__', 'https://github.com/chiehmin/minptt/releases/latest')
      .replaceAll('__LATEST_APK_VERSION__', 'v0.3.6')
      .replaceAll('__LATEST_IPA_VERSION__', 'v0.3.6')
      .replaceAll('__LATEST_VERSION__', '0.3.6');
    const rendered = renderRootSeoHtml(baked, { version: '0.3.6' });

    assertLandingPageSeo(rendered, {
      expectedCanonical: `${SITE_BASE_URL}/`,
      expectedLang: 'zh-Hant',
      expectedLocale: 'zh_TW',
      expectedAltLocale: 'en_US',
      expectResolvedVersion: true,
    });
  });

  for (const lang of SUPPORTED_SITE_LOCALES) {
    it(`generates a pure single-language static page for ${lang}`, () => {
      const meta = LOCALE_SEO[lang];
      const baked = siteHtml
        .replaceAll('__LATEST_APK_URL__', 'https://github.com/chiehmin/minptt/releases/latest')
        .replaceAll('__LATEST_IPA_URL__', 'https://github.com/chiehmin/minptt/releases/latest')
        .replaceAll('__LATEST_APK_VERSION__', 'v0.3.6')
        .replaceAll('__LATEST_IPA_VERSION__', 'v0.3.6')
        .replaceAll('__LATEST_VERSION__', '0.3.6');
      const rendered = renderLocaleSeoHtml(baked, { lang, version: '0.3.6' });
      const visibleBody = extractVisibleBody(rendered);

      expect(rendered).toContain(
        `<html lang="${meta.htmlLang}" data-lang="${lang}" data-fixed-lang="${lang}" data-asset-base=".." data-theme="dark">`,
      );
      expect(rendered).toContain(`<title>${meta.title.replaceAll('&', '&amp;')}</title>`);

      for (const other of SUPPORTED_SITE_LOCALES.filter((l) => l !== lang)) {
        const leaked = visibleBody.match(new RegExp(`(?<![-\\w])lang="${other}"`, 'g')) ?? [];
        expect(leaked, `leaked lang="${other}" in ${lang} page`).toHaveLength(0);
      }

      const faqItems = extractFaqItems(rendered);
      expect(faqItems).toHaveLength(7);
      const signupItem = faqItems.find((item) =>
        lang === 'en'
          ? item.question === 'How do I register a new PTT account?'
          : item.question === '還沒有 PTT 帳號怎麼註冊？',
      );
      expect(signupItem).toBeDefined();
      expect(signupItem?.answer).toContain('https://term.ptt.cc/');
      expect(signupItem?.answer).toContain('(U)ser → (R)egister');

      // Relative assets adjusted for subdirectory
      expect(rendered).toContain('href="../favicon.svg"');
      expect(rendered).toContain('srcset="../screenshots/desktop.webp"');
      expect(rendered).toContain('src="../screenshots/desktop.png"');
      expect(rendered).toContain('href="../demo/"');
      expect(rendered).not.toContain('src="./screenshots/');
      expect(rendered).not.toContain('srcset="./screenshots/');

      assertLandingPageSeo(rendered, {
        expectedCanonical: `${SITE_BASE_URL}/${meta.slug}/`,
        expectedLang: meta.htmlLang,
        expectedLocale: meta.ogLocale,
        expectedAltLocale: meta.ogLocaleAlternate,
        expectResolvedVersion: true,
      });

      const ld = parseJsonLd(rendered);
      const faq = ld['@graph'].find((n) => n['@type'] === 'FAQPage');
      expect(faq.mainEntity[0].name).toBe(faqItems[0].question);
    });
  }

  it('stamps canonical into Stable Demo HTML and noindex into Nightly Demo HTML', () => {
    const demoHtml = stampDemoIndexHtml(appIndexHtml);
    expect(demoHtml).toContain(`<link rel="canonical" href="${SITE_BASE_URL}/demo/" />`);
    expect(demoHtml).toContain(`<meta property="og:url" content="${SITE_BASE_URL}/demo/" />`);
    expect(demoHtml).not.toContain('noindex');

    const nightlyHtml = stampNightlyDemoIndexHtml(appIndexHtml);
    expect(nightlyHtml).toContain('<meta name="robots" content="noindex, follow" />');
    // Idempotency check
    expect(stampNightlyDemoIndexHtml(nightlyHtml).match(/name="robots"/g)).toHaveLength(1);
  });

  it('builds a well-formed sitemap.xml with stamped lastmod and no nightly URLs', () => {
    assertWellFormedSitemap(buildSitemapXml({ lastmod: '2026-12-27' }));
  });

  it('redirects 404.html only to fixed same-origin paths without slicing untrusted pathname prefixes', () => {
    const buildSiteSrc = readFileSync(join(root, 'scripts/build-site.mjs'), 'utf8');
    expect(buildSiteSrc).toContain("location.replace('/minptt/demo/nightly/' + location.hash)");
    expect(buildSiteSrc).toContain("location.replace('/minptt/demo/' + location.hash)");
    expect(buildSiteSrc).not.toContain('p.slice(0,');
  });
});

describe('Built _site/ SEO artifacts (post `npm run build:site`)', () => {
  const outDir = join(root, '_site');
  const hasBuiltSite = existsSync(join(outDir, 'index.html'));

  it.skipIf(!hasBuiltSite)('validates built _site/robots.txt and _site/sitemap.xml', () => {
    assertValidRobots(readFileSync(join(outDir, 'robots.txt'), 'utf8'));
    assertWellFormedSitemap(readFileSync(join(outDir, 'sitemap.xml'), 'utf8'));
  });

  it.skipIf(!hasBuiltSite)('validates built _site/index.html, _site/zh-tw/index.html, and _site/en/index.html', () => {
    const rootBuilt = readFileSync(join(outDir, 'index.html'), 'utf8');
    assertLandingPageSeo(rootBuilt, {
      expectedCanonical: `${SITE_BASE_URL}/`,
      expectedLang: 'zh-Hant',
      expectedLocale: 'zh_TW',
      expectedAltLocale: 'en_US',
      expectResolvedVersion: true,
    });

    const zhBuilt = readFileSync(join(outDir, 'zh-tw/index.html'), 'utf8');
    assertLandingPageSeo(zhBuilt, {
      expectedCanonical: `${SITE_BASE_URL}/zh-tw/`,
      expectedLang: 'zh-Hant',
      expectedLocale: 'zh_TW',
      expectedAltLocale: 'en_US',
      expectResolvedVersion: true,
    });
    expect(extractVisibleBody(zhBuilt)).not.toMatch(/(?<![-\w])lang="en"/);

    const enBuilt = readFileSync(join(outDir, 'en/index.html'), 'utf8');
    assertLandingPageSeo(enBuilt, {
      expectedCanonical: `${SITE_BASE_URL}/en/`,
      expectedLang: 'en',
      expectedLocale: 'en_US',
      expectedAltLocale: 'zh_TW',
      expectResolvedVersion: true,
    });
    expect(extractVisibleBody(enBuilt)).not.toMatch(/(?<![-\w])lang="zh-TW"/);
  });

  it.skipIf(!hasBuiltSite || !existsSync(join(root, 'dist-demo/index.html')))(
    'validates _site/demo/index.html canonical link',
    () => {
      const demoBuilt = readFileSync(join(outDir, 'demo/index.html'), 'utf8');
      expect(demoBuilt).toContain(`<link rel="canonical" href="${SITE_BASE_URL}/demo/" />`);
      expect(demoBuilt).not.toContain('noindex');
    },
  );

  it.skipIf(!hasBuiltSite || !existsSync(join(root, 'dist-demo-nightly/index.html')))(
    'validates _site/demo/nightly/index.html noindex robots directive',
    () => {
      const nightlyBuilt = readFileSync(join(outDir, 'demo/nightly/index.html'), 'utf8');
      expect(nightlyBuilt).toContain('<meta name="robots" content="noindex, follow" />');
    },
  );
});

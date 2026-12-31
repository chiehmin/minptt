// Assembles the GitHub Pages distribution site in `_site/`:
//   _site/index.html                   <- MinPtt download & AltStore/Obtainium landing page
//   _site/zh-tw/index.html             <- Pure Traditional Chinese static SEO landing page
//   _site/en/index.html                <- Pure English static SEO landing page
//   _site/robots.txt & sitemap.xml     <- Crawler directives & multilingual XML sitemap
//   _site/demo/                        <- Stable Web Demo build (dist-demo/) + demo-snapshot.json
//   _site/demo/nightly/                <- Nightly Web Demo build (dist-demo-nightly/) + demo-snapshot.json
//   _site/altstore-source.json         <- Stable AltStore source manifest
//   _site/altstore-nightly-source.json <- Nightly AltStore source manifest (when nightly release exists)
//   _site/obtainium-stable.json        <- Obtainium JSON import config (Stable)
//   _site/obtainium-nightly.json       <- Obtainium JSON import config (Nightly)
//   _site/latest-release.json          <- Latest APK/IPA direct download metadata
//   _site/icon-*.png & screenshots/*   <- Assets referenced by AltStore & landing page
//   _site/404.html & _site/.nojekyll   <- SPA fallback & raw GitHub Pages serving
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildObtainiumExportJson,
  generateAltStoreSourceFile,
} from './generate-altstore-source.mjs';

export const SITE_BASE_URL = 'https://cmwang.dev/minptt';

export const LOCALE_SEO = {
  'zh-TW': {
    slug: 'zh-tw',
    htmlLang: 'zh-Hant',
    ogLocale: 'zh_TW',
    ogLocaleAlternate: 'en_US',
    priceCurrency: 'TWD',
    alternateName: 'MinPtt 批踢踢實業坊 App',
    title: 'MinPtt — 開源無廣告 PTT App（iOS / Android / 平板 / Web）',
    description:
      '免費開源、無廣告的現代化批踢踢實業坊 PTT App（支援 iOS / Android / 平板 / Web）。進電梯或切換 Wi-Fi / 5G 也不斷線，自動偵測 80 欄 ANSI 看板模式、即時推文與流暢單手手勢，免安裝即可線上試用。',
    ogTitle: 'MinPtt — 開源無廣告 PTT App（iOS / Android / 平板 / Web）',
    ogDescription:
      '免費開源、無廣告的批踢踢實業坊 PTT App。進電梯、切換 Wi-Fi / 5G 也不斷線，內建 80 欄 ANSI 看板模式與流暢手勢，支援 Obtainium／Sideloadly 安裝。',
    imageAlt:
      'MinPtt — 開源無廣告的現代化批踢踢實業坊 PTT App（支援 iOS、Android、摺疊機、平板與桌面雙欄）',
  },
  en: {
    slug: 'en',
    htmlLang: 'en',
    ogLocale: 'en_US',
    ogLocaleAlternate: 'zh_TW',
    priceCurrency: 'USD',
    alternateName: 'MinPtt Open-Source PTT Client',
    title: 'MinPtt — Free Open-Source, Ad-Free PTT App (iOS / Android / Tablet / Web)',
    description:
      'Free, open-source, ad-free modern PTT (批踢踢實業坊) app for iOS, Android, iPadOS & Web. Never disconnects in elevators or on Wi-Fi↔5G handoffs, featuring auto-detected 80-col ANSI Board Mode, live pushes, and native swipe gestures.',
    ogTitle: 'MinPtt — Free Open-Source, Ad-Free PTT App (iOS / Android / Tablet / Web)',
    ogDescription:
      'Open-source, ad-free PTT client for iOS, Android, iPadOS & Web. Never disconnects in elevators or Wi-Fi↔5G switches, with 80-col ANSI Board Mode and mobile-first swipe gestures.',
    imageAlt: 'MinPtt — Free, open-source, ad-free PTT app across desktop, tablet, and mobile',
  },
};

export const SUPPORTED_SITE_LOCALES = Object.keys(LOCALE_SEO);

const IMAGE_ALTS_BY_LOCALE = {
  'zh-TW': {
    'icon-192.png': 'MinPtt App 圖示',
    'desktop.png': 'MinPtt 桌面雙欄式介面 — 左側導覽列、文章列表與即時推文閱讀',
    'mobile-reader-dark.png': 'MinPtt 手機深色主題文章閱讀與即時推文介面',
    'desktop-light.png': 'MinPtt 日間高對比淺色主題雙欄式 PTT 閱讀介面',
    'mobile-board-mode.png': 'MinPtt 80 欄 ANSI 看板模式 — NBA Boxscore 計分板原色零折行',
    'mobile-list.png': 'MinPtt 熱門文章與 6 小時／24 小時即時篩選列表',
    'mobile-boards.png': 'MinPtt 我的最愛看板自動同步與最近瀏覽紀錄',
    'mobile-reader-light.png': 'MinPtt 日間高對比淺色主題手機文章閱讀與推文討論',
    'duo-outer-dark.png': 'MinPtt iPhone Duo 合蓋外螢幕實機截圖 — 右側共享垂直導覽列與深色熱門文章',
    'duo-outer-light.png': 'MinPtt iPhone Duo 合蓋外螢幕淺色實機截圖 — 右側垂直導覽列與看板清單',
    'duo-inner-dark.png': 'MinPtt iPhone Duo 展開內螢幕深色實機截圖 — 雙欄並列文章閱讀與右側垂直導覽列',
    'duo-inner-light.png': 'MinPtt iPhone Duo 展開內螢幕淺色實機截圖 — 高對比雙欄閱讀與右側垂直導覽列',
  },
  en: {
    'icon-192.png': 'MinPtt app icon',
    'desktop.png': 'MinPtt desktop 2-pane workspace with navigation rail, article list, and live reader',
    'mobile-reader-dark.png': 'MinPtt mobile dark theme article reader and live pushes',
    'desktop-light.png': 'MinPtt high-contrast light theme 2-pane PTT reading workspace',
    'mobile-board-mode.png': 'MinPtt 80-column ANSI Board Mode showing zero-wrap NBA boxscore',
    'mobile-list.png': 'MinPtt Hot Feed with 6h and 24h article filtering',
    'mobile-boards.png': 'MinPtt auto-synced PTT Favorites and recent boards list',
    'mobile-reader-light.png': 'MinPtt high-contrast light theme mobile article reader',
    'duo-outer-dark.png': 'MinPtt on iPhone Duo closed outer display in dark mode with right-edge vertical navigation bar',
    'duo-outer-light.png': 'MinPtt on iPhone Duo closed outer display in light mode with right-edge vertical navigation bar and boards',
    'duo-inner-dark.png': 'MinPtt on iPhone Duo unfolded inner display in dark mode with 2-pane reader and right-edge vertical bar',
    'duo-inner-light.png': 'MinPtt on iPhone Duo unfolded inner display in light mode with 2-pane reader and right-edge vertical bar',
  },
};

const JSONLD_BLOCK_RE =
  /<!-- __SEO_JSONLD_START__ -->[\s\S]*?<!-- __SEO_JSONLD_END__ -->/;

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeHtmlText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function decodeHtmlEntities(text) {
  return String(text)
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ');
}

function stripTagsToPlainText(html) {
  return decodeHtmlEntities(
    String(html)
      .replace(/<(?:br|\/p|\/div|\/li)\b[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips elements inside <body> whose `lang` attribute belongs to another locale
 * (i.e. in SUPPORTED_SITE_LOCALES and !== keepLang), accurately handling nested
 * tags of the same name while preserving <script> and <style> blocks verbatim.
 */
export function stripOtherLangElements(html, keepLang) {
  const bodyMatch = /<body\b[^>]*>/i.exec(html);
  const bodyCloseIdx = html.lastIndexOf('</body>');
  if (!bodyMatch || bodyCloseIdx < 0) return html;

  const bodyStart = bodyMatch.index + bodyMatch[0].length;
  const prefix = html.slice(0, bodyStart);
  const body = html.slice(bodyStart, bodyCloseIdx);
  const suffix = html.slice(bodyCloseIdx);

  const otherLangs = new Set(SUPPORTED_SITE_LOCALES.filter((l) => l !== keepLang));
  const out = [];
  let i = 0;

  while (i < body.length) {
    const lt = body.indexOf('<', i);
    if (lt < 0) {
      out.push(body.slice(i));
      break;
    }
    if (lt > i) {
      out.push(body.slice(i, lt));
      i = lt;
    }

    if (body.startsWith('<!--', i)) {
      const end = body.indexOf('-->', i + 4);
      const next = end < 0 ? body.length : end + 3;
      out.push(body.slice(i, next));
      i = next;
      continue;
    }

    const rawBlock = /^<(script|style)\b/i.exec(body.slice(i, i + 16));
    if (rawBlock) {
      const closeRe = new RegExp(`</${rawBlock[1]}\\s*>`, 'i');
      const m = closeRe.exec(body.slice(i));
      const next = m ? i + m.index + m[0].length : body.length;
      out.push(body.slice(i, next));
      i = next;
      continue;
    }

    const gt = body.indexOf('>', i + 1);
    if (gt < 0) {
      out.push(body.slice(i));
      break;
    }

    const tag = body.slice(i, gt + 1);
    const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)\b([\s\S]*?)(\/?)>$/.exec(tag);
    if (openMatch && openMatch[3] !== '/') {
      const tagName = openMatch[1].toLowerCase();
      const attrs = openMatch[2];
      const langAttr = /\blang=["']([^"']+)["']/i.exec(attrs);
      if (langAttr && otherLangs.has(langAttr[1])) {
        let depth = 1;
        let scan = gt + 1;
        const tokenRe = new RegExp(`<(/?)(${tagName})(?:\\s[^>]*?)?(/?)>`, 'gi');
        tokenRe.lastIndex = scan;
        while (depth > 0) {
          const m = tokenRe.exec(body);
          if (!m) {
            scan = body.length;
            break;
          }
          if (m[1] === '/') {
            depth -= 1;
          } else if (m[3] !== '/') {
            depth += 1;
          }
          scan = m.index + m[0].length;
        }
        i = scan;
        continue;
      }
    }

    out.push(tag);
    i = gt + 1;
  }

  return prefix + out.join('') + suffix;
}

/**
 * Extracts visible FAQ Q&A pairs from `<details class="faq-item">` in single-locale HTML
 * so FAQPage JSON-LD always stays in 100% sync with visible on-page copy.
 */
export function extractFaqItems(singleLocaleHtml) {
  const items = [];
  const re =
    /<details\b[^>]*class="[^"]*\bfaq-item\b[^"]*"[^>]*>[\s\S]*?<summary[^>]*>([\s\S]*?)<\/summary>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>[\s\S]*?<\/details>/gi;
  let match;
  while ((match = re.exec(singleLocaleHtml)) !== null) {
    const question = stripTagsToPlainText(match[1]);
    const answer = stripTagsToPlainText(match[2]);
    if (question && answer) {
      items.push({ question, answer });
    }
  }
  return items;
}

export function buildJsonLdObject({ lang = 'zh-TW', version, pageUrl, faqItems = [] }) {
  const meta = LOCALE_SEO[lang] ?? LOCALE_SEO['zh-TW'];
  const cleanVersion =
    version === '__LATEST_VERSION__'
      ? '__LATEST_VERSION__'
      : String(version || '0.5.10').replace(/^v/i, '');

  const graph = [
    {
      '@type': 'SoftwareApplication',
      name: 'MinPtt',
      alternateName: meta.alternateName,
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'Android, iOS, iPadOS, Web',
      softwareVersion: cleanVersion,
      isAccessibleForFree: true,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: meta.priceCurrency,
      },
      inLanguage: meta.htmlLang,
      url: pageUrl,
      downloadUrl: 'https://github.com/chiehmin/minptt/releases/latest',
      installUrl: `${pageUrl}#download`,
      image: `${SITE_BASE_URL}/icon-512.png`,
      screenshot: [
        `${SITE_BASE_URL}/og-image.png`,
        `${SITE_BASE_URL}/screenshots/desktop.png`,
        `${SITE_BASE_URL}/screenshots/duo-inner-dark.png`,
        `${SITE_BASE_URL}/screenshots/duo-outer-dark.png`,
        `${SITE_BASE_URL}/screenshots/mobile-board-mode.png`,
        `${SITE_BASE_URL}/screenshots/mobile-reader-dark.png`,
      ],
      codeRepository: 'https://github.com/chiehmin/minptt',
      license: 'https://github.com/chiehmin/minptt/blob/main/LICENSE',
      description: meta.description,
      author: {
        '@type': 'Person',
        name: 'Chieh-Min Wang',
        url: 'https://cmwang.dev',
      },
    },
  ];

  if (Array.isArray(faqItems) && faqItems.length > 0) {
    graph.push({
      '@type': 'FAQPage',
      inLanguage: meta.htmlLang,
      mainEntity: faqItems.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      })),
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

export function buildJsonLdScript({ lang = 'zh-TW', version, pageUrl, faqItems = [] }) {
  const payload = buildJsonLdObject({ lang, version, pageUrl, faqItems });
  const json = JSON.stringify(payload).replace(/<\/script/gi, '<\\/script');
  return [
    '    <!-- __SEO_JSONLD_START__ -->',
    `    <script type="application/ld+json">${json}</script>`,
    '    <!-- __SEO_JSONLD_END__ -->',
  ].join('\n');
}

function replaceJsonLdBlock(html, scriptBlock) {
  if (JSONLD_BLOCK_RE.test(html)) {
    return html.replace(JSONLD_BLOCK_RE, scriptBlock.trim());
  }
  return html.replace('</head>', `${scriptBlock}\n  </head>`);
}

function localizeImageAlts(html, lang) {
  const map = IMAGE_ALTS_BY_LOCALE[lang];
  if (!map) return html;
  return html.replace(/<img\b([^>]*?)>/gi, (full, attrs) => {
    const srcMatch = /\bsrc=["']([^"']+)["']/i.exec(attrs);
    if (!srcMatch) return full;
    const filename = srcMatch[1].split('/').pop();
    const nextAlt = filename ? map[filename] : undefined;
    if (!nextAlt) return full;
    const escaped = escapeHtmlAttr(nextAlt);
    if (/\balt=["'][^"']*["']/i.test(attrs)) {
      return `<img${attrs.replace(/\balt=["'][^"']*["']/i, `alt="${escaped}"`)}>`;
    }
    return `<img${attrs} alt="${escaped}">`;
  });
}

/**
 * Stamps freshly extracted FAQ JSON-LD & resolved version into the root `/minptt/` page
 * while preserving full client-side zh-TW / en switching.
 */
export function renderRootSeoHtml(html, { version }) {
  const faqItems = extractFaqItems(stripOtherLangElements(html, 'zh-TW'));
  const jsonLdBlock = buildJsonLdScript({
    lang: 'zh-TW',
    version,
    pageUrl: `${SITE_BASE_URL}/`,
    faqItems,
  });
  return replaceJsonLdBlock(html, jsonLdBlock);
}

/**
 * Renders a pure single-language static HTML page for `/zh-tw/` or `/en/`
 * with localized metadata, self-referencing canonical URL, reciprocal hreflang,
 * locale-matched JSON-LD, stripped other-locale DOM nodes, and relative asset
 * paths adjusted for one directory level deeper.
 */
export function renderLocaleSeoHtml(html, { lang, version }) {
  const meta = LOCALE_SEO[lang];
  if (!meta) {
    throw new Error(`Unsupported locale: ${lang}`);
  }
  const pageUrl = `${SITE_BASE_URL}/${meta.slug}/`;

  let out = html
    .replace(
      /<html\b[^>]*>/i,
      `<html lang="${meta.htmlLang}" data-lang="${lang}" data-fixed-lang="${lang}" data-asset-base=".." data-theme="dark">`,
    )
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(meta.title)}</title>`)
    .replace(
      /<meta\s+name="description"[\s\S]*?\/>/i,
      `<meta name="description" content="${escapeHtmlAttr(meta.description)}" />`,
    )
    .replace(
      /<meta\s+property="og:title"[\s\S]*?\/>/i,
      `<meta property="og:title" content="${escapeHtmlAttr(meta.ogTitle)}" />`,
    )
    .replace(
      /<meta\s+property="og:description"[\s\S]*?\/>/i,
      `<meta property="og:description" content="${escapeHtmlAttr(meta.ogDescription)}" />`,
    )
    .replace(
      /<meta\s+property="og:image:alt"[\s\S]*?\/>/i,
      `<meta property="og:image:alt" content="${escapeHtmlAttr(meta.imageAlt)}" />`,
    )
    .replace(
      /<meta\s+property="og:url"[\s\S]*?\/>/i,
      `<meta property="og:url" content="${pageUrl}" />`,
    )
    .replace(
      /<meta\s+property="og:locale"[\s\S]*?\/>/i,
      `<meta property="og:locale" content="${meta.ogLocale}" />`,
    )
    .replace(
      /<meta\s+property="og:locale:alternate"[\s\S]*?\/>/i,
      `<meta property="og:locale:alternate" content="${meta.ogLocaleAlternate}" />`,
    )
    .replace(
      /<meta\s+name="twitter:title"[\s\S]*?\/>/i,
      `<meta name="twitter:title" content="${escapeHtmlAttr(meta.ogTitle)}" />`,
    )
    .replace(
      /<meta\s+name="twitter:description"[\s\S]*?\/>/i,
      `<meta name="twitter:description" content="${escapeHtmlAttr(meta.ogDescription)}" />`,
    )
    .replace(
      /<meta\s+name="twitter:image:alt"[\s\S]*?\/>/i,
      `<meta name="twitter:image:alt" content="${escapeHtmlAttr(meta.imageAlt)}" />`,
    )
    .replace(
      /<link\s+rel="canonical"[\s\S]*?\/>/i,
      `<link rel="canonical" href="${pageUrl}" />`,
    );

  // Strip other locales from <body> so crawlers see pure single-language text
  out = stripOtherLangElements(out, lang);
  out = localizeImageAlts(out, lang);

  // Adjust relative `./` asset and sibling links for the one-level-deeper locale directory
  out = out.replace(/(\b(?:href|src|srcset)=")\.\//g, '$1../');

  const faqItems = extractFaqItems(out);
  const jsonLdBlock = buildJsonLdScript({ lang, version, pageUrl, faqItems });
  return replaceJsonLdBlock(out, jsonLdBlock);
}

export function buildSitemapXml({ lastmod } = {}) {
  const dateStr = lastmod || new Date().toISOString().slice(0, 10);
  const alternates = [
    `    <xhtml:link rel="alternate" hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/" />`,
    `    <xhtml:link rel="alternate" hreflang="zh-TW" href="${SITE_BASE_URL}/zh-tw/" />`,
    `    <xhtml:link rel="alternate" hreflang="en" href="${SITE_BASE_URL}/en/" />`,
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_BASE_URL}/" />`,
  ].join('\n');

  const urls = [
    { loc: `${SITE_BASE_URL}/`, priority: '1.0', alternates },
    { loc: `${SITE_BASE_URL}/zh-tw/`, priority: '1.0', alternates },
    { loc: `${SITE_BASE_URL}/en/`, priority: '1.0', alternates },
    { loc: `${SITE_BASE_URL}/demo/`, priority: '0.7' },
  ];

  const entries = urls
    .map((u) =>
      [
        '  <url>',
        `    <loc>${u.loc}</loc>`,
        `    <lastmod>${dateStr}</lastmod>`,
        `    <priority>${u.priority}</priority>`,
        u.alternates || null,
        '  </url>',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    entries,
    '</urlset>',
    '',
  ].join('\n');
}

export function buildRobotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /minptt/demo/demo-snapshot.json',
    'Disallow: /minptt/demo/nightly/',
    'Disallow: /minptt/*.json$',
    '',
    `Sitemap: ${SITE_BASE_URL}/sitemap.xml`,
    '',
  ].join('\n');
}

export function stampDemoIndexHtml(html) {
  let out = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    '<title>MinPtt 線上試用 Demo — 免安裝體驗開源無廣告 PTT App</title>',
  );
  const headAdditions = [];
  if (!out.includes('rel="canonical"')) {
    headAdditions.push(`    <link rel="canonical" href="${SITE_BASE_URL}/demo/" />`);
  }
  if (!out.includes('property="og:url"')) {
    headAdditions.push(
      '    <meta property="og:type" content="website" />',
      '    <meta property="og:site_name" content="MinPtt" />',
      '    <meta property="og:title" content="MinPtt 線上試用 Demo — 免安裝體驗開源無廣告 PTT App" />',
      '    <meta property="og:description" content="免安裝即可在瀏覽器試用 MinPtt 開源無廣告 PTT 介面、左右滑動分頁與 80 欄 NBA 看板模式。" />',
      `    <meta property="og:url" content="${SITE_BASE_URL}/demo/" />`,
      `    <meta property="og:image" content="${SITE_BASE_URL}/og-image.png" />`,
      '    <meta property="og:locale" content="zh_TW" />',
    );
  }
  if (headAdditions.length > 0) {
    out = out.replace(/(\s*)<\/head>/i, `\n${headAdditions.join('\n')}\n  </head>`);
  }
  return out;
}

export function stampNightlyDemoIndexHtml(html) {
  if (/\bname=["']robots["']/i.test(html)) {
    return html;
  }
  return html.replace(/(\s*)<\/head>/i, '\n    <meta name="robots" content="noindex, follow" />\n  </head>');
}

export function verifyDemoAssets(demoDir, baseUrlPrefix, label, expectSnapshot) {
  const indexFile = join(demoDir, 'index.html');
  if (!existsSync(indexFile)) {
    throw new Error(`Missing ${label} index.html at ${indexFile}`);
  }
  const html = readFileSync(indexFile, 'utf8');
  const refs = [];
  const attrRe = /\b(?:src|href)=["']([^"']+)["']/gi;
  let match;
  while ((match = attrRe.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('data:') || raw.startsWith('#')) {
      continue;
    }
    refs.push(raw);
  }
  if (refs.length === 0) {
    throw new Error(`${label} index.html contains no local asset references`);
  }
  for (const ref of refs) {
    let relPath;
    if (ref.startsWith(baseUrlPrefix)) {
      relPath = ref.slice(baseUrlPrefix.length);
    } else if (ref.startsWith('./')) {
      relPath = ref.slice(2);
    } else if (ref.startsWith('/')) {
      throw new Error(
        `${label} index.html contains root-relative asset "${ref}" outside "${baseUrlPrefix}"`,
      );
    } else {
      relPath = ref;
    }
    const cleanRel = relPath.split(/[?#]/)[0];
    if (!cleanRel) continue;
    const diskPath = join(demoDir, cleanRel);
    if (!existsSync(diskPath)) {
      throw new Error(`${label} references missing asset "${ref}" (expected at ${diskPath})`);
    }
  }
  if (expectSnapshot) {
    const snapFile = join(demoDir, 'demo-snapshot.json');
    if (!existsSync(snapFile)) {
      throw new Error(`${label} is missing demo-snapshot.json at ${snapFile}`);
    }
    const parsed = JSON.parse(readFileSync(snapFile, 'utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.hotBoards) ||
      parsed.hotBoards.length === 0 ||
      !parsed.boards ||
      typeof parsed.boards !== 'object' ||
      Object.keys(parsed.boards).length === 0 ||
      !parsed.articles ||
      typeof parsed.articles !== 'object' ||
      Object.keys(parsed.articles).length === 0
    ) {
      throw new Error(`${label} demo-snapshot.json failed schema validation`);
    }
  }
}

export async function buildSite() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const out = join(root, '_site');
  const demoDist = join(root, 'dist-demo');
  const nightlyDemoDist = join(root, 'dist-demo-nightly');
  const snapshotArtifactPath = join(root, 'artifacts/demo-snapshot.json');
  const snapshotBaselinePath = join(root, 'site/demo-snapshot.json');
  const snapshotPath = existsSync(snapshotArtifactPath) ? snapshotArtifactPath : snapshotBaselinePath;
  const requireDemo = process.env.MINPTT_REQUIRE_DEMO === '1';

  if (requireDemo) {
    if (!existsSync(join(demoDist, 'index.html'))) {
      console.error('Stable demo build not found — run `npm run build:demo` first.');
      process.exit(1);
    }
    if (!existsSync(join(nightlyDemoDist, 'index.html'))) {
      console.error('Nightly demo build not found — run `npm run build:demo:nightly` first.');
      process.exit(1);
    }
    if (!existsSync(snapshotPath)) {
      console.error('Demo snapshot not found — run `npm run demo:snapshot` first.');
      process.exit(1);
    }
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  // Copy static landing page (includes site/screenshots/*.webp, site/og-image.png, site/robots.txt; skip raw baseline snapshot at site root)
  cpSync(join(root, 'site'), out, {
    recursive: true,
    filter: (src) => src !== snapshotBaselinePath,
  });

  // Copy icons to root of _site (for AltStore iconURL & favicon)
  cpSync(join(root, 'public/favicon.svg'), join(out, 'favicon.svg'));
  for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
    const src = join(root, 'public/icons', f);
    if (existsSync(src)) cpSync(src, join(out, f));
  }

  // Merge PNG fallbacks & AltStore screenshots from docs/screenshots into _site/screenshots
  const shotsDir = join(root, 'docs/screenshots');
  if (existsSync(shotsDir)) {
    mkdirSync(join(out, 'screenshots'), { recursive: true });
    for (const shot of [
      'desktop.png',
      'desktop-light.png',
      'mobile-boards.png',
      'mobile-list.png',
      'mobile-reader-dark.png',
      'mobile-reader-light.png',
      'mobile-board-mode.png',
      'duo-outer-dark.png',
      'duo-outer-light.png',
      'duo-inner-dark.png',
      'duo-inner-light.png',
    ]) {
      const src = join(shotsDir, shot);
      if (existsSync(src)) cpSync(src, join(out, 'screenshots', shot));
    }
  }

  const hasSnapshot = existsSync(snapshotPath);

  // Copy Stable Web Demo (/minptt/demo/) + static daily snapshot
  const includedDemos = [];
  if (existsSync(join(demoDist, 'index.html'))) {
    const demoOut = join(out, 'demo');
    cpSync(demoDist, demoOut, { recursive: true });
    if (hasSnapshot) {
      cpSync(snapshotPath, join(demoOut, 'demo-snapshot.json'));
    }
    const demoIndexPath = join(demoOut, 'index.html');
    const demoHtml = readFileSync(demoIndexPath, 'utf8');
    writeFileSync(demoIndexPath, stampDemoIndexHtml(demoHtml), 'utf8');
    verifyDemoAssets(demoOut, '/minptt/demo/', 'Stable demo (/minptt/demo/)', requireDemo || hasSnapshot);
    includedDemos.push('/demo/');
  }

  // Copy Nightly Web Demo (/minptt/demo/nightly/) + static daily snapshot
  if (existsSync(join(nightlyDemoDist, 'index.html'))) {
    const nightlyOut = join(out, 'demo', 'nightly');
    cpSync(nightlyDemoDist, nightlyOut, { recursive: true });
    if (hasSnapshot) {
      cpSync(snapshotPath, join(nightlyOut, 'demo-snapshot.json'));
    }
    const nightlyIndexPath = join(nightlyOut, 'index.html');
    const nightlyHtml = readFileSync(nightlyIndexPath, 'utf8');
    writeFileSync(nightlyIndexPath, stampNightlyDemoIndexHtml(nightlyHtml), 'utf8');
    verifyDemoAssets(
      nightlyOut,
      '/minptt/demo/nightly/',
      'Nightly demo (/minptt/demo/nightly/)',
      requireDemo || hasSnapshot,
    );
    includedDemos.push('/demo/nightly/');
  }

  // Generate Obtainium JSON import configs (Stable & Nightly)
  writeFileSync(
    join(out, 'obtainium-stable.json'),
    `${JSON.stringify(buildObtainiumExportJson({ nightly: false }), null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(out, 'obtainium-nightly.json'),
    `${JSON.stringify(buildObtainiumExportJson({ nightly: true }), null, 2)}\n`,
    'utf8',
  );

  // Generate AltStore manifests + latest release metadata from GitHub Releases
  const { latestRelease } = await generateAltStoreSourceFile(join(out, 'altstore-source.json'), {
    latestReleaseOutputPath: join(out, 'latest-release.json'),
    nightlyOutputPath: join(out, 'altstore-nightly-source.json'),
  });

  // Bake latest release URLs & version numbers into landing page HTML
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const fallbackVersion = String(pkg.version || '0.5.10').replace(/^v/i, '');
  const resolvedVersion = latestRelease.version || fallbackVersion;
  const apkVersion = latestRelease.apkVersion || resolvedVersion;
  const ipaVersion = latestRelease.ipaVersion || resolvedVersion;
  const apkUrl = latestRelease.apkUrl || latestRelease.releaseUrl;
  const ipaUrl = latestRelease.ipaUrl || latestRelease.releaseUrl;

  const indexPath = join(out, 'index.html');
  let html = readFileSync(indexPath, 'utf8');
  html = html
    .replaceAll('__LATEST_APK_URL__', apkUrl)
    .replaceAll('__LATEST_IPA_URL__', ipaUrl)
    .replaceAll('__LATEST_APK_VERSION__', `v${apkVersion}`)
    .replaceAll('__LATEST_IPA_VERSION__', `v${ipaVersion}`)
    .replaceAll('__LATEST_VERSION__', resolvedVersion);

  // Write SEO-enhanced root landing page + pure single-language static pages (/zh-tw/, /en/)
  writeFileSync(indexPath, renderRootSeoHtml(html, { version: resolvedVersion }), 'utf8');
  for (const lang of SUPPORTED_SITE_LOCALES) {
    const slug = LOCALE_SEO[lang].slug;
    const dir = join(out, slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'index.html'),
      renderLocaleSeoHtml(html, { lang, version: resolvedVersion }),
      'utf8',
    );
  }

  // Stamp sitemap.xml (with current UTC YYYY-MM-DD lastmod) & robots.txt
  writeFileSync(join(out, 'sitemap.xml'), buildSitemapXml(), 'utf8');
  writeFileSync(join(out, 'robots.txt'), buildRobotsTxt(), 'utf8');

  // Unknown paths: route /demo/nightly/* to Nightly Demo, /demo/* to Stable Demo, else landing page.
  // Always redirect to fixed same-origin paths so crafted `//host/...` paths can never open-redirect.
  writeFileSync(
    join(out, '404.html'),
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>MinPtt</title><script>
var p = location.pathname;
if (p.indexOf('/demo/nightly/') >= 0) {
  location.replace('/minptt/demo/nightly/' + location.hash);
} else if (p.indexOf('/demo/') >= 0) {
  location.replace('/minptt/demo/' + location.hash);
} else {
  location.replace('/minptt/');
}
</script>
`,
    'utf8',
  );
  writeFileSync(join(out, '.nojekyll'), '', 'utf8');

  console.log(
    `Built MinPtt Pages site into ${out} (version v${resolvedVersion}, locales: /zh-tw/, /en/, sitemap.xml, robots.txt${
      includedDemos.length > 0 ? `, demos: ${includedDemos.join(', ')}` : ''
    }${hasSnapshot ? ', snapshot: demo-snapshot.json' : ''}).`,
  );
}

const isCliEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  await buildSite();
}

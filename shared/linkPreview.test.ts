import { describe, expect, it } from 'vitest';
import {
  buildDirectImageLinkPreview,
  decodeHtmlEntities,
  isBlockedHostname,
  isBlockedIpAddress,
  isDirectImageContentType,
  isPreviewableUrl,
  parseLinkPreviewHtml,
} from './linkPreview';

describe('isPreviewableUrl', () => {
  it('accepts normal public http and https URLs', () => {
    expect(isPreviewableUrl('https://example.com/article/123')).toBe(true);
    expect(isPreviewableUrl('http://www.udn.com/news/story/1234/5678?from=ptt')).toBe(true);
    expect(isPreviewableUrl('https://github.com/chiehmin/minptt/issues/1')).toBe(true);
    expect(isPreviewableUrl('https://93.184.216.34/page')).toBe(true);
  });

  it('rejects non-http(s) protocols and invalid URLs', () => {
    expect(isPreviewableUrl('')).toBe(false);
    expect(isPreviewableUrl('not-a-url')).toBe(false);
    expect(isPreviewableUrl('javascript:alert(1)')).toBe(false);
    expect(isPreviewableUrl('data:text/html,<h1>hi</h1>')).toBe(false);
    expect(isPreviewableUrl('file:///etc/passwd')).toBe(false);
    expect(isPreviewableUrl('ftp://example.com/file')).toBe(false);
    expect(isPreviewableUrl('https://user:pass@example.com/secret')).toBe(false);
  });

  it('rejects localhost, .local, .internal, .localhost, and single-label hosts', () => {
    expect(isPreviewableUrl('http://localhost/admin')).toBe(false);
    expect(isPreviewableUrl('http://localhost:3000/api')).toBe(false);
    expect(isPreviewableUrl('http://localhost./api')).toBe(false);
    expect(isPreviewableUrl('https://sub.localhost/test')).toBe(false);
    expect(isPreviewableUrl('http://printer.local/status')).toBe(false);
    expect(isPreviewableUrl('http://metadata.google.internal/computeMetadata/v1/')).toBe(false);
    expect(isPreviewableUrl('http://intranet/dashboard')).toBe(false);
  });

  it('rejects private, loopback, link-local, CGNAT, ULA, and reserved IPv4/IPv6 literals', () => {
    const blocked = [
      'http://127.0.0.1/',
      'http://127.1/',
      'http://2130706433/',
      'http://0.0.0.0/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://172.31.255.254/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://100.127.255.254/',
      'http://224.0.0.1/',
      'http://255.255.255.255/',
      'http://[::1]/',
      'http://[::]/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://[fe80::1]/',
      'http://[ff02::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[64:ff9b::127.0.0.1]/',
    ];
    for (const url of blocked) {
      expect(isPreviewableUrl(url), `expected blocked: ${url}`).toBe(false);
    }
    // Adjacent public ranges must still pass
    expect(isPreviewableUrl('http://172.15.0.1/')).toBe(true);
    expect(isPreviewableUrl('http://172.32.0.1/')).toBe(true);
    expect(isPreviewableUrl('http://100.63.255.255/')).toBe(true);
    expect(isPreviewableUrl('http://100.128.0.1/')).toBe(true);
  });

  it('rejects direct non-HTML media and binary file extensions', () => {
    const extensions = [
      'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico',
      'mp4', 'mov', 'webm', 'mp3', 'wav',
      'pdf', 'zip', 'rar', '7z', 'tar', 'gz', 'apk', 'ipa', 'exe', 'dmg',
    ];
    for (const ext of extensions) {
      expect(
        isPreviewableUrl(`https://cdn.example.com/files/sample.${ext}?dl=1`),
        `expected rejected extension .${ext}`,
      ).toBe(false);
    }
    expect(isPreviewableUrl('https://example.com/article.html')).toBe(true);
    expect(isPreviewableUrl('https://example.com/view?img=photo.jpg')).toBe(true);
  });
});

describe('isBlockedIpAddress & isBlockedHostname', () => {
  it('classifies public vs private IPv4/IPv6 accurately and fails closed on malformed IPs', () => {
    expect(isBlockedIpAddress('8.8.8.8')).toBe(false);
    expect(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isBlockedIpAddress('::ffff:8.8.8.8')).toBe(false);
    expect(isBlockedIpAddress('::ffff:192.168.0.1')).toBe(true);
    expect(isBlockedIpAddress('fe80::1%en0')).toBe(true);
    // Fail-closed for malformed / non-canonical IP inputs
    expect(isBlockedIpAddress('')).toBe(true);
    expect(isBlockedIpAddress('not-an-ip')).toBe(true);
    expect(isBlockedIpAddress('127.1')).toBe(true);
    expect(isBlockedIpAddress('0x7f.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('::g')).toBe(true);
    // Valid hostnames must remain allowed by isBlockedHostname
    expect(isBlockedHostname('example.com')).toBe(false);
    expect(isBlockedHostname('www.ptt.cc')).toBe(false);
    expect(isBlockedHostname('foo.local.')).toBe(true);
  });
});

describe('decodeHtmlEntities', () => {
  it('decodes named, decimal, and hex entities without double-unescaping', () => {
    expect(
      decodeHtmlEntities('Tom &amp; Jerry &lt;3&gt; &quot;Hi&quot; &apos;ok&apos; &mdash;&ndash;&hellip;&copy;'),
    ).toBe('Tom & Jerry <3> "Hi" \'ok\' \u2014\u2013\u2026\u00a9');
    expect(decodeHtmlEntities('&#21488;&#28771; &#x1F680;')).toBe('台灣 🚀');
    expect(decodeHtmlEntities('&amp;lt;script&amp;gt;')).toBe('&lt;script&gt;');
  });
});

describe('parseLinkPreviewHtml', () => {
  it('extracts Open Graph tags with arbitrary attribute order, quotes, and newlines', () => {
    const html = `<!doctype html>
<html>
  <head>
    <meta
      content="MinPtt &amp; Open Graph &mdash; 預覽卡片"
      property='og:title'
    />
    <meta content='這是一段   包含換行\n與   多餘空白的描述 &hellip;' property="og:description">
    <meta property="og:image" content="/assets/cover.jpg?v=2" />
    <meta content="MinPtt Blog" property="og:site_name">
    <title>Fallback Title</title>
  </head>
  <body><p>Hello</p></body>
</html>`;

    const result = parseLinkPreviewHtml(html, 'https://www.example.com/posts/hello');
    expect(result).toEqual({
      url: 'https://www.example.com/posts/hello',
      title: 'MinPtt & Open Graph \u2014 預覽卡片',
      description: '這是一段 包含換行 與 多餘空白的描述 \u2026',
      image: 'https://www.example.com/assets/cover.jpg?v=2',
      siteName: 'MinPtt Blog',
      domain: 'example.com',
    });
  });

  it('falls back to twitter cards and standard title / description tags', () => {
    const html = `
      <head>
        <meta name="twitter:title" content="Twitter Title" />
        <meta name="description" content="Standard Meta Description" />
        <meta name="twitter:image:src" content="//cdn.example.net/pic.png" />
      </head>
    `;
    const result = parseLinkPreviewHtml(html, 'https://news.example.net/story/1');
    expect(result).toEqual({
      url: 'https://news.example.net/story/1',
      title: 'Twitter Title',
      description: 'Standard Meta Description',
      image: 'https://cdn.example.net/pic.png',
      domain: 'news.example.net',
    });
  });

  it('uses <title> when og:title and twitter:title are absent and ignores commented meta tags', () => {
    const html = `
      <head>
        <!-- <meta property="og:title" content="Commented Out" /> -->
        <title>  頁面標題 &#x2605;  </title>
      </head>
    `;
    const result = parseLinkPreviewHtml(html, 'https://example.org/page');
    expect(result).toEqual({
      url: 'https://example.org/page',
      title: '頁面標題 ★',
      domain: 'example.org',
    });
  });

  it('rejects javascript:/data: og:image and falls back to safe og:image:secure_url', () => {
    const html = `
      <head>
        <meta property="og:title" content="Safe Card" />
        <meta property="og:image" content="javascript:alert(1)" />
        <meta property="og:image:secure_url" content="https://img.example.com/safe.jpg" />
      </head>
    `;
    const result = parseLinkPreviewHtml(html, 'https://example.com/a');
    expect(result?.image).toBe('https://img.example.com/safe.jpg');

    const dataOnlyHtml = `
      <head>
        <meta property="og:title" content="No Data Img" />
        <meta property="og:image" content="data:image/png;base64,AAAA" />
      </head>
    `;
    const res2 = parseLinkPreviewHtml(dataOnlyHtml, 'https://example.com/b');
    expect(res2?.image).toBeUndefined();
    expect(res2?.title).toBe('No Data Img');
  });

  it('truncates long titles (<= 160) and descriptions (<= 260)', () => {
    const longTitle = 'A'.repeat(220);
    const longDesc = 'B'.repeat(350);
    const html = `<head>
      <meta property="og:title" content="${longTitle}" />
      <meta property="og:description" content="${longDesc}" />
    </head>`;
    const result = parseLinkPreviewHtml(html, 'https://example.com/long');
    expect(result?.title?.length).toBeLessThanOrEqual(160);
    expect(result?.title?.endsWith('\u2026')).toBe(true);
    expect(result?.description?.length).toBeLessThanOrEqual(260);
    expect(result?.description?.endsWith('\u2026')).toBe(true);
  });

  it('upgrades known HTTPS image hosts from http:// to https:// in og:image', () => {
    const html = `
      <head>
        <meta property="og:title" content="Imgur OG" />
        <meta property="og:image" content="http://i.imgur.com/TN8U8Dq.jpg" />
      </head>
    `;
    const result = parseLinkPreviewHtml(html, 'https://example.com/post');
    expect(result?.image).toBe('https://i.imgur.com/TN8U8Dq.jpg');
  });

  it('returns null when no title, description, or image is found', () => {
    expect(parseLinkPreviewHtml('<html><head><meta charset="utf-8"></head><body>Hi</body></html>', 'https://example.com')).toBeNull();
    expect(parseLinkPreviewHtml('', 'https://example.com')).toBeNull();
    expect(parseLinkPreviewHtml('<title>Ok</title>', 'not-a-url')).toBeNull();
  });

  it('handles quoted angle brackets, script/style blocks, and uppercase tags', () => {
    const html = `
      <HEAD>
        <SCRIPT>const s = '<meta property="og:title" content="Fake Script" />';</SCRIPT>
        <style>/* <meta property="og:description" content="Fake Style" /> */</style>
        <metatag property="og:title" content="Wrong Tag" />
        <META PROPERTY="OG:TITLE" CONTENT="A > B &amp; 'C'" />
        <meta name='description' content='One > Two' />
        <titles>Wrong Title</titles>
      </HEAD>
    `;
    expect(parseLinkPreviewHtml(html, 'https://example.com/q')).toEqual({
      url: 'https://example.com/q',
      title: "A > B & 'C'",
      description: 'One > Two',
      domain: 'example.com',
    });
  });

  it('parses 96 KB adversarial ReDoS payloads in linear time (< 200ms)', () => {
    const payloads = [
      '<meta '.repeat(16_384),
      '<!--'.repeat(24_576),
      `<meta content="${'a'.repeat(98_000)}`,
      '<script>'.repeat(12_288),
      '<style>'.repeat(14_043),
      '<title>'.repeat(14_043),
      `<meta ${'a="'.repeat(16_000)}>`,
    ];

    for (const payload of payloads) {
      const start = performance.now();
      const res = parseLinkPreviewHtml(payload, 'https://example.com/redos');
      const elapsed = performance.now() - start;
      expect(res).toBeNull();
      expect(elapsed, `payload starting with ${payload.slice(0, 24)} took ${elapsed.toFixed(1)}ms`).toBeLessThan(200);
    }
  });
});

describe('isDirectImageContentType & buildDirectImageLinkPreview', () => {
  it('recognizes direct raster image MIME types and rejects HTML/binary types', () => {
    expect(isDirectImageContentType('image/jpeg')).toBe(true);
    expect(isDirectImageContentType('image/jpg; charset=binary')).toBe(true);
    expect(isDirectImageContentType('image/png')).toBe(true);
    expect(isDirectImageContentType('image/gif')).toBe(true);
    expect(isDirectImageContentType('image/webp')).toBe(true);
    expect(isDirectImageContentType('image/svg+xml')).toBe(false);
    expect(isDirectImageContentType('text/html')).toBe(false);
    expect(isDirectImageContentType('application/pdf')).toBe(false);
    expect(isDirectImageContentType(null)).toBe(false);
  });

  it('builds safe image-only LinkPreviewData and blocks private/invalid URLs', () => {
    expect(buildDirectImageLinkPreview('https://cdn.example.com/photo.jpg')).toEqual({
      url: 'https://cdn.example.com/photo.jpg',
      domain: 'cdn.example.com',
      image: 'https://cdn.example.com/photo.jpg',
    });
    expect(buildDirectImageLinkPreview('http://i.imgur.com/TN8U8Dq.jpg')).toEqual({
      url: 'https://i.imgur.com/TN8U8Dq.jpg',
      domain: 'i.imgur.com',
      image: 'https://i.imgur.com/TN8U8Dq.jpg',
    });
    expect(buildDirectImageLinkPreview('http://127.0.0.1/internal.jpg')).toBeNull();
    expect(buildDirectImageLinkPreview('javascript:alert(1)')).toBeNull();
  });

  it('ignores Object.prototype keys during named HTML entity decoding', () => {
    expect(decodeHtmlEntities('&constructor; &toString; &__proto__; &amp;')).toBe(
      '&constructor; &toString; &__proto__; &',
    );
  });

  it('binds http/https ports to their scheme and blocks additional IANA reserved CIDRs', () => {
    expect(isPreviewableUrl('http://example.com:80/a')).toBe(true);
    expect(isPreviewableUrl('https://example.com:443/a')).toBe(true);
    expect(isPreviewableUrl('http://example.com:443/a')).toBe(false);
    expect(isPreviewableUrl('https://example.com:80/a')).toBe(false);

    for (const blocked of [
      '192.0.0.1',
      '192.0.2.1',
      '198.18.0.1',
      '198.19.255.254',
      '198.51.100.1',
      '203.0.113.1',
      '::ffff:0:0:1',
      '64:ff9b:1::1',
      '2001::1',
      '2001:db8::1',
      '2002:c000:201::1',
    ]) {
      expect(isBlockedIpAddress(blocked), blocked).toBe(true);
    }
    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);
    expect(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });
});

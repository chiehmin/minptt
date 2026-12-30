// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
  saveImage: vi.fn<(opts: { url: string; filename?: string }) => Promise<{ saved?: boolean; filename?: string }>>(),
  openBrowser: vi.fn<(opts: { url: string }) => Promise<void>>(),
  share: vi.fn(),
  copyToClipboard: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.isNativePlatform(),
    getPlatform: () => mocks.getPlatform(),
  },
  registerPlugin: () => ({
    saveImage: (opts: { url: string; filename?: string }) => mocks.saveImage(opts),
    openBrowser: (opts: { url: string }) => mocks.openBrowser(opts),
    share: (opts: unknown) => mocks.share(opts),
    copyToClipboard: (opts: unknown) => mocks.copyToClipboard(opts),
  }),
}));

import { deriveImageFilename, openExternalUrl, saveImageNative, shareArticleNative } from './pttNative';

describe('deriveImageFilename & saveImageNative', () => {
  const origFetch = globalThis.fetch;
  const origOpen = window.open;
  const origCreateObjectUrl = URL.createObjectURL;
  const origRevokeObjectUrl = URL.revokeObjectURL;

  beforeEach(() => {
    mocks.isNativePlatform.mockReset().mockReturnValue(false);
    mocks.getPlatform.mockReset().mockReturnValue('web');
    mocks.saveImage.mockReset();
    mocks.openBrowser.mockReset().mockResolvedValue(undefined);
    mocks.share.mockReset();
    mocks.copyToClipboard.mockReset();
    window.open = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    window.open = origOpen;
    URL.createObjectURL = origCreateObjectUrl;
    URL.revokeObjectURL = origRevokeObjectUrl;
    vi.useRealTimers();
  });

  it('derives sanitized filenames from URL paths and ignores empty/invalid URLs', () => {
    expect(deriveImageFilename('https://i.meee.com.tw/PQDtMES.jpg?w=1080')).toBe('PQDtMES.jpg');
    expect(deriveImageFilename('https://example.com/a/b/my%20photo%20(1).png')).toBe('my_photo_1_.png');
    expect(deriveImageFilename('https://example.com/')).toBeUndefined();
    expect(deriveImageFilename('not-a-url')).toBeUndefined();
  });

  it('rejects non-http(s) URLs without touching native bridge or fetch', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    expect(await saveImageNative('javascript:alert(1)')).toEqual({
      status: 'error',
      code: 'INVALID_URL',
      message: '不支援的圖片網址',
    });
    expect(await saveImageNative('file:///etc/passwd')).toEqual({
      status: 'error',
      code: 'INVALID_URL',
      message: '不支援的圖片網址',
    });
    expect(mocks.saveImage).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('delegates to PttNative.saveImage on native and maps cancellation and error codes', async () => {
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('ios');

    mocks.saveImage.mockResolvedValueOnce({ saved: true, filename: 'cat.gif' });
    expect(await saveImageNative('https://i.imgur.com/cat.gif')).toEqual({
      status: 'saved',
      filename: 'cat.gif',
    });
    expect(mocks.saveImage).toHaveBeenCalledWith({
      url: 'https://i.imgur.com/cat.gif',
      filename: 'cat.gif',
    });

    mocks.saveImage.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' }));
    expect(await saveImageNative('https://i.imgur.com/cat.gif')).toMatchObject({
      status: 'error',
      code: 'PERMISSION_DENIED',
      message: '請至系統「設定」允許 MinPtt 儲存照片',
    });

    mocks.saveImage.mockRejectedValueOnce(Object.assign(new Error('big'), { code: 'IMAGE_TOO_LARGE' }));
    expect(await saveImageNative('https://i.imgur.com/big.png')).toMatchObject({
      status: 'error',
      code: 'IMAGE_TOO_LARGE',
      message: '圖片超過 20 MB 大小上限',
    });

    mocks.saveImage.mockRejectedValueOnce(Object.assign(new Error('cancel'), { code: 'REQUEST_CANCELLED' }));
    expect(await saveImageNative('https://i.imgur.com/cat.gif')).toEqual({ status: 'cancelled' });
  });

  it('downloads via CORS blob on Web and falls back to window.open when blocked or non-image', async () => {
    vi.useFakeTimers();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:mock-1');
    URL.revokeObjectURL = vi.fn();
    globalThis.fetch = vi.fn(async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    ) as unknown as typeof fetch;

    const okRes = await saveImageNative('https://i.imgur.com/abc.webp');
    expect(okRes).toEqual({ status: 'saved', filename: 'abc.jpg' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://i.imgur.com/abc.webp',
      expect.objectContaining({ referrerPolicy: 'no-referrer' }),
    );
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // verb.tw requires origin Referer when Fetch metadata headers are sent (#75)
    const verbRes = await saveImageNative('https://i.verb.tw/mGkkiPSX.jpg');
    expect(verbRes).toEqual({ status: 'saved', filename: 'mGkkiPSX.jpg' });
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      'https://i.verb.tw/mGkkiPSX.jpg',
      expect.objectContaining({ referrerPolicy: 'strict-origin-when-cross-origin' }),
    );
    vi.advanceTimersByTime(1000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
    clickSpy.mockRestore();

    // CORS-blocked fetch falls back to opening original URL in a new tab
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const openedRes = await saveImageNative('https://i.meee.com.tw/blocked.jpg');
    expect(openedRes.status).toBe('opened');
    expect(window.open).toHaveBeenCalledWith(
      'https://i.meee.com.tw/blocked.jpg',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('rejects oversized Web Content-Length and skips non-image bodies before calling res.blob()', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:mock-unused');
    const cancelBig = vi.fn(async () => {});
    const blobBig = vi.fn();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      headers: new Headers({
        'content-length': String(21 * 1024 * 1024),
        'content-type': 'image/jpeg',
      }),
      body: { cancel: cancelBig },
      blob: blobBig,
    })) as unknown as typeof fetch;

    const tooBig = await saveImageNative('https://i.imgur.com/huge.jpg');
    expect(tooBig).toMatchObject({ status: 'error', code: 'IMAGE_TOO_LARGE' });
    expect(blobBig).not.toHaveBeenCalled();
    expect(cancelBig).toHaveBeenCalledTimes(1);

    const cancelHtml = vi.fn(async () => {});
    const blobHtml = vi.fn();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      body: { cancel: cancelHtml },
      blob: blobHtml,
    })) as unknown as typeof fetch;

    const nonImage = await saveImageNative('https://example.com/page.jpg');
    expect(nonImage.status).toBe('opened');
    expect(blobHtml).not.toHaveBeenCalled();
    expect(cancelHtml).toHaveBeenCalledTimes(1);
    expect(window.open).toHaveBeenCalledWith(
      'https://example.com/page.jpg',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('returns cancelled from shareArticleNative on REQUEST_CANCELLED without falling back to clipboard', async () => {
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('ios');
    mocks.share.mockRejectedValueOnce(
      Object.assign(new Error('Share dismissed'), { code: 'REQUEST_CANCELLED' }),
    );

    const res = await shareArticleNative({
      title: 'Test',
      url: 'https://www.ptt.cc/bbs/Test/M.1.A.1.html',
    });
    expect(res).toBe('cancelled');
    expect(mocks.copyToClipboard).not.toHaveBeenCalled();
  });

  it('does not fall back to window.open on NO_BROWSER, INVALID_URL, or Android PTT web URLs (prevents self-loop)', async () => {
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('android');

    mocks.openBrowser.mockRejectedValueOnce(Object.assign(new Error('no browser'), { code: 'NO_BROWSER' }));
    await openExternalUrl('https://www.ptt.cc/bbs/NBA/M.1735000001.A.ABC.html');
    expect(window.open).not.toHaveBeenCalled();

    mocks.openBrowser.mockRejectedValueOnce(Object.assign(new Error('invalid'), { code: 'INVALID_URL' }));
    await openExternalUrl('https://example.com/');
    expect(window.open).not.toHaveBeenCalled();

    mocks.openBrowser.mockRejectedValueOnce(new Error('launch failed'));
    await openExternalUrl('https://ptt.cc/bbs/Gossiping/index.html');
    expect(window.open).not.toHaveBeenCalled();

    // Non-PTT generic launch error still falls back to window.open
    mocks.openBrowser.mockRejectedValueOnce(new Error('transient'));
    await openExternalUrl('https://example.com/article');
    expect(window.open).toHaveBeenCalledWith(
      'https://example.com/article',
      '_blank',
      'noopener,noreferrer',
    );
  });
});

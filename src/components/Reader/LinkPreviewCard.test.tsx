// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleLine } from '../../../shared/types';
import type { LinkPreviewData } from '../../../shared/linkPreview';

const mocks = vi.hoisted(() => ({
  getCachedLinkPreview: vi.fn<(url: string) => LinkPreviewData | null | undefined>(() => undefined),
  fetchLinkPreview: vi.fn<
    (url: string, signal?: AbortSignal) => Promise<LinkPreviewData | null>
  >(async () => null),
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
  saveImageNative: vi.fn<
    (url: string) => Promise<{
      status: 'saved' | 'opened' | 'cancelled' | 'error';
      filename?: string;
      code?: string;
      message?: string;
    }>
  >(async () => ({ status: 'saved', filename: 'photo.jpg' })),
  isNativeApp: vi.fn<() => boolean>(() => false),
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusText: '未登入',
    username: null as string | null,
    isAuthenticated: false,
    hasSavedCredentials: false,
    lastError: null as string | null,
  },
}));

vi.mock('../../api/linkPreview', () => ({
  getCachedLinkPreview: mocks.getCachedLinkPreview,
  fetchLinkPreview: mocks.fetchLinkPreview,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    pushArticle: vi.fn(async () => 1),
    deleteArticle: vi.fn(async () => {}),
    tryAutoLogin: vi.fn(async () => {}),
    handleAppResume: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => false,
  DEMO_APP_DOWNLOAD_URL: 'https://github.com/example/minptt/releases',
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => mocks.isNativeApp(),
    openExternalUrl: mocks.openExternalUrl,
    saveImageNative: mocks.saveImageNative,
    shareArticleNative: vi.fn(async () => 'copied' as const),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
import {
  AutoImage,
  ImageLightbox,
  LIGHTBOX_ZOOM_MS,
  LinkPreviewCard,
  ScrollAnchorContext,
  YouTubeCard,
  clearMediaWidgetCachesForTests,
  formatCollapsedImageSource,
} from './MediaWidgets';
import {
  ArticleReader,
  collectArticleLinkPreviews,
  collectPushLinkPreviews,
} from './ArticleReader';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function renderNode(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(ui);
  });
  return {
    container,
    rerender(nextUi: React.ReactElement) {
      act(() => {
        root.render(nextUi);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('LinkPreviewCard', () => {
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    mocks.getCachedLinkPreview.mockReset();
    mocks.getCachedLinkPreview.mockReturnValue(undefined);
    mocks.fetchLinkPreview.mockReset();
    mocks.fetchLinkPreview.mockResolvedValue(null);
    mocks.openExternalUrl.mockReset();
    mocks.openExternalUrl.mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
    // Default to no IntersectionObserver so tests exercise immediate fetch unless testing IO explicitly
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: originalIntersectionObserver,
      configurable: true,
      writable: true,
    });
    document.body.innerHTML = '';
  });

  it('renders OG image, title, description, and URL when preview resolves and opens external URL on click', async () => {
    const targetUrl = 'https://news.example.com/articles/42';
    mocks.fetchLinkPreview.mockResolvedValueOnce({
      url: targetUrl,
      title: 'Example Breaking Headline',
      description: 'Concise Open Graph summary for the linked story.',
      image: 'https://cdn.example.com/og-cover.jpg',
      siteName: 'Example News',
      domain: 'news.example.com',
    });

    const view = renderNode(<LinkPreviewCard url={targetUrl} autoLoad={true} />);
    await flushMicrotasks();

    const card = view.container.querySelector<HTMLAnchorElement>('[data-testid="link-preview-card"]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('href')).toBe(targetUrl);
    expect(card?.textContent).toContain('Example Breaking Headline');
    expect(card?.textContent).toContain('Concise Open Graph summary for the linked story.');
    expect(card?.textContent).toContain(targetUrl);

    const img = card?.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/og-cover.jpg');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');

    act(() => {
      card?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(mocks.openExternalUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(targetUrl);

    view.unmount();
  });

  it('renders synchronously from cache without triggering fetchLinkPreview', () => {
    const targetUrl = 'https://cached.example.com/post';
    mocks.getCachedLinkPreview.mockReturnValue({
      url: targetUrl,
      title: 'Cached Title',
      description: 'Rendered immediately with zero flicker.',
      domain: 'cached.example.com',
    });

    const view = renderNode(<LinkPreviewCard url={targetUrl} autoLoad={true} />);
    const card = view.container.querySelector('[data-testid="link-preview-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Cached Title');
    expect(mocks.fetchLinkPreview).not.toHaveBeenCalled();

    view.unmount();
  });

  it('returns empty and never fetches when autoLoad is false', async () => {
    const targetUrl = 'https://news.example.com/disabled';
    const view = renderNode(<LinkPreviewCard url={targetUrl} autoLoad={false} />);
    await flushMicrotasks();

    expect(view.container.innerHTML).toBe('');
    expect(mocks.fetchLinkPreview).not.toHaveBeenCalled();

    view.unmount();
  });

  it('silently falls back (renders nothing) when fetchLinkPreview returns null', async () => {
    const targetUrl = 'https://news.example.com/no-og';
    mocks.fetchLinkPreview.mockResolvedValueOnce(null);

    const view = renderNode(<LinkPreviewCard url={targetUrl} autoLoad={true} />);
    await flushMicrotasks();

    expect(view.container.querySelector('[data-testid="link-preview-card"]')).toBeNull();
    expect(view.container.innerHTML).toBe('');

    view.unmount();
  });

  it('hides broken OG image gracefully on img error while preserving title and description', async () => {
    const targetUrl = 'https://news.example.com/broken-img';
    mocks.fetchLinkPreview.mockResolvedValueOnce({
      url: targetUrl,
      title: 'Title Survives Broken Image',
      description: 'Description stays readable even when image fails.',
      image: 'https://cdn.example.com/missing.jpg',
      domain: 'news.example.com',
    });

    const view = renderNode(<LinkPreviewCard url={targetUrl} autoLoad={true} />);
    await flushMicrotasks();

    const img = view.container.querySelector('img');
    expect(img).not.toBeNull();

    act(() => {
      img?.dispatchEvent(new Event('error'));
    });

    expect(view.container.querySelector('img')).toBeNull();
    const card = view.container.querySelector('[data-testid="link-preview-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Title Survives Broken Image');
    expect(card?.textContent).toContain('Description stays readable even when image fails.');
    expect(card?.textContent).toContain(targetUrl);

    view.unmount();
  });

  it('rejects non-HTTP(S) URLs safely', async () => {
    const view = renderNode(<LinkPreviewCard url="javascript:alert(1)" autoLoad={true} />);
    await flushMicrotasks();

    expect(view.container.innerHTML).toBe('');
    expect(mocks.fetchLinkPreview).not.toHaveBeenCalled();

    view.unmount();
  });

  it('waits for IntersectionObserver before fetching and aborts on unmount', async () => {
    const targetUrl = 'https://news.example.com/lazy-io';
    let observerCallback: IntersectionObserverCallback | null = null;
    const disconnectSpy = vi.fn();
    const observeSpy = vi.fn();

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '240px';
      readonly thresholds = [0];
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe = observeSpy;
      unobserve = vi.fn();
      disconnect = disconnectSpy;
      takeRecords = () => [];
    }

    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: MockIntersectionObserver,
      configurable: true,
      writable: true,
    });

    let capturedSignal: AbortSignal | undefined;
    mocks.fetchLinkPreview.mockImplementationOnce(async (_url, signal) => {
      capturedSignal = signal;
      return new Promise<LinkPreviewData | null>(() => {
        // stays pending until unmount
      });
    });

    const view = renderNode(<LinkPreviewCard url={targetUrl} autoLoad={true} />);
    expect(observeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.fetchLinkPreview).not.toHaveBeenCalled();

    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    expect(mocks.fetchLinkPreview).toHaveBeenCalledTimes(1);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    view.unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('upgrades http:// og:image (known HTTPS host + generic fallback) and renders image-only preview cards cleanly', async () => {
    const shortUrl = 'https://myppt.cc/gQQ0Ks';
    mocks.fetchLinkPreview.mockResolvedValueOnce({
      url: 'https://scontent.example.net/v/photo.jpg',
      domain: 'scontent.example.net',
      image: 'http://legacy.example.net/v/photo.jpg',
    });

    const view = renderNode(<LinkPreviewCard url={shortUrl} autoLoad={true} />);
    await flushMicrotasks();

    const card = view.container.querySelector('[data-testid="link-preview-card"]');
    expect(card).not.toBeNull();
    const img = card?.querySelector('img');
    expect(img).not.toBeNull();
    // Tries https:// first for http:// og:image
    expect(img?.getAttribute('src')).toBe('https://legacy.example.net/v/photo.jpg');

    // Falls back to original http:// on error
    act(() => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(
      'http://legacy.example.net/v/photo.jpg',
    );

    // If all candidates fail on an image-only card (no title/description), card hides cleanly
    act(() => {
      view.container.querySelector('img')?.dispatchEvent(new Event('error'));
    });
    expect(view.container.querySelector('[data-testid="link-preview-card"]')).toBeNull();
    view.unmount();
  });
});

describe('AutoImage & ImageLightbox fallback candidates', () => {
  beforeEach(() => {
    clearMediaWidgetCachesForTests();
    mocks.openExternalUrl.mockReset();
    mocks.openExternalUrl.mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('AutoImage advances through extension fallback candidates on error, succeeds on .png, and passes loaded URL to lightbox', () => {
    const onOpenLightbox = vi.fn();
    const view = renderNode(
      <AutoImage
        url="https://i.meee.com.tw/IMHwvIP.jpg"
        originalUrl="https://meee.com.tw/IMHwvIP"
        autoLoad={true}
        onOpenLightbox={onOpenLightbox}
      />,
    );

    const img = view.container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://i.meee.com.tw/IMHwvIP.jpg');

    // .jpg 404s -> advances to .png
    act(() => {
      img.dispatchEvent(new Event('error'));
    });
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(
      'https://i.meee.com.tw/IMHwvIP.png',
    );

    // .png loads cleanly
    act(() => {
      view.container.querySelector('img')?.dispatchEvent(new Event('load'));
    });
    expect(view.container.querySelector('img')?.className).toContain('opacity-100');

    // Clicking opens lightbox with the actually-loaded .png URL
    const btn = view.container.querySelector('button')!;
    act(() => {
      btn.click();
    });
    expect(onOpenLightbox).toHaveBeenCalledWith('https://i.meee.com.tw/IMHwvIP.png');

    view.unmount();
  });

  it('AutoImage degrades to external link pill only after all fallback candidates are exhausted', () => {
    const view = renderNode(
      <AutoImage
        url="https://duk.tw/k9wan9.jpg"
        originalUrl="https://duk.tw/k9wan9"
        autoLoad={true}
        onOpenLightbox={() => {}}
      />,
    );

    const expectedOrder = [
      'https://duk.tw/k9wan9.jpg',
      'https://duk.tw/k9wan9.png',
      'https://duk.tw/k9wan9.webp',
      'https://duk.tw/k9wan9.gif',
    ];
    for (const expectedSrc of expectedOrder) {
      const img = view.container.querySelector('img');
      expect(img?.getAttribute('src')).toBe(expectedSrc);
      act(() => {
        img?.dispatchEvent(new Event('error'));
      });
    }

    expect(view.container.querySelector('img')).toBeNull();
    const fallbackLink = view.container.querySelector('a');
    expect(fallbackLink?.getAttribute('href')).toBe('https://duk.tw/k9wan9');
    expect(fallbackLink?.textContent).toContain('https://duk.tw/k9wan9');

    view.unmount();
  });

  it('AutoImage tries https:// first for unknown http:// URL and passes https:// to lightbox when loaded', () => {
    const onOpenLightbox = vi.fn();
    const view = renderNode(
      <AutoImage
        url="http://example.com/pic.jpg"
        originalUrl="http://example.com/pic.jpg"
        autoLoad={true}
        onOpenLightbox={onOpenLightbox}
      />,
    );

    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.com/pic.jpg',
    );
    act(() => {
      view.container.querySelector('img')?.dispatchEvent(new Event('load'));
    });
    act(() => {
      view.container.querySelector('button')?.click();
    });
    expect(onOpenLightbox).toHaveBeenCalledWith('https://example.com/pic.jpg');

    view.unmount();
  });

  it('centers AutoImage and YouTubeCard in article body and uses responsive centering with expanded caps in compact pushes', () => {
    const bodyImg = renderNode(
      <AutoImage
        url="https://i.imgur.com/body-tall.jpg"
        originalUrl="https://i.imgur.com/body-tall.jpg"
        autoLoad={true}
        onOpenLightbox={() => {}}
      />,
    );
    const bodyBtn = bodyImg.container.querySelector('button')!;
    const bodyEl = bodyImg.container.querySelector('img')!;
    expect(bodyBtn.className).toContain('mx-auto');
    expect(bodyBtn.className).not.toContain('sm:mx-0');
    expect(bodyBtn.className).toContain('min-h-[10rem]');
    expect(bodyEl.className).toContain('max-h-[min(75dvh,44rem)]');
    expect(bodyEl.className).toContain('object-contain');
    bodyImg.unmount();

    const pushImg = renderNode(
      <AutoImage
        url="https://i.imgur.com/push-tall.jpg"
        originalUrl="https://i.imgur.com/push-tall.jpg"
        autoLoad={true}
        onOpenLightbox={() => {}}
        compact={true}
      />,
    );
    const pushWrapper = pushImg.container.firstElementChild as HTMLElement;
    const pushBtn = pushImg.container.querySelector('button')!;
    const pushEl = pushImg.container.querySelector('img')!;
    expect(pushWrapper.className).toContain('sm:max-w-md');
    expect(pushBtn.className).toContain('mx-auto');
    expect(pushBtn.className).toContain('sm:mx-0');
    expect(pushEl.className).toContain('max-h-[min(55dvh,24rem)]');
    expect(pushEl.className).toContain('object-contain');
    pushImg.unmount();

    const bodyYt = renderNode(
      <YouTubeCard videoId="dQw4w9WgXcQ" url="https://youtu.be/dQw4w9WgXcQ" />,
    );
    const bodyYtWrap = bodyYt.container.firstElementChild as HTMLElement;
    expect(bodyYtWrap.className).toContain('mx-auto');
    expect(bodyYtWrap.className).not.toContain('sm:mx-0');
    bodyYt.unmount();

    const pushYt = renderNode(
      <YouTubeCard videoId="dQw4w9WgXcQ" url="https://youtu.be/dQw4w9WgXcQ" compact={true} />,
    );
    const pushYtWrap = pushYt.container.firstElementChild as HTMLElement;
    expect(pushYtWrap.className).toContain('mx-auto');
    expect(pushYtWrap.className).toContain('sm:mx-0');
    pushYt.unmount();
  });

  it('renders LinkPreviewCard as a compact horizontal row and exposes jump-to-floor action on push images in ImageLightbox', () => {
    mocks.getCachedLinkPreview.mockReturnValueOnce({
      url: 'https://example.com/story',
      title: 'Horizontal Card',
      description: 'Compact summary',
      image: 'https://cdn.example.com/thumb.jpg',
      domain: 'example.com',
    });
    const lp = renderNode(
      <LinkPreviewCard url="https://example.com/story" autoLoad={true} compact={true} />,
    );
    const card = lp.container.querySelector<HTMLElement>('[data-testid="link-preview-card"]')!;
    expect(card.className).toContain('flex');
    expect(card.className).toContain('items-stretch');
    expect(card.querySelector('img')?.parentElement?.className).toContain('w-20');
    lp.unmount();

    const onClose = vi.fn();
    const onJumpToFloor = vi.fn();
    const lb = renderNode(
      <ImageLightbox
        media={[
          {
            id: 'b1',
            url: 'https://i.imgur.com/body.jpg',
            originalUrl: 'https://i.imgur.com/body.jpg',
            source: 'body',
          },
          {
            id: 'p1',
            url: 'https://i.imgur.com/push.jpg',
            originalUrl: 'https://i.imgur.com/push.jpg',
            source: 'push',
            floor: 42,
            author: 'alice',
          },
        ]}
        initialIndex={0}
        onClose={onClose}
        onJumpToFloor={onJumpToFloor}
      />,
    );
    // Body image has no jump-to-floor button
    expect(lb.container.querySelector('[data-testid="lightbox-jump-floor"]')).toBeNull();
    // Switch to push image (42F)
    act(() => {
      lb.container.querySelector<HTMLButtonElement>('button[aria-label="切換至第 2 張圖片"]')?.click();
    });
    const jumpBtn = lb.container.querySelector<HTMLButtonElement>(
      '[data-testid="lightbox-jump-floor"]',
    );
    expect(jumpBtn?.textContent).toContain('跳至 42F');
    act(() => {
      jumpBtn?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onJumpToFloor).toHaveBeenCalledWith(42);
    lb.unmount();
  });

  it('ImageLightbox tries https:// first and iterates fallback candidates before showing failure state', () => {
    const view = renderNode(
      <ImageLightbox
        media={[
          {
            id: 'm1',
            url: 'https://i.meee.com.tw/IMHwvIP.jpg',
            originalUrl: 'https://meee.com.tw/IMHwvIP',
            source: 'body',
          },
          {
            id: 'm2',
            url: 'http://i.imgur.com/TN8U8Dq.jpg',
            originalUrl: 'http://i.imgur.com/TN8U8Dq.jpg',
            source: 'body',
          },
        ]}
        initialIndex={0}
        onClose={() => {}}
      />,
    );

    const stage = view.container.querySelector('[data-testid="lightbox-stage"]')!;
    expect(stage.querySelector('img')?.getAttribute('src')).toBe(
      'https://i.meee.com.tw/IMHwvIP.jpg',
    );
    act(() => {
      stage.querySelector('img')?.dispatchEvent(new Event('error'));
    });
    expect(stage.querySelector('img')?.getAttribute('src')).toBe(
      'https://i.meee.com.tw/IMHwvIP.png',
    );
    expect(view.container.textContent).not.toContain('圖片無法載入');

    // Advance to second image (raw http://i.imgur.com/...) -> upgrades to https:// first
    act(() => {
      view.container.querySelector<HTMLButtonElement>('button[aria-label="下一張圖片"]')?.click();
    });
    expect(stage.querySelector('img')?.getAttribute('src')).toBe(
      'https://i.imgur.com/TN8U8Dq.jpg',
    );

    view.unmount();
  });

  it('ImageLightbox reuses AutoImage resolved fallback URL, lazy-loads thumbs, supports pinch-zoom & desktop drag-to-pan', () => {
    clearMediaWidgetCachesForTests();
    const onClose = vi.fn();
    const autoView = renderNode(
      <AutoImage
        url="https://i.meee.com.tw/CACHED1.jpg"
        originalUrl="https://meee.com.tw/CACHED1"
        autoLoad={true}
        onOpenLightbox={() => {}}
      />,
    );
    // Simulate .jpg failing and .png succeeding in AutoImage
    act(() => {
      autoView.container.querySelector('img')?.dispatchEvent(new Event('error'));
    });
    const resolvedImg = autoView.container.querySelector('img')!;
    expect(resolvedImg.getAttribute('src')).toBe('https://i.meee.com.tw/CACHED1.png');
    act(() => {
      resolvedImg.dispatchEvent(new Event('load'));
    });
    autoView.unmount();

    const lbView = renderNode(
      <ImageLightbox
        media={[
          {
            id: 'c1',
            url: 'https://i.meee.com.tw/CACHED1.jpg',
            originalUrl: 'https://meee.com.tw/CACHED1',
            source: 'body',
          },
          {
            id: 'c2',
            url: 'https://example.com/second.jpg',
            originalUrl: 'https://example.com/second.jpg',
            source: 'body',
          },
        ]}
        initialIndex={0}
        onClose={onClose}
      />,
    );
    const stage = lbView.container.querySelector<HTMLElement>('[data-testid="lightbox-stage"]')!;
    // Immediately starts on the cached .png without re-failing .jpg
    const mainImg = stage.querySelector('img')!;
    expect(mainImg.getAttribute('src')).toBe('https://i.meee.com.tw/CACHED1.png');
    expect(lbView.container.querySelector('[data-testid="lightbox-loading"]')).not.toBeNull();
    act(() => {
      mainImg.dispatchEvent(new Event('load'));
    });
    expect(lbView.container.querySelector('[data-testid="lightbox-loading"]')).toBeNull();

    // Thumbnails are lazily loaded
    const thumbs = lbView.container.querySelectorAll('[data-testid="lightbox-thumb-strip"] img');
    expect(thumbs.length).toBe(2);
    expect(thumbs[0].getAttribute('loading')).toBe('lazy');

    // Two-finger pinch zoom (distance 100 -> 200 -> 2x zoom)
    const makePinch = (type: string, x1: number, x2: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', {
        value: [
          { clientX: x1, clientY: 200 },
          { clientX: x2, clientY: 200 },
        ],
      });
      return ev;
    };
    act(() => {
      stage.dispatchEvent(makePinch('touchstart', 100, 200));
      stage.dispatchEvent(makePinch('touchmove', 50, 250));
      const endEv = new Event('touchend', { bubbles: true, cancelable: true });
      Object.defineProperty(endEv, 'touches', { value: [] });
      stage.dispatchEvent(endEv);
    });
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).not.toBeNull();

    // Desktop mouse drag-to-pan scrolls stage without shrinking on click
    stage.scrollLeft = 100;
    stage.scrollTop = 80;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
    act(() => {
      stage.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 200, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 160, clientY: 170, bubbles: true, cancelable: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      stage.querySelector('img')?.click();
    });
    expect(stage.scrollLeft).toBe(140);
    expect(stage.scrollTop).toBe(110);
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).not.toBeNull();
    nowSpy.mockRestore();

    // Clear caches to avoid leaking into other tests
    clearMediaWidgetCachesForTests();
    lbView.unmount();
  });

  it('ImageLightbox ignores single-tap zoom, toggles on double-tap/dblclick, and supports double-tap-drag zoom (down=in, up=out) (#58)', () => {
    clearMediaWidgetCachesForTests();
    const onClose = vi.fn();
    let now = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const lbView = renderNode(
      <ImageLightbox
        media={[
          {
            id: 'z1',
            url: 'https://example.com/zoom.jpg',
            originalUrl: 'https://example.com/zoom.jpg',
            source: 'body',
          },
        ]}
        initialIndex={0}
        onClose={onClose}
      />,
    );
    const stage = lbView.container.querySelector<HTMLElement>('[data-testid="lightbox-stage"]')!;
    const img = stage.querySelector<HTMLImageElement>('img')!;

    const makeTouch = (type: string, points: Array<[number, number]>) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', {
        value: points.map(([clientX, clientY]) => ({ clientX, clientY })),
      });
      return ev;
    };

    // Single click on image must NOT zoom (prevents accidental zoom)
    act(() => img.click());
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).toBeNull();

    // Desktop double-click zooms in, second double-click resets
    act(() => {
      img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 150, clientY: 200 }));
    });
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).not.toBeNull();
    act(() => {
      img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 150, clientY: 200 }));
    });
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).toBeNull();

    // Touch double-tap zooms in, and second touch double-tap zooms back out
    act(() => {
      img.dispatchEvent(makeTouch('touchstart', [[180, 220]]));
      now += 40;
      img.dispatchEvent(makeTouch('touchend', []));
      now += 100;
      img.dispatchEvent(makeTouch('touchstart', [[184, 222]]));
      now += 40;
      img.dispatchEvent(makeTouch('touchend', []));
    });
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).not.toBeNull();
    act(() => {
      now += 50;
      img.dispatchEvent(makeTouch('touchstart', [[180, 220]]));
      now += 40;
      img.dispatchEvent(makeTouch('touchend', []));
      now += 100;
      img.dispatchEvent(makeTouch('touchstart', [[182, 221]]));
      now += 40;
      img.dispatchEvent(makeTouch('touchend', []));
    });
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).toBeNull();

    // Double-tap + drag DOWN zooms in smoothly (~2x at +148px including 8px slop) without dismissing
    act(() => {
      now += 50;
      img.dispatchEvent(makeTouch('touchstart', [[180, 200]]));
      now += 30;
      img.dispatchEvent(makeTouch('touchend', []));
      now += 100;
      img.dispatchEvent(makeTouch('touchstart', [[180, 200]]));
      now += 20;
      img.dispatchEvent(makeTouch('touchmove', [[180, 348]]));
    });
    expect(Number(img.getAttribute('data-zoom-scale'))).toBeCloseTo(2, 1);
    expect(onClose).not.toHaveBeenCalled();

    // Drag back UP past origin -> shrinks back to 1.0x and snaps to unzoomed on release
    act(() => {
      now += 30;
      img.dispatchEvent(makeTouch('touchmove', [[180, 120]]));
      img.dispatchEvent(makeTouch('touchend', []));
    });
    expect(img.getAttribute('data-zoom-scale')).toBe('1.00');
    expect(lbView.container.querySelector('button[aria-label="縮小圖片"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    nowSpy.mockRestore();
    clearMediaWidgetCachesForTests();
    lbView.unmount();
  });

  it('ImageLightbox smoothly animates button and double-click zoom via GPU FLIP and honors reduced motion', () => {
    clearMediaWidgetCachesForTests();
    const origMatchMedia = window.matchMedia;
    let reduced = false;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion') ? reduced : false,
      })),
    });

    const lbView = renderNode(
      <ImageLightbox
        media={[
          {
            id: 'zf1',
            url: 'https://example.com/zoom-flip.jpg',
            originalUrl: 'https://example.com/zoom-flip.jpg',
            source: 'body',
          },
        ]}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );
    const stage = lbView.container.querySelector<HTMLElement>('[data-testid="lightbox-stage"]')!;
    const img = stage.querySelector<HTMLImageElement>('img')!;
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 400 });
    const rectSpy = vi.spyOn(img, 'getBoundingClientRect').mockImplementation(() => {
      const zoomedNow = Number(img.getAttribute('data-zoom-scale') ?? '1') > 1.01;
      const w = zoomedNow ? 400 : 200;
      const h = zoomedNow ? 200 : 100;
      const left = zoomedNow ? 0 : 100;
      const top = zoomedNow ? 0 : 100;
      return {
        left,
        top,
        width: w,
        height: h,
        right: left + w,
        bottom: top + h,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    });

    act(() => {
      img.dispatchEvent(new Event('load'));
    });

    const fireTransformEnd = () => {
      const ev = new Event('transitionend', { bubbles: true }) as TransitionEvent;
      Object.defineProperty(ev, 'propertyName', { value: 'transform' });
      img.dispatchEvent(ev);
    };

    // Toolbar zoom-in starts GPU transform FLIP and cleans up on transitionend
    act(() => {
      lbView.container.querySelector<HTMLButtonElement>('button[aria-label="放大圖片"]')!.click();
    });
    expect(img.style.transition).toContain(`transform ${LIGHTBOX_ZOOM_MS}ms`);
    expect(img.style.transformOrigin).toBe('50% 50%');
    expect(img.style.transform).toBe('translate3d(0, 0, 0) scale(1, 1)');
    expect(stage.className).toContain('overflow-auto');

    act(fireTransformEnd);
    expect(img.style.transition).toBe('');
    expect(img.style.transform).toBe('');
    expect(img.style.transformOrigin).toBe('');
    expect(img.style.willChange).toBe('');

    // Double-click zoom-out also transitions cleanly and keeps stage overflow-hidden while unzoomed
    act(() => {
      img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 200, clientY: 100 }));
    });
    expect(img.style.transition).toContain(`transform ${LIGHTBOX_ZOOM_MS}ms`);
    expect(stage.className).toContain('overflow-hidden');
    act(fireTransformEnd);
    expect(img.style.transition).toBe('');
    expect(img.style.transform).toBe('');

    // prefers-reduced-motion: skip transform animation
    reduced = true;
    act(() => {
      lbView.container.querySelector<HTMLButtonElement>('button[aria-label="放大圖片"]')!.click();
    });
    expect(img.style.transition).toBe('');
    expect(img.style.transform).toBe('');

    rectSpy.mockRestore();
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
    clearMediaWidgetCachesForTests();
    lbView.unmount();
  });

  it('ImageLightbox downloads the active image with loading/saved/error states, slide-change guard, and disabled state on failure', async () => {
    mocks.saveImageNative.mockReset();
    mocks.isNativeApp.mockReturnValue(true);

    let resolveSave!: (v: { status: 'saved' | 'error' | 'cancelled'; filename?: string; message?: string }) => void;
    mocks.saveImageNative.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    const media = [
      {
        id: 'm1',
        url: 'https://i.imgur.com/sample1.jpg',
        originalUrl: 'https://i.imgur.com/sample1.jpg',
        source: 'body' as const,
      },
      {
        id: 'm2',
        url: 'https://i.imgur.com/sample2.png',
        originalUrl: 'https://i.imgur.com/sample2.png',
        source: 'body' as const,
      },
    ];
    const lbView = renderNode(
      <ImageLightbox media={media} initialIndex={0} onClose={vi.fn()} />,
    );
    const getDownloadBtn = () =>
      lbView.container.querySelector<HTMLButtonElement>('[data-testid="lightbox-download"]')!;

    // Trigger download on slide 1
    expect(getDownloadBtn().disabled).toBe(false);
    act(() => {
      getDownloadBtn().click();
    });
    expect(mocks.saveImageNative).toHaveBeenCalledWith('https://i.imgur.com/sample1.jpg');
    expect(getDownloadBtn().disabled).toBe(true);
    expect(getDownloadBtn().getAttribute('aria-label')).toBe('下載中');

    await act(async () => {
      resolveSave({ status: 'saved', filename: 'sample1.jpg' });
      await Promise.resolve();
    });
    expect(getDownloadBtn().getAttribute('aria-label')).toBe('已儲存圖片');
    expect(lbView.container.querySelector('[data-testid="lightbox-save-toast"]')?.textContent).toContain(
      '已儲存至相簿',
    );

    // Switching slides immediately resets saved icon and ignores stale in-flight completion
    let resolveStale!: (v: { status: 'error'; message: string }) => void;
    mocks.saveImageNative.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    act(() => {
      lbView.container.querySelector<HTMLButtonElement>('button[aria-label="切換至第 2 張圖片"]')!.click();
    });
    expect(getDownloadBtn().getAttribute('aria-label')).toBe('下載圖片');
    act(() => {
      getDownloadBtn().click();
    });
    act(() => {
      lbView.container.querySelector<HTMLButtonElement>('button[aria-label="切換至第 1 張圖片"]')!.click();
    });
    await act(async () => {
      resolveStale({ status: 'error', message: 'stale error should be ignored' });
      await Promise.resolve();
    });
    expect(lbView.container.querySelector('[data-testid="lightbox-save-toast"]')?.textContent).not.toContain(
      'stale error should be ignored',
    );

    // Error state surfaces permission message
    mocks.saveImageNative.mockResolvedValueOnce({
      status: 'error',
      code: 'PERMISSION_DENIED',
      message: '請至系統「設定」允許 MinPtt 儲存照片',
    });
    await act(async () => {
      getDownloadBtn().click();
      await Promise.resolve();
    });
    expect(lbView.container.querySelector('[data-testid="lightbox-save-toast"]')?.textContent).toContain(
      '允許 MinPtt 儲存照片',
    );

    // Cancelled save does not display an error toast
    mocks.saveImageNative.mockResolvedValueOnce({ status: 'cancelled' });
    await act(async () => {
      getDownloadBtn().click();
      await Promise.resolve();
    });
    expect(getDownloadBtn().getAttribute('aria-label')).toBe('下載圖片');

    // Download button disables when all image fallback candidates fail
    const failView = renderNode(
      <ImageLightbox
        media={[
          {
            id: 'mf',
            url: 'https://example.com/missing.jpg',
            originalUrl: 'https://example.com/missing.jpg',
            source: 'body',
          },
        ]}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );
    const failImg = failView.container.querySelector<HTMLImageElement>('img')!;
    act(() => {
      failImg.dispatchEvent(new Event('error'));
    });
    expect(
      failView.container.querySelector<HTMLButtonElement>('[data-testid="lightbox-download"]')!.disabled,
    ).toBe(true);

    mocks.isNativeApp.mockReturnValue(false);
    failView.unmount();
    clearMediaWidgetCachesForTests();
    lbView.unmount();
  });
});

describe('ArticleReader link preview integration', () => {
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    mocks.getCachedLinkPreview.mockReset();
    mocks.getCachedLinkPreview.mockReturnValue(undefined);
    mocks.fetchLinkPreview.mockReset();
    mocks.fetchLinkPreview.mockResolvedValue(null);
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: originalIntersectionObserver,
      configurable: true,
      writable: true,
    });
    document.body.innerHTML = '';
  });

  it('collectArticleLinkPreviews skips meta/signature/quote/article.url, deduplicates, and caps at 10', () => {
    const articleUrl = 'https://www.ptt.cc/bbs/Gossiping/M.1700000000.A.001.html';
    const lines: ArticleLine[] = [
      {
        isMeta: true,
        segments: [{ type: 'link', url: 'https://news.example.com/meta', label: 'meta' }],
      },
      {
        isSignature: true,
        segments: [{ type: 'link', url: 'https://news.example.com/sig', label: 'sig' }],
      },
      {
        isQuote: true,
        segments: [{ type: 'link', url: 'https://news.example.com/quote', label: 'quote' }],
      },
      {
        segments: [{ type: 'link', url: articleUrl, label: articleUrl }],
      },
      {
        segments: [
          { type: 'link', url: 'https://news.example.com/1', label: '1' },
          { type: 'link', url: 'https://news.example.com/1', label: '1-dup' },
        ],
      },
      ...Array.from({ length: 12 }, (_, idx): ArticleLine => ({
        segments: [
          {
            type: 'link',
            url: `https://news.example.com/${idx + 2}`,
            label: `${idx + 2}`,
          },
        ],
      })),
    ];

    const collected = collectArticleLinkPreviews(lines, articleUrl, true);
    const allUrls = Array.from(collected.values()).flat();
    expect(allUrls).toHaveLength(10);
    expect(allUrls[0]).toBe('https://news.example.com/1');
    expect(allUrls[9]).toBe('https://news.example.com/10');
    expect(allUrls).not.toContain('https://news.example.com/meta');
    expect(allUrls).not.toContain('https://news.example.com/sig');
    expect(allUrls).not.toContain('https://news.example.com/quote');
    expect(allUrls).not.toContain(articleUrl);
  });

  it('renders LinkPreviewCard in normal reading mode but never in 80-col Board Mode', async () => {
    const previewUrl = 'https://news.example.com/reader-card';
    mocks.getCachedLinkPreview.mockImplementation((u) =>
      u === previewUrl
        ? {
            url: previewUrl,
            title: 'Reader Preview Card',
            description: 'Shown below body line in normal mode.',
            domain: 'news.example.com',
          }
        : undefined,
    );

    const baseArticle: ArticleDetail = {
      id: 'M.1700000001.A.123',
      aid: '#1bTest01',
      board: 'Tech_Job',
      title: '[情報] 測試連結預覽',
      cleanTitle: '測試連結預覽',
      category: '情報',
      author: 'tester (測試員)',
      authorId: 'tester',
      date: 'Sun Dec 27 13:00:00 2026',
      url: 'https://www.ptt.cc/bbs/Tech_Job/M.1700000001.A.123.html',
      hasAnsiArt: false,
      lines: [
        {
          segments: [
            { type: 'text', text: '新聞來源：' },
            { type: 'link', url: previewUrl, label: previewUrl },
          ],
        },
      ],
      pushes: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      media: [],
    };

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={baseArticle}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();

    expect(view.container.querySelectorAll('[data-testid="link-preview-card"]')).toHaveLength(1);

    // Switch to an ANSI art article (opens directly in 80-col Board Mode)
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={{
            ...baseArticle,
            id: 'M.1700000002.A.456',
            hasAnsiArt: true,
          }}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();

    expect(view.container.querySelectorAll('[data-testid="link-preview-card"]')).toHaveLength(0);
    view.unmount();
  });

  it('applies strict-origin-when-cross-origin referrerPolicy for verb.tw images and keeps no-referrer for other hosts (#75)', async () => {
    const previewUrl = 'https://news.example.com/verb-cover';
    mocks.fetchLinkPreview.mockResolvedValueOnce({
      url: previewUrl,
      title: 'Cover from verb.tw',
      description: 'desc',
      image: 'https://i.verb.tw/mGkkiPSX.jpg',
      domain: 'news.example.com',
    });

    const cardView = renderNode(<LinkPreviewCard url={previewUrl} autoLoad={true} />);
    await flushMicrotasks();
    const previewImg = cardView.container.querySelector<HTMLImageElement>('img');
    expect(previewImg?.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    cardView.unmount();

    const article: ArticleDetail = {
      id: 'M.1700000009.A.750',
      aid: '#1bTest75',
      board: 'C_Chat',
      title: '[閒聊] 圖床測試',
      cleanTitle: '圖床測試',
      category: '閒聊',
      author: 'tester',
      authorId: 'tester',
      date: 'Wed Dec 30 14:00:00 2026',
      url: 'https://www.ptt.cc/bbs/C_Chat/M.1700000009.A.750.html',
      hasAnsiArt: false,
      lines: [
        {
          segments: [
            {
              type: 'image',
              url: 'https://i.verb.tw/KM2qFqBO.jpg',
              originalUrl: 'https://img.verb.tw/view/KM2qFqBO.jpg',
            },
            {
              type: 'image',
              url: 'https://i.imgur.com/AbCdEf1.jpg',
              originalUrl: 'https://i.imgur.com/AbCdEf1.jpg',
            },
          ],
        },
      ],
      pushes: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      media: [
        {
          id: 'body-0',
          url: 'https://i.verb.tw/KM2qFqBO.jpg',
          originalUrl: 'https://img.verb.tw/view/KM2qFqBO.jpg',
          source: 'body',
        },
        {
          id: 'body-1',
          url: 'https://i.imgur.com/AbCdEf1.jpg',
          originalUrl: 'https://i.imgur.com/AbCdEf1.jpg',
          source: 'body',
        },
      ],
    };

    const readerView = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();

    const imgs = Array.from(readerView.container.querySelectorAll<HTMLImageElement>('img'));
    const verbImg = imgs.find((el) => el.getAttribute('src') === 'https://i.verb.tw/KM2qFqBO.jpg');
    const imgurImg = imgs.find((el) => el.getAttribute('src') === 'https://i.imgur.com/AbCdEf1.jpg');
    expect(verbImg?.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    expect(imgurImg?.getAttribute('referrerpolicy')).toBe('no-referrer');
    readerView.unmount();
  });

  it('AutoImage and ImageLightbox resolve i.verb.tw via CORS blob on capacitor:// or after <img> error while keeping canonical https:// URLs (#75)', async () => {
    const originalLocation = window.location;
    const originalFetch = globalThis.fetch;
    let blobSeq = 0;
    const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      blobSeq += 1;
      return `blob:mock-${blobSeq}`;
    });
    const revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const setProtocol = (protocol: string) => {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...originalLocation, protocol, href: `${protocol}//localhost/` },
      });
    };
    const flushAsync = async (rounds = 6) => {
      await act(async () => {
        for (let i = 0; i < rounds; i++) {
          await Promise.resolve();
        }
      });
    };

    clearMediaWidgetCachesForTests();
    mocks.saveImageNative.mockReset();
    mocks.saveImageNative.mockResolvedValue({ status: 'saved', filename: 'WJbbWFLs.jpg' });
    mocks.isNativeApp.mockReturnValue(true);

    try {
      // 1. On capacitor://, never mounts <img src="https://i.verb.tw/..."> while fetching; preserves canonical URLs
      let resolveFetch!: (res: Response) => void;
      const fetchMock = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      setProtocol('capacitor:');

      const verbUrl = 'https://i.verb.tw/WJbbWFLs.jpg';
      const onOpenLightbox = vi.fn();
      const autoView = renderNode(
        <AutoImage
          url={verbUrl}
          originalUrl={verbUrl}
          autoLoad={true}
          onOpenLightbox={onOpenLightbox}
        />,
      );
      expect(autoView.container.querySelector('img')).toBeNull();
      await flushAsync(2);
      expect(autoView.container.querySelector('img')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      resolveFetch(
        new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        }),
      );
      await flushAsync();

      expect(autoView.container.querySelector('img')?.getAttribute('src')).toBe('blob:mock-1');
      act(() => {
        autoView.container.querySelector<HTMLButtonElement>('[aria-label="檢視圖片"]')!.click();
      });
      expect(onOpenLightbox).toHaveBeenCalledWith(verbUrl);

      // ImageLightbox reuses the cached blob (0 extra fetches) and passes canonical https:// to links & saveImageNative
      const lbView = renderNode(
        <ImageLightbox
          media={[{ id: 'v1', url: verbUrl, originalUrl: verbUrl, source: 'body' }]}
          initialIndex={0}
          onClose={vi.fn()}
        />,
      );
      await flushAsync();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(lbView.container.querySelector('[data-testid="lightbox-stage"] img')?.getAttribute('src')).toBe(
        'blob:mock-1',
      );
      expect(lbView.container.querySelector('a[aria-label="開啟原圖"]')?.getAttribute('href')).toBe(verbUrl);
      act(() => {
        lbView.container.querySelector<HTMLButtonElement>('[data-testid="lightbox-download"]')!.click();
      });
      expect(mocks.saveImageNative).toHaveBeenCalledWith(verbUrl);

      lbView.unmount();
      autoView.unmount();

      // 2. On http://, uses direct <img> with strict-origin-when-cross-origin, falls back to CORS blob on error
      setProtocol('http:');
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      );
      const retryUrl = 'https://i.verb.tw/retry.jpg';
      const retryView = renderNode(
        <AutoImage url={retryUrl} originalUrl={retryUrl} autoLoad={true} onOpenLightbox={vi.fn()} />,
      );
      const directImg = retryView.container.querySelector<HTMLImageElement>('img')!;
      expect(directImg.getAttribute('src')).toBe(retryUrl);
      expect(directImg.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
      expect(fetchMock).not.toHaveBeenCalled();

      act(() => {
        directImg.dispatchEvent(new Event('error'));
      });
      await flushAsync();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(retryView.container.querySelector('img')?.getAttribute('src')).toBe('blob:mock-2');
      expect(retryView.container.querySelector('a[href*="i.verb.tw"]')).toBeNull();
      retryView.unmount();

      // 3. When CORS fallback also fails (404), AutoImage degrades to the canonical external link pill
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
      const deadUrl = 'https://i.verb.tw/dead.jpg';
      const deadView = renderNode(
        <AutoImage url={deadUrl} originalUrl={deadUrl} autoLoad={true} onOpenLightbox={vi.fn()} />,
      );
      act(() => {
        deadView.container.querySelector<HTMLImageElement>('img')!.dispatchEvent(new Event('error'));
      });
      await flushAsync();
      expect(deadView.container.querySelector('img')).toBeNull();
      expect(deadView.container.querySelector(`a[href="${deadUrl}"]`)).not.toBeNull();
      deadView.unmount();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
      globalThis.fetch = originalFetch;
      createObjectURLSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
      mocks.isNativeApp.mockReturnValue(false);
      clearMediaWidgetCachesForTests();
    }
  });

  it('shows sanitized source host/path on collapsed AutoImage buttons without userinfo spoofing and expands on click', () => {
    expect(formatCollapsedImageSource('https://iili.io/xThF1sK9.jpg')).toBe('iili.io/xThF1sK9.jpg');
    expect(formatCollapsedImageSource('http://legacy.example/a.png?v=1')).toBe(
      'http://legacy.example/a.png?v=1',
    );
    expect(formatCollapsedImageSource('https://i.imgur.com@evil.example/fake.jpg')).toBe(
      'evil.example/fake.jpg',
    );

    const view = renderNode(
      <AutoImage
        url="https://iili.io/xThF1sK9.jpg"
        originalUrl="https://iili.io/xThF1sK9.jpg"
        autoLoad={false}
        onOpenLightbox={vi.fn()}
      />,
    );
    const btn = view.container.querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]');
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain('點擊展開圖片');
    expect(
      view.container.querySelector('[data-testid="auto-image-source-url"]')?.textContent?.trim(),
    ).toBe('iili.io/xThF1sK9.jpg');
    expect(view.container.querySelector('img')).toBeNull();

    act(() => {
      btn!.click();
    });
    expect(view.container.querySelector('img')).not.toBeNull();
    view.unmount();
  });

  it('collectPushLinkPreviews skips tombstones/optimistic/excluded/duplicate URLs and enforces per-push and total caps', () => {
    const articleUrl = 'https://www.ptt.cc/bbs/MobileComm/M.1700000000.A.001.html';
    const bodyUrl = 'https://cmwang.dev/minptt/';
    const pushes: ArticleDetail['pushes'] = [
      {
        floor: 1,
        tag: '推',
        userId: 'del',
        content: '',
        ipDatetime: '12/31 10:00',
        isOp: false,
        media: [],
        isDeleted: true,
        segments: [{ type: 'link', url: 'https://example.com/deleted', label: 'deleted' }],
      },
      {
        floor: 2,
        tag: '推',
        userId: 'opt',
        content: '',
        ipDatetime: '12/31 10:01',
        isOp: false,
        media: [],
        isOptimistic: true,
        segments: [{ type: 'link', url: 'https://example.com/optimistic', label: 'opt' }],
      },
      {
        floor: 3,
        tag: '推',
        userId: 'u1',
        content: '',
        ipDatetime: '12/31 10:02',
        isOp: false,
        media: [],
        segments: [
          { type: 'link', url: articleUrl, label: articleUrl },
          { type: 'link', url: bodyUrl, label: bodyUrl },
          { type: 'link', url: 'https://b23.tv/EURk0KD', label: 'https://b23.tv/EURk0KD' },
          { type: 'link', url: 'https://example.com/second', label: 'second' },
          { type: 'link', url: 'https://example.com/third-over-cap', label: 'third' },
        ],
      },
      {
        floor: 4,
        tag: '→',
        userId: 'u2',
        content: '',
        ipDatetime: '12/31 10:03',
        isOp: false,
        media: [],
        segments: [],
        mode: 'nest',
        commentLines: [
          { isQuote: true, segments: [{ type: 'link', url: 'https://example.com/quoted', label: 'q' }] },
          { segments: [{ type: 'link', url: 'https://b23.tv/EURk0KD', label: 'dup' }] },
          { segments: [{ type: 'link', url: 'https://example.com/nest', label: 'nest' }] },
        ],
        inlineReplies: [
          { segments: [{ type: 'link', url: 'https://example.com/op-reply', label: 'op' }] },
        ],
      },
      ...Array.from({ length: 35 }, (_, i) => ({
        floor: 10 + i,
        tag: '推' as const,
        userId: `bulk${i}`,
        content: '',
        ipDatetime: '12/31 10:10',
        isOp: false,
        media: [],
        segments: [{ type: 'link' as const, url: `https://example.com/bulk/${i}`, label: `${i}` }],
      })),
    ];

    expect(collectPushLinkPreviews(pushes, { enabled: false }).size).toBe(0);

    const collected = collectPushLinkPreviews(pushes, {
      enabled: true,
      articleUrl,
      excludeUrls: [bodyUrl],
    });
    expect(collected.get(1)).toBeUndefined();
    expect(collected.get(2)).toBeUndefined();
    expect(collected.get(3)?.body).toEqual([
      'https://b23.tv/EURk0KD',
      'https://example.com/second',
    ]);
    expect(collected.get(4)?.body).toEqual(['https://example.com/nest']);
    expect(collected.get(4)?.inlineReplies).toEqual(['https://example.com/op-reply']);

    let total = 0;
    for (const entry of collected.values()) {
      total += (entry.body?.length ?? 0) + (entry.inlineReplies?.length ?? 0);
    }
    expect(total).toBe(30);
  });

  it('decouples body and push link previews from autoLoadImages and gates both on showLinkPreviews', async () => {
    const bodyUrl = 'https://cmwang.dev/minptt/';
    const pushUrl = 'https://b23.tv/EURk0KD';
    const mergedPushUrl = 'https://example.com/merged-link';
    const inlineUrl = 'https://example.com/op-inline';

    const previewMap: Record<string, { title: string; domain: string }> = {
      [bodyUrl]: { title: 'MinPtt 首頁', domain: 'cmwang.dev' },
      [pushUrl]: { title: 'Bilibili 影片', domain: 'b23.tv' },
      [mergedPushUrl]: { title: '合併推文連結', domain: 'example.com' },
      [inlineUrl]: { title: '原PO補充連結', domain: 'example.com' },
    };
    mocks.getCachedLinkPreview.mockImplementation((u) =>
      previewMap[u] ? { url: u, ...previewMap[u] } : undefined,
    );

    const article: ArticleDetail = {
      id: 'M.1700000099.A.001',
      aid: '#1bTest99',
      board: 'MobileComm',
      title: '[分享] 預覽測試',
      cleanTitle: '[分享] 預覽測試',
      category: '分享',
      author: 'op',
      authorId: 'op',
      date: 'Thu Dec 31 10:00:00 2026',
      url: 'https://www.ptt.cc/bbs/MobileComm/M.1700000099.A.001.html',
      hasAnsiArt: false,
      lines: [
        { segments: [{ type: 'link', url: bodyUrl, label: bodyUrl }] },
      ],
      pushes: [
        {
          floor: 1,
          tag: '推',
          userId: 'a619',
          content: pushUrl,
          ipDatetime: '12/31 10:41',
          isOp: false,
          media: [],
          segments: [{ type: 'link', url: pushUrl, label: pushUrl }],
        },
        {
          floor: 2,
          tag: '→',
          userId: 'a619',
          content: mergedPushUrl,
          ipDatetime: '12/31 10:41',
          isOp: false,
          media: [],
          segments: [
            { type: 'link', url: mergedPushUrl, label: mergedPushUrl },
            {
              type: 'image',
              url: 'https://iili.io/xThF1sK9.jpg',
              originalUrl: 'https://iili.io/xThF1sK9.jpg',
            },
          ],
        },
        {
          floor: 3,
          tag: '推',
          userId: 'dup',
          content: bodyUrl,
          ipDatetime: '12/31 10:42',
          isOp: false,
          media: [],
          segments: [{ type: 'link', url: bodyUrl, label: bodyUrl }],
          inlineReplies: [{ segments: [{ type: 'link', url: inlineUrl, label: inlineUrl }] }],
        },
      ],
      stats: { total: 3, push: 2, boo: 0, arrow: 1, score: 2 },
      media: [],
    };

    // Legacy persisted state: autoLoadImages=false with showLinkPreviews omitted -> inherits false
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { autoLoadImages: false, mergeConsecutivePushes: true } }),
    );
    const legacyView = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();
    expect(legacyView.container.querySelectorAll('[data-testid="link-preview-card"]')).toHaveLength(0);
    expect(mocks.fetchLinkPreview).not.toHaveBeenCalled();
    legacyView.unmount();

    // Explicit opt-in: autoLoadImages=false + showLinkPreviews=true -> shows preview cards while images stay collapsed
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        settings: { autoLoadImages: false, showLinkPreviews: true, mergeConsecutivePushes: true },
      }),
    );

    const view1 = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();

    // Body + 1F + merged 2F + 3F inline reply = 4 cards (3F duplicate of bodyUrl skipped)
    const cards = Array.from(view1.container.querySelectorAll<HTMLAnchorElement>('[data-testid="link-preview-card"]'));
    expect(cards.map((c) => c.getAttribute('href'))).toEqual([
      bodyUrl,
      pushUrl,
      mergedPushUrl,
      inlineUrl,
    ]);
    // Image in 2F stays collapsed and shows source host/path
    expect(view1.container.querySelector('[data-testid="auto-image-source-url"]')?.textContent?.trim()).toBe(
      'iili.io/xThF1sK9.jpg',
    );
    // Push link preview wrapper guards against long-press / click bubbling
    expect(
      view1.container.querySelector('[data-testid="push-link-previews-1"]')?.getAttribute('data-no-long-press'),
    ).toBe('true');
    // Board Mode hides body preview so 3F push preview of bodyUrl is NOT suppressed
    view1.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={{ ...article, id: 'M.1700000099.A.002', hasAnsiArt: true }}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();
    const boardModeCards = Array.from(
      view1.container.querySelectorAll<HTMLAnchorElement>('[data-testid="link-preview-card"]'),
    );
    expect(boardModeCards.map((c) => c.getAttribute('href'))).toEqual([
      pushUrl,
      mergedPushUrl,
      bodyUrl,
      inlineUrl,
    ]);
    view1.unmount();

    // showLinkPreviews=false disables both body and push previews even when autoLoadImages=true
    mocks.fetchLinkPreview.mockClear();
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { autoLoadImages: true, showLinkPreviews: false } }),
    );
    const view2 = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();
    expect(view2.container.querySelectorAll('[data-testid="link-preview-card"]')).toHaveLength(0);
    expect(mocks.fetchLinkPreview).not.toHaveBeenCalled();
    view2.unmount();
  });

  it('collapses direct-image-only short link previews when autoLoadImages=false and dedupes #hash / PTT URL variants', async () => {
    const shortImgUrl = 'https://reurl.cc/xyz123';
    const resolvedImgUrl = 'https://iili.io/direct123.jpg';
    mocks.getCachedLinkPreview.mockImplementation((u) =>
      u === shortImgUrl
        ? { url: resolvedImgUrl, domain: 'iili.io', image: resolvedImgUrl }
        : undefined,
    );

    const collapsedView = renderNode(
      <LinkPreviewCard url={shortImgUrl} autoLoad={true} autoLoadImages={false} />,
    );
    await flushMicrotasks();
    expect(collapsedView.container.querySelector('img')).toBeNull();
    expect(collapsedView.container.querySelector('[data-testid="link-preview-card"]')).toBeNull();
    expect(
      collapsedView.container.querySelector('[data-testid="auto-image-source-url"]')?.textContent?.trim(),
    ).toBe('iili.io/direct123.jpg');
    collapsedView.unmount();

    const expandedView = renderNode(
      <LinkPreviewCard url={shortImgUrl} autoLoad={true} autoLoadImages={true} />,
    );
    await flushMicrotasks();
    expect(expandedView.container.querySelector('[data-testid="link-preview-card"] img')).not.toBeNull();
    expandedView.unmount();

    // #hash and http/apex/case-variant PTT article URL deduplication
    const articleUrl = 'https://www.ptt.cc/bbs/Gossiping/M.1700000000.A.001.html';
    const collected = collectPushLinkPreviews(
      [
        {
          floor: 1,
          tag: '推',
          userId: 'u1',
          content: '',
          ipDatetime: '12/31 12:00',
          isOp: false,
          media: [],
          segments: [
            { type: 'link', url: 'http://ptt.cc/bbs/gossiping/M.1700000000.A.001.html#push', label: 'self' },
            { type: 'link', url: 'https://example.com/page#one', label: 'p1' },
            { type: 'link', url: 'https://example.com/page#two', label: 'p2' },
          ],
        },
        {
          floor: 2,
          tag: '推',
          userId: 'u2',
          content: '',
          ipDatetime: '12/31 12:01',
          isOp: false,
          media: [],
          segments: [
            { type: 'link', url: 'https://www.ptt.cc/bbs/NBA/M.1700000000.A.002.html', label: 'nba1' },
            { type: 'link', url: 'http://ptt.cc/bbs/nba/m.1700000000.a.002.html#top', label: 'nba2' },
          ],
        },
      ],
      { enabled: true, articleUrl },
    );
    expect(collected.get(1)?.body).toEqual(['https://example.com/page#one']);
    expect(collected.get(2)?.body).toEqual([
      'https://www.ptt.cc/bbs/NBA/M.1700000000.A.002.html',
    ]);
  });

  it('excludes blocked-author pushes from the push link preview cap', async () => {
    const blockedUrl = 'https://example.com/from-blocked';
    const cleanUrl = 'https://example.com/from-clean';
    mocks.getCachedLinkPreview.mockImplementation((u) => ({
      url: u,
      title: u,
      domain: 'example.com',
    }));
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        blockedAuthors: ['spammer'],
        settings: { autoLoadImages: true, showLinkPreviews: true },
      }),
    );
    const article: ArticleDetail = {
      id: 'M.1700000100.A.001',
      aid: '#1bTestA0',
      board: 'Test',
      title: '[測試] 封鎖作者',
      cleanTitle: '[測試] 封鎖作者',
      category: '測試',
      author: 'op',
      authorId: 'op',
      date: 'Thu Dec 31 12:00:00 2026',
      url: 'https://www.ptt.cc/bbs/Test/M.1700000100.A.001.html',
      hasAnsiArt: false,
      lines: [],
      pushes: [
        {
          floor: 1,
          tag: '噓',
          userId: 'Spammer',
          content: '',
          ipDatetime: '12/31 12:00',
          isOp: false,
          media: [],
          segments: [
            { type: 'link', url: blockedUrl, label: blockedUrl },
            { type: 'link', url: cleanUrl, label: cleanUrl },
          ],
        },
        {
          floor: 2,
          tag: '推',
          userId: 'goodUser',
          content: '',
          ipDatetime: '12/31 12:01',
          isOp: false,
          media: [],
          segments: [{ type: 'link', url: cleanUrl, label: cleanUrl }],
        },
      ],
      stats: { total: 2, push: 1, boo: 1, arrow: 0, score: 0 },
      media: [],
    };
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();
    const hrefs = Array.from(
      view.container.querySelectorAll<HTMLAnchorElement>('[data-testid="link-preview-card"]'),
    ).map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([cleanUrl]);
    view.unmount();
  });

  it('observes LinkPreviewCard with bottom-only rootMargin (0px 0px 240px 0px) to avoid upward-scroll prefetch jitter', () => {
    const capturedOpts: IntersectionObserverInit[] = [];
    const prevIO = globalThis.IntersectionObserver;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(_cb: IntersectionObserverCallback, opts: IntersectionObserverInit = {}) {
          capturedOpts.push(opts);
        }
        observe() {}
        disconnect() {}
        unobserve() {}
        takeRecords() {
          return [];
        }
      },
    );
    try {
      const view = renderNode(
        <LinkPreviewCard url="https://example.com/bottom-only" autoLoad={true} />,
      );
      expect(capturedOpts).toHaveLength(1);
      expect(capturedOpts[0].rootMargin).toBe('0px 0px 240px 0px');
      view.unmount();
    } finally {
      vi.stubGlobal('IntersectionObserver', prevIO);
    }
  });

  it('opens the target URL instead of unrelated article.media[0] lightbox when tapping an expanded direct-image preview inside ArticleReader', async () => {
    const earlierImg = 'https://i.imgur.com/earlier.jpg';
    const shortImgUrl = 'https://reurl.cc/xyz123';
    const resolvedImgUrl = 'https://iili.io/direct123.jpg';
    const ogOnlyPageUrl = 'https://page.example/pic';
    const ogOnlyImgUrl = 'https://cdn.example/only.jpg';

    mocks.openExternalUrl.mockClear();
    mocks.getCachedLinkPreview.mockImplementation((u) => {
      if (u === shortImgUrl) {
        return { url: resolvedImgUrl, domain: 'iili.io', image: resolvedImgUrl };
      }
      if (u === ogOnlyPageUrl) {
        return { url: ogOnlyPageUrl, domain: 'page.example', image: ogOnlyImgUrl };
      }
      return undefined;
    });

    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { autoLoadImages: false, showLinkPreviews: true } }),
    );

    const article: ArticleDetail = {
      id: 'M.1700000101.A.001',
      aid: '#1bTestA1',
      board: 'Test',
      title: '[測試] 短網址圖片點擊',
      cleanTitle: '[測試] 短網址圖片點擊',
      category: '測試',
      author: 'op',
      authorId: 'op',
      date: 'Thu Dec 31 13:00:00 2026',
      url: 'https://www.ptt.cc/bbs/Test/M.1700000101.A.001.html',
      hasAnsiArt: false,
      lines: [
        { segments: [{ type: 'image', url: earlierImg, originalUrl: earlierImg }] },
        { segments: [{ type: 'link', url: ogOnlyPageUrl, label: ogOnlyPageUrl }] },
      ],
      pushes: [
        {
          floor: 1,
          tag: '推',
          userId: 'u1',
          content: shortImgUrl,
          ipDatetime: '12/31 13:01',
          isOp: false,
          media: [],
          segments: [{ type: 'link', url: shortImgUrl, label: shortImgUrl }],
        },
      ],
      stats: { total: 1, push: 1, boo: 0, arrow: 0, score: 1 },
      media: [{ id: 'body-0', url: earlierImg, originalUrl: earlierImg, source: 'body' }],
    };

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();

    // og:image-only HTML page displays the actual image host about to be fetched
    const sourceLabels = Array.from(
      view.container.querySelectorAll('[data-testid="auto-image-source-url"]'),
    ).map((el) => el.textContent?.trim());
    expect(sourceLabels).toEqual([
      'i.imgur.com/earlier.jpg',
      'cdn.example/only.jpg',
      'iili.io/direct123.jpg',
    ]);

    const pushPreviewWrap = view.container.querySelector('[data-testid="push-link-previews-1"]')!;
    expect(pushPreviewWrap.className).toContain('items-start');

    // Expand the push's direct-image short link and tap the expanded image
    act(() => {
      pushPreviewWrap.querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!.click();
    });
    const viewImgBtn = pushPreviewWrap.querySelector<HTMLButtonElement>('button[aria-label="檢視圖片"]');
    expect(viewImgBtn).not.toBeNull();
    act(() => {
      viewImgBtn!.click();
    });

    expect(view.container.querySelector('[data-testid="lightbox-stage"]')).toBeNull();
    expect(mocks.openExternalUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(shortImgUrl);
    view.unmount();
  });

  it('does not bypass deferred above-viewport LinkPreviewCard reveal via cachedSync during a concurrent parent re-render', async () => {
    vi.useFakeTimers();
    const targetUrl = 'https://example.com/deferred-above';
    const previewData = { url: targetUrl, title: 'Deferred', domain: 'example.com' };
    let cached: typeof previewData | undefined;
    let resolveFetch!: (v: typeof previewData) => void;
    mocks.getCachedLinkPreview.mockImplementation((u) => (u === targetUrl ? cached : undefined));
    mocks.fetchLinkPreview.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = (v) => {
            cached = v;
            resolve(v);
          };
        }),
    );

    const prevIO = globalThis.IntersectionObserver;
    vi.stubGlobal('IntersectionObserver', undefined);
    const scroller = document.createElement('div');
    Object.defineProperty(scroller, 'scrollTop', { value: 1000, configurable: true });
    scroller.getBoundingClientRect = () =>
      ({ top: 100, bottom: 700, left: 0, right: 390, width: 390, height: 600, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    let interacting = true;
    const ctx = {
      getScrollEl: () => scroller,
      isUserInteracting: () => interacting,
      isProgrammaticScrolling: () => false,
    };

    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('aria-hidden') === 'true' && this.classList.contains('h-0')) {
        return { top: 20, bottom: 20, left: 0, right: 360, width: 360, height: 0, x: 0, y: 20, toJSON: () => ({}) } as DOMRect;
      }
      return origGetRect.call(this);
    });

    try {
      const renderTree = (compact: boolean) => (
        <ScrollAnchorContext.Provider value={ctx}>
          <LinkPreviewCard url={targetUrl} autoLoad={true} compact={compact} />
        </ScrollAnchorContext.Provider>
      );
      const view = renderNode(renderTree(true));
      await act(async () => {
        resolveFetch(previewData);
        await Promise.resolve();
      });
      // Still interacting above viewport -> stays deferred
      expect(view.container.querySelector('[data-testid="link-preview-card"]')).toBeNull();

      // Unrelated parent re-render while still interacting must NOT read cachedSync early
      view.rerender(renderTree(false));
      expect(view.container.querySelector('[data-testid="link-preview-card"]')).toBeNull();

      // Once interaction ends, deferred timer flushes and mounts the card
      interacting = false;
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      expect(view.container.querySelector('[data-testid="link-preview-card"]')).not.toBeNull();
      view.unmount();
    } finally {
      vi.restoreAllMocks();
      vi.stubGlobal('IntersectionObserver', prevIO);
      vi.useRealTimers();
    }
  });
});

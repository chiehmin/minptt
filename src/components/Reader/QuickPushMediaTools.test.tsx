// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  demoMode: false,
  pushArticle: vi.fn<
    (
      board: string,
      aid: string,
      type: string,
      text: string,
      onProgress?: (
        sent: number,
        total: number,
        info?: {
          sent: number;
          total: number;
          currentLine: number;
          cooldownRemainingSec?: number;
          cooldownSeconds?: number;
          phase?: 'sending' | 'cooldown';
          chunks?: readonly string[];
        },
      ) => void,
      options?: { signal?: AbortSignal; maxAutoCooldownSec?: number; maxLines?: number },
    ) => Promise<number>
  >(async () => 1),
  uploadImageFile: vi.fn<
    (file: File, options?: { signal?: AbortSignal }) => Promise<{ url: string; provider: string }>
  >(
    async () => ({
      url: 'https://iili.io/abc1234.jpg',
      provider: 'freeimage',
    }),
  ),
  shortenUrlsInText: vi.fn<
    (
      text: string,
      minLength?: number,
      options?: { signal?: AbortSignal },
    ) => Promise<{ text: string; shortenedCount: number; failedCount: number }>
  >(async (text) => ({
    text,
    shortenedCount: 0,
    failedCount: 0,
  })),
  cachedBoardPushAttrs: vi.fn<
    (board: string) => { showIp: boolean; aligned: boolean } | null
  >(() => null),
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入',
    username: 'MyUser' as string | null,
    effectiveUsername: 'MyUser' as string | null,
    isAuthenticated: true,
    hasSavedCredentials: true,
    accountState: 'connected' as const,
    lastError: null as string | null,
  },
}));

vi.mock('../../api/mediaTools', () => ({
  uploadImageFile: mocks.uploadImageFile,
  shortenUrlsInText: mocks.shortenUrlsInText,
}));

vi.mock('../../api/linkPreview', () => ({
  getCachedLinkPreview: vi.fn(() => undefined),
  fetchLinkPreview: vi.fn(async () => null),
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

vi.mock('../../backend/bbsSessionProxy', async () => {
  const actual = await vi.importActual<typeof import('../../bbs/session')>('../../bbs/session');
  return {
    PushPartialError: actual.PushPartialError,
    pttBbsSession: {
      getSnapshot: () => mocks.bbsSnapshot,
      getCachedBoardPushAttrs: (board: string) => mocks.cachedBoardPushAttrs(board),
      pushArticle: (...args: Parameters<typeof mocks.pushArticle>) => mocks.pushArticle(...args),
      deleteArticle: vi.fn(async () => {}),
      rateArticle: vi.fn(async (_b: string, _a: string, vote: 1 | -1 | 0) => ({
        message: '',
        vote,
      })),
      fetchArticleRatingDetails: vi.fn(async () => ({ summary: null, items: [] })),
      editMyComment: vi.fn(async () => {}),
      deleteMyComment: vi.fn(async () => {}),
      tryAutoLogin: vi.fn(async () => {}),
      handleAppResume: vi.fn(async () => {}),
    },
  };
});

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => mocks.demoMode,
  DEMO_APP_DOWNLOAD_URL: 'https://github.com/example/minptt/releases',
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    openExternalUrl: vi.fn(async () => {}),
    shareArticleNative: vi.fn(async () => 'copied' as const),
  };
});

import { PushPartialError } from '../../bbs/session';
import { AppStoreProvider } from '../../store/useAppStore';
import { ArticleReader } from './ArticleReader';
import { QuickPushBar } from './QuickPushBar';
import { inferBoardPushShowIp, makePushDraftKey, readPushDraft, writePushDraft } from './readerUtils';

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

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function dispatchFileSelection(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function dispatchImagePaste(target: HTMLElement, file: File) {
  const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
    clipboardData?: {
      items: Array<{ kind: string; type: string; getAsFile: () => File | null }>;
      files: File[];
    };
  };
  Object.defineProperty(pasteEvent, 'clipboardData', {
    value: {
      items: [
        {
          kind: 'file',
          type: file.type,
          getAsFile: () => file,
        },
      ],
      files: [file],
    },
    configurable: true,
  });
  target.dispatchEvent(pasteEvent);
  return pasteEvent;
}

function renderArticle(article: ArticleDetail) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const buildEl = (target: ArticleDetail) => (
    <AppStoreProvider>
      <ArticleReader
        article={target}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />
    </AppStoreProvider>
  );
  act(() => {
    root.render(buildEl(article));
  });
  return {
    container,
    rerender(nextArticle: ArticleDetail) {
      act(() => {
        root.render(buildEl(nextArticle));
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

function createLegacyArticle(overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    id: 'M.1798372886.A.AA1',
    aid: '#1eLegacy1',
    board: 'Gossiping',
    title: '[問卦] 推文圖床與縮網址測試',
    cleanTitle: '推文圖床與縮網址測試',
    category: '問卦',
    author: 'opAuthor (原PO)',
    authorId: 'opAuthor',
    date: 'Sun Dec 27 21:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798372886.A.AA1.html',
    hasAnsiArt: false,
    lines: [{ segments: [{ type: 'text', text: '傳統推文文章內文' }] }],
    pushes: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    media: [],
    ...overrides,
  };
}

function createNestArticle(overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    ...createLegacyArticle({
      id: 'M.1798372999.A.BB2',
      aid: '#1eNest001',
      board: 'TestNest',
      commentMode: 'nest',
      rating: {
        enabled: true,
        upvotes: 5,
        downvotes: 1,
        score: 4,
        myVote: 0,
        commentCount: 0,
      },
    }),
    ...overrides,
  };
}

function getLegacyPushInput(container: HTMLElement): HTMLTextAreaElement {
  const el = container.querySelector<HTMLTextAreaElement>('[data-testid="quick-push-input"]');
  if (!el) throw new Error('Expected legacy push textarea input');
  return el;
}

describe('QuickPushBar Media Tools (Image Upload & Contextual URL Shortener)', () => {
  beforeEach(() => {
    mocks.demoMode = false;
    mocks.bbsSnapshot.username = 'MyUser';
    mocks.bbsSnapshot.effectiveUsername = 'MyUser';
    mocks.pushArticle.mockReset().mockResolvedValue(1);
    mocks.cachedBoardPushAttrs.mockReset().mockReturnValue(null);
    mocks.uploadImageFile.mockReset().mockResolvedValue({
      url: 'https://iili.io/abc1234.jpg',
      provider: 'freeimage',
    });
    mocks.shortenUrlsInText.mockReset().mockImplementation(async (text) => ({
      text,
      shortenedCount: 0,
      failedCount: 0,
    }));
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders NO quick-push-shorten-pill on normal push typing or short URLs and keeps idle collapsed bar clutter-free', () => {
    const view = renderArticle(createLegacyArticle());
    try {
      const input = getLegacyPushInput(view.container);
      expect(view.container.querySelector('[data-testid="quick-push-shorten-pill"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).toBeNull();

      act(() => {
        setNativeControlValue(input, '這是一則普通推文 https://iili.io/abc1234.jpg');
      });

      expect(view.container.querySelector('[data-testid="quick-push-shorten-pill"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).not.toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('reveals quick-push-shorten-pill for a long URL, shortens inline on click, updates counter, and hides the pill', async () => {
    const longUrl = 'https://example.com/very/long/article/path?foo=bar12345';
    const shortUrl = 'https://is.gd/abc12';
    mocks.shortenUrlsInText.mockResolvedValue({
      text: `看這篇 ${shortUrl}`,
      shortenedCount: 1,
      failedCount: 0,
    });

    const view = renderArticle(createLegacyArticle());
    try {
      const input = getLegacyPushInput(view.container);

      act(() => {
        setNativeControlValue(input, `看這篇 ${longUrl}`);
      });

      const pill = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-shorten-pill"]',
      );
      expect(pill).not.toBeNull();
      expect(pill?.textContent).toContain('偵測到長網址 · 一鍵縮短');

      await act(async () => {
        pill?.click();
      });

      expect(mocks.shortenUrlsInText).toHaveBeenCalledTimes(1);
      expect(mocks.shortenUrlsInText).toHaveBeenCalledWith(`看這篇 ${longUrl}`, 28, {
        signal: expect.any(AbortSignal),
      });
      expect(input.value).toBe(`看這篇 ${shortUrl}`);
      expect(view.container.querySelector('[data-testid="quick-push-shorten-pill"]')).toBeNull();
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('已縮短網址');
    } finally {
      view.unmount();
    }
  });

  it('shows count label when multiple long URLs are typed in Nest multiline mode and shortens them', async () => {
    const url1 = 'https://example.com/very/long/first/article?ref=12345';
    const url2 = 'https://example.org/another/very/long/second/path?x=98765';
    mocks.shortenUrlsInText.mockResolvedValue({
      text: 'https://is.gd/one1\nhttps://is.gd/two2',
      shortenedCount: 2,
      failedCount: 0,
    });

    const view = renderArticle(createNestArticle());
    try {
      const textarea = view.container.querySelector<HTMLTextAreaElement>(
        '[data-testid="nest-comment-input"]',
      );
      expect(textarea).not.toBeNull();

      act(() => {
        setNativeControlValue(textarea!, `${url1}\n${url2}`);
      });

      const pill = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-shorten-pill"]',
      );
      expect(pill).not.toBeNull();
      expect(pill?.textContent).toContain('縮短 2 個長網址');

      await act(async () => {
        pill?.click();
      });

      expect(mocks.shortenUrlsInText).toHaveBeenCalledWith(`${url1}\n${url2}`, 28, {
        signal: expect.any(AbortSignal),
      });
      expect(textarea?.value).toBe('https://is.gd/one1\nhttps://is.gd/two2');
      expect(view.container.querySelector('[data-testid="quick-push-shorten-pill"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('uploads selected image via quick-push-image-input after expanding composer, inserts 28-char URL cleanly, refocuses input, and shows feedback', async () => {
    const view = renderArticle(createLegacyArticle());
    try {
      const input = getLegacyPushInput(view.container);
      const fileInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="quick-push-image-input"]',
      );
      expect(fileInput).not.toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).toBeNull();

      act(() => {
        input.focus();
      });
      const uploadBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-upload-btn"]',
      );
      const shortenBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-shorten-btn"]',
      );
      expect(uploadBtn).not.toBeNull();
      expect(shortenBtn).not.toBeNull();
      expect(uploadBtn?.getAttribute('aria-label')).toBe('上傳圖片');

      act(() => {
        setNativeControlValue(input, '附圖支援');
      });

      const file = new File(['fake-jpeg'], 'photo.jpg', { type: 'image/jpeg' });
      await act(async () => {
        dispatchFileSelection(fileInput!, file);
      });

      expect(mocks.uploadImageFile).toHaveBeenCalledTimes(1);
      expect(mocks.uploadImageFile).toHaveBeenCalledWith(file, {
        signal: expect.any(AbortSignal),
      });
      expect(input.value).toBe('附圖支援 https://iili.io/abc1234.jpg');
      expect(document.activeElement).toBe(input);
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('已上傳圖片');
    } finally {
      view.unmount();
    }
  });

  it('uploads and inserts URL when pasting an image into legacy push input and Nest textarea', async () => {
    const legacyView = renderArticle(createLegacyArticle());
    try {
      const input = getLegacyPushInput(legacyView.container);
      const file = new File(['fake-png'], 'clip.png', { type: 'image/png' });

      await act(async () => {
        const evt = dispatchImagePaste(input, file);
        expect(evt.defaultPrevented).toBe(true);
      });

      expect(mocks.uploadImageFile).toHaveBeenCalledTimes(1);
      expect(mocks.uploadImageFile).toHaveBeenCalledWith(file, {
        signal: expect.any(AbortSignal),
      });
      expect(input.value).toBe('https://iili.io/abc1234.jpg');
      expect(
        legacyView.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('已上傳圖片');
    } finally {
      legacyView.unmount();
    }

    mocks.uploadImageFile.mockClear();
    const nestView = renderArticle(createNestArticle());
    try {
      const textarea = nestView.container.querySelector<HTMLTextAreaElement>(
        '[data-testid="nest-comment-input"]',
      )!;
      act(() => {
        setNativeControlValue(textarea, '第一行');
      });
      const file = new File(['fake-webp'], 'nest.webp', { type: 'image/webp' });

      await act(async () => {
        dispatchImagePaste(textarea, file);
      });

      expect(mocks.uploadImageFile).toHaveBeenCalledTimes(1);
      expect(textarea.value).toBe('第一行 https://iili.io/abc1234.jpg');
    } finally {
      nestView.unmount();
    }
  });

  it('surfaces inline error feedback on upload and shorten failures without losing typed push text', async () => {
    mocks.uploadImageFile.mockRejectedValueOnce(new Error('圖床服務暫時無法連線'));
    const longUrl = 'https://example.com/very/long/article/path?foo=bar12345';
    mocks.shortenUrlsInText.mockRejectedValueOnce(new Error('縮網址服務暫時忙碌'));

    const view = renderArticle(createLegacyArticle());
    try {
      const input = getLegacyPushInput(view.container);
      const fileInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="quick-push-image-input"]',
      )!;

      act(() => {
        setNativeControlValue(input, `保留這段文字 ${longUrl}`);
      });

      // 1) Upload failure preserves typed text
      const file = new File(['bad'], 'broken.png', { type: 'image/png' });
      await act(async () => {
        dispatchFileSelection(fileInput, file);
      });

      expect(input.value).toBe(`保留這段文字 ${longUrl}`);
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('圖床服務暫時無法連線');

      // 2) Shorten failure preserves typed text and keeps pill available to retry
      const pill = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-shorten-pill"]',
      );
      expect(pill).not.toBeNull();

      await act(async () => {
        pill?.click();
      });

      expect(input.value).toBe(`保留這段文字 ${longUrl}`);
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('縮網址服務暫時忙碌');
      expect(view.container.querySelector('[data-testid="quick-push-shorten-pill"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('disables image input and hides push media tools in Demo mode', () => {
    mocks.demoMode = true;
    const view = renderArticle(createLegacyArticle());
    try {
      const fileInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="quick-push-image-input"]',
      );
      expect(fileInput?.disabled).toBe(true);
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-pill"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('expands QuickPushBar into a full-width 2-row textarea composer when active and displays URL-aware multi-line counts', async () => {
    const view = renderArticle(createLegacyArticle());
    try {
      const form = view.container.querySelector<HTMLFormElement>('[data-testid="quick-push-form"]');
      const textarea = getLegacyPushInput(view.container);
      expect(form?.getAttribute('data-expanded')).toBe('false');
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).toBeNull();

      // Focusing expands to full-width 2-row composer and reveals media tools
      act(() => {
        textarea.focus();
      });
      expect(form?.getAttribute('data-expanded')).toBe('true');
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).not.toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).not.toBeNull();
      expect(textarea.parentElement?.className).toContain('w-full');
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '0/33B',
      );

      // Typing text + 28-char image URL shows crisp URL-preserving multi-line counter
      act(() => {
        setNativeControlValue(textarea, '看看這張圖 https://iili.io/pUrR9R34.jpg');
      });
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '共 2 則 · 末行 28/33B',
      );

      // Adding text after URL splits into 3 clean lines with 10B on last line
      act(() => {
        setNativeControlValue(textarea, '這畫面超讚 https://iili.io/pUrR9R34.jpg 大家覺得呢');
      });
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '共 3 則 · 末行 10/33B',
      );

      // Exceeding 10 lines turns the counter amber so users see the 10-line cap before hitting Send
      const elevenLines = Array.from({ length: 11 }, (_, i) => `第${i + 1}行`).join('\n');
      act(() => {
        setNativeControlValue(textarea, elevenLines);
      });
      const overCapCounter = view.container.querySelector<HTMLElement>(
        '[data-testid="quick-push-counter"]',
      );
      expect(overCapCounter?.textContent).toBe('共 11 則 · 末行 6/33B');
      expect(overCapCounter?.className).toContain('text-amber-400');

      // Clearing text and blurring collapses back to compact 1-row idle bar
      act(() => {
        setNativeControlValue(textarea, '');
        textarea.blur();
      });
      expect(form?.getAttribute('data-expanded')).toBe('false');
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('positions caret exactly after inserted URL on both empty-string and mid-string image uploads', async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });

    const flushRaf = () => {
      while (rafCallbacks.length > 0) {
        const cb = rafCallbacks.shift()!;
        cb(performance.now());
      }
    };

    const view = renderArticle(createLegacyArticle());
    try {
      const textarea = getLegacyPushInput(view.container);
      const fileInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="quick-push-image-input"]',
      )!;
      const form = view.container.querySelector<HTMLFormElement>('[data-testid="quick-push-form"]');

      // 1) Empty-string image upload -> expands composer and places caret at exact end of URL (27)
      const url = 'https://iili.io/abc1234.jpg';
      const file1 = new File(['img-1'], 'one.jpg', { type: 'image/jpeg' });
      await act(async () => {
        dispatchFileSelection(fileInput, file1);
      });
      act(() => {
        flushRaf();
      });

      expect(form?.getAttribute('data-expanded')).toBe('true');
      expect(textarea.value).toBe(url);
      expect(document.activeElement).toBe(textarea);
      expect(textarea.selectionStart).toBe(url.length);
      expect(textarea.selectionEnd).toBe(url.length);

      // 2) Mid-string image upload -> inserts cleanly with spaces and places caret right after URL + trailing space
      const prefix = '看看這張圖';
      const suffix = '大家覺得呢';
      act(() => {
        setNativeControlValue(textarea, `${prefix}${suffix}`);
        textarea.focus();
        textarea.setSelectionRange(prefix.length, prefix.length);
      });

      const file2 = new File(['img-2'], 'two.jpg', { type: 'image/jpeg' });
      await act(async () => {
        dispatchFileSelection(fileInput, file2);
      });
      act(() => {
        flushRaf();
      });

      const expectedText = `${prefix} ${url} ${suffix}`;
      const expectedCaret = `${prefix} ${url} `.length;
      expect(textarea.value).toBe(expectedText);
      expect(document.activeElement).toBe(textarea);
      expect(textarea.selectionStart).toBe(expectedCaret);
      expect(textarea.selectionEnd).toBe(expectedCaret);
    } finally {
      rafSpy.mockRestore();
      view.unmount();
    }
  });

  it('applies no-touch-callout and select-none on live-bottom-footer and clears text selection on 500ms long-press', async () => {
    vi.useFakeTimers();
    const removeAllRanges = vi.fn();
    const getSelectionSpy = vi
      .spyOn(window, 'getSelection')
      .mockReturnValue({ removeAllRanges } as unknown as Selection);
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 0, updatedInlineReplies: 0 }));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    act(() => {
      root.render(
        <AppStoreProvider>
          <ArticleReader
            article={createLegacyArticle()}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onBbsTailSync={onBbsTailSync}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );
    });
    try {
      const footer = container.querySelector<HTMLElement>('[data-testid="live-bottom-footer"]');
      expect(footer).not.toBeNull();
      expect(footer?.className).toContain('no-touch-callout');
      expect(footer?.className).toContain('select-none');
      const refreshBtn = footer?.querySelector<HTMLButtonElement>('button[aria-label="更新最新推文"]')!;
      expect(refreshBtn.className).toContain('no-touch-callout');
      expect(refreshBtn.className).toContain('select-none');

      // 500ms long-press triggers BBS tail sync and clears any accidental WKWebView selection
      act(() => {
        refreshBtn.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            pointerId: 1,
            button: 0,
            clientX: 100,
            clientY: 100,
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(520);
        await Promise.resolve();
      });
      expect(removeAllRanges).toHaveBeenCalledTimes(1);
      expect(onBbsTailSync).toHaveBeenCalledTimes(1);
    } finally {
      getSelectionSpy.mockRestore();
      vi.useRealTimers();
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('displays discoverable quick-push-shorten-btn next to quick-push-upload-btn in expanded toolbar, gives hint when no long URL, and shortens URLs on click', async () => {
    const longUrl = 'https://example.com/very/long/article/path?foo=bar12345';
    const shortUrl = 'https://is.gd/short1';
    mocks.shortenUrlsInText.mockResolvedValue({
      text: `分享 ${shortUrl}`,
      shortenedCount: 1,
      failedCount: 0,
    });

    const view = renderArticle(createLegacyArticle());
    try {
      const textarea = getLegacyPushInput(view.container);
      // Collapsed idle bar hides both quick-push-upload-btn and quick-push-shorten-btn to keep 1-row bar clutter-free
      expect(view.container.querySelector('[data-testid="quick-push-upload-btn"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="quick-push-shorten-btn"]')).toBeNull();

      // Focusing expands the 2-row toolbar and reveals quick-push-shorten-btn right next to quick-push-upload-btn
      act(() => {
        textarea.focus();
      });
      const uploadBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-upload-btn"]',
      );
      const shortenBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-shorten-btn"]',
      );
      expect(uploadBtn).not.toBeNull();
      expect(shortenBtn).not.toBeNull();
      expect(uploadBtn?.nextElementSibling).toBe(shortenBtn);
      expect(shortenBtn?.getAttribute('aria-label')).toBe('縮網址');
      expect(shortenBtn?.getAttribute('title')).toBe('縮短輸入框中的長網址');
      expect(view.container.querySelector('[data-testid="quick-push-shorten-badge"]')).toBeNull();

      // Clicking with 0 long URLs displays helpful hint instead of doing nothing
      await act(async () => {
        shortenBtn?.click();
      });
      expect(mocks.shortenUrlsInText).not.toHaveBeenCalled();
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('輸入框內沒有需要縮短的長網址');

      // Typing a long URL displays emerald badge count and clicking shortens inline
      act(() => {
        setNativeControlValue(textarea, `分享 ${longUrl}`);
      });
      expect(
        view.container.querySelector('[data-testid="quick-push-shorten-badge"]')?.textContent,
      ).toBe('1');

      await act(async () => {
        shortenBtn?.click();
      });
      expect(mocks.shortenUrlsInText).toHaveBeenCalledTimes(1);
      expect(mocks.shortenUrlsInText).toHaveBeenCalledWith(`分享 ${longUrl}`, 28, {
        signal: expect.any(AbortSignal),
      });
      expect(textarea.value).toBe(`分享 ${shortUrl}`);
      expect(view.container.querySelector('[data-testid="quick-push-shorten-badge"]')).toBeNull();
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('已縮短網址');
    } finally {
      view.unmount();
    }
  });

  it('aborts in-flight image upload and URL shortening on unmount without flashing errors (API-4)', async () => {
    const longUrl = 'https://example.com/very/long/article/path?abort=unmount123';
    let uploadSignal: AbortSignal | undefined;
    let shortenSignal: AbortSignal | undefined;
    let rejectUpload!: (err: unknown) => void;
    let rejectShorten!: (err: unknown) => void;

    mocks.uploadImageFile.mockImplementationOnce((_file, options) => {
      uploadSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        rejectUpload = reject;
      });
    });
    mocks.shortenUrlsInText.mockImplementationOnce((_text, _minLength, options) => {
      shortenSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        rejectShorten = reject;
      });
    });

    const view = renderArticle(createLegacyArticle());
    const textarea = getLegacyPushInput(view.container);
    const fileInput = view.container.querySelector<HTMLInputElement>(
      '[data-testid="quick-push-image-input"]',
    )!;
    act(() => {
      setNativeControlValue(textarea, `待縮短 ${longUrl}`);
    });
    const file = new File(['img'], 'pending.jpg', { type: 'image/jpeg' });
    act(() => {
      dispatchFileSelection(fileInput, file);
    });
    const shortenBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="quick-push-shorten-btn"]',
    )!;
    act(() => {
      shortenBtn.click();
    });

    // Starting URL shorten concurrently must NOT abort the in-flight image upload (or vice versa)
    expect(uploadSignal).toBeInstanceOf(AbortSignal);
    expect(shortenSignal).toBeInstanceOf(AbortSignal);
    expect(uploadSignal?.aborted).toBe(false);
    expect(shortenSignal?.aborted).toBe(false);

    view.unmount();
    expect(uploadSignal?.aborted).toBe(true);
    expect(shortenSignal?.aborted).toBe(true);

    const abortErr = Object.assign(new Error('已取消'), { name: 'AbortError' });
    await act(async () => {
      rejectUpload(abortErr);
      rejectShorten(abortErr);
      await Promise.resolve();
    });
  });

  it('aborts in-flight media operations on article switch, ignores stale A->B->A settlement, and suppresses AbortError feedback while resetting spinner (API-4)', async () => {
    const articleA = createLegacyArticle({ id: 'M.1798372886.A.AA1' });
    const articleB = createLegacyArticle({ id: 'M.1798372886.A.BB2', aid: '#1eLegacy2' });
    const longUrl = 'https://example.com/very/long/article/path?abort=switch456';

    let uploadSignal1: AbortSignal | undefined;
    let shortenSignal1: AbortSignal | undefined;
    let rejectUpload1!: (err: unknown) => void;
    let rejectShorten1!: (err: unknown) => void;
    let rejectUpload2!: (err: unknown) => void;

    mocks.uploadImageFile
      .mockImplementationOnce((_file, options) => {
        uploadSignal1 = options?.signal;
        return new Promise((_resolve, reject) => {
          rejectUpload1 = reject;
        });
      })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectUpload2 = reject;
          }),
      );
    mocks.shortenUrlsInText.mockImplementationOnce((_text, _minLength, options) => {
      shortenSignal1 = options?.signal;
      return new Promise((_resolve, reject) => {
        rejectShorten1 = reject;
      });
    });

    const view = renderArticle(articleA);
    try {
      const textarea = getLegacyPushInput(view.container);
      const fileInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="quick-push-image-input"]',
      )!;
      act(() => {
        setNativeControlValue(textarea, longUrl);
      });
      act(() => {
        dispatchFileSelection(fileInput, new File(['a1'], 'a1.jpg', { type: 'image/jpeg' }));
      });
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="quick-push-shorten-btn"]')!.click();
      });
      expect(uploadSignal1?.aborted).toBe(false);
      expect(shortenSignal1?.aborted).toBe(false);

      // Switch A -> B aborts both signals
      view.rerender(articleB);
      expect(uploadSignal1?.aborted).toBe(true);
      expect(shortenSignal1?.aborted).toBe(true);

      // Switch back B -> A and start a second upload before upload1 settles (re-query keyed input)
      view.rerender(articleA);
      const fileInputA2 = view.container.querySelector<HTMLInputElement>(
        '[data-testid="quick-push-image-input"]',
      )!;
      act(() => {
        dispatchFileSelection(fileInputA2, new File(['a2'], 'a2.jpg', { type: 'image/jpeg' }));
      });
      expect(mocks.uploadImageFile).toHaveBeenCalledTimes(2);
      expect(fileInputA2.disabled).toBe(true);

      // Stale upload1 / shorten1 rejecting after A->B->A must NOT flash feedback or clear upload2's spinner
      await act(async () => {
        rejectUpload1(new Error('stale network failure'));
        rejectShorten1(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        await Promise.resolve();
      });
      expect(view.container.querySelector('[data-testid="quick-push-feedback"]')).toBeNull();
      expect(fileInputA2.disabled).toBe(true);

      // Active upload2 rejecting with AbortError suppresses error banner and cleanly resets uploading state
      await act(async () => {
        rejectUpload2(Object.assign(new Error('已取消圖片上傳'), { name: 'AbortError' }));
        await Promise.resolve();
      });
      expect(view.container.querySelector('[data-testid="quick-push-feedback"]')).toBeNull();
      expect(fileInputA2.disabled).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it('shows live multi-line cooldown countdown with 取消剩餘 button, preserves unsent remainingText in textarea, and keeps already-sent line optimistically', async () => {
    let capturedOnProgress: Parameters<typeof mocks.pushArticle>[4];
    let capturedSignal: AbortSignal | undefined;
    let rejectPush!: (err: unknown) => void;

    mocks.pushArticle.mockImplementationOnce(
      (_board, _aid, _type, _text, onProgress, options) => {
        capturedOnProgress = onProgress;
        capturedSignal = options?.signal;
        return new Promise<number>((_resolve, reject) => {
          rejectPush = reject;
          options?.signal?.addEventListener('abort', () => {
            reject(
              new PushPartialError(
                '已送出前 1/3 行，已取消剩餘推文並保留內容',
                {
                  sentCount: 1,
                  totalCount: 3,
                  remainingText: '第二行保留\n第三行保留',
                  cancelled: true,
                },
              ),
            );
          });
        });
      },
    );

    const view = renderArticle(createLegacyArticle());
    try {
      const textarea = getLegacyPushInput(view.container);
      const submitBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-submit"]',
      )!;

      act(() => {
        setNativeControlValue(textarea, '第一行已送出\n第二行保留\n第三行保留');
      });

      act(() => {
        submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      // Normal multi-line sending status strip (also exposes 取消剩餘 during sending/pacing)
      expect(
        view.container.querySelector('[data-testid="quick-push-progress"]')?.textContent,
      ).toContain('正在送出第 1/3 則推文…');
      expect(
        view.container.querySelector('[data-testid="quick-push-cancel-remaining-btn"]'),
      ).not.toBeNull();

      // Transition into cooldown wait on line 2
      act(() => {
        capturedOnProgress?.(1, 3, {
          sent: 1,
          total: 3,
          currentLine: 2,
          cooldownRemainingSec: 5,
          cooldownSeconds: 5,
          phase: 'cooldown',
        });
      });

      const progressBar = view.container.querySelector<HTMLElement>(
        '[data-testid="quick-push-progress"]',
      );
      expect(progressBar?.textContent).toContain('等待看板冷卻 5 秒後繼續（第 2/3 則）');
      const cancelBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-cancel-remaining-btn"]',
      );
      expect(cancelBtn).not.toBeNull();
      expect(cancelBtn?.textContent).toBe('取消剩餘');

      // Clicking 取消剩餘 aborts the signal, keeps line 1 optimistically, restores remainingText into textarea, and shows feedback
      await act(async () => {
        cancelBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(capturedSignal?.aborted).toBe(true);
      expect(rejectPush).toBeDefined();
      expect(textarea.value).toBe('第二行保留\n第三行保留');
      expect(view.container.textContent).toContain('第一行已送出');
      expect(
        view.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
      ).toContain('已送出前 1/3 行，已取消剩餘推文並保留內容');
    } finally {
      view.unmount();
    }
  });

  it('isolates drafts, suppresses feedback, and keeps submitter attribution when switching accounts mid-push', async () => {
    const articleKey = 'Gossiping:M.1798372886.A.AA1';
    const aliceKey = makePushDraftKey('alice', articleKey);
    const bobKey = makePushDraftKey('bob', articleKey);
    writePushDraft(bobKey, 'Bob 原本的草稿');

    mocks.bbsSnapshot.username = 'Alice';
    mocks.bbsSnapshot.effectiveUsername = 'Alice';

    let resolveFirst!: (v: number) => void;
    let rejectSecond!: (err: unknown) => void;
    mocks.pushArticle
      .mockImplementationOnce(
        () =>
          new Promise<number>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<number>((_resolve, reject) => {
            rejectSecond = reject;
          }),
      );

    const onPushCommitted = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const renderBar = () => {
      act(() => {
        root.render(
          <QuickPushBar
            board="Gossiping"
            articleId="M.1798372886.A.AA1"
            aid="#1eLegacy1"
            articleKey={articleKey}
            authorId="opAuthor"
            onOpenLogin={() => {}}
            onScrollTop={() => {}}
            onScrollToPushes={() => {}}
            onScrollToLatest={() => {}}
            onPushCommitted={onPushCommitted}
          />,
        );
      });
    };

    try {
      renderBar();
      const textarea = getLegacyPushInput(container);
      const submitBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="quick-push-submit"]',
      )!;

      // Case 1: Alice submits and switches to Bob before success settles
      act(() => {
        setNativeControlValue(textarea, 'Alice 推文');
      });
      act(() => {
        submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      mocks.bbsSnapshot.username = 'Bob';
      mocks.bbsSnapshot.effectiveUsername = 'Bob';
      renderBar();

      await act(async () => {
        resolveFirst(1);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(onPushCommitted).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'Alice', chunks: ['Alice 推文'] }),
      );
      expect(readPushDraft(aliceKey)).toBe('');
      expect(readPushDraft(bobKey)).toBe('Bob 原本的草稿');
      expect(textarea.value).toBe('Bob 原本的草稿');
      expect(container.querySelector('[data-testid="quick-push-feedback"]')).toBeNull();

      // Case 2: Switch back to Alice, submit 2 lines, switch to Bob, settle with PushPartialError
      onPushCommitted.mockClear();
      mocks.bbsSnapshot.username = 'Alice';
      mocks.bbsSnapshot.effectiveUsername = 'Alice';
      renderBar();
      expect(textarea.value).toBe('');

      act(() => {
        setNativeControlValue(textarea, '第一行\n第二行剩餘');
      });
      act(() => {
        submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      mocks.bbsSnapshot.username = 'Bob';
      mocks.bbsSnapshot.effectiveUsername = 'Bob';
      renderBar();

      await act(async () => {
        rejectSecond(
          new PushPartialError('已送出前 1/2 行', {
            sentCount: 1,
            totalCount: 2,
            remainingText: '第二行剩餘',
            cancelled: true,
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(onPushCommitted).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'Alice', chunks: ['第一行'] }),
      );
      expect(readPushDraft(aliceKey)).toBe('第二行剩餘');
      expect(readPushDraft(bobKey)).toBe('Bob 原本的草稿');
      expect(textarea.value).toBe('Bob 原本的草稿');
      expect(container.querySelector('[data-testid="quick-push-feedback"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it('infers preview IP logging from the latest parsed push and prefers cached BBS board push attrs', () => {
    expect(inferBoardPushShowIp([])).toBeNull();
    expect(inferBoardPushShowIp([{ ipDatetime: '114.32.100.200 01/02 20:13' }])).toBe(true);
    expect(inferBoardPushShowIp([{ ipDatetime: '2001:db8::1 01/02 20:13' }])).toBe(true);
    expect(
      inferBoardPushShowIp([
        { ipDatetime: '114.32.100.200 01/01 10:00' },
        { ipDatetime: '01/02 20:13' },
      ]),
    ).toBe(false);
    // Skips optimistic pushes (which omit IP) and deleted/removed tombstones.
    expect(
      inferBoardPushShowIp([
        { ipDatetime: '114.32.100.200 01/02 20:10' },
        { ipDatetime: '01/02 20:13', isDeleted: true },
        { ipDatetime: '01/02 20:14', isRemoved: true },
        { ipDatetime: '01/02 20:15', isOptimistic: true },
      ]),
    ).toBe(true);
    expect(
      inferBoardPushShowIp([{ ipDatetime: '01/02 20:15', isOptimistic: true }]),
    ).toBeNull();
    // Nest comments and non-classic timestamps stay conservative (`null` -> 33B).
    expect(
      inferBoardPushShowIp([
        { ipDatetime: '01/02 20:10' },
        { ipDatetime: '01/02 20:15', mode: 'nest' },
      ]),
    ).toBeNull();
    expect(
      inferBoardPushShowIp([
        { ipDatetime: '01/02 20:10' },
        { ipDatetime: '01/02 20:15', mode: 'nest', isDeleted: true },
      ]),
    ).toBeNull();
    expect(inferBoardPushShowIp([{ ipDatetime: '01/02/2026 20:13' }])).toBeNull();
    expect(inferBoardPushShowIp([{ ipDatetime: '20:13' }])).toBeNull();
    expect(inferBoardPushShowIp([{ ipDatetime: 'invalid-prefix 01/02 20:13' }])).toBeNull();

    const makePush = (floor: number, ipDatetime: string) => ({
      floor,
      tag: '推' as const,
      userId: 'alice',
      content: 'ok',
      segments: [{ type: 'text' as const, text: 'ok' }],
      ipDatetime,
      isOp: false,
      media: [],
    });

    // Non-IP latest push -> conservative aligned 48-col preview; 44-col text stays 1 line.
    const view = renderArticle(
      createLegacyArticle({
        board: 'MobileComm',
        pushes: [makePush(1, '01/02 20:13')],
      }),
    );
    try {
      const textarea = getLegacyPushInput(view.container);
      act(() => textarea.focus());
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '0/48B',
      );
      act(() => {
        setNativeControlValue(textarea, '綠色條未讀，灰色已讀，藍色新推文，紫色置底文');
      });
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '44/48B',
      );

      // Cached BBS attrs override HTML hint (6-char `MyUser`, unaligned non-IP -> 60 - 6 = 54B).
      mocks.cachedBoardPushAttrs.mockReturnValue({ showIp: false, aligned: false });
      view.rerender(
        createLegacyArticle({
          board: 'MobileComm',
          pushes: [makePush(1, '114.32.100.200 01/02 20:13')],
        }),
      );
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '44/54B',
      );

      // IP-logging HTML push with no cache -> conservative 33B (switching board remounts QuickPushBar).
      mocks.cachedBoardPushAttrs.mockReturnValue(null);
      view.rerender(
        createLegacyArticle({
          board: 'Gossiping',
          pushes: [makePush(1, '114.32.100.200 01/02 20:13')],
        }),
      );
      const gossipInput = getLegacyPushInput(view.container);
      act(() => {
        gossipInput.focus();
        setNativeControlValue(gossipInput, '綠色條未讀，灰色已讀，藍色新推文，紫色置底文');
      });
      expect(view.container.querySelector('[data-testid="quick-push-counter"]')?.textContent).toBe(
        '共 2 則 · 末行 12/33B',
      );
    } finally {
      view.unmount();
    }
  });

  it('syncs QuickPushBar partial-commit chunks with dynamic BBS onProgress/PushPartialError lines', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const onPushCommitted = vi.fn();
    let rejectPush!: (err: unknown) => void;
    let capturedOnProgress: Parameters<typeof mocks.pushArticle>[4];
    mocks.pushArticle.mockImplementationOnce(async (_b, _a, _t, _text, onProgress) => {
      capturedOnProgress = onProgress;
      return await new Promise<number>((_resolve, reject) => {
        rejectPush = reject;
      });
    });

    // 44 + 44 = 88 cols: preview at 33B thinks 3 lines, BBS resolves 48B -> 2 lines of 44 cols.
    const first44 = '綠色條未讀，灰色已讀，藍色新推文，紫色置底文';
    const second44 = '上面提到的功能幾乎都補上囉大家可以去下載新版';

    try {
      act(() => {
        root.render(
          <QuickPushBar
            board="MobileComm"
            articleId="M.1798372886.A.AA1"
            aid="#1eLegacy1"
            articleKey="MobileComm:M.1798372886.A.AA1"
            authorId="opAuthor"
            inferredPushShowIp={null}
            onOpenLogin={() => {}}
            onScrollTop={() => {}}
            onScrollToPushes={() => {}}
            onScrollToLatest={() => {}}
            onPushCommitted={onPushCommitted}
          />,
        );
      });

      const textarea = getLegacyPushInput(container);
      act(() => {
        textarea.focus();
        setNativeControlValue(textarea, `${first44}${second44}`);
      });
      const submitBtn = container.querySelector<HTMLButtonElement>('[data-testid="quick-push-submit"]')!;
      act(() => {
        submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      act(() => {
        capturedOnProgress?.(1, 2, {
          sent: 0,
          total: 2,
          currentLine: 1,
          phase: 'sending',
          chunks: [first44, second44],
        });
      });

      // Omit `sentLines` to verify `submitCtx.chunks` itself was updated by `onProgress`.
      await act(async () => {
        rejectPush(
          new PushPartialError('已送出前 1/2 行', {
            sentCount: 1,
            totalCount: 2,
            remainingText: second44,
            cancelled: true,
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(onPushCommitted).toHaveBeenCalledWith(
        expect.objectContaining({ chunks: [first44] }),
      );
      expect(textarea.value).toBe(second44);

      // When BBS dynamically shrinks 2 previewed lines down to 1 (`total: 1`), cancel button clears.
      onPushCommitted.mockClear();
      let resolveSingle!: (n: number) => void;
      mocks.pushArticle.mockImplementationOnce(async (_b, _a, _t, _text, onProgress) => {
        capturedOnProgress = onProgress;
        return await new Promise<number>((resolve) => {
          resolveSingle = resolve;
        });
      });
      act(() => {
        setNativeControlValue(textarea, first44);
      });
      act(() => {
        submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(container.querySelector('[data-testid="quick-push-cancel-remaining-btn"]')).not.toBeNull();
      act(() => {
        capturedOnProgress?.(1, 1, {
          sent: 0,
          total: 1,
          currentLine: 1,
          phase: 'sending',
          chunks: [first44],
        });
      });
      expect(container.querySelector('[data-testid="quick-push-progress"]')?.textContent).toContain(
        '送出推文中',
      );
      expect(container.querySelector('[data-testid="quick-push-cancel-remaining-btn"]')).toBeNull();
      await act(async () => {
        resolveSingle(1);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onPushCommitted).toHaveBeenCalledWith(
        expect.objectContaining({ chunks: [first44] }),
      );

      // Unmount flush mid-push after dynamic `onProgress` commits dynamic chunk & persists dynamic remainder.
      onPushCommitted.mockClear();
      mocks.pushArticle.mockImplementationOnce(async (_b, _a, _t, _text, onProgress) => {
        capturedOnProgress = onProgress;
        return await new Promise<number>(() => {});
      });
      act(() => {
        setNativeControlValue(textarea, `${first44}${second44}`);
      });
      act(() => {
        submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      act(() => {
        capturedOnProgress?.(2, 2, {
          sent: 1,
          total: 2,
          currentLine: 2,
          phase: 'sending',
          chunks: [first44, second44],
        });
      });
    } finally {
      act(() => root.unmount());
      container.remove();
    }
    expect(onPushCommitted).toHaveBeenCalledWith(
      expect.objectContaining({ chunks: [first44] }),
    );
    expect(readPushDraft(makePushDraftKey('MyUser', 'MobileComm:M.1798372886.A.AA1'))).toBe(
      second44,
    );
  });
});

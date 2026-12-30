// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDemoModeOverrideForTests } from '../../lib/demoMode';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusMessage: '已登入',
    username: 'myuser' as string | null,
    savedUsername: 'myuser' as string | null,
    effectiveUsername: 'myuser' as string | null,
    isAuthenticated: true,
    isReconnecting: false,
    accountState: 'connected' as const,
    hasSavedCredentials: true,
    savedAccounts: [] as string[],
    isBusy: false,
    lastError: null as string | null,
  },
  uploadImageFile: vi.fn<
    (file: File, options?: { signal?: AbortSignal }) => Promise<{ url: string; provider: string }>
  >(),
  shortenUrlsInText: vi.fn<
    (
      text: string,
      minLength?: number,
      options?: { signal?: AbortSignal },
    ) => Promise<{ text: string; shortenedCount: number; failedCount: number }>
  >(),
  postArticle: vi.fn(async () => ({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' })),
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
  isEditPartialError: () => false,
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    postArticle: (...args: unknown[]) => mocks.postArticle(...(args as [])),
    replyArticle: vi.fn(async () => ({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' })),
    editArticle: vi.fn(async () => {}),
  },
}));

vi.mock('../../api/mediaTools', () => ({
  uploadImageFile: (file: File, options?: { signal?: AbortSignal }) =>
    mocks.uploadImageFile(file, options),
  shortenUrlsInText: (text: string, minLength?: number, options?: { signal?: AbortSignal }) =>
    mocks.shortenUrlsInText(text, minLength, options),
}));

import { AppStoreProvider } from '../../store/useAppStore';
import { PostComposerModal } from './PostComposerModal';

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

function setNativeTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function renderComposer(onClose: () => void = vi.fn()) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(
      <AppStoreProvider>
        <PostComposerModal
          target={{ kind: 'post', board: 'Gossiping' }}
          onClose={onClose}
          onOpenLogin={vi.fn()}
          onPublished={vi.fn()}
        />
      </AppStoreProvider>,
    );
  });
  return {
    container,
    onClose,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('PostComposerModal media tools (Image Upload & URL Shortener)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setDemoModeOverrideForTests(null);
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  afterEach(() => {
    setDemoModeOverrideForTests(null);
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('uploads selected image via file input, inserts URL at cursor with smart spacing, and auto-clears feedback', async () => {
    mocks.uploadImageFile.mockResolvedValue({
      url: 'https://iili.io/HbSRqSD1.jpg',
      provider: 'freeimage.host',
    });

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const fileInput = container.querySelector(
      '[data-testid="composer-image-input"]',
    ) as HTMLInputElement;

    act(() => {
      setNativeTextareaValue(textarea, 'hello world');
      textarea.setSelectionRange(5, 5);
    });

    const file = new File([new Uint8Array([1, 2, 3])], 'photo.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });

    expect(mocks.uploadImageFile).toHaveBeenCalledTimes(1);
    expect(mocks.uploadImageFile).toHaveBeenCalledWith(file, { signal: expect.any(AbortSignal) });
    expect(textarea.value).toBe('hello https://iili.io/HbSRqSD1.jpg world');

    const feedback = container.querySelector('[data-testid="composer-media-feedback"]');
    expect(feedback?.textContent).toContain('已上傳圖片並插入連結');

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(container.querySelector('[data-testid="composer-media-feedback"]')).toBeNull();

    unmount();
  });

  it('shortens long URLs inline with count badge and shows empty-state notice without network call when none exist', async () => {
    const longUrl = 'https://cmwang.dev/minptt/demo/?ref=long-test-query-string-12345';
    const shortUrl = 'https://is.gd/K9UlDI';
    mocks.shortenUrlsInText.mockResolvedValue({
      text: `參考連結 ${shortUrl}`,
      shortenedCount: 1,
      failedCount: 0,
    });

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const shortenBtn = container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;

    // Empty body -> clicking shorten shows empty-state feedback without calling network
    expect(container.querySelector('[data-testid="composer-shorten-count-badge"]')).toBeNull();
    await act(async () => {
      shortenBtn.click();
      await Promise.resolve();
    });
    expect(mocks.shortenUrlsInText).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('目前沒有需要縮短的長網址');

    // Type text with a long URL -> badge shows 1, clicking shortens inline
    act(() => {
      setNativeTextareaValue(textarea, `參考連結 ${longUrl}`);
    });
    expect(
      container.querySelector('[data-testid="composer-shorten-count-badge"]')?.textContent,
    ).toBe('1');

    await act(async () => {
      shortenBtn.click();
      await Promise.resolve();
    });

    expect(mocks.shortenUrlsInText).toHaveBeenCalledTimes(1);
    expect(mocks.shortenUrlsInText).toHaveBeenCalledWith(`參考連結 ${longUrl}`, undefined, {
      signal: expect.any(AbortSignal),
    });
    expect(textarea.value).toBe(`參考連結 ${shortUrl}`);
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('已縮短 1 個網址');
    expect(container.querySelector('[data-testid="composer-shorten-count-badge"]')).toBeNull();

    unmount();
  });

  it('intercepts clipboard image paste in body textarea, uploads it, and inserts URL at cursor', async () => {
    mocks.uploadImageFile.mockResolvedValue({
      url: 'https://iili.io/49q6tu5c.png',
      provider: 'freeimage.host',
    });

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;

    act(() => {
      setNativeTextareaValue(textarea, '截圖如下\n');
      textarea.setSelectionRange(5, 5);
    });

    const pastedFile = new File([new Uint8Array([9, 8, 7])], 'clip.png', { type: 'image/png' });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [
          {
            kind: 'file',
            type: 'image/png',
            getAsFile: () => pastedFile,
          },
        ],
        files: [pastedFile],
      },
    });

    await act(async () => {
      textarea.dispatchEvent(pasteEvent);
      await Promise.resolve();
    });

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(mocks.uploadImageFile).toHaveBeenCalledTimes(1);
    expect(mocks.uploadImageFile).toHaveBeenCalledWith(pastedFile, {
      signal: expect.any(AbortSignal),
    });
    expect(textarea.value).toBe('截圖如下\nhttps://iili.io/49q6tu5c.png');
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('已上傳圖片並插入連結');

    unmount();
  });

  it('displays inline error feedback on upload or shorten failure without losing draft text', async () => {
    mocks.uploadImageFile.mockRejectedValue(new Error('圖片太大，請小於 10 MB'));
    mocks.shortenUrlsInText.mockRejectedValue(new Error('縮網址服務暫時無法連線'));

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const fileInput = container.querySelector(
      '[data-testid="composer-image-input"]',
    ) as HTMLInputElement;
    const shortenBtn = container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;

    const draftText = '重要草稿 https://example.com/very/long/article/path?foo=bar12345';
    act(() => {
      setNativeTextareaValue(textarea, draftText);
    });

    const file = new File([new Uint8Array([1])], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });

    expect(textarea.value).toBe(draftText);
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('圖片太大，請小於 10 MB');

    await act(async () => {
      shortenBtn.click();
      await Promise.resolve();
    });

    expect(textarea.value).toBe(draftText);
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('縮網址服務暫時無法連線');

    unmount();
  });

  it('shows partial failure notice when some URLs fail to shorten', async () => {
    const urlA = 'https://example.com/very/long/first-article-path?a=123456';
    const urlB = 'https://example.com/very/long/second-article-path?b=123456';
    mocks.shortenUrlsInText.mockResolvedValue({
      text: `連結 https://is.gd/abc123 與 ${urlB}`,
      shortenedCount: 1,
      failedCount: 1,
    });

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const shortenBtn = container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;

    act(() => {
      setNativeTextareaValue(textarea, `連結 ${urlA} 與 ${urlB}`);
    });
    expect(
      container.querySelector('[data-testid="composer-shorten-count-badge"]')?.textContent,
    ).toBe('2');

    await act(async () => {
      shortenBtn.click();
      await Promise.resolve();
    });

    expect(textarea.value).toBe(`連結 https://is.gd/abc123 與 ${urlB}`);
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('已縮短 1 個網址（1 個失敗）');

    unmount();
  });

  it('disables both media tool buttons in Demo mode', () => {
    setDemoModeOverrideForTests({ demoMode: true });

    const { container, unmount } = renderComposer();
    const uploadBtn = container.querySelector(
      '[data-testid="composer-upload-image-btn"]',
    ) as HTMLButtonElement;
    const shortenBtn = container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;

    expect(uploadBtn.disabled).toBe(true);
    expect(shortenBtn.disabled).toBe(true);

    unmount();
  });

  it('preserves newly typed text when user keeps typing while URL shortening is in flight', async () => {
    const longUrl = 'https://example.com/very/long/article/path?ref=concurrent-edit-12345';
    const shortUrl = 'https://is.gd/live99';
    let resolveShorten!: (res: {
      text: string;
      shortenedCount: number;
      failedCount: number;
    }) => void;
    mocks.shortenUrlsInText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveShorten = resolve;
        }),
    );

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const shortenBtn = container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;

    act(() => {
      setNativeTextareaValue(textarea, `原始草稿 ${longUrl}`);
    });

    // Start shortening while keeping textarea editable
    act(() => {
      shortenBtn.click();
    });
    expect(mocks.shortenUrlsInText).toHaveBeenCalledTimes(1);

    // User continues typing before shortening resolves
    act(() => {
      setNativeTextareaValue(textarea, `原始草稿 ${longUrl}\n這段是後來補打的重要內容`);
    });

    await act(async () => {
      resolveShorten({
        text: `原始草稿 ${shortUrl}`,
        shortenedCount: 1,
        failedCount: 0,
      });
      await Promise.resolve();
    });

    expect(textarea.value).toBe(`原始草稿 ${shortUrl}\n這段是後來補打的重要內容`);
    expect(
      container.querySelector('[data-testid="composer-media-feedback"]')?.textContent,
    ).toContain('已縮短 1 個網址');

    unmount();
  });

  it('skips overwriting and shows honest info notice if user edits away the URL while shortening is in flight', async () => {
    const longUrl = 'https://example.com/very/long/article/path?ref=removed-mid-flight-12345';
    const shortUrl = 'https://is.gd/gone99';
    let resolveShorten!: (res: {
      text: string;
      shortenedCount: number;
      failedCount: number;
    }) => void;
    mocks.shortenUrlsInText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveShorten = resolve;
        }),
    );

    const { container, unmount } = renderComposer();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const shortenBtn = container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;

    act(() => {
      setNativeTextareaValue(textarea, `先貼連結 ${longUrl}`);
    });

    act(() => {
      shortenBtn.click();
    });

    // User deletes the URL and writes brand new text before shortening resolves
    act(() => {
      setNativeTextareaValue(textarea, '改寫成完全不同的內容，不要被舊結果蓋掉');
    });

    await act(async () => {
      resolveShorten({
        text: `先貼連結 ${shortUrl}`,
        shortenedCount: 1,
        failedCount: 0,
      });
      await Promise.resolve();
    });

    expect(textarea.value).toBe('改寫成完全不同的內容，不要被舊結果蓋掉');
    const feedback = container.querySelector('[data-testid="composer-media-feedback"]');
    expect(feedback?.textContent).toContain('內文已變更，略過套用縮網址');
    expect(feedback?.textContent).not.toContain('已縮短');

    unmount();
  });

  it('aborts in-flight image upload and URL shorten on close/unmount, disables submit while busy, and guards concurrent calls with mediaBusyRef (UI-6)', async () => {
    let uploadSignal: AbortSignal | undefined;
    let resolveUpload!: (res: { url: string; provider: string }) => void;
    let rejectUpload!: (err: Error) => void;
    mocks.uploadImageFile.mockImplementation((_file, options) => {
      uploadSignal = options?.signal;
      return new Promise((resolve, reject) => {
        resolveUpload = resolve;
        rejectUpload = reject;
      });
    });

    const onClose = vi.fn();
    const { container, unmount } = renderComposer(onClose);
    const titleInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const fileInput = container.querySelector(
      '[data-testid="composer-image-input"]',
    ) as HTMLInputElement;
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    const form = container.querySelector('form') as HTMLFormElement;

    act(() => {
      setNativeInputValue(titleInput, '測試標題');
      setNativeTextareaValue(textarea, '測試內文');
    });
    expect(submitBtn.disabled).toBe(false);

    const file = new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    // Dispatch two synchronous change events in the same task -> mediaBusyRef permits only 1 call
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(mocks.uploadImageFile).toHaveBeenCalledTimes(1);
    expect(uploadSignal?.aborted).toBe(false);
    expect(submitBtn.disabled).toBe(true);

    // Submitting form while upload is in flight is blocked
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mocks.postArticle).not.toHaveBeenCalled();

    // Closing the modal aborts the active upload signal and ignores late rejection
    const closeBtn = container.querySelector(
      'button[aria-label="關閉撰文視窗"]',
    ) as HTMLButtonElement;
    act(() => {
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(uploadSignal?.aborted).toBe(true);
    await act(async () => {
      rejectUpload(new DOMException('Aborted', 'AbortError'));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="composer-media-feedback"]')).toBeNull();
    void resolveUpload;
    unmount();

    // Verify shortenUrlsInText also aborts on unmount, disables submit, and blocks same-task duplicate calls
    let shortenSignal: AbortSignal | undefined;
    mocks.shortenUrlsInText.mockImplementation((_text, _min, options) => {
      shortenSignal = options?.signal;
      return new Promise(() => {});
    });
    const view2 = renderComposer();
    const title2 = view2.container.querySelector('input[type="text"]') as HTMLInputElement;
    const ta2 = view2.container.querySelector('textarea') as HTMLTextAreaElement;
    const submit2 = view2.container.querySelector('button[type="submit"]') as HTMLButtonElement;
    const shortenBtn2 = view2.container.querySelector(
      '[data-testid="composer-shorten-url-btn"]',
    ) as HTMLButtonElement;
    act(() => {
      setNativeInputValue(title2, '標題');
      setNativeTextareaValue(ta2, 'https://example.com/very/long/article/path?ref=abort-test-12345');
    });
    expect(submit2.disabled).toBe(false);
    act(() => {
      shortenBtn2.click();
      shortenBtn2.click();
    });
    expect(mocks.shortenUrlsInText).toHaveBeenCalledTimes(1);
    expect(submit2.disabled).toBe(true);
    expect(shortenSignal?.aborted).toBe(false);
    view2.unmount();
    expect(shortenSignal?.aborted).toBe(true);
  });
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppLinkStatus } from '../../native/pttNative';

const mocks = vi.hoisted(() => ({
  isNative: true,
  platform: 'android' as 'ios' | 'android' | 'web',
  demoMode: false,
  getAndroidAppLinkStatus: vi.fn<() => Promise<AppLinkStatus | null>>(),
  openAndroidAppLinkSettings: vi.fn<() => Promise<'open_by_default' | 'app_details' | null>>(),
  appStateListeners: new Set<(state: { isActive: boolean }) => void>(),
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusMessage: '尚未登入',
    username: null as string | null,
    savedUsername: null as string | null,
    effectiveUsername: null as string | null,
    accountState: 'logged_out' as const,
    savedAccounts: [] as string[],
    isAuthenticated: false,
    hasSavedCredentials: false,
    lastError: null as string | null,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.isNative,
    getPlatform: () => mocks.platform,
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (eventName: string, cb: (state: { isActive: boolean }) => void) => {
      if (eventName === 'appStateChange') {
        mocks.appStateListeners.add(cb);
        return {
          remove: async () => {
            mocks.appStateListeners.delete(cb);
          },
        };
      }
      return { remove: async () => {} };
    }),
  },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    disconnect: vi.fn(),
    reconnectNow: vi.fn(async () => {}),
    loginSavedAccount: vi.fn(async () => {}),
    switchAccount: vi.fn(async () => {}),
    removeSavedAccount: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/demoMode', async () => {
  const actual = await vi.importActual<typeof import('../../lib/demoMode')>('../../lib/demoMode');
  return {
    ...actual,
    isDemoMode: () => mocks.demoMode,
  };
});

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => mocks.isNative,
    getNativePlatform: () => mocks.platform,
    getAndroidAppLinkStatus: () => mocks.getAndroidAppLinkStatus(),
    openAndroidAppLinkSettings: () => mocks.openAndroidAppLinkSettings(),
    openExternalUrl: vi.fn(async () => {}),
    copyTextNative: vi.fn(async () => true),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
import { SettingsPanel } from './SettingsPanel';
import {
  clearAllSearchHistory,
  getSearchHistorySnapshot,
  recordBoardArticleSearch,
  recordDirectorySearch,
  recordReaderSearch,
  SEARCH_HISTORY_STORAGE_KEY,
} from '../../lib/searchHistory';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

async function renderSettings() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(
      <AppStoreProvider>
        <SettingsPanel />
      </AppStoreProvider>,
    );
    await flushMicrotasks();
  });
  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('SettingsPanel Android app-link settings guide', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const mem = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      value: mem,
      configurable: true,
      writable: true,
    });
    mocks.isNative = true;
    mocks.platform = 'android';
    mocks.demoMode = false;
    mocks.appStateListeners.clear();
    mocks.getAndroidAppLinkStatus.mockResolvedValue({
      supported: true,
      linkHandlingAllowed: true,
      enabled: false,
      allEnabled: false,
      enabledDomains: [],
    });
    mocks.openAndroidAppLinkSettings.mockResolvedValue('open_by_default');
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('is hidden on web, iOS, and Android Demo mode', async () => {
    for (const cfg of [
      { isNative: false, platform: 'web' as const, demoMode: false },
      { isNative: true, platform: 'ios' as const, demoMode: false },
      { isNative: true, platform: 'android' as const, demoMode: true },
    ]) {
      mocks.isNative = cfg.isNative;
      mocks.platform = cfg.platform;
      mocks.demoMode = cfg.demoMode;
      const view = await renderSettings();
      expect(view.container.querySelector('[data-testid="settings-android-app-links"]')).toBeNull();
      view.unmount();
    }
    expect(mocks.getAndroidAppLinkStatus).not.toHaveBeenCalled();
  });

  it('shows disabled state on Android 12+, opens system settings, reports errors, and refreshes to enabled on resume', async () => {
    const view = await renderSettings();
    const row = view.container.querySelector('[data-testid="settings-android-app-links"]');
    const badge = view.container.querySelector('[data-testid="settings-android-app-links-status"]');
    const btn = view.container.querySelector(
      '[data-testid="settings-android-app-links-btn"]',
    ) as HTMLButtonElement;

    expect(row).toBeTruthy();
    expect(badge?.textContent?.trim()).toBe('未啟用');
    expect(btn.textContent?.trim()).toBe('前往設定');
    expect(row?.textContent).toContain('www.ptt.cc');

    await act(async () => {
      btn.click();
      await flushMicrotasks();
    });
    expect(mocks.openAndroidAppLinkSettings).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[data-testid="settings-android-app-links-error"]')).toBeNull();

    // Returning from system settings after user enables www.ptt.cc refreshes badge automatically
    mocks.getAndroidAppLinkStatus.mockResolvedValueOnce({
      supported: true,
      linkHandlingAllowed: true,
      enabled: true,
      allEnabled: true,
      enabledDomains: ['www.ptt.cc', 'ptt.cc'],
    });
    await act(async () => {
      for (const listener of mocks.appStateListeners) {
        listener({ isActive: true });
      }
      await flushMicrotasks();
    });
    expect(
      view.container
        .querySelector('[data-testid="settings-android-app-links-status"]')
        ?.textContent?.trim(),
    ).toBe('已啟用');
    expect(btn.textContent?.trim()).toBe('管理');

    // Shows inline fallback instructions when opening system settings fails
    mocks.openAndroidAppLinkSettings.mockResolvedValueOnce(null);
    await act(async () => {
      btn.click();
      await flushMicrotasks();
    });
    expect(
      view.container.querySelector('[data-testid="settings-android-app-links-error"]')?.textContent,
    ).toContain('無法開啟系統設定');

    // Resuming the app clears stale appLinkError and ignores out-of-order older status responses
    let resolveSlow!: (v: AppLinkStatus) => void;
    let resolveFast!: (v: AppLinkStatus) => void;
    mocks.getAndroidAppLinkStatus
      .mockImplementationOnce(() => new Promise((r) => { resolveSlow = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveFast = r; }));

    await act(async () => {
      for (const listener of mocks.appStateListeners) listener({ isActive: true });
      for (const listener of mocks.appStateListeners) listener({ isActive: true });
    });
    expect(view.container.querySelector('[data-testid="settings-android-app-links-error"]')).toBeNull();

    await act(async () => {
      resolveFast({ supported: true, linkHandlingAllowed: true, enabled: false, allEnabled: false, enabledDomains: [] });
      await flushMicrotasks();
    });
    expect(
      view.container.querySelector('[data-testid="settings-android-app-links-status"]')?.textContent?.trim(),
    ).toBe('未啟用');

    await act(async () => {
      resolveSlow({ supported: true, linkHandlingAllowed: true, enabled: true, allEnabled: true, enabledDomains: ['www.ptt.cc'] });
      await flushMicrotasks();
    });
    expect(
      view.container.querySelector('[data-testid="settings-android-app-links-status"]')?.textContent?.trim(),
    ).toBe('未啟用');

    view.unmount();
  });

  it('omits status badge and shows generic instructions on Android < 12 (supported: false)', async () => {
    mocks.getAndroidAppLinkStatus.mockResolvedValueOnce({
      supported: false,
      linkHandlingAllowed: true,
      enabled: false,
      allEnabled: false,
      enabledDomains: [],
    });
    const view = await renderSettings();
    const row = view.container.querySelector('[data-testid="settings-android-app-links"]');
    expect(row).toBeTruthy();
    expect(
      view.container.querySelector('[data-testid="settings-android-app-links-status"]'),
    ).toBeNull();
    expect(row?.textContent).toContain('支援的連結');
    expect(
      view.container.querySelector('[data-testid="settings-android-app-links-btn"]')?.textContent?.trim(),
    ).toBe('前往設定');
    view.unmount();
  });

  it('exposes a single showLinkPreviews toggle independent of autoLoadImages (default true)', async () => {
    mocks.getAndroidAppLinkStatus.mockResolvedValueOnce(null);
    const view = await renderSettings();
    const imgToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-auto-load-images"]',
    )!;
    const previewToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-show-link-previews"]',
    )!;
    expect(imgToggle.getAttribute('aria-checked')).toBe('true');
    expect(previewToggle.getAttribute('aria-checked')).toBe('true');

    // Only one link preview toggle exists (covers both article and push URLs)
    expect(
      view.container.querySelectorAll('[data-testid*="link-preview"]'),
    ).toHaveLength(1);

    await act(async () => {
      previewToggle.click();
      await flushMicrotasks();
    });
    expect(previewToggle.getAttribute('aria-checked')).toBe('false');
    expect(imgToggle.getAttribute('aria-checked')).toBe('true');
    view.unmount();
  });

  it('clears all local search history when clicking 清除已讀與瀏覽紀錄 (#94)', async () => {
    clearAllSearchHistory();
    recordBoardArticleSearch('NBA', 'Lakers', { now: 100 });
    recordDirectorySearch('Stock', 200);
    recordReaderSearch('關鍵字', 'content', 300);
    expect(window.localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY)).not.toBeNull();

    const view = await renderSettings();
    expect(view.container.textContent).toContain('瀏覽與搜尋紀錄');
    const labelEl = Array.from(view.container.querySelectorAll('div')).find(
      (d) => d.textContent?.trim() === '清除已讀與瀏覽紀錄',
    )!;
    const clearBtn = labelEl.parentElement!.parentElement!.querySelector<HTMLButtonElement>('button')!;
    expect(clearBtn).toBeTruthy();

    await act(async () => {
      clearBtn.click();
      await flushMicrotasks();
    });
    const confirmBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-clear-history"]',
    )!;
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn.click();
      await flushMicrotasks();
    });

    const snap = getSearchHistorySnapshot();
    expect(Object.keys(snap.boards)).toHaveLength(0);
    expect(snap.global).toHaveLength(0);
    expect(snap.directory).toHaveLength(0);
    expect(snap.reader).toHaveLength(0);
    expect(window.localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY)).toBeNull();
    view.unmount();
  });

  it('validates, adds, deduplicates, and removes blockedBoards inside Settings (#79)', async () => {
    const view = await renderSettings();
    const input = view.container.querySelector<HTMLInputElement>(
      '[data-testid="settings-blocked-board-input"]',
    )!;
    const form = input.closest('form')!;
    const setVal = (v: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    // Invalid board name shows error and is rejected.
    await act(async () => {
      setVal('bad board!');
      await flushMicrotasks();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(view.container.textContent).toContain('請輸入有效的英文看板名稱');
    expect(view.container.querySelectorAll('[data-testid="settings-blocked-board-chip"]')).toHaveLength(0);

    // Valid board name added; duplicate casing ignored; × removes.
    await act(async () => {
      setVal('Gossiping');
      await flushMicrotasks();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    await act(async () => {
      setVal('gossiping');
      await flushMicrotasks();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    const chips = view.container.querySelectorAll('[data-testid="settings-blocked-board-chip"]');
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toContain('Gossiping');

    await act(async () => {
      chips[0].querySelector<HTMLButtonElement>('button')!.click();
      await flushMicrotasks();
    });
    expect(view.container.querySelectorAll('[data-testid="settings-blocked-board-chip"]')).toHaveLength(0);
    view.unmount();
  });

  it('left-aligns plus icons with identical min-width across all three filter submit buttons', async () => {
    const view = await renderSettings();
    const expectedLabels = ['封鎖 ID', '過濾詞', '隱藏看板'];
    const buttons = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')).filter(
      (btn) => expectedLabels.includes(btn.textContent?.trim() ?? ''),
    );
    expect(buttons.map((btn) => btn.textContent?.trim())).toEqual(expectedLabels);
    for (const btn of buttons) {
      expect(btn.classList.contains('justify-start')).toBe(true);
      expect(btn.classList.contains('justify-center')).toBe(false);
      expect(btn.classList.contains('min-w-[6.25rem]')).toBe(true);
      const icon = btn.querySelector('svg');
      expect(icon?.classList.contains('shrink-0')).toBe(true);
    }
    view.unmount();
  });
});

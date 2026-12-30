// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusText: '尚未登入',
    username: null as string | null,
    isAuthenticated: false,
    hasSavedCredentials: false,
    lastError: null as string | null,
  },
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

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    getNativePlatform: () => 'web' as const,
    openExternalUrl: (url: string) => mocks.openExternalUrl(url),
  };
});

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    disconnect: vi.fn(),
  },
}));

import { AppStoreProvider } from '../../store/useAppStore';
import {
  clearUpdateStorage,
  resetAppUpdateStateForTests,
  resetUpdateProvidersForTests,
  setUpdateConfigOverrideForTests,
  SNOOZE_DURATION_MS,
  UPDATE_DISMISSED_VERSION_KEY,
  useAppUpdate,
  type UpdateInfo,
  type UpdateProvider,
} from '../../lib/update';
import { UpdateBanner } from './UpdateBanner';
import { SettingsPanel, type SettingsAppUpdateOption } from '../Settings/SettingsPanel';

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

function makeUpdateInfo(overrides: Partial<UpdateInfo> = {}): UpdateInfo {
  return {
    currentVersion: '0.3.5',
    latestVersion: '0.4.0',
    releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.0',
    downloadUrl:
      'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0-android.apk',
    downloadLabel: '下載新版 APK',
    downloadHint: '點此下載簽章版 APK 直接覆蓋升級，資料與設定都會保留',
    assetSizeBytes: 3_984_588,
    assetSizeLabel: '3.8 MB',
    releaseNotes: '新增自動更新檢查與效能優化',
    publishedAt: '2026-12-27T00:00:00Z',
    channel: 'sideload',
    providerId: 'github-release',
    ...overrides,
  };
}

function mount(ui: React.ReactElement) {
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

describe('UpdateBanner', () => {
  beforeEach(() => {
    mocks.openExternalUrl.mockClear();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mocks.openExternalUrl.mockReset();
    clearUpdateStorage();
    resetAppUpdateStateForTests();
    resetUpdateProvidersForTests();
    setUpdateConfigOverrideForTests(null);
  });

  afterEach(() => {
    setUpdateConfigOverrideForTests(null);
    document.body.innerHTML = '';
  });

  it('renders available Android update with version, hint, size, CTA and dismiss button', () => {
    const onDismiss = vi.fn();
    const onOpenDownload = vi.fn();
    const update = makeUpdateInfo();

    const mounted = mount(
      <UpdateBanner
        enabled={true}
        update={update}
        dismissed={false}
        onDismiss={onDismiss}
        onOpenDownload={onOpenDownload}
      />,
    );

    try {
      const banner = mounted.container.querySelector('[data-testid="update-banner"]');
      expect(banner).not.toBeNull();
      expect(banner?.textContent).toContain('發現新版本');
      expect(banner?.textContent).toContain('v0.4.0');
      expect(banner?.textContent).toContain('(3.8 MB)');
      expect(banner?.textContent).toContain('點此下載簽章版 APK');

      const downloadBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('下載新版 APK'),
      );
      expect(downloadBtn).toBeTruthy();
      act(() => {
        downloadBtn!.click();
      });
      expect(onOpenDownload).toHaveBeenCalledWith('download');

      const dismissBtn = mounted.container.querySelector(
        'button[aria-label="稍後提醒（24 小時後再提示）"]',
      ) as HTMLButtonElement | null;
      expect(dismissBtn).not.toBeNull();
      act(() => {
        dismissBtn!.click();
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      mounted.unmount();
    }
  });

  it('renders iOS IPA hint cleanly and opens downloadUrl directly when onOpenDownload is omitted', () => {
    const update = makeUpdateInfo({
      downloadUrl:
        'https://github.com/chiehmin/minptt/releases/download/v0.4.0/minptt-0.4.0-ios-unsigned.ipa',
      downloadLabel: '下載新版 IPA',
      downloadHint: '下載新版 IPA（支援 AltStore / Sideloadly 覆蓋安裝）',
      assetSizeLabel: '4.1 MB',
    });

    const mounted = mount(
      <UpdateBanner enabled={true} update={update} dismissed={false} onDismiss={() => {}} />,
    );

    try {
      expect(mounted.container.textContent).toContain('AltStore / Sideloadly');
      const btn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('下載新版 IPA'),
      )!;
      act(() => {
        btn.click();
      });
      expect(mocks.openExternalUrl).toHaveBeenCalledWith(update.downloadUrl);
    } finally {
      mounted.unmount();
    }
  });

  it('falls back to concise 1-line release notes summary when downloadHint is empty', () => {
    const update = makeUpdateInfo({
      downloadHint: '   ',
      downloadLabel: '',
      releaseNotes: '- 修正推文斷行問題\n- 改善捲動流暢度',
    });

    const mounted = mount(
      <UpdateBanner enabled={true} update={update} dismissed={false} onDismiss={() => {}} />,
    );

    try {
      expect(mounted.container.textContent).toContain('修正推文斷行問題');
      expect(mounted.container.textContent).toContain('前往下載');
    } finally {
      mounted.unmount();
    }
  });

  it('renders null when disabled (Play Store / App Store), dismissed, or when update is null', () => {
    const update = makeUpdateInfo();

    const disabledMount = mount(
      <UpdateBanner enabled={false} update={update} dismissed={false} onDismiss={() => {}} />,
    );
    expect(disabledMount.container.innerHTML).toBe('');
    disabledMount.unmount();

    const dismissedMount = mount(
      <UpdateBanner enabled={true} update={update} dismissed={true} onDismiss={() => {}} />,
    );
    expect(dismissedMount.container.innerHTML).toBe('');
    dismissedMount.unmount();

    const emptyMount = mount(
      <UpdateBanner enabled={true} update={null} dismissed={false} onDismiss={() => {}} />,
    );
    expect(emptyMount.container.innerHTML).toBe('');
    emptyMount.unmount();
  });

  it('hides cleanly on mobile while keeping desktop visible when yieldOnMobile is true', () => {
    const mounted = mount(
      <UpdateBanner
        enabled={true}
        update={makeUpdateInfo()}
        dismissed={false}
        yieldOnMobile={true}
        onDismiss={() => {}}
      />,
    );

    try {
      const wrapper = mounted.container.firstElementChild as HTMLElement;
      expect(wrapper.className).toContain('hidden');
      expect(wrapper.className).toContain('md:flex');
    } finally {
      mounted.unmount();
    }
  });

  it('integrates with useAppUpdate: stays null with zero fetch on playstore/appstore and persists dismiss on sideload', async () => {
    const fetchSpy = vi.fn();

    // 1. Play Store & App Store builds: disabled, renders null, zero fetches
    for (const channel of ['playstore', 'appstore'] as const) {
      setUpdateConfigOverrideForTests({ channel });

      function StoreHarness() {
        const u = useAppUpdate({
          startupDelayMs: 0,
          fetchImpl: fetchSpy as unknown as typeof fetch,
        });
        return (
          <UpdateBanner
            enabled={u.enabled}
            update={u.update}
            dismissed={u.dismissed}
            onDismiss={u.dismissUpdate}
            onOpenDownload={u.openDownload}
          />
        );
      }

      const storeMounted = mount(<StoreHarness />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(storeMounted.container.innerHTML).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();
      storeMounted.unmount();
    }

    // 2. Sideload build: renders update and snoozes for 24h cleanly via × (persisted in localStorage)
    const fixedNow = 1_760_000_000_000;
    setUpdateConfigOverrideForTests({ channel: 'sideload', platform: 'android', currentVersion: '0.3.5' });
    const mockProvider: UpdateProvider = {
      id: 'mock-provider',
      supportsAutoCheck: true,
      checkForUpdate: vi.fn(async () => makeUpdateInfo({ latestVersion: '0.4.0' })),
    };

    function SideloadHarness() {
      const u = useAppUpdate({
        provider: mockProvider,
        autoCheck: false,
        now: () => fixedNow,
      });
      return (
        <div>
          <span data-testid="has-update">{String(u.hasUpdate)}</span>
          <button type="button" data-testid="trigger-check" onClick={() => void u.checkNow()}>
            check
          </button>
          <UpdateBanner
            enabled={u.enabled}
            update={u.update}
            dismissed={u.dismissed}
            onDismiss={u.dismissUpdate}
            onOpenDownload={u.openDownload}
          />
        </div>
      );
    }

    const sideloadMounted = mount(<SideloadHarness />);
    try {
      expect(sideloadMounted.container.querySelector('[data-testid="update-banner"]')).toBeNull();
      expect(
        sideloadMounted.container.querySelector('[data-testid="has-update"]')?.textContent,
      ).toBe('false');

      await act(async () => {
        (
          sideloadMounted.container.querySelector('[data-testid="trigger-check"]') as HTMLButtonElement
        ).click();
        await Promise.resolve();
      });

      expect(
        sideloadMounted.container.querySelector('[data-testid="update-banner"]'),
      ).not.toBeNull();
      expect(
        sideloadMounted.container.querySelector('[data-testid="has-update"]')?.textContent,
      ).toBe('true');

      act(() => {
        (
          sideloadMounted.container.querySelector(
            'button[aria-label="稍後提醒（24 小時後再提示）"]',
          ) as HTMLButtonElement
        ).click();
      });

      expect(sideloadMounted.container.querySelector('[data-testid="update-banner"]')).toBeNull();
      // hasUpdate stays true during snooze so the Settings tab indicator dot stays visible
      expect(
        sideloadMounted.container.querySelector('[data-testid="has-update"]')?.textContent,
      ).toBe('true');
      expect(JSON.parse(window.localStorage.getItem(UPDATE_DISMISSED_VERSION_KEY)!)).toEqual({
        version: '0.4.0',
        snoozedUntil: fixedNow + SNOOZE_DURATION_MS,
      });
    } finally {
      sideloadMounted.unmount();
    }
  });

  it('uses strictly rem typography with zero hardcoded text-[Npx] classes', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, 'UpdateBanner.tsx'),
      'utf8',
    );
    expect(source).not.toMatch(/text-\[\d+(?:\.\d+)?px\]/);
  });
});

describe('SettingsPanel conditional 檢查更新 row', () => {
  beforeEach(() => {
    mocks.openExternalUrl.mockClear();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  function renderSettings(appUpdate?: SettingsAppUpdateOption) {
    return mount(
      <AppStoreProvider>
        <SettingsPanel appUpdate={appUpdate} />
      </AppStoreProvider>,
    );
  }

  it('hides 檢查更新 & GitHub Star CTA while keeping 目前版本 visible when appUpdate.enabled is false (Play Store / App Store) or omitted', () => {
    const disabledAppUpdate: SettingsAppUpdateOption = {
      enabled: false,
      status: 'idle',
      update: null,
      currentVersion: '0.3.5',
      checkNow: vi.fn(async () => null),
      openDownload: vi.fn(async () => {}),
    };

    const mountedDisabled = renderSettings(disabledAppUpdate);
    try {
      expect(mountedDisabled.container.textContent).not.toContain('檢查更新');
      expect(mountedDisabled.container.textContent).not.toContain('點擊檢查是否有新版本');
      expect(mountedDisabled.container.textContent).not.toContain('前往下載');
      expect(mountedDisabled.container.textContent).toContain('關於 MinPtt');
      expect(mountedDisabled.container.textContent).toContain('目前版本');
      expect(
        mountedDisabled.container.querySelector('[data-testid="settings-current-version"]')?.textContent,
      ).toBe('v0.3.5');
      expect(mountedDisabled.container.querySelector('[data-testid="settings-github-star-link"]')).toBeNull();
      expect(mountedDisabled.container.textContent).toContain('MinPtt · v');
    } finally {
      mountedDisabled.unmount();
    }

    const mountedOmitted = renderSettings(undefined);
    try {
      expect(mountedOmitted.container.textContent).not.toContain('檢查更新');
      expect(mountedOmitted.container.textContent).toContain('關於 MinPtt');
      expect(mountedOmitted.container.textContent).toContain('目前版本');
      expect(
        mountedOmitted.container.querySelector('[data-testid="settings-current-version"]')?.textContent,
      ).toMatch(/^v\d+\.\d+\.\d+/);
      expect(mountedOmitted.container.querySelector('[data-testid="settings-github-star-link"]')).toBeNull();
    } finally {
      mountedOmitted.unmount();
    }
  });

  it('shows 檢查更新 when enabled === true and renders all inline states cleanly', () => {
    const checkNow = vi.fn(async () => null);
    const openDownload = vi.fn(async () => {});

    const mounted = renderSettings({
      enabled: true,
      status: 'idle',
      update: null,
      currentVersion: '0.3.5',
      checkNow,
      openDownload,
    });

    try {
      // 1. idle
      expect(mounted.container.textContent).toContain('關於 MinPtt');
      expect(mounted.container.textContent).toContain('檢查更新');
      const starBtn = mounted.container.querySelector(
        '[data-testid="settings-github-star-link"]',
      ) as HTMLButtonElement | null;
      expect(starBtn).not.toBeNull();
      act(() => {
        starBtn!.click();
      });
      expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://github.com/chiehmin/minptt');
      const checkBtn = Array.from(mounted.container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '檢查更新',
      )!;
      expect(checkBtn).toBeTruthy();
      act(() => {
        checkBtn.click();
      });
      expect(checkNow).toHaveBeenCalledTimes(1);

      // 2. checking
      mounted.rerender(
        <AppStoreProvider>
          <SettingsPanel appUpdate={{
              enabled: true,
              status: 'checking',
              update: null,
              currentVersion: '0.3.5',
              checkNow,
              openDownload,
            }}
          />
        </AppStoreProvider>,
      );
      expect(mounted.container.textContent).toContain('檢查中…');
      const checkingBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('檢查中…'),
      ) as HTMLButtonElement;
      expect(checkingBtn.disabled).toBe(true);

      // 3. up-to-date (verifies clean 2-row layout with long nightly version string without repeating version!)
      mounted.rerender(
        <AppStoreProvider>
          <SettingsPanel appUpdate={{
              enabled: true,
              status: 'up-to-date',
              update: null,
              currentVersion: '0.3.6-nightly+36.645a257',
              checkNow,
              openDownload,
            }}
          />
        </AppStoreProvider>,
      );
      const aboutSection = mounted.container.querySelector('section[aria-label="關於 MinPtt"]')!;
      expect(aboutSection.textContent).toContain('目前版本');
      expect(aboutSection.textContent).toContain('v0.3.6-nightly+36.645a257');
      expect(aboutSection.textContent).toContain('已是最新版本');
      expect(aboutSection.textContent).not.toContain('已是最新版本 (v');
      // Version pill must appear only once in the About card (never duplicated)
      expect(aboutSection.textContent?.split('0.3.6-nightly+36.645a257').length).toBe(2);

      // 4. available
      mounted.rerender(
        <AppStoreProvider>
          <SettingsPanel appUpdate={{
              enabled: true,
              status: 'available',
              update: makeUpdateInfo({ latestVersion: '0.4.0' }),
              currentVersion: '0.3.5',
              checkNow,
              openDownload,
            }}
          />
        </AppStoreProvider>,
      );
      expect(mounted.container.textContent).toContain('發現新版本 v0.4.0');
      const dlBtn = Array.from(mounted.container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '前往下載',
      )!;
      act(() => {
        dlBtn.click();
      });
      expect(openDownload).toHaveBeenCalledWith('download');

      const notesBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('更新日誌'),
      )!;
      act(() => {
        notesBtn.click();
      });
      expect(openDownload).toHaveBeenCalledWith('release');

      // 5. error
      mounted.rerender(
        <AppStoreProvider>
          <SettingsPanel appUpdate={{
              enabled: true,
              status: 'error',
              update: null,
              currentVersion: '0.3.5',
              checkNow,
              openDownload,
            }}
          />
        </AppStoreProvider>,
      );
      expect(mounted.container.textContent).toContain('檢查失敗，請稍後重試');
    } finally {
      mounted.unmount();
    }
  });
});

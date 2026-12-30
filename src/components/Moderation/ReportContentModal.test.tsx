// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllBackHandlers } from '../../lib/backButton';
import {
  MODERATION_REPORT_EMAIL,
  PRIVACY_POLICY_URL,
  SUPPORT_URL,
  TERMS_OF_USE_URL,
} from '../../lib/legalLinks';

const mocks = vi.hoisted(() => ({
  nativePlatform: 'ios' as 'ios' | 'android' | 'web',
  isNative: true,
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusMessage: '尚未登入',
    username: null as string | null,
    savedUsername: null as string | null,
    effectiveUsername: null as string | null,
    isAuthenticated: false,
    isReconnecting: false,
    accountState: 'logged_out' as const,
    hasSavedCredentials: false,
    savedAccounts: [] as string[],
    isBusy: false,
    lastError: null as string | null,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.isNative,
    getPlatform: () => mocks.nativePlatform,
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

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => mocks.isNative,
    getNativePlatform: () => mocks.nativePlatform,
    openExternalUrl: (url: string) => mocks.openExternalUrl(url),
  };
});

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
}));

vi.mock('../../bbs/session', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    getLastUsername: () => '',
    disconnect: vi.fn(),
    login: vi.fn(async () => {}),
    reconnectNow: vi.fn(async () => true),
    respondKickDuplicate: vi.fn(async () => {}),
    submit2faCode: vi.fn(async () => {}),
    loginSavedAccount: vi.fn(async () => {}),
    switchAccount: vi.fn(async () => {}),
    removeSavedAccount: vi.fn(async () => {}),
  },
}));

import { AppStoreProvider, useAppStore } from '../../store/useAppStore';
import { ReportContentModal } from './ReportContentModal';
import { SettingsPanel } from '../Settings/SettingsPanel';
import { LoginModal } from '../Terminal/LoginModal';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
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
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('App Store UGC moderation, legal links, and platform compliance', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mocks.nativePlatform = 'ios';
    mocks.isNative = true;
    mocks.openExternalUrl.mockReset();
    clearAllBackHandlers();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    clearAllBackHandlers();
  });

  it('submits article report, optionally blocks author, and renders pre-filled developer mailto link', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const view = mount(
      <ReportContentModal
        target={{
          kind: 'article',
          board: 'NBA',
          articleId: 'M.1760000001.A.123',
          aid: '#1e123456',
          title: '[討論] 測試文章標題',
          authorId: 'baduser',
          url: 'https://www.ptt.cc/bbs/NBA/M.1760000001.A.123.html',
        }}
        canBlockAuthor={true}
        authorAlreadyBlocked={false}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );

    try {
      const spamRadio = view.container.querySelector('input[value="spam"]') as HTMLInputElement;
      const blockCheckbox = view.container.querySelector(
        '[data-testid="report-also-block-author"]',
      ) as HTMLInputElement;
      const submitBtn = view.container.querySelector(
        '[data-testid="report-content-submit"]',
      ) as HTMLButtonElement;

      act(() => {
        spamRadio.click();
        blockCheckbox.click();
      });
      act(() => {
        submitBtn.click();
      });

      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onConfirm).toHaveBeenCalledWith({
        reasonId: 'spam',
        reasonLabel: '垃圾廣告或商業洗版',
        alsoBlockAuthor: true,
      });

      const submittedView = view.container.querySelector('[data-testid="report-content-submitted"]');
      expect(submittedView).not.toBeNull();
      expect(submittedView?.textContent).toContain('baduser');

      const mailtoLink = view.container.querySelector(
        '[data-testid="report-content-mailto"]',
      ) as HTMLAnchorElement | null;
      expect(mailtoLink).not.toBeNull();
      const href = decodeURIComponent(mailtoLink!.getAttribute('href') || '');
      expect(href).toContain(`mailto:${MODERATION_REPORT_EMAIL}`);
      expect(href).toContain('NBA');
      expect(href).toContain('#1e123456');
      expect(href).toContain('垃圾廣告或商業洗版');
    } finally {
      view.unmount();
    }
  });

  it('persists hidden articles/pushes in AppStore and allows restoring them in SettingsPanel', () => {
    let storeApi!: ReturnType<typeof useAppStore>;
    function StoreProbe() {
      storeApi = useAppStore();
      return <SettingsPanel />;
    }

    const view = mount(
      <AppStoreProvider>
        <StoreProbe />
      </AppStoreProvider>,
    );

    try {
      expect(view.container.querySelector('[data-testid="settings-restore-hidden-row"]')).toBeNull();

      act(() => {
        storeApi.hideArticle('NBA', 'M.1760000001.A.123');
        storeApi.hidePush('NBA', 'M.1760000001.A.123', 12);
      });

      expect(storeApi.isHiddenArticle('nba', 'M.1760000001.A.123')).toBe(true);
      expect(storeApi.hiddenPushKeys).toContain('nba:M.1760000001.A.123:12');

      const restoreRow = view.container.querySelector('[data-testid="settings-restore-hidden-row"]');
      expect(restoreRow).not.toBeNull();
      expect(restoreRow?.textContent).toContain('2 筆內容');

      const restoreBtn = restoreRow?.querySelector('button') as HTMLButtonElement;
      act(() => {
        restoreBtn.click();
      });

      expect(storeApi.isHiddenArticle('NBA', 'M.1760000001.A.123')).toBe(false);
      expect(storeApi.hiddenPushKeys).not.toContain('nba:M.1760000001.A.123:12');
    } finally {
      view.unmount();
    }
  });

  it('exposes Privacy Policy, Terms of Use, and Support links inside SettingsPanel without re-enabling updates', () => {
    const view = mount(
      <AppStoreProvider>
        <SettingsPanel appUpdate={{
            enabled: false,
            status: 'idle',
            update: null,
            currentVersion: '0.4.3',
            checkNow: vi.fn(async () => null),
            openDownload: vi.fn(async () => {}),
          }}
        />
      </AppStoreProvider>,
    );

    try {
      expect(view.container.textContent).not.toContain('檢查更新');
      expect(view.container.textContent).toContain('關於 MinPtt');
      expect(view.container.textContent).toContain('目前版本');
      expect(view.container.querySelector('[data-testid="settings-current-version"]')?.textContent).toBe('v0.4.3');
      expect(view.container.querySelector('[data-testid="settings-github-star-link"]')).toBeNull();

      const privacyBtn = view.container.querySelector(
        '[data-testid="settings-privacy-policy-link"]',
      ) as HTMLButtonElement;
      const termsBtn = view.container.querySelector(
        '[data-testid="settings-terms-link"]',
      ) as HTMLButtonElement;
      const supportBtn = view.container.querySelector(
        '[data-testid="settings-support-link"]',
      ) as HTMLButtonElement;

      act(() => {
        privacyBtn.click();
        termsBtn.click();
        supportBtn.click();
      });

      expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(1, PRIVACY_POLICY_URL);
      expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(2, TERMS_OF_USE_URL);
      expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(3, SUPPORT_URL);
    } finally {
      view.unmount();
    }
  });

  it('shows Apple Keychain copy and Terms/Privacy links on iOS LoginModal without mentioning Keystore', () => {
    const view = mount(<LoginModal open={true} onClose={vi.fn()} />);

    try {
      expect(view.container.textContent).toContain('Apple Keychain');
      expect(view.container.textContent).not.toContain('Keystore');

      const notice = view.container.querySelector('[data-testid="login-terms-notice"]');
      expect(notice).not.toBeNull();
      const buttons = Array.from(notice!.querySelectorAll('button'));
      expect(buttons.length).toBe(2);

      act(() => {
        buttons[0].click();
        buttons[1].click();
      });

      expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(1, TERMS_OF_USE_URL);
      expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(2, PRIVACY_POLICY_URL);
    } finally {
      view.unmount();
    }
  });
});

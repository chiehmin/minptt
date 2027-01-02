// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setExtensionModeOverrideForTests } from '../../native/extensionEnv';
import { toastStore } from '../UI/ToastHost';

const mocks = vi.hoisted(() => ({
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
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })) },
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

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    getNativePlatform: () => 'web',
    openExternalUrl: vi.fn(async () => {}),
    copyTextNative: vi.fn(async () => true),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
import { SettingsPanel } from './SettingsPanel';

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

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

describe('SettingsPanel Chrome extension link-preview permission lifecycle', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let mem: Storage;
  let containsMock: ReturnType<typeof vi.fn>;
  let requestMock: ReturnType<typeof vi.fn>;
  let origLocalStorageDesc: PropertyDescriptor | undefined;
  let origVisibilityDesc: PropertyDescriptor | undefined;
  const pendingResolvers: Array<(v: boolean) => void> = [];

  function deferPermissionRequest(onResolve?: (resolve: (v: boolean) => void) => void) {
    requestMock.mockImplementationOnce(
      () =>
        new Promise<boolean>((r) => {
          const resolveOnce = (v: boolean) => {
            const idx = pendingResolvers.indexOf(resolveOnce);
            if (idx >= 0) pendingResolvers.splice(idx, 1);
            r(v);
          };
          pendingResolvers.push(resolveOnce);
          onResolve?.(resolveOnce);
        }),
    );
  }

  function setVisibilityState(value: DocumentVisibilityState) {
    Object.defineProperty(document, 'visibilityState', {
      value,
      configurable: true,
      writable: true,
    });
  }

  beforeEach(() => {
    setExtensionModeOverrideForTests(true);
    origLocalStorageDesc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    origVisibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    mem = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', { value: mem, configurable: true, writable: true });
    containsMock = vi.fn(async () => false);
    requestMock = vi.fn(async () => false);
    vi.stubGlobal('chrome', {
      permissions: { contains: containsMock, request: requestMock },
    });
  });

  afterEach(async () => {
    if (pendingResolvers.length > 0) {
      await act(async () => {
        for (const resolve of pendingResolvers.splice(0, pendingResolvers.length)) {
          resolve(false);
        }
        await flush();
      });
    }
    if (root) act(() => root!.unmount());
    container?.remove();
    root = null;
    container = null;
    toastStore.dismissAll();
    if (origLocalStorageDesc) {
      Object.defineProperty(window, 'localStorage', origLocalStorageDesc);
    } else {
      delete (window as { localStorage?: Storage }).localStorage;
    }
    if (origVisibilityDesc) {
      Object.defineProperty(document, 'visibilityState', origVisibilityDesc);
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }
    setExtensionModeOverrideForTests(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function renderShell(showSettings = true) {
    if (!container) {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
    }
    await act(async () => {
      root!.render(<AppStoreProvider>{showSettings ? <SettingsPanel /> : <div />}</AppStoreProvider>);
      await flush();
    });
  }

  function getToggleAndRow() {
    const toggle = container!.querySelector(
      '[data-testid="settings-show-link-previews"]',
    ) as HTMLButtonElement;
    const row = toggle.closest('div') as HTMLDivElement;
    return { toggle, row };
  }

  it('dedupes pending permission prompt (incl. row clicks), shows pending styles/toast on denial, and enables when granted', async () => {
    const toastSpy = vi.spyOn(toastStore, 'show');
    let resolveReq!: (v: boolean) => void;
    deferPermissionRequest((r) => { resolveReq = r; });
    await renderShell(true);
    const { toggle, row } = getToggleAndRow();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(row.className).toContain('cursor-pointer');
    expect(row.getAttribute('aria-busy')).toBeNull();

    await act(async () => {
      toggle.click();
      toggle.click(); // ignored while pending
      row.click(); // outer row click also ignored while pending
      await flush();
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(toggle.disabled).toBe(true);
    expect(row.className).toContain('cursor-not-allowed');
    expect(row.className).toContain('opacity-70');
    expect(row.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      resolveReq(false);
      await flush();
    });
    expect(toggle.disabled).toBe(false);
    expect(row.className).toContain('cursor-pointer');
    expect(row.className).not.toContain('cursor-not-allowed');
    expect(row.getAttribute('aria-busy')).toBeNull();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'info', text: expect.stringContaining('未授與網站存取權限') }),
    );

    requestMock.mockResolvedValueOnce(true);
    containsMock.mockResolvedValue(true);
    await act(async () => {
      toggle.click();
      await flush();
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('suppresses denial toast after unmount and preserves pending dedupe across remounts', async () => {
    const toastSpy = vi.spyOn(toastStore, 'show');
    let resolveDeny!: (v: boolean) => void;
    deferPermissionRequest((r) => { resolveDeny = r; });
    await renderShell(true);
    await act(async () => {
      getToggleAndRow().toggle.click();
      await flush();
    });
    // Navigate away while permission prompt is pending
    await renderShell(false);
    await act(async () => {
      resolveDeny(false);
      await flush();
    });
    expect(toastSpy).not.toHaveBeenCalled();

    // Start a second prompt, unmount, remount while still pending -> stays disabled & blocks duplicate request
    let resolveGrant!: (v: boolean) => void;
    deferPermissionRequest((r) => { resolveGrant = r; });
    containsMock.mockResolvedValue(true);
    await renderShell(true);
    await act(async () => {
      getToggleAndRow().toggle.click();
      await flush();
    });
    await renderShell(false);
    await renderShell(true);
    const { toggle: remountedToggle, row: remountedRow } = getToggleAndRow();
    expect(remountedToggle.disabled).toBe(true);
    expect(remountedRow.className).toContain('cursor-not-allowed');
    await act(async () => {
      remountedToggle.click();
      remountedRow.click();
      await flush();
    });
    expect(requestMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveGrant(true);
      await flush();
    });
    expect(getToggleAndRow().toggle.disabled).toBe(false);
    expect(getToggleAndRow().toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('reconciles revoked permission on mount, focus, and visible visibilitychange while ignoring hidden/stale/epoch-outdated responses', async () => {
    mem.setItem('minptt_state_v1', JSON.stringify({ settings: { showLinkPreviews: true } }));
    containsMock.mockResolvedValueOnce(false);
    await renderShell(true);
    expect(getToggleAndRow().toggle.getAttribute('aria-checked')).toBe('false');

    // Re-enable with granted permission
    requestMock.mockResolvedValueOnce(true);
    let resolveStaleContains!: (v: boolean) => void;
    let resolveEpochContains!: (v: boolean) => void;
    containsMock
      .mockImplementationOnce(() => new Promise<boolean>((r) => { resolveStaleContains = r; }))
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => new Promise<boolean>((r) => { resolveEpochContains = r; }))
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await act(async () => {
      getToggleAndRow().toggle.click();
      await flush();
    });
    expect(getToggleAndRow().toggle.getAttribute('aria-checked')).toBe('true');

    // Hidden visibilitychange must NOT trigger contains()
    const callsBeforeHidden = containsMock.mock.calls.length;
    setVisibilityState('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await flush();
    });
    expect(containsMock).toHaveBeenCalledTimes(callsBeforeHidden);

    // Focus triggers newer contains(true); stale contains(false) resolving later must NOT flip it off (seq guard)
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await flush();
      resolveStaleContains(false);
      await flush();
    });
    expect(getToggleAndRow().toggle.getAttribute('aria-checked')).toBe('true');

    // Stale focus check started before toggling OFF -> ON (granted) must not flip the toggle back off
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await flush();
    });
    requestMock.mockResolvedValueOnce(true);
    await act(async () => {
      getToggleAndRow().toggle.click(); // OFF
      await flush();
    });
    await act(async () => {
      getToggleAndRow().toggle.click(); // ON (re-granted)
      await flush();
      resolveEpochContains(false);
      await flush();
    });
    expect(getToggleAndRow().toggle.getAttribute('aria-checked')).toBe('true');

    // Visible visibilitychange with revoked permission flips toggle off
    setVisibilityState('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await flush();
    });
    expect(getToggleAndRow().toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('shows extension-specific no-password-persistence notice only in extension mode', async () => {
    setExtensionModeOverrideForTests(true);
    await renderShell(true);
    expect(container!.textContent).toContain('不會永久儲存密碼');
    expect(container!.textContent).toContain('關閉視窗／分頁即清除');
    expect(container!.textContent).not.toContain('本機系統金鑰庫');

    await renderShell(false);
    setExtensionModeOverrideForTests(false);
    await renderShell(true);
    expect(container!.textContent).toContain('本機系統金鑰庫');
    expect(container!.textContent).not.toContain('不會永久儲存密碼');
  });
});

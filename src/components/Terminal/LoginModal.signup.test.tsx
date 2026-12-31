// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllBackHandlers } from '../../lib/backButton';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'disconnected' as
      | 'disconnected'
      | 'connecting'
      | 'logging_in'
      | 'logged_in'
      | 'busy'
      | 'needs_kick_confirm'
      | 'needs_2fa',
    statusMessage: '尚未登入',
    username: null as string | null,
    savedUsername: null as string | null,
    effectiveUsername: null as string | null,
    isAuthenticated: false,
    isReconnecting: false,
    accountState: 'logged_out' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    hasSavedCredentials: false,
    savedAccounts: [] as string[],
    isBusy: false,
    lastError: null as string | null,
  },
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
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
    getLastUsername: () => '',
    getDdosBlockedUntil: vi.fn<(u?: string | null) => number | null>(() => null),
    login: vi.fn(async () => {}),
    reconnectNow: vi.fn(async () => true),
    respondKickDuplicate: vi.fn(async () => {}),
    submit2faCode: vi.fn(async () => {}),
    disconnect: vi.fn(),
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
    openExternalUrl: (url: string) => mocks.openExternalUrl(url),
  };
});

import { pttBbsSession } from '../../backend/bbsSessionProxy';
import { LoginModal } from './LoginModal';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function renderModal(ui: React.ReactElement) {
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

describe('LoginModal PTT signup guide', () => {
  beforeEach(() => {
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '尚未登入',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };
    mocks.openExternalUrl.mockClear();
    clearAllBackHandlers();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    clearAllBackHandlers();
  });

  it('renders collapsed signup guide on login form, expands steps, opens term.ptt.cc, and resets on close/reopen', () => {
    const onClose = vi.fn();
    const view = renderModal(<LoginModal open onClose={onClose} />);

    const toggleBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('還沒有 PTT 帳號？查看註冊流程'),
    );
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(view.container.textContent).not.toContain('(U)ser → (R)egister');
    expect(view.container.textContent).not.toContain('前往 term.ptt.cc 註冊帳號');

    // Expand guide
    act(() => {
      toggleBtn!.click();
    });
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.textContent).toContain('term.ptt.cc');
    expect(view.container.textContent).toContain('new');
    expect(view.container.textContent).toContain('(U)ser → (R)egister');

    const externalBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('前往 term.ptt.cc 註冊帳號'),
    );
    expect(externalBtn).toBeDefined();

    // Clicking action button invokes openExternalUrl('https://term.ptt.cc/')
    act(() => {
      externalBtn!.click();
    });
    expect(mocks.openExternalUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://term.ptt.cc/');

    // Closing and reopening modal resets expanded state to collapsed
    view.rerender(<LoginModal open={false} onClose={onClose} />);
    view.rerender(<LoginModal open onClose={onClose} />);

    const reopenedToggle = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('還沒有 PTT 帳號？查看註冊流程'),
    );
    expect(reopenedToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(view.container.textContent).not.toContain('(U)ser → (R)egister');

    view.unmount();
  });

  it('hides signup guide when already connected, but shows it in add_account mode', () => {
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusMessage: '已登入',
      username: 'myuser',
      savedUsername: 'myuser',
      effectiveUsername: 'myuser',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['myuser'],
      isBusy: false,
      lastError: null,
    };

    const onClose = vi.fn();
    const view = renderModal(<LoginModal open onClose={onClose} />);

    expect(view.container.querySelector('[data-testid="ptt-signup-guide"]')).toBeNull();
    expect(view.container.textContent).not.toContain('還沒有 PTT 帳號？查看註冊流程');

    // Switch into add_account mode via prop
    view.rerender(<LoginModal open onClose={onClose} initialMode="add_account" />);

    const toggleBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('還沒有 PTT 帳號？查看註冊流程'),
    );
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      toggleBtn!.click();
    });
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.textContent).toContain('(U)ser → (R)egister');

    view.unmount();
  });

  it('prevents double-submitting login across the async IPC gap before bbs.status turns connecting (UI-8)', async () => {
    let resolveLogin!: () => void;
    let rejectLogin!: (err: Error) => void;
    const loginMock = vi.mocked(pttBbsSession.login);
    loginMock.mockReset();
    loginMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          resolveLogin = resolve;
          rejectLogin = reject;
        }),
    );

    const setInputValue = (el: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const view = renderModal(<LoginModal open onClose={vi.fn()} />);
    const form = view.container.querySelector('form') as HTMLFormElement;
    const inputs = form.querySelectorAll('input');
    const userInput = inputs[0] as HTMLInputElement;
    const passInput = inputs[1] as HTMLInputElement;
    const termsCheckbox = form.querySelector(
      '[data-testid="login-accept-terms-checkbox"]',
    ) as HTMLInputElement;
    const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;

    act(() => {
      setInputValue(userInput, 'alice');
      setInputValue(passInput, 'secret123');
    });
    // Must stay disabled until explicit EULA/zero-tolerance checkbox is checked (Apple 1.2)
    expect(submitBtn.disabled).toBe(true);
    act(() => {
      termsCheckbox.click();
    });
    expect(submitBtn.disabled).toBe(false);

    // Fire two synchronous submits in the same task while bbs.status stays 'disconnected'
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(loginMock).toHaveBeenCalledTimes(1);
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent).toContain('連線登入中...');

    // Another submit on a later turn while still pending is also ignored
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(loginMock).toHaveBeenCalledTimes(1);

    // Once login rejects, submit button re-enables and displays the error
    await act(async () => {
      rejectLogin(new Error('密碼錯誤'));
      await Promise.resolve();
    });
    expect(submitBtn.disabled).toBe(false);
    expect(view.container.textContent).toContain('密碼錯誤');
    void resolveLogin;

    view.unmount();
  });
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  isNative: false,
  isDemo: false,
  dismissed: false,
  updateSettings: vi.fn(),
}));

vi.mock('../../native/pttNative', () => ({ isNativeApp: () => state.isNative }));
vi.mock('../../lib/demoMode', () => ({ isDemoMode: () => state.isDemo }));
vi.mock('../../store/useAppStore', () => ({
  useAppSettings: () => ({ pwaBannerDismissed: state.dismissed }),
  useAppStoreActions: () => ({ updateSettings: state.updateSettings }),
}));

import { PwaInstallPrompt } from './PwaInstallPrompt';

describe('PwaInstallPrompt', () => {
  let container: HTMLDivElement;
  let root: Root;
  const origUa = navigator.userAgent;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    state.isNative = false;
    state.isDemo = false;
    state.dismissed = false;
    state.updateSettings.mockReset();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    });
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 Chrome/131.0',
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: origUa });
  });

  it('stays hidden on native, demo, dismissed, or standalone sessions', () => {
    state.isNative = true;
    act(() => root.render(<PwaInstallPrompt />));
    expect(container.textContent).toBe('');

    state.isNative = false;
    state.isDemo = true;
    act(() => root.render(<PwaInstallPrompt />));
    expect(container.textContent).toBe('');

    state.isDemo = false;
    state.dismissed = true;
    act(() => root.render(<PwaInstallPrompt />));
    expect(container.textContent).toBe('');

    state.dismissed = false;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    });
    act(() => root.render(<PwaInstallPrompt />));
    expect(container.textContent).toBe('');
  });

  it('handles beforeinstallprompt install click and dismissal', async () => {
    act(() => root.render(<PwaInstallPrompt />));
    expect(container.textContent).toBe('');

    const promptFn = vi.fn(async () => {});
    const ev = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(container.textContent).toContain('安裝');

    const installBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent || '').includes('安裝'),
    )!;
    await act(async () => {
      installBtn.click();
    });
    expect(promptFn).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');

    // Re-trigger and dismiss
    const ev2 = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn(async () => {
        throw new Error('already consumed');
      }),
      userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
    });
    act(() => window.dispatchEvent(ev2));
    const closeBtn = container.querySelector('button[aria-label="關閉安裝提示"]') as HTMLButtonElement;
    act(() => closeBtn.click());
    expect(state.updateSettings).toHaveBeenCalledWith({ pwaBannerDismissed: true });
  });

  it('renders Safari share instructions on iOS Safari without an install button', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
    });
    act(() => root.render(<PwaInstallPrompt />));
    expect(container.textContent).toContain('加入主畫面');
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.trim() === '安裝')).toBe(false);
  });
});

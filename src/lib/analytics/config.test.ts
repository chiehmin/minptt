// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platformMock = vi.hoisted(() => vi.fn<() => 'ios' | 'android' | 'web'>(() => 'web'));
vi.mock('../../native/pttNative', () => ({ getNativePlatform: () => platformMock() }));

import { setDemoModeOverrideForTests } from '../demoMode';
import { setExtensionModeOverrideForTests } from '../../native/extensionEnv';
import {
  ANALYTICS_INSTALL_ID_KEY,
  ANALYTICS_OPT_OUT_KEY,
  detectAnalyticsPlatform,
  getAnalyticsTitle,
  getAnalyticsUrl,
  getBrowserLanguage,
  getCoarseScreenSize,
  getOrCreateInstallId,
  isAnalyticsDisabledByBuild,
  isAnalyticsEnabled,
  isAnalyticsOptedOut,
  setBuildDisabledOverrideForTests,
  setMemoryAnalyticsOptOut,
} from './config';

describe('analytics config helpers', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mockStorage });
    Object.defineProperty(window, 'localStorage', { configurable: true, value: mockStorage });
    setDemoModeOverrideForTests({ demoMode: false });
    setExtensionModeOverrideForTests(null);
    setBuildDisabledOverrideForTests(false);
    setMemoryAnalyticsOptOut(null);
    platformMock.mockReset().mockReturnValue('web');
  });

  afterEach(() => {
    setDemoModeOverrideForTests(null);
    setExtensionModeOverrideForTests(null);
    setBuildDisabledOverrideForTests(null);
    setMemoryAnalyticsOptOut(null);
    vi.restoreAllMocks();
  });

  it('respects demo mode, build kill-switch, storage opt-out, and in-memory opt-out', () => {
    expect(isAnalyticsDisabledByBuild()).toBe(false);
    expect(isAnalyticsOptedOut()).toBe(false);
    expect(isAnalyticsEnabled()).toBe(true);

    setDemoModeOverrideForTests({ demoMode: true });
    expect(isAnalyticsEnabled()).toBe(false);
    setDemoModeOverrideForTests({ demoMode: false });

    setBuildDisabledOverrideForTests(true);
    expect(isAnalyticsEnabled()).toBe(false);
    setBuildDisabledOverrideForTests(false);

    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1');
    expect(isAnalyticsOptedOut()).toBe(true);
    expect(isAnalyticsEnabled()).toBe(false);

    setMemoryAnalyticsOptOut(false);
    expect(isAnalyticsOptedOut()).toBe(false);
    setMemoryAnalyticsOptOut(true);
    expect(isAnalyticsOptedOut()).toBe(true);
  });

  it('detects platform safely and formats URL, title, screen size, and language', () => {
    platformMock.mockReturnValue('ios');
    expect(detectAnalyticsPlatform()).toBe('ios');
    expect(getAnalyticsUrl('ios')).toBe('/minptt/app/ios');
    expect(getAnalyticsTitle('ios')).toBe('MinPtt (ios)');

    platformMock.mockImplementationOnce(() => {
      throw new Error('bridge absent');
    });
    expect(detectAnalyticsPlatform()).toBe('web');

    expect(getCoarseScreenSize()).toMatch(/^\d+x\d+$/);
    expect(getBrowserLanguage().length).toBeGreaterThan(0);
  });

  it('fails closed in Chrome extension mode', () => {
    setExtensionModeOverrideForTests(true);
    // Even while `buildDisabledOverride === false`, extension mode forces build-disabled & disabled.
    expect(isAnalyticsDisabledByBuild()).toBe(true);
    expect(isAnalyticsEnabled()).toBe(false);
    setBuildDisabledOverrideForTests(null);
    expect(isAnalyticsDisabledByBuild()).toBe(true);
    expect(isAnalyticsEnabled()).toBe(false);
  });

  it('persists random install UUID and handles missing randomUUID via getRandomValues fallback', () => {
    const id1 = getOrCreateInstallId();
    expect(id1.length).toBeGreaterThanOrEqual(16);
    expect(getOrCreateInstallId()).toBe(id1);

    localStorage.setItem(ANALYTICS_INSTALL_ID_KEY, 'short');
    const origCrypto = globalThis.crypto;
    try {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: {
          getRandomValues: (arr: Uint8Array) => {
            arr.fill(0xab);
            return arr;
          },
        },
      });
      const id2 = getOrCreateInstallId();
      expect(id2).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: origCrypto });
    }
  });
});

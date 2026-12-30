import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeTipProductsResult, NativeTipPurchaseResult } from '../native/pttNative';
import { setUpdateConfigOverrideForTests } from './update/config';

const mocks = vi.hoisted(() => ({
  isNative: true,
  platform: 'ios' as 'ios' | 'android' | 'web',
  demoMode: false,
  getTipProducts: vi.fn<(opts: { productIds: string[] }) => Promise<NativeTipProductsResult>>(),
  purchaseTip: vi.fn<(opts: { productId: string }) => Promise<NativeTipPurchaseResult>>(),
}));

vi.mock('../native/pttNative', () => ({
  isNativeApp: () => mocks.isNative,
  getNativePlatform: () => mocks.platform,
  PttNative: {
    getTipProducts: (opts: { productIds: string[] }) => mocks.getTipProducts(opts),
    purchaseTip: (opts: { productId: string }) => mocks.purchaseTip(opts),
  },
}));

vi.mock('./demoMode', () => ({
  isDemoMode: () => mocks.demoMode,
}));

import {
  TIP_JAR_PRODUCT_IDS,
  getTipStoreDisplayName,
  isTipJarEnabled,
  isValidTipProductId,
  loadTipJarProducts,
  mapTipPurchaseErrorMessage,
  purchaseTipProduct,
  resetTipJarCacheForTests,
} from './tipJar';

describe('tipJar', () => {
  beforeEach(() => {
    mocks.isNative = true;
    mocks.platform = 'ios';
    mocks.demoMode = false;
    mocks.getTipProducts.mockReset();
    mocks.purchaseTip.mockReset();
    setUpdateConfigOverrideForTests({ channel: 'appstore', isNative: true, platform: 'ios' });
    resetTipJarCacheForTests();
    vi.useRealTimers();
  });

  afterEach(() => {
    setUpdateConfigOverrideForTests(null);
    resetTipJarCacheForTests();
    vi.useRealTimers();
  });

  it('enables tip jar only for matching native store channel and platform', () => {
    expect(isTipJarEnabled()).toBe(true);
    expect(getTipStoreDisplayName()).toBe('App Store');

    mocks.platform = 'android';
    setUpdateConfigOverrideForTests({ channel: 'playstore', isNative: true, platform: 'android' });
    expect(isTipJarEnabled()).toBe(true);
    expect(getTipStoreDisplayName()).toBe('Google Play');

    // Mismatched platform/channel fails closed
    setUpdateConfigOverrideForTests({ channel: 'appstore', isNative: true, platform: 'android' });
    expect(isTipJarEnabled()).toBe(false);
    mocks.platform = 'ios';
    setUpdateConfigOverrideForTests({ channel: 'playstore', isNative: true, platform: 'ios' });
    expect(isTipJarEnabled()).toBe(false);

    // Sideload, web, unknown, demo, and non-native all stay disabled
    for (const channel of ['sideload', 'web', 'invalid-channel']) {
      setUpdateConfigOverrideForTests({ channel, isNative: true, platform: 'ios' });
      expect(isTipJarEnabled()).toBe(false);
    }

    setUpdateConfigOverrideForTests({ channel: 'appstore', isNative: true, platform: 'ios' });
    mocks.demoMode = true;
    expect(isTipJarEnabled()).toBe(false);
    mocks.demoMode = false;
    mocks.isNative = false;
    expect(isTipJarEnabled()).toBe(false);
  });

  it('validates tip product ID prefix and characters strictly', () => {
    expect(isValidTipProductId('dev.cmwang.minptt.tip.latte')).toBe(true);
    expect(isValidTipProductId('dev.cmwang.minptt.tip.tier_2')).toBe(true);
    expect(isValidTipProductId('dev.cmwang.minptt.tip.')).toBe(false);
    expect(isValidTipProductId('dev.cmwang.minptt.tip.Latte')).toBe(false);
    expect(isValidTipProductId('dev.cmwang.minptt.tip.a-b')).toBe(false);
    expect(isValidTipProductId('com.other.app.tip.latte')).toBe(false);
    expect(isValidTipProductId(`dev.cmwang.minptt.tip.${'a'.repeat(41)}`)).toBe(false);
    expect(isValidTipProductId(null)).toBe(false);
  });

  it('returns empty list without calling native bridge when disabled', async () => {
    setUpdateConfigOverrideForTests({ channel: 'sideload', isNative: true, platform: 'ios' });
    await expect(loadTipJarProducts()).resolves.toEqual([]);
    expect(mocks.getTipProducts).not.toHaveBeenCalled();
  });

  it('orders products canonically, ignores unknown/malformed items, deduplicates, and caches', async () => {
    mocks.getTipProducts.mockResolvedValueOnce({
      available: true,
      products: [
        { id: 'dev.cmwang.minptt.tip.beans', title: 'Beans', description: '', displayPrice: 'NT$600', priceMicros: 600_000_000, currencyCode: 'twd' },
        { id: 'dev.cmwang.minptt.tip.espresso', title: 'Espresso', description: '', displayPrice: 'NT$60' },
        { id: 'dev.cmwang.minptt.tip.unknown', title: 'Unknown', description: '', displayPrice: 'NT$999' },
        { id: 'dev.cmwang.minptt.tip.latte', title: 'Latte', description: '', displayPrice: '   ' },
      ],
    });

    const [first, second] = await Promise.all([loadTipJarProducts(), loadTipJarProducts()]);
    expect(mocks.getTipProducts).toHaveBeenCalledTimes(1);
    expect(mocks.getTipProducts).toHaveBeenCalledWith({ productIds: [...TIP_JAR_PRODUCT_IDS] });
    expect(first.map((i) => [i.id, i.displayPrice])).toEqual([
      ['dev.cmwang.minptt.tip.espresso', 'NT$60'],
      ['dev.cmwang.minptt.tip.beans', 'NT$600'],
    ]);
    expect(first[1].currencyCode).toBe('TWD');
    expect(second).toEqual(first);

    // Subsequent call uses session cache
    const third = await loadTipJarProducts();
    expect(mocks.getTipProducts).toHaveBeenCalledTimes(1);
    expect(third).toEqual(first);
  });

  it('applies cooldown after empty/error fetches and retries after cooldown expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T13:00:00Z'));

    mocks.getTipProducts.mockRejectedValueOnce(new Error('offline'));
    await expect(loadTipJarProducts()).resolves.toEqual([]);
    expect(mocks.getTipProducts).toHaveBeenCalledTimes(1);

    // Within 30s cooldown: no second native call
    vi.advanceTimersByTime(10_000);
    await expect(loadTipJarProducts()).resolves.toEqual([]);
    expect(mocks.getTipProducts).toHaveBeenCalledTimes(1);

    // After 30s cooldown: retries cleanly
    vi.advanceTimersByTime(25_000);
    mocks.getTipProducts.mockResolvedValueOnce({
      available: true,
      products: [{ id: 'dev.cmwang.minptt.tip.latte', title: 'Latte', description: '', displayPrice: 'NT$150' }],
    });
    const loaded = await loadTipJarProducts();
    expect(mocks.getTipProducts).toHaveBeenCalledTimes(2);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].badge).toBe('推薦');
  });

  it('maps purchase outcomes and error codes cleanly', async () => {
    const invalid = await purchaseTipProduct('bad.id');
    expect(invalid.status).toBe('error');
    if (invalid.status === 'error') expect(invalid.code).toBe('INVALID_ARGUMENT');
    expect(mocks.purchaseTip).not.toHaveBeenCalled();

    mocks.purchaseTip.mockResolvedValueOnce({ status: 'purchased', productId: 'dev.cmwang.minptt.tip.latte', transactionId: 'tx-1' });
    await expect(purchaseTipProduct('dev.cmwang.minptt.tip.latte')).resolves.toEqual({
      status: 'purchased',
      productId: 'dev.cmwang.minptt.tip.latte',
      transactionId: 'tx-1',
    });

    mocks.purchaseTip.mockResolvedValueOnce({ status: 'pending', productId: 'dev.cmwang.minptt.tip.latte' });
    await expect(purchaseTipProduct('dev.cmwang.minptt.tip.latte')).resolves.toEqual({
      status: 'pending',
      productId: 'dev.cmwang.minptt.tip.latte',
    });

    mocks.purchaseTip.mockResolvedValueOnce({ status: 'cancelled', productId: 'dev.cmwang.minptt.tip.latte' });
    await expect(purchaseTipProduct('dev.cmwang.minptt.tip.latte')).resolves.toEqual({
      status: 'cancelled',
      productId: 'dev.cmwang.minptt.tip.latte',
    });

    mocks.purchaseTip.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { code: 'REQUEST_CANCELLED' }));
    await expect(purchaseTipProduct('dev.cmwang.minptt.tip.latte')).resolves.toEqual({
      status: 'cancelled',
      productId: 'dev.cmwang.minptt.tip.latte',
    });

    mocks.purchaseTip.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'PURCHASE_IN_PROGRESS' }));
    const busy = await purchaseTipProduct('dev.cmwang.minptt.tip.latte');
    expect(busy).toEqual({
      status: 'error',
      productId: 'dev.cmwang.minptt.tip.latte',
      code: 'PURCHASE_IN_PROGRESS',
      message: mapTipPurchaseErrorMessage('PURCHASE_IN_PROGRESS'),
    });
  });
});

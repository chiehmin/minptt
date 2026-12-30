// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipJarItem, TipPurchaseOutcome } from '../../lib/tipJar';

const mocks = vi.hoisted(() => ({
  enabled: true,
  storeName: 'App Store' as 'App Store' | 'Google Play',
  loadTipJarProducts: vi.fn<() => Promise<TipJarItem[]>>(),
  purchaseTipProduct: vi.fn<(id: string) => Promise<TipPurchaseOutcome>>(),
}));

vi.mock('../../lib/tipJar', () => ({
  isTipJarEnabled: () => mocks.enabled,
  getTipStoreDisplayName: () => mocks.storeName,
  loadTipJarProducts: () => mocks.loadTipJarProducts(),
  purchaseTipProduct: (id: string) => mocks.purchaseTipProduct(id),
}));

import { SettingsTipJarSection } from './SettingsTipJarSection';

const SAMPLE_ITEMS: TipJarItem[] = [
  { id: 'dev.cmwang.minptt.tip.espresso', suffix: 'espresso', label: '一杯美式', description: '請作者提提神，繼續修 Bug 寫功能', displayPrice: 'NT$50' },
  { id: 'dev.cmwang.minptt.tip.latte', suffix: 'latte', label: '一杯拿鐵', description: '幫分攤商店年費，補滿開發能量', displayPrice: 'NT$100', badge: '推薦' },
];

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('SettingsTipJarSection', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.enabled = true;
    mocks.storeName = 'App Store';
    mocks.loadTipJarProducts.mockReset();
    mocks.purchaseTipProduct.mockReset();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete document.documentElement.dataset.sheetOpen;
  });

  it('renders nothing and skips loading when ineligible', async () => {
    mocks.enabled = false;
    await act(async () => {
      root.render(<SettingsTipJarSection />);
    });
    await flush();
    expect(container.querySelector('[data-testid="settings-tip-jar-section"]')).toBeNull();
    expect(mocks.loadTipJarProducts).not.toHaveBeenCalled();
  });

  it('renders nothing when store returns no products', async () => {
    mocks.loadTipJarProducts.mockResolvedValueOnce([]);
    await act(async () => {
      root.render(<SettingsTipJarSection />);
    });
    await flush();
    expect(container.querySelector('[data-testid="settings-tip-jar-section"]')).toBeNull();
  });

  it('opens sheet with localized prices and shows thank-you, pending, error, and silent cancel states', async () => {
    mocks.storeName = 'Google Play';
    mocks.loadTipJarProducts.mockResolvedValueOnce(SAMPLE_ITEMS);
    await act(async () => {
      root.render(<SettingsTipJarSection />);
    });
    await flush();

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="settings-tip-jar-btn"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.click();
    });

    const sheet = container.querySelector('[data-testid="tip-jar-sheet"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).toContain('NT$50');
    expect(sheet!.textContent).toContain('NT$100');
    expect(sheet!.textContent).toContain('推薦');
    expect(sheet!.textContent).toContain('Google Play');

    // In-flight purchase disables buttons and locks Escape close
    let resolvePurchase!: (v: TipPurchaseOutcome) => void;
    mocks.purchaseTipProduct.mockImplementationOnce(
      () => new Promise<TipPurchaseOutcome>((r) => { resolvePurchase = r; }),
    );
    const latteBtn = container.querySelector<HTMLButtonElement>('[data-testid="tip-jar-tier-latte"]')!;
    const espressoBtn = container.querySelector<HTMLButtonElement>('[data-testid="tip-jar-tier-espresso"]')!;
    await act(async () => {
      latteBtn.click();
    });
    expect(latteBtn.disabled).toBe(true);
    expect(espressoBtn.disabled).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[data-testid="tip-jar-sheet"]')).not.toBeNull();

    // Purchased state
    await act(async () => {
      resolvePurchase({ status: 'purchased', productId: 'dev.cmwang.minptt.tip.latte', transactionId: 'tx-1' });
    });
    await flush();
    expect(container.querySelector('[data-testid="tip-jar-status-banner"]')?.textContent).toContain('感謝你的支持');
    expect(latteBtn.disabled).toBe(false);

    // Cancelled resets banner silently
    mocks.purchaseTipProduct.mockResolvedValueOnce({ status: 'cancelled', productId: 'dev.cmwang.minptt.tip.espresso' });
    await act(async () => {
      espressoBtn.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="tip-jar-status-banner"]')).toBeNull();

    // Pending state
    mocks.purchaseTipProduct.mockResolvedValueOnce({ status: 'pending', productId: 'dev.cmwang.minptt.tip.espresso' });
    await act(async () => {
      espressoBtn.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="tip-jar-status-banner"]')?.textContent).toContain('付款待核准');

    // Error state
    mocks.purchaseTipProduct.mockResolvedValueOnce({
      status: 'error',
      productId: 'dev.cmwang.minptt.tip.espresso',
      code: 'NETWORK_ERROR',
      message: '網路連線異常，請稍後再試',
    });
    await act(async () => {
      espressoBtn.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="tip-jar-status-banner"]')?.textContent).toContain('網路連線異常');
    expect(container.querySelector('[data-testid="tip-jar-status-banner"]')?.getAttribute('role')).toBe('alert');

    // CONSUME_FAILED after payment renders amber status banner (not red alert)
    mocks.purchaseTipProduct.mockResolvedValueOnce({
      status: 'error',
      productId: 'dev.cmwang.minptt.tip.espresso',
      code: 'CONSUME_FAILED',
      message: '付款已完成，系統將在稍後自動完成結算確認',
    });
    await act(async () => {
      espressoBtn.click();
    });
    await flush();
    const consumeBanner = container.querySelector('[data-testid="tip-jar-status-banner"]');
    expect(consumeBanner?.getAttribute('role')).toBe('status');
    expect(consumeBanner?.textContent).toContain('付款已完成');

    // Escape closes sheet once idle
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[data-testid="tip-jar-sheet"]')).toBeNull();
  });
});

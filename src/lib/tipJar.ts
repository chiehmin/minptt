import {
  getNativePlatform,
  isNativeApp,
  PttNative,
  type NativeTipProduct,
} from '../native/pttNative';
import { isDemoMode } from './demoMode';
import { resolveDistributionChannel } from './update/config';

export const TIP_PRODUCT_ID_PREFIX = 'dev.cmwang.minptt.tip.';
const TIP_PRODUCT_ID_RE = /^dev\.cmwang\.minptt\.tip\.[a-z0-9_]{1,40}$/;

export interface TipTierDefinition {
  readonly id: string;
  readonly suffix: string;
  readonly label: string;
  readonly description: string;
  readonly badge?: string;
}

/**
 * Canonical consumable IAP product catalog shared across App Store Connect and Google Play Console.
 * Always display the localized `displayPrice` returned by StoreKit 2 / Google Play Billing —
 * never hardcode prices in UI copy.
 */
export const TIP_JAR_TIERS: readonly TipTierDefinition[] = [
  {
    id: `${TIP_PRODUCT_ID_PREFIX}espresso`,
    suffix: 'espresso',
    label: '一杯美式',
    description: '請作者提提神，繼續修 Bug 寫功能',
  },
  {
    id: `${TIP_PRODUCT_ID_PREFIX}latte`,
    suffix: 'latte',
    label: '一杯拿鐵',
    description: '幫分攤商店年費，補滿開發能量',
    badge: '推薦',
  },
  {
    id: `${TIP_PRODUCT_ID_PREFIX}double`,
    suffix: 'double',
    label: '一杯手沖',
    description: '讓作者細心打磨每一個閱讀細節',
  },
  {
    id: `${TIP_PRODUCT_ID_PREFIX}beans`,
    suffix: 'beans',
    label: '一杯單品',
    description: '大力支持 MinPtt 持續免費無廣告',
  },
] as const;

const TIER_BY_ID: ReadonlyMap<string, TipTierDefinition> = new Map(
  TIP_JAR_TIERS.map((tier) => [tier.id, tier]),
);

export const TIP_JAR_PRODUCT_IDS: readonly string[] = TIP_JAR_TIERS.map((tier) => tier.id);

export interface TipJarItem {
  id: string;
  suffix: string;
  label: string;
  description: string;
  displayPrice: string;
  priceMicros?: number;
  currencyCode?: string;
  badge?: string;
}

export type TipPurchaseOutcome =
  | { status: 'purchased'; productId: string; transactionId?: string }
  | { status: 'pending'; productId: string }
  | { status: 'cancelled'; productId: string }
  | { status: 'error'; productId: string; code?: string; message: string };

const EMPTY_RETRY_COOLDOWN_MS = 30_000;

let cachedItems: TipJarItem[] | null = null;
let lastEmptyAttemptAt = 0;
let inFlightLoad: Promise<TipJarItem[]> | null = null;

export function resetTipJarCacheForTests(): void {
  cachedItems = null;
  lastEmptyAttemptAt = 0;
  inFlightLoad = null;
}

export function isValidTipProductId(raw: unknown): raw is string {
  return typeof raw === 'string' && TIP_PRODUCT_ID_RE.test(raw);
}

/**
 * Tip jar is strictly enabled only on native store-distributed builds (`appstore` on iOS,
 * `playstore` on Android). Sideload APKs, unsigned IPAs, Web/PWA, and Demo builds always
 * return `false` and never invoke JS billing calls or display tip UI (note: on iOS, the
 * native plugin starts a passive StoreKit 2 `Transaction.updates` observer on launch per
 * Apple guidance; on Android, `BillingClient` is instantiated strictly on demand).
 */
export function isTipJarEnabled(): boolean {
  if (isDemoMode()) return false;
  if (!isNativeApp()) return false;
  const platform = getNativePlatform();
  const channel = resolveDistributionChannel();
  return (channel === 'appstore' && platform === 'ios') || (channel === 'playstore' && platform === 'android');
}

export function getTipStoreDisplayName(): 'App Store' | 'Google Play' {
  return getNativePlatform() === 'ios' ? 'App Store' : 'Google Play';
}

function normalizeFetchedProducts(rawProducts: unknown): TipJarItem[] {
  if (!Array.isArray(rawProducts)) return [];
  const byId = new Map<string, NativeTipProduct>();
  for (const entry of rawProducts) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Partial<NativeTipProduct>;
    if (!isValidTipProductId(candidate.id)) continue;
    if (!TIER_BY_ID.has(candidate.id)) continue;
    const displayPrice = typeof candidate.displayPrice === 'string' ? candidate.displayPrice.trim() : '';
    if (!displayPrice) continue;
    byId.set(candidate.id, {
      id: candidate.id,
      title: typeof candidate.title === 'string' ? candidate.title.trim() : '',
      description: typeof candidate.description === 'string' ? candidate.description.trim() : '',
      displayPrice,
      ...(typeof candidate.priceMicros === 'number' && Number.isFinite(candidate.priceMicros)
        ? { priceMicros: candidate.priceMicros }
        : {}),
      ...(typeof candidate.currencyCode === 'string' && candidate.currencyCode.trim()
        ? { currencyCode: candidate.currencyCode.trim().toUpperCase() }
        : {}),
    });
  }

  const ordered: TipJarItem[] = [];
  for (const tier of TIP_JAR_TIERS) {
    const storeProduct = byId.get(tier.id);
    if (!storeProduct) continue;
    ordered.push({
      id: tier.id,
      suffix: tier.suffix,
      label: tier.label || storeProduct.title,
      description: tier.description || storeProduct.description,
      displayPrice: storeProduct.displayPrice,
      ...(storeProduct.priceMicros !== undefined ? { priceMicros: storeProduct.priceMicros } : {}),
      ...(storeProduct.currencyCode ? { currencyCode: storeProduct.currencyCode } : {}),
      ...(tier.badge ? { badge: tier.badge } : {}),
    });
  }
  return ordered;
}

/**
 * Lazily fetches localized consumable tip products from StoreKit 2 / Google Play Billing.
 * Never throws; returns `[]` when ineligible, offline, or before products are configured in the store.
 */
export async function loadTipJarProducts(opts?: { force?: boolean }): Promise<TipJarItem[]> {
  if (!isTipJarEnabled() || typeof PttNative.getTipProducts !== 'function') {
    return [];
  }
  const force = Boolean(opts?.force);
  if (!force) {
    if (cachedItems && cachedItems.length > 0) {
      return cachedItems;
    }
    if (lastEmptyAttemptAt > 0 && Date.now() - lastEmptyAttemptAt < EMPTY_RETRY_COOLDOWN_MS) {
      return [];
    }
    if (inFlightLoad) {
      return inFlightLoad;
    }
  }

  let promise: Promise<TipJarItem[]> | null = null;
  promise = (async () => {
    try {
      const res = await PttNative.getTipProducts!({ productIds: [...TIP_JAR_PRODUCT_IDS] });
      if (!res || res.available !== true) {
        lastEmptyAttemptAt = Date.now();
        return [];
      }
      const items = normalizeFetchedProducts(res.products);
      if (items.length > 0) {
        cachedItems = items;
        lastEmptyAttemptAt = 0;
      } else {
        lastEmptyAttemptAt = Date.now();
      }
      return items;
    } catch {
      lastEmptyAttemptAt = Date.now();
      return [];
    } finally {
      if (inFlightLoad === promise) {
        inFlightLoad = null;
      }
    }
  })();

  inFlightLoad = promise;
  return promise;
}

function readNativeErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return undefined;
}

export function mapTipPurchaseErrorMessage(code: string | undefined): string {
  const storeName = getTipStoreDisplayName();
  switch (code) {
    case 'BILLING_UNAVAILABLE':
      return `目前裝置無法使用 ${storeName} 內購功能`;
    case 'PURCHASE_IN_PROGRESS':
      return '已有另一筆贊助正在處理中，請稍候';
    case 'PRODUCT_NOT_FOUND':
      return '找不到此贊助項目，請稍後再試';
    case 'ITEM_ALREADY_OWNED':
      return '上一筆贊助仍在完成處理中，請稍後再試';
    case 'CONSUME_FAILED':
      return '付款已完成，系統將在稍後自動完成結算確認';
    case 'VERIFICATION_FAILED':
      return '交易驗證失敗，請確認帳戶與網路狀態後重試';
    case 'NETWORK_ERROR':
      return '網路連線異常，請稍後再試';
    case 'INVALID_ARGUMENT':
      return '無效的贊助項目';
    default:
      return '無法完成贊助，請稍後再試';
  }
}

export async function purchaseTipProduct(productId: string): Promise<TipPurchaseOutcome> {
  if (!isValidTipProductId(productId) || !TIER_BY_ID.has(productId)) {
    return {
      status: 'error',
      productId,
      code: 'INVALID_ARGUMENT',
      message: mapTipPurchaseErrorMessage('INVALID_ARGUMENT'),
    };
  }
  if (!isTipJarEnabled() || typeof PttNative.purchaseTip !== 'function') {
    return {
      status: 'error',
      productId,
      code: 'BILLING_UNAVAILABLE',
      message: mapTipPurchaseErrorMessage('BILLING_UNAVAILABLE'),
    };
  }

  try {
    const res = await PttNative.purchaseTip({ productId });
    if (res?.status === 'purchased') {
      return {
        status: 'purchased',
        productId,
        ...(typeof res.transactionId === 'string' && res.transactionId.trim()
          ? { transactionId: res.transactionId.trim() }
          : {}),
      };
    }
    if (res?.status === 'pending') {
      return { status: 'pending', productId };
    }
    if (res?.status === 'cancelled') {
      return { status: 'cancelled', productId };
    }
    return {
      status: 'error',
      productId,
      code: 'PURCHASE_FAILED',
      message: mapTipPurchaseErrorMessage('PURCHASE_FAILED'),
    };
  } catch (err) {
    const code = readNativeErrorCode(err);
    if (code === 'REQUEST_CANCELLED') {
      return { status: 'cancelled', productId };
    }
    return {
      status: 'error',
      productId,
      code,
      message: mapTipPurchaseErrorMessage(code),
    };
  }
}

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Clock,
  Coffee,
  Loader2,
  X,
} from 'lucide-react';
import { useBackHandler } from '../../lib/backButton';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import {
  getTipStoreDisplayName,
  isTipJarEnabled,
  loadTipJarProducts,
  purchaseTipProduct,
  type TipJarItem,
  type TipPurchaseOutcome,
} from '../../lib/tipJar';
import { BottomSheet } from '../UI/BottomSheet';

/**
 * Voluntary consumable tip jar rendered in Settings strictly on native App Store / Play Store
 * builds once at least one configured IAP product is returned by StoreKit 2 / Play Billing.
 * Renders `null` on sideload, Web/PWA, Demo builds, offline startup, or before store products exist.
 */
export function SettingsTipJarSection() {
  const eligible = isTipJarEnabled();
  const [items, setItems] = useState<TipJarItem[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [purchasingId, setPurchasingId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<TipPurchaseOutcome | null>(null);

  const mountedRef = useRef(true);
  const purchasingRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    if (!eligible) {
      setItems([]);
      return () => {
        mountedRef.current = false;
      };
    }
    let active = true;
    void loadTipJarProducts().then((loaded) => {
      if (active && mountedRef.current) {
        setItems(loaded);
      }
    });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [eligible]);

  const closeSheet = useCallback(() => {
    if (purchasingRef.current) return;
    setSheetOpen(false);
    setOutcome(null);
  }, []);

  const sheetSwipe = useSheetSwipeDismiss({
    enabled: sheetOpen && purchasingId === null,
    onClose: closeSheet,
  });

  useBackHandler(sheetOpen, closeSheet);

  useEffect(() => {
    if (!sheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      closeSheet();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheetOpen, closeSheet]);

  const handleSelectTier = useCallback(async (item: TipJarItem) => {
    if (purchasingRef.current) return;
    purchasingRef.current = item.id;
    setPurchasingId(item.id);
    setOutcome(null);
    const result = await purchaseTipProduct(item.id);
    purchasingRef.current = null;
    if (!mountedRef.current) return;
    setPurchasingId(null);
    if (result.status === 'cancelled') {
      setOutcome(null);
      return;
    }
    setOutcome(result);
  }, []);

  if (!eligible || items.length === 0) {
    return null;
  }

  const storeName = getTipStoreDisplayName();
  const isBusy = purchasingId !== null;

  return (
    <>
      <section
        className="space-y-2.5"
        aria-label="支持 MinPtt"
        data-testid="settings-tip-jar-section"
      >
        <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
          <Coffee className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
          支持 MinPtt
        </h3>

        <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
          <button
            type="button"
            data-testid="settings-tip-jar-btn"
            onClick={() => {
              setOutcome(null);
              setSheetOpen(true);
            }}
            className="flex min-h-[3.25rem] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-[background-color,opacity] active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
          >
            <span className="flex min-w-0 items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
                <Coffee className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-[0.8125rem] font-semibold text-[var(--text-primary)]">
                  請作者喝杯咖啡
                </span>
                <span className="block text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  MinPtt 免費無廣告，喜歡的話歡迎自願請杯咖啡
                </span>
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
          </button>
        </div>
      </section>

      {sheetOpen && (
        <BottomSheet
          ariaLabel="請作者喝杯咖啡"
          testId="tip-jar-sheet"
          onClose={closeSheet}
          swipe={sheetSwipe}
        >
          <div
            {...sheetSwipe.handleProps}
            className={`flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 ${
              isBusy ? '' : 'cursor-grab active:cursor-grabbing'
            }`}
          >
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]">
                <Coffee className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                請作者喝杯咖啡
              </h2>
              <p className="mt-0.5 text-[0.75rem] leading-relaxed text-[var(--text-muted)]">
                MinPtt 完全免費、零廣告。如果用得順手，歡迎請我喝杯咖啡，幫我分攤商店年費、繼續把 MinPtt 維護得更好；贊助純屬自願，不會解鎖額外功能。
              </p>
            </div>
            <button
              type="button"
              onClick={closeSheet}
              disabled={isBusy}
              aria-label="關閉贊助選單"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition-[background-color,color,opacity] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div
            ref={sheetSwipe.scrollRef}
            className="mt-3 flex-1 space-y-2.5 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
          >
            {outcome?.status === 'purchased' && (
              <div
                role="status"
                data-testid="tip-jar-status-banner"
                className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs leading-relaxed text-emerald-400"
              >
                <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>感謝你的支持！這杯咖啡我收下了，謝謝陪伴 MinPtt 持續維護與更新。</span>
              </div>
            )}

            {outcome?.status === 'pending' && (
              <div
                role="status"
                data-testid="tip-jar-status-banner"
                className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-400"
              >
                <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>付款待核准或處理中，完成後系統會自動結算確認，無需重複購買。</span>
              </div>
            )}

            {outcome?.status === 'error' && outcome.code === 'CONSUME_FAILED' && (
              <div
                role="status"
                data-testid="tip-jar-status-banner"
                className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-400"
              >
                <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{outcome.message}</span>
              </div>
            )}

            {outcome?.status === 'error' && outcome.code !== 'CONSUME_FAILED' && (
              <div
                role="alert"
                data-testid="tip-jar-status-banner"
                className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs leading-relaxed text-rose-400"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{outcome.message}</span>
              </div>
            )}

            <div className="space-y-2">
              {items.map((item) => {
                const isLoadingThis = purchasingId === item.id;
                const isFeatured = Boolean(item.badge);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isBusy}
                    data-testid={`tip-jar-tier-${item.suffix}`}
                    onClick={() => void handleSelectTier(item)}
                    className={`flex min-h-[3.75rem] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-[background-color,border-color,transform,opacity] active:scale-[0.99] disabled:opacity-60 ${
                      isFeatured
                        ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/40 hover:bg-[var(--accent-soft)]/60'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="text-[0.875rem] font-bold text-[var(--text-primary)]">
                          {item.label}
                        </span>
                        {item.badge && (
                          <span className="rounded-md bg-[var(--accent)] px-1.5 py-0.5 text-[0.65625rem] font-bold text-[var(--accent-fg)]">
                            {item.badge}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-[0.75rem] leading-snug text-[var(--text-muted)]">
                        {item.description}
                      </span>
                    </span>

                    <span
                      className={`font-mono-num inline-flex min-h-[2rem] min-w-[4.75rem] shrink-0 items-center justify-center rounded-lg px-2.5 py-1 text-xs font-bold ${
                        isFeatured
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-app)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                      }`}
                    >
                      {isLoadingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label="處理中" />
                      ) : (
                        item.displayPrice
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
              透過 {storeName} 安全付款，為單次消耗型贊助、不會自動續訂。
            </p>
          </div>
        </BottomSheet>
      )}
    </>
  );
}

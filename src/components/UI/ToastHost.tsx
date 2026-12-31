import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { Check } from 'lucide-react';
import type { NavPlacement } from '../../lib/iosLayoutTraits';

export type ToastKind = 'ok' | 'err' | 'info';

export interface ToastOptions {
  kind?: ToastKind;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  actionTestId?: string;
  testId?: string;
  showCheckIcon?: boolean;
  role?: 'status' | 'alert';
  durationMs?: number;
  scope?: string;
}

export interface ActiveToast {
  id: number;
  kind: ToastKind;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  actionTestId?: string;
  testId: string;
  showCheckIcon: boolean;
  role: 'status' | 'alert';
  scope?: string;
}

class ToastStore {
  private current: ActiveToast | null = null;
  private nextId = 1;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ActiveToast | null => this.current;

  show(options: ToastOptions): number {
    const kind: ToastKind = options.kind ?? 'ok';
    const id = this.nextId++;
    const durationMs = options.durationMs ?? (kind === 'err' ? 4200 : 3000);
    this.clearTimer();
    this.current = {
      id,
      kind,
      text: options.text,
      actionLabel: options.actionLabel,
      onAction: options.onAction,
      actionTestId: options.actionTestId,
      testId: options.testId ?? 'global-toast',
      showCheckIcon: Boolean(options.showCheckIcon),
      role: options.role ?? 'status',
      scope: options.scope,
    };
    this.emit();
    if (durationMs > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.current?.id === id) {
          this.current = null;
          this.emit();
        }
      }, durationMs);
    }
    return id;
  }

  dismiss(id: number | null | undefined): void {
    if (id == null || this.current?.id !== id) return;
    this.clearTimer();
    this.current = null;
    this.emit();
  }

  dismissByText(text: string): void {
    if (!this.current || this.current.text !== text) return;
    this.clearTimer();
    this.current = null;
    this.emit();
  }

  dismissByScope(scope: string): void {
    if (!this.current || this.current.scope !== scope) return;
    this.clearTimer();
    this.current = null;
    this.emit();
  }

  dismissAll(): void {
    this.clearTimer();
    if (this.current === null) return;
    this.current = null;
    this.emit();
  }
}

export const toastStore = new ToastStore();

const ToastHostContext = createContext<boolean>(false);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  return <ToastHostContext.Provider value={true}>{children}</ToastHostContext.Provider>;
}

export function useHasToastHost(): boolean {
  return useContext(ToastHostContext);
}

/**
 * Returns a stable scoped toast dispatcher that routes through the single app-level
 * `<ToastHost>` (zero parent re-renders, zero overlapping toasts) and exposes a
 * `scope` token for `<ToastHost standaloneScope={scope} />` when a component is
 * mounted outside `<ToastProvider>` (e.g. isolated unit tests).
 */
export function useScopedToast() {
  const scope = useId();
  const hasHost = useHasToastHost();
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const hasHostRef = useRef(hasHost);
  hasHostRef.current = hasHost;

  useEffect(() => {
    const activeScope = scopeRef.current;
    return () => {
      toastStore.dismissByScope(activeScope);
    };
  }, []);

  const show = useCallback((options: Omit<ToastOptions, 'scope'>) => {
    return toastStore.show({
      ...options,
      scope: scopeRef.current,
      testId: hasHostRef.current ? 'global-toast' : (options.testId ?? 'global-toast'),
    });
  }, []);

  const dismiss = useCallback(() => {
    toastStore.dismissByScope(scopeRef.current);
  }, []);

  return { scope, hasHost, show, dismiss };
}

interface ToastHostProps {
  /** Aligns bottom offset with the app shell's actual nav placement (side rail vs. bottom bar). */
  hasSideRail?: boolean;
  /** Primary navigation rail placement so toasts center within the workspace (clearing iPhone Duo vertical bars). */
  navPlacement?: NavPlacement;
  /** True when the side rail occupies the system iPhone Duo Shared Vertical Bar (--ios-vbar-inset). */
  isNativeVerticalBar?: boolean;
  /** Lift above the mobile floating board filter capsule when a regular board list is visible. */
  extraBottomOffset?: boolean;
  /** When set, only renders toasts emitted for this scope when no root `<ToastProvider>` is mounted. */
  standaloneScope?: string;
}

export const ToastHost = React.memo(function ToastHost({
  hasSideRail = false,
  navPlacement,
  isNativeVerticalBar = false,
  extraBottomOffset = false,
  standaloneScope,
}: ToastHostProps) {
  const hasHost = useHasToastHost();
  const toast = useSyncExternalStore(
    toastStore.subscribe,
    toastStore.getSnapshot,
    toastStore.getSnapshot,
  );

  useEffect(() => {
    if (standaloneScope) return;
    return () => {
      toastStore.dismissAll();
    };
  }, [standaloneScope]);

  if (standaloneScope) {
    if (hasHost || !toast || toast.scope !== standaloneScope) return null;
  } else if (!toast) {
    return null;
  }

  const toneClass =
    toast.kind === 'err'
      ? 'border-rose-500/30 text-rose-300'
      : toast.kind === 'info'
        ? 'border-[var(--border-strong)] text-[var(--text-primary)]'
        : 'border-emerald-500/35 text-emerald-300';

  const bottomOffsetClass = hasSideRail
    ? extraBottomOffset
      ? 'bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+4.75rem)] md:bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+1.5rem)]'
      : 'bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+1.5rem)]'
    : extraBottomOffset
      ? 'bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+8.25rem)] md:bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+5rem)]'
      : 'bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+5rem)]';

  const horizontalClass =
    isNativeVerticalBar && navPlacement === 'trailing'
      ? 'inset-x-0 pl-[calc(1rem+env(safe-area-inset-left,0px))] pr-[calc(1rem+max(3.5rem,var(--ios-vbar-inset,0px)))] md:pr-[calc(1rem+max(4.5rem,var(--ios-vbar-inset,0px)))]'
      : isNativeVerticalBar && navPlacement === 'left'
        ? 'inset-x-0 pl-[calc(1rem+max(3.5rem,var(--ios-vbar-inset,0px)))] md:pl-[calc(1rem+max(4.5rem,var(--ios-vbar-inset,0px)))] pr-[calc(1rem+env(safe-area-inset-right,0px))]'
        : 'inset-x-0 pl-[calc(1rem+env(safe-area-inset-left,0px))] pr-[calc(1rem+env(safe-area-inset-right,0px))]';

  const hasAction = Boolean(toast.actionLabel && toast.onAction);

  return (
    <div
      data-testid={`${toast.testId}-container`}
      className={`pointer-events-none fixed ${horizontalClass} ${bottomOffsetClass} z-[60] flex justify-center`}
    >
      <div
        key={toast.id}
        role={toast.role}
        aria-live={toast.role === 'alert' ? 'assertive' : 'polite'}
        data-testid={toast.testId}
        className={`minptt-fade-in inline-flex w-fit max-w-full items-center gap-2 rounded-2xl border bg-[var(--bg-surface)]/95 px-4 py-2 text-xs font-semibold leading-snug shadow-2xl backdrop-blur-md ${
          toast.showCheckIcon ? 'text-left' : 'text-center'
        } ${
          hasAction
            ? 'pointer-events-auto gap-2.5 whitespace-nowrap rounded-full'
            : 'pointer-events-none'
        } ${toneClass}`}
      >
        {toast.showCheckIcon && <Check className="h-3.5 w-3.5 shrink-0" />}
        <span className={hasAction ? 'min-w-0 truncate' : toast.showCheckIcon ? 'min-w-0' : 'min-w-0 text-balance'}>
          {toast.text}
        </span>
        {hasAction && (
          <>
            <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[var(--border-strong)]" />
            <button
              type="button"
              data-testid={toast.actionTestId}
              onClick={toast.onAction}
              className="-my-1 -mr-1.5 min-h-[1.75rem] shrink-0 rounded-full px-1.5 font-bold text-[var(--accent-strong)] transition hover:brightness-110 active:scale-95"
            >
              {toast.actionLabel}
            </button>
          </>
        )}
      </div>
    </div>
  );
});

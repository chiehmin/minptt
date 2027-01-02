import React from 'react';
import { AlertTriangle, ArrowLeft, Bug, RotateCcw, RefreshCw, X } from 'lucide-react';
import { attachFocusTrap } from '../../hooks/useFocusTrap';
import { BACK_LAYER, registerBackHandler } from '../../lib/backButton';
import { buildFeedbackFormUrl, collectBugReportDiagnostics } from '../../lib/bugReport';
import { openExternalUrl } from '../../native/pttNative';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  variant?: 'app' | 'panel' | 'modal';
  title?: string;
  description?: string;
  resetKey?: string | number | null;
  fallback?: React.ReactNode;
  onReset?: () => void;
  onBack?: () => void;
  onClose?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorName: string | null;
  errorMessage: string | null;
  isChunkError: boolean;
}

const CHUNK_LOAD_ERROR_RE =
  /ChunkLoadError|Loading chunk \S+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private unregisterBackHandler: (() => void) | null = null;
  private detachFocusTrap: (() => void) | null = null;
  private trappedDialogEl: HTMLDivElement | null = null;
  private keydownBound = false;
  private modalDialogRef = React.createRef<HTMLDivElement>();

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorName: null, errorMessage: null, isChunkError: false };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const rawName = error instanceof Error && error.name.trim() ? error.name.trim() : '';
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '畫面渲染或模組載入時發生未預期的錯誤';
    const isChunkError = CHUNK_LOAD_ERROR_RE.test(rawName) || CHUNK_LOAD_ERROR_RE.test(message);
    return { hasError: true, errorName: rawName || null, errorMessage: message, isChunkError };
  }

  override componentDidCatch(error: unknown): void {
    if (import.meta.env.DEV) {
      console.error('[ErrorBoundary]', error);
    }
  }

  override componentDidMount(): void {
    this.syncEscapeListener();
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps, prevState: ErrorBoundaryState): void {
    if (
      this.state.hasError &&
      this.props.resetKey !== undefined &&
      prevProps.resetKey !== this.props.resetKey
    ) {
      this.setState({ hasError: false, errorName: null, errorMessage: null, isChunkError: false });
      return;
    }
    if (
      (prevState.hasError || this.state.hasError) &&
      (prevState.hasError !== this.state.hasError ||
        prevProps.variant !== this.props.variant ||
        Boolean(prevProps.onClose) !== Boolean(this.props.onClose) ||
        (prevProps.fallback !== undefined) !== (this.props.fallback !== undefined))
    ) {
      this.syncEscapeListener();
    }
  }

  override componentWillUnmount(): void {
    if (this.keydownBound && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleKeyDown, true);
      this.keydownBound = false;
    }
    if (this.unregisterBackHandler) {
      this.unregisterBackHandler();
      this.unregisterBackHandler = null;
    }
    if (this.detachFocusTrap) {
      this.detachFocusTrap();
      this.detachFocusTrap = null;
      this.trappedDialogEl = null;
    }
  }

  private syncEscapeListener(): void {
    const isModalFallback =
      this.state.hasError &&
      this.props.variant === 'modal' &&
      this.props.fallback === undefined;
    const shouldBindModalDismiss = isModalFallback && Boolean(this.props.onClose);

    if (typeof window !== 'undefined') {
      if (shouldBindModalDismiss && !this.keydownBound) {
        window.addEventListener('keydown', this.handleKeyDown, true);
        this.keydownBound = true;
      } else if (!shouldBindModalDismiss && this.keydownBound) {
        window.removeEventListener('keydown', this.handleKeyDown, true);
        this.keydownBound = false;
      }
    }

    // Keep the existing back-handler registration intact when only the `onClose` callback identity
    // changes (e.g. inline arrow functions on parent re-render) so we never bump `seq` above a
    // newer same-layer modal. `this.handleClose()` always reads the latest `this.props.onClose`.
    if (shouldBindModalDismiss) {
      if (!this.unregisterBackHandler) {
        this.unregisterBackHandler = registerBackHandler(() => {
          this.handleClose();
          return true;
        }, BACK_LAYER.MODAL);
      }
    } else if (this.unregisterBackHandler) {
      this.unregisterBackHandler();
      this.unregisterBackHandler = null;
    }

    const dialogEl = isModalFallback ? this.modalDialogRef.current : null;
    if (dialogEl) {
      if (this.trappedDialogEl !== dialogEl) {
        this.detachFocusTrap?.();
        this.detachFocusTrap = attachFocusTrap(dialogEl);
        this.trappedDialogEl = dialogEl;
      }
    } else if (this.detachFocusTrap) {
      this.detachFocusTrap();
      this.detachFocusTrap = null;
      this.trappedDialogEl = null;
    }
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      this.props.variant === 'modal' &&
      this.props.onClose &&
      this.props.fallback === undefined
    ) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.handleClose();
    }
  };

  private handleReset = (): void => {
    this.setState({ hasError: false, errorName: null, errorMessage: null, isChunkError: false });
    this.props.onReset?.();
  };

  private handleBack = (): void => {
    this.setState({ hasError: false, errorName: null, errorMessage: null, isChunkError: false });
    this.props.onBack?.();
  };

  private handleClose = (): void => {
    this.setState({ hasError: false, errorName: null, errorMessage: null, isChunkError: false });
    this.props.onClose?.();
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  private handleReportError = (): void => {
    try {
      const { errorName, errorMessage } = this.state;
      const summary =
        errorName && errorMessage
          ? `${errorName}: ${errorMessage}`
          : (errorMessage ?? errorName ?? undefined);
      const diagnostics = collectBugReportDiagnostics({ errorSummary: summary });
      const url = buildFeedbackFormUrl(diagnostics);
      Promise.resolve(openExternalUrl(url)).catch(() => {});
    } catch {
      // Never allow the fallback error screen itself to throw
    }
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback !== undefined) {
      return this.props.fallback;
    }

    const variant = this.props.variant ?? 'panel';
    const title =
      this.props.title ??
      (variant === 'app'
        ? '應用程式暫時無法顯示'
        : variant === 'modal'
          ? '視窗載入失敗'
          : '此區塊暫時無法顯示');
    const description =
      this.props.description ??
      (this.state.isChunkError
        ? '偵測到應用程式已更新或模組載入中斷，請點擊「重新載入」取得最新版本。'
        : variant === 'app'
          ? '發生未預期的錯誤，您可以嘗試重設畫面或重新載入應用程式。'
          : '可能是網路中斷、版本更新或內容格式異常導致，請重試或重新載入。');

    const card = (
      <div
        role="alert"
        className="w-full max-w-sm rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 text-center shadow-2xl"
      >
        <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-400">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">{description}</p>
        {this.state.errorMessage && (
          <details
            open={import.meta.env.DEV}
            className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-left"
          >
            <summary className="cursor-pointer select-none px-3 py-1.5 text-center text-[0.6875rem] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
              查看技術細節
            </summary>
            <p className="max-h-24 overflow-y-auto break-words border-t border-[var(--border-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-muted)]">
              {this.state.errorMessage}
            </p>
          </details>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {variant !== 'modal' && this.props.onBack && (
            <button
              type="button"
              onClick={this.handleBack}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-95"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回</span>
            </button>
          )}
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:opacity-90 active:scale-95"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>重試</span>
          </button>
          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-95"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重新載入</span>
          </button>
          {!this.state.isChunkError && (
            <button
              type="button"
              data-testid="error-boundary-report-btn"
              onClick={this.handleReportError}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
            >
              <Bug className="h-3.5 w-3.5" />
              <span>回報此錯誤</span>
            </button>
          )}
          {variant === 'modal' && this.props.onClose && (
            <button
              type="button"
              onClick={this.handleClose}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] active:scale-95"
            >
              <X className="h-3.5 w-3.5" />
              <span>關閉</span>
            </button>
          )}
        </div>
      </div>
    );

    if (variant === 'modal') {
      return (
        <div
          ref={this.modalDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onClick={(e) => {
            if (e.target === e.currentTarget && this.props.onClose) {
              this.handleClose();
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs focus:outline-none"
        >
          {card}
        </div>
      );
    }

    if (variant === 'app') {
      return (
        <div className="flex h-dvh w-full items-center justify-center bg-[var(--bg-app)] p-4 text-[var(--text-primary)]">
          {card}
        </div>
      );
    }

    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-app)] p-4 text-[var(--text-primary)]">
        {card}
      </div>
    );
  }
}

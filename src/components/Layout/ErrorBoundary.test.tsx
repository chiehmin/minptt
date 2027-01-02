// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';
import {
  BACK_LAYER,
  clearAllBackHandlers,
  dispatchBackButton,
  registerBackHandler,
} from '../../lib/backButton';
import { FEEDBACK_FORM_URL } from '../../lib/legalLinks';
import * as pttNative from '../../native/pttNative';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Boom({ shouldThrow, message = '測試爆炸錯誤' }: { shouldThrow: boolean; message?: string }) {
  if (shouldThrow) {
    throw new Error(message);
  }
  return <div data-testid="healthy-child">正常渲染內容</div>;
}

function mount(ui: React.ReactElement) {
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
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('ErrorBoundary', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('renders children normally when no error is thrown', () => {
    const view = mount(
      <ErrorBoundary>
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );
    expect(view.container.querySelector('[data-testid="healthy-child"]')?.textContent).toBe('正常渲染內容');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    view.unmount();
  });

  it('renders panel variant fallback by default with crisp accent-fg retry button and invokes onReset', () => {
    let shouldThrow = true;
    const onReset = vi.fn(() => {
      shouldThrow = false;
    });

    function Toggleable() {
      return <Boom shouldThrow={shouldThrow} message="Panel render crash" />;
    }

    const view = mount(
      <ErrorBoundary onReset={onReset}>
        <Toggleable />
      </ErrorBoundary>,
    );

    const alert = view.container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('此區塊暫時無法顯示');
    expect(alert?.textContent).toContain('Panel render crash');
    // Default panel variant uses h-full container (not h-dvh or dialog)
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(view.container.firstElementChild?.className).toContain('h-full');

    const retryBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重試'),
    ) as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();
    expect(retryBtn.className).toContain('bg-[var(--accent)]');
    expect(retryBtn.className).toContain('text-[var(--accent-fg)]');
    expect(retryBtn.className).not.toContain('text-white');

    act(() => {
      retryBtn.click();
    });

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[data-testid="healthy-child"]')?.textContent).toBe('正常渲染內容');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();

    view.unmount();
  });

  it('renders app variant with full viewport h-dvh wrapper and app-level copy', () => {
    const view = mount(
      <ErrorBoundary variant="app" title="自訂標題" description="自訂錯誤說明">
        <Boom shouldThrow={true} message="Fatal boot failure" />
      </ErrorBoundary>,
    );

    expect(view.container.firstElementChild?.className).toContain('h-dvh');
    expect(view.container.textContent).toContain('自訂標題');
    expect(view.container.textContent).toContain('自訂錯誤說明');
    expect(view.container.textContent).toContain('Fatal boot failure');
    // App variant does not render modal close button
    expect(
      Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('關閉'),
      ),
    ).toBeUndefined();

    view.unmount();
  });

  it('renders modal variant inside a dialog overlay and supports onClose callback', () => {
    const onClose = vi.fn();
    const view = mount(
      <ErrorBoundary variant="modal" onClose={onClose}>
        <Boom shouldThrow={true} message="Modal chunk failed" />
      </ErrorBoundary>,
    );

    const dialog = view.container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-label')).toBe('視窗載入失敗');
    expect(dialog?.textContent).toContain('Modal chunk failed');

    const closeBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('關閉'),
    ) as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();

    act(() => {
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  it('auto-resets error state when resetKey changes', () => {
    const view = mount(
      <ErrorBoundary resetKey="article-1">
        <Boom shouldThrow={true} message="Article 1 exploded" />
      </ErrorBoundary>,
    );

    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(view.container.textContent).toContain('Article 1 exploded');

    view.rerender(
      <ErrorBoundary resetKey="article-2">
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );

    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="healthy-child"]')?.textContent).toBe('正常渲染內容');

    view.unmount();
  });

  it('falls back to default error message when thrown error has empty message', () => {
    function ThrowString(): React.ReactElement {
      throw '';
    }

    const view = mount(
      <ErrorBoundary>
        <ThrowString />
      </ErrorBoundary>,
    );

    expect(view.container.textContent).toContain('畫面渲染或模組載入時發生未預期的錯誤');
    view.unmount();
  });

  it('shows friendly reload hint for ChunkLoadError, wraps message in details, and closes modal on Escape or backdrop click', () => {
    const onClose = vi.fn();
    const view = mount(
      <ErrorBoundary variant="modal" onClose={onClose}>
        <Boom shouldThrow={true} message="Failed to fetch dynamically imported module: /chunk.js" />
      </ErrorBoundary>,
    );

    expect(view.container.textContent).toContain('偵測到應用程式已更新或模組載入中斷');
    const details = view.container.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.querySelector('summary')?.textContent).toContain('查看技術細節');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();

    const onCloseBackdrop = vi.fn();
    const view2 = mount(
      <ErrorBoundary variant="modal" onClose={onCloseBackdrop}>
        <Boom shouldThrow={true} message="Boom" />
      </ErrorBoundary>,
    );
    const dialog = view2.container.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() => {
      dialog.click();
    });
    expect(onCloseBackdrop).toHaveBeenCalledTimes(1);
    view2.unmount();
  });

  it('renders report button on non-chunk errors, opens sanitized prefilled Google Form, and never throws if openExternalUrl fails', () => {
    const openSpy = vi.spyOn(pttNative, 'openExternalUrl').mockImplementation(() => {
      throw new Error('bridge unavailable');
    });

    const view = mount(
      <ErrorBoundary variant="app">
        <Boom shouldThrow={true} message="Crash at https://u:p@www.ptt.cc/bbs/Test/M.1798372886.A.FE7.html?secret=1" />
      </ErrorBoundary>,
    );

    const reportBtn = view.container.querySelector('[data-testid="error-boundary-report-btn"]') as HTMLButtonElement;
    expect(reportBtn).not.toBeNull();
    expect(() => {
      act(() => {
        reportBtn.click();
      });
    }).not.toThrow();

    expect(openSpy).toHaveBeenCalledTimes(1);
    const calledUrl = new URL(openSpy.mock.calls[0][0]);
    expect(calledUrl.origin + calledUrl.pathname).toBe(FEEDBACK_FORM_URL);
    expect(calledUrl.toString()).not.toContain('secret=1');
    expect(calledUrl.toString()).not.toContain('M.1798372886.A.FE7');
    view.unmount();

    // ChunkLoadError omits the report button so users reload cleanly
    const chunkView = mount(
      <ErrorBoundary variant="panel">
        <Boom shouldThrow={true} message="Failed to fetch dynamically imported module: /x.js" />
      </ErrorBoundary>,
    );
    expect(chunkView.container.querySelector('[data-testid="error-boundary-report-btn"]')).toBeNull();
    chunkView.unmount();
    openSpy.mockRestore();
  });

  it('traps Tab focus inside modal fallback, restores trigger on reset, and keeps back-handler order across inline onClose re-renders', () => {
    clearAllBackHandlers();
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const firstClose = vi.fn();
    const secondClose = vi.fn();
    const view = mount(
      <ErrorBoundary variant="modal" resetKey="err-1" onClose={firstClose}>
        <Boom shouldThrow={true} message="Modal crash" />
      </ErrorBoundary>,
    );

    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'));
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    expect(document.activeElement).toBe(dialog);

    // Tab wraps within the modal fallback instead of escaping.
    buttons[buttons.length - 1].focus();
    const tabEv = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(tabEv);
    expect(tabEv.defaultPrevented).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Register a newer same-layer modal and re-render ErrorBoundary with a fresh inline onClose.
    const newerModalClose = vi.fn(() => true);
    const unregNewer = registerBackHandler(newerModalClose, BACK_LAYER.MODAL);
    view.rerender(
      <ErrorBoundary variant="modal" resetKey="err-1" onClose={secondClose}>
        <Boom shouldThrow={true} message="Modal crash" />
      </ErrorBoundary>,
    );

    expect(dispatchBackButton()).toBe(true);
    expect(newerModalClose).toHaveBeenCalledTimes(1);
    expect(secondClose).not.toHaveBeenCalled();

    // Once the newer modal closes, Back invokes the latest onClose without re-registering.
    unregNewer();
    expect(dispatchBackButton()).toBe(true);
    expect(secondClose).toHaveBeenCalledTimes(1);
    expect(firstClose).not.toHaveBeenCalled();

    // Resetting error detaches the focus trap and restores focus to trigger.
    view.rerender(
      <ErrorBoundary variant="modal" resetKey="ok-2" onClose={secondClose}>
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );
    expect(document.activeElement).toBe(trigger);

    view.unmount();
    trigger.remove();
    clearAllBackHandlers();
  });
});

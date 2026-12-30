// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOADING_SLOW_DELAY_MS,
  LOADING_STALLED_DELAY_MS,
  ProgressiveLoadingCard,
} from './LoadingState';
import { ArticleReader } from '../Reader/ArticleReader';
import { AppStoreProvider } from '../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'idle' as const,
    statusText: '未登入',
    username: null as string | null,
    effectiveUsername: null as string | null,
    isAuthenticated: false,
    hasSavedCredentials: false,
    accountState: 'logged_out' as const,
    lastError: null as string | null,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })) },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

function mount(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(ui);
  });
  return {
    container,
    rerender(next: React.ReactElement) {
      act(() => {
        root.render(next);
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

describe('ProgressiveLoadingCard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('returns null when inactive and progresses through normal -> slow -> stalled stages with retry/back actions', () => {
    const onRetry = vi.fn();
    const onBack = vi.fn();

    const view = mount(
      <ProgressiveLoadingCard
        active={false}
        label="載入文章中…"
        onRetry={onRetry}
        onBack={onBack}
        testId="reader-loading-status"
      />,
    );
    expect(view.container.querySelector('[data-testid="reader-loading-status"]')).toBeNull();

    view.rerender(
      <ProgressiveLoadingCard
        active
        resetKey="MobileComm:M.1"
        label="載入文章中…"
        onRetry={onRetry}
        onBack={onBack}
        testId="reader-loading-status"
      />,
    );

    const status = () => view.container.querySelector('[data-testid="reader-loading-status"]')!;
    expect(status().getAttribute('role')).toBe('status');
    expect(status().getAttribute('data-loading-stage')).toBe('normal');
    expect(status().textContent).toContain('載入文章中…');
    expect(status().querySelector('.animate-spin')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="reader-loading-status-retry"]')).toBeNull();

    // Advance into slow stage
    act(() => {
      vi.advanceTimersByTime(LOADING_SLOW_DELAY_MS);
    });
    expect(status().getAttribute('data-loading-stage')).toBe('slow');
    expect(status().textContent).toContain('連線較慢，仍在載入中…');
    expect(view.container.querySelector('[data-testid="reader-loading-status-retry"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="reader-loading-status-back"]')).toBeNull();

    // Clicking retry invokes callback and resets stage back to normal
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="reader-loading-status-retry"]')!
        .click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(status().getAttribute('data-loading-stage')).toBe('normal');

    // Advance past stalled threshold
    act(() => {
      vi.advanceTimersByTime(LOADING_STALLED_DELAY_MS);
    });
    expect(status().getAttribute('data-loading-stage')).toBe('stalled');
    expect(status().textContent).toContain('載入時間比平常久');
    const backBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-loading-status-back"]',
    )!;
    expect(backBtn.textContent).toContain('返回列表');
    act(() => {
      backBtn.click();
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    // Changing resetKey resets stage back to normal
    view.rerender(
      <ProgressiveLoadingCard
        active
        resetKey="MobileComm:M.2"
        label="載入文章中…"
        onRetry={onRetry}
        onBack={onBack}
        testId="reader-loading-status"
      />,
    );
    expect(status().getAttribute('data-loading-stage')).toBe('normal');

    view.unmount();
  });
});

describe('ArticleReader initial loading presentation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('shows indeterminate top bar, instant preview metadata, shimmer skeleton, and spinner while loading', () => {
    const onSelectBoard = vi.fn();
    const onRefresh = vi.fn();
    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={null}
          preview={{
            board: 'MobileComm',
            id: 'M.1798466885.A.123',
            category: '問題',
            title: '[問題] 手機在地下室訊號不穩怎麼辦',
            author: 'testuser',
            date: '12/28',
          }}
          loading
          error={null}
          showBackButton
          onBack={vi.fn()}
          onRefresh={onRefresh}
          onSelectBoard={onSelectBoard}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );

    expect(view.container.querySelector('.minptt-indeterminate')).toBeTruthy();
    expect(view.container.querySelectorAll('.minptt-skeleton').length).toBeGreaterThanOrEqual(7);
    const preview = view.container.querySelector('[data-testid="reader-loading-preview"]')!;
    expect(preview).toBeTruthy();
    expect(preview.textContent).toContain('問題');
    expect(preview.querySelector('h1')?.textContent).toBe('手機在地下室訊號不穩怎麼辦');
    expect(preview.textContent).toContain('testuser');
    expect(preview.textContent).toContain('12/28');

    const status = view.container.querySelector('[data-testid="reader-loading-status"]')!;
    expect(status.textContent).toContain('載入文章中…');
    expect(status.querySelector('.animate-spin')).toBeTruthy();

    const boardBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'MobileComm',
    )!;
    act(() => boardBtn.click());
    expect(onSelectBoard).toHaveBeenCalledWith('MobileComm');

    act(() => {
      vi.advanceTimersByTime(LOADING_SLOW_DELAY_MS);
    });
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="reader-loading-status-retry"]')!
        .click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Cold direct-link load without preview falls back to editorial header skeleton
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={null}
          preview={null}
          loading
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    expect(view.container.querySelector('[data-testid="reader-loading-preview"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="reader-loading-header-skeleton"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="reader-loading-status"]')).toBeTruthy();

    view.unmount();
  });
});

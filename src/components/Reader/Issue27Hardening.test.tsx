// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleRatingInfo, PushItem, VoteDetailItem } from '../../../shared/types';
import { PushPartialError, type PushProgressInfo } from '../../bbs/session';

const mocks = vi.hoisted(() => ({
  pushArticle: vi.fn<
    (
      board: string,
      aid: string,
      type: 'push' | 'boo' | 'arrow',
      text: string,
      onProgress?: (cur: number, total: number, info?: PushProgressInfo) => void,
      options?: {
        signal?: AbortSignal;
        onResult?: (result: { mode: 'legacy' | 'nest'; sentLines: string[]; truncated: boolean }) => void;
      },
    ) => Promise<number | { mode: 'legacy' | 'nest'; sentLines: string[]; truncated: boolean }>
  >(async () => 1),
  rateArticle: vi.fn<
    (board: string, aid: string, vote: 1 | -1 | 0) => Promise<{ message: string; vote: 1 | -1 | 0 }>
  >(async (_b, _a, vote) => ({ message: '', vote })),
  fetchArticleRatingDetails: vi.fn<
    (
      board: string,
      aid: string,
    ) => Promise<{ summary: ArticleRatingInfo | null; items: VoteDetailItem[] }>
  >(),
  editMyComment: vi.fn<
    (board: string, aid: string, floor: number, newText: string) => Promise<void>
  >(async () => {}),
  swipeBackEnabledHistory: [] as boolean[],
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入',
    username: 'MyUser' as string | null,
    effectiveUsername: 'MyUser' as string | null,
    isAuthenticated: true,
    hasSavedCredentials: true,
    accountState: 'connected' as const,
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

vi.mock('../../hooks/useMobileGestures', async () => {
  const actual = await vi.importActual<typeof import('../../hooks/useMobileGestures')>(
    '../../hooks/useMobileGestures',
  );
  return {
    ...actual,
    useSwipeBack: (opts: Parameters<typeof actual.useSwipeBack>[0]) => {
      mocks.swipeBackEnabledHistory.push(Boolean(opts.enabled));
      return actual.useSwipeBack(opts);
    },
  };
});

vi.mock('../../backend/bbsSessionProxy', async () => {
  const actual = await vi.importActual<typeof import('../../bbs/session')>('../../bbs/session');
  return {
    ...actual,
    pttBbsSession: {
      getSnapshot: () => mocks.bbsSnapshot,
      pushArticle: mocks.pushArticle,
      deleteArticle: vi.fn(async () => {}),
      rateArticle: mocks.rateArticle,
      fetchArticleRatingDetails: mocks.fetchArticleRatingDetails,
      editMyComment: mocks.editMyComment,
      deleteMyComment: vi.fn(async () => {}),
      tryAutoLogin: vi.fn(async () => {}),
      handleAppResume: vi.fn(async () => {}),
    },
  };
});

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => false,
  DEMO_APP_DOWNLOAD_URL: 'https://github.com/example/minptt/releases',
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    openExternalUrl: vi.fn(async () => {}),
    shareArticleNative: vi.fn(async () => 'copied' as const),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
import {
  ArticleReader,
  formatOptimisticPushTime,
  type OptimisticPushEntry,
} from './ArticleReader';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (key: string) => map.delete(key),
    setItem: (key: string, val: string) => map.set(key, String(val)),
  };
}

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeArticle(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1798372886.A.AA1',
    aid: '#1eArt001',
    board: 'Gossiping',
    title: '[問卦] 測試文章',
    cleanTitle: '測試文章',
    category: '問卦',
    author: 'opAuthor',
    authorId: 'opAuthor',
    date: 'Sun Dec 27 21:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798372886.A.AA1.html',
    hasAnsiArt: false,
    lines: [{ segments: [{ type: 'text', text: '內文' }] }],
    pushes: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    media: [],
    ...overrides,
  };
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

describe('Issue #27 & #17 P2 ArticleReader hardening', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    mocks.pushArticle.mockReset().mockResolvedValue(1);
    mocks.rateArticle.mockReset().mockImplementation(async (_b, _a, vote) => ({ message: '', vote }));
    mocks.fetchArticleRatingDetails.mockReset();
    mocks.editMyComment.mockReset().mockResolvedValue(undefined);
    mocks.swipeBackEnabledHistory.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('disables useSwipeBack while pushing, persists remainingText draft on switch/unmount, restores it on return, and still fires onPushCommitted when sentCount > 0 without duplicates', async () => {
    let capturedOnProgress: ((cur: number, total: number, info?: PushProgressInfo) => void) | undefined;
    let rejectPush!: (err: unknown) => void;
    mocks.pushArticle.mockImplementationOnce((_b, _a, _t, _text, onProgress) => {
      capturedOnProgress = onProgress;
      return new Promise((_resolve, reject) => {
        rejectPush = reject;
      });
    });

    const committed: Array<{ board: string; articleId: string; entries: OptimisticPushEntry[] }> = [];
    const onPushCommitted = vi.fn((board: string, articleId: string, entries: OptimisticPushEntry[]) => {
      committed.push({ board, articleId, entries });
    });

    const artA = makeArticle({ id: 'M.1798372886.A.AA1', aid: '#1eArtAA1' });
    const artB = makeArticle({ id: 'M.1798372886.A.BB2', aid: '#1eArtBB2' });

    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={artA}
          loading={false}
          error={null}
          showBackButton={true}
          onBack={vi.fn()}
          onRefresh={vi.fn()}
          onPushCommitted={onPushCommitted}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );

    expect(mocks.swipeBackEnabledHistory.at(-1)).toBe(true);

    const textarea = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    act(() => {
      setTextareaValue(textarea, '第一行送出\n第二行未送\n第三行未送');
    });
    act(() => {
      textarea.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    // Swipe-back is disabled while pushing
    expect(mocks.swipeBackEnabledHistory.at(-1)).toBe(false);

    // 取消剩餘 is visible during sending phase
    expect(
      view.container.querySelector('[data-testid="quick-push-cancel-remaining-btn"]'),
    ).not.toBeNull();

    // Progress reports 1 line sent, now sending line 2
    act(() => {
      capturedOnProgress?.(2, 3, { sent: 1, total: 3, currentLine: 2, phase: 'sending' });
    });

    // Switch to artB mid-push
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={artB}
          loading={false}
          error={null}
          showBackButton={true}
          onBack={vi.fn()}
          onRefresh={vi.fn()}
          onPushCommitted={onPushCommitted}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );

    // Swipe-back re-enabled on artB
    expect(mocks.swipeBackEnabledHistory.at(-1)).toBe(true);
    // Line 1 was already committed for artA
    expect(committed).toHaveLength(1);
    expect(committed[0].articleId).toBe(artA.id);
    expect(committed[0].entries.map((e) => e.content)).toEqual(['第一行送出']);

    // Subsequently pushArticle rejects with PushPartialError (sentCount: 1) -> must NOT double-commit!
    await act(async () => {
      rejectPush(
        new PushPartialError('已取消', {
          sentCount: 1,
          totalCount: 3,
          remainingText: '第二行未送\n第三行未送',
          cancelled: true,
        }),
      );
      await Promise.resolve();
    });
    expect(committed).toHaveLength(1);

    // Return to artA -> remainingText draft is restored
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={artA}
          loading={false}
          error={null}
          showBackButton={true}
          onBack={vi.fn()}
          onRefresh={vi.fn()}
          onPushCommitted={onPushCommitted}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const restoredInput = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    expect(restoredInput.value).toBe('第二行未送\n第三行未送');

    // Clear button wipes persisted draft
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="quick-push-clear-btn"]')?.click();
    });
    expect(restoredInput.value).toBe('');
    expect(window.localStorage.getItem('minptt_push_drafts_v1')).toBeNull();

    view.unmount();
  });

  it('shows 1000 UTF-8 byte counter/warning in Nest mode, disables submit when over limit, and uses structured pushArticle result for 0-comment Nest articles', async () => {
    const nestArt = makeArticle({ commentMode: 'nest' });
    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={nestArt}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );

    const input = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="nest-comment-input"]',
    )!;
    const submitBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="nest-comment-submit"]',
    )!;
    expect(view.container.querySelector('[data-testid="nest-byte-counter"]')?.textContent).toBe(
      '0/1000 B',
    );
    expect(view.container.querySelector('[data-testid="nest-limit-warning"]')).toBeNull();

    // 334 CJK chars = 1002 UTF-8 bytes (12 rows <= 15, but > 1000 bytes)
    act(() => {
      setTextareaValue(input, '中'.repeat(334));
    });
    expect(view.container.querySelector('[data-testid="nest-byte-counter"]')?.textContent).toBe(
      '1002/1000 B',
    );
    expect(view.container.querySelector('[data-testid="nest-limit-warning"]')?.textContent).toContain(
      '超出上限',
    );
    expect(submitBtn.disabled).toBe(true);

    // Ctrl+Enter blocked when over limit
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
      await Promise.resolve();
    });
    expect(mocks.pushArticle).not.toHaveBeenCalled();

    // 16 short lines (> 15 rows, < 1000 bytes) also disables submit
    act(() => {
      setTextareaValue(input, Array.from({ length: 16 }, (_, i) => `L${i}`).join('\n'));
    });
    expect(submitBtn.disabled).toBe(true);
    view.unmount();

    // 0-comment article (commentMode undefined) returns structured Nest result -> committed as nest (not legacy)
    const onPushCommitted = vi.fn();
    mocks.pushArticle.mockResolvedValueOnce({
      mode: 'nest',
      sentLines: ['這是一則在零留言新式看板發出的長留言第一行', '第二行'],
      truncated: true,
    });
    const zeroCommentView = mount(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle({ commentMode: undefined, pushes: [] })}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onPushCommitted={onPushCommitted}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const legacyInput = zeroCommentView.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    act(() => {
      setTextareaValue(legacyInput, '這是一則在零留言新式看板發出的長留言第一行\n第二行');
    });
    await act(async () => {
      legacyInput.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onPushCommitted).toHaveBeenCalledTimes(1);
    const entries = onPushCommitted.mock.calls[0][2] as OptimisticPushEntry[];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ mode: 'nest', tag: '→' });
    expect(
      zeroCommentView.container.querySelector('[data-testid="quick-push-feedback"]')?.textContent,
    ).toContain('截斷');
    zeroCommentView.unmount();

    // Production runtime contract: pushArticle returns Promise<number> and reports structured Nest result via options.onResult
    const onCallbackCommitted = vi.fn();
    mocks.pushArticle.mockImplementationOnce(async (_b, _a, _t, _text, _onProgress, opts) => {
      opts?.onResult?.({
        mode: 'nest',
        sentLines: ['透過 onResult 回報的零留言新式看板留言'],
        truncated: false,
      });
      return 1;
    });
    const callbackView = mount(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle({ commentMode: undefined, pushes: [] })}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onPushCommitted={onCallbackCommitted}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const cbInput = callbackView.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    act(() => {
      setTextareaValue(cbInput, '透過 onResult 回報的零留言新式看板留言');
    });
    await act(async () => {
      cbInput.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onCallbackCommitted).toHaveBeenCalledTimes(1);
    const cbEntries = onCallbackCommitted.mock.calls[0][2] as OptimisticPushEntry[];
    expect(cbEntries).toHaveLength(1);
    expect(cbEntries[0]).toMatchObject({ mode: 'nest', tag: '→' });
    callbackView.unmount();
  });

  it('hides edit/delete buttons on optimistic own Nest comments', () => {
    const optimisticPush: PushItem = {
      floor: 1,
      tag: '→',
      userId: 'MyUser',
      content: '剛送出的樂觀留言',
      segments: [{ type: 'text', text: '剛送出的樂觀留言' }],
      ipDatetime: '12/27 21:00',
      isOp: false,
      media: [],
      mode: 'nest',
      isOptimistic: true,
    };
    const confirmedPush: PushItem = { ...optimisticPush, floor: 2, isOptimistic: false };
    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle({ commentMode: 'nest', pushes: [optimisticPush, confirmedPush] })}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    expect(view.container.querySelector('[data-testid="edit-comment-btn-1"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="delete-comment-btn-1"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="edit-comment-btn-2"]')).not.toBeNull();
    view.unmount();
  });

  it('uses rememberedMyVote to avoid ±1 drift, deduplicates handleOpenRatingDetails, and backfills myVote from details.items', async () => {
    const onRatingChanged = vi.fn();
    let resolveDetails!: (v: { summary: ArticleRatingInfo | null; items: VoteDetailItem[] }) => void;
    mocks.fetchArticleRatingDetails.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDetails = resolve;
        }),
    );

    const art = makeArticle({
      commentMode: 'nest',
      rating: { enabled: true, upvotes: 10, downvotes: 2, score: 8 },
    });
    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={art}
          loading={false}
          error={null}
          rememberedMyVote={1}
          onRatingChanged={onRatingChanged}
          onRefresh={vi.fn()}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );

    const upBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-upvote-btn"]',
    )!;
    const downBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-downvote-btn"]',
    )!;
    expect(upBtn.getAttribute('aria-pressed')).toBe('true');

    // Switching from remembered +1 to -1 decrements upvotes (10 -> 9) and increments downvotes (2 -> 3)
    await act(async () => {
      downBtn.click();
      await Promise.resolve();
    });
    expect(mocks.rateArticle).toHaveBeenCalledWith('Gossiping', '#1eArt001', -1);
    expect(upBtn.textContent).toContain('9');
    expect(downBtn.textContent).toContain('3');
    expect(onRatingChanged).toHaveBeenCalledWith('Gossiping', art.id, -1, 'myuser');

    // Concurrent clicks on rating details deduplicate into 1 request
    const detailsBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-details-btn"]',
    )!;
    act(() => {
      detailsBtn.click();
      detailsBtn.click();
    });
    expect(mocks.fetchArticleRatingDetails).toHaveBeenCalledTimes(1);

    // Resolve with summary lacking myVote; details.items contains myuser with score +1 -> backfilled
    await act(async () => {
      resolveDetails({
        summary: { enabled: true, upvotes: 11, downvotes: 2, score: 9 },
        items: [
          { index: 1, timestamp: '12/27 21:00', score: -1, userId: 'other', ip: '1.1.1.1' },
          { index: 2, timestamp: '12/27 21:01', score: 1, userId: 'myuser', ip: '2.2.2.2' },
        ],
      });
      await Promise.resolve();
    });
    expect(upBtn.getAttribute('aria-pressed')).toBe('true');
    expect(onRatingChanged).toHaveBeenLastCalledWith('Gossiping', art.id, 1, 'myuser');

    // Seq guard: if a vote succeeds while a rating-details request is in flight, stale details response is ignored
    let resolveStale!: (v: { summary: ArticleRatingInfo | null; items: VoteDetailItem[] }) => void;
    mocks.fetchArticleRatingDetails.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    act(() => {
      detailsBtn.click();
    });
    await act(async () => {
      downBtn.click();
      await Promise.resolve();
    });
    expect(downBtn.getAttribute('aria-pressed')).toBe('true');
    // Sheet must not remain permanently stuck on loading spinner when rateArticle supersedes in-flight details (A-3)
    expect(view.container.textContent).not.toContain('載入評分明細中');
    await act(async () => {
      resolveStale({
        summary: null,
        items: [{ index: 1, timestamp: '12/27 21:00', score: 1, userId: 'MyUser', ip: '2.2.2.2' }],
      });
      await Promise.resolve();
    });
    expect(downBtn.getAttribute('aria-pressed')).toBe('true');
    // Sheet must not remain permanently stuck on loading spinner when rateArticle supersedes in-flight details (A-3)
    expect(view.container.textContent).not.toContain('載入評分明細中');

    // Backfill works even when details.summary is null
    mocks.fetchArticleRatingDetails.mockResolvedValueOnce({
      summary: null,
      items: [{ index: 1, timestamp: '12/27 21:05', score: 1, userId: 'myuser', ip: '2.2.2.2' }],
    });
    await act(async () => {
      detailsBtn.click();
      await Promise.resolve();
    });
    expect(upBtn.getAttribute('aria-pressed')).toBe('true');

    view.unmount();
  });

  it('shows error on failed bottom refresh (never claiming latest or triggering tail sync) and skips tail sync on Nest articles', async () => {
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 1, updatedInlineReplies: 0 }));
    const art = makeArticle();
    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={art}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector<HTMLButtonElement>('button[aria-label="更新最新推文"]')!;

    act(() => {
      refreshBtn.click();
    });
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={art}
          loading={true}
          error={null}
          onRefresh={vi.fn()}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    await act(async () => {
      view.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={art}
            loading={false}
            error="HTTP 503"
            onRefresh={vi.fn()}
            onBbsTailSync={onBbsTailSync}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );
      await Promise.resolve();
    });

    expect(footer.textContent).toContain('更新失敗：HTTP 503');
    expect(footer.textContent).not.toContain('目前已是最新推文');
    expect(onBbsTailSync).not.toHaveBeenCalled();
    view.unmount();

    // Nest mode skips BBS tail sync even when 0-delta refresh succeeds while connected
    const nestArt = makeArticle({ commentMode: 'nest' });
    const nestView = mount(
      <AppStoreProvider>
        <ArticleReader
          article={nestArt}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const nestFooter = nestView.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const nestRefreshBtn = nestFooter.querySelector<HTMLButtonElement>(
      'button[aria-label="更新最新推文"]',
    )!;
    act(() => {
      nestRefreshBtn.click();
    });
    nestView.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={nestArt}
          loading={true}
          error={null}
          onRefresh={vi.fn()}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );
    await act(async () => {
      nestView.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={nestArt}
            loading={false}
            error={null}
            onRefresh={vi.fn()}
            onBbsTailSync={onBbsTailSync}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );
      await Promise.resolve();
    });
    expect(onBbsTailSync).not.toHaveBeenCalled();
    expect(nestFooter.querySelector('[data-testid="bbs-tail-sync-hint"]')).toBeNull();
    expect(nestFooter.textContent).toContain('目前已是最新推文');
    nestView.unmount();
  });

  it('guards handleJumpToFloor for blocked/missing floors, guards IME composition and 1000B limit in inline Nest edit, formats optimistic push time in UTC+8, and preserves Board Mode CSS invariants', async () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ blockedAuthors: ['trollUser'] }),
    );
    const onNotify = vi.fn();
    const art = makeArticle({
      commentMode: 'nest',
      pushes: [
        {
          floor: 1,
          tag: '→',
          userId: 'trollUser',
          content: 'blocked',
          segments: [{ type: 'text', text: 'blocked' }],
          ipDatetime: '12/27 21:00',
          isOp: false,
          media: [],
          mode: 'nest',
        },
        {
          floor: 2,
          tag: '→',
          userId: 'MyUser',
          content: '>>1 >>99 我的留言',
          segments: [
            { type: 'floorRef', floor: 1, raw: '>>1' },
            { type: 'text', text: ' ' },
            { type: 'floorRef', floor: 99, raw: '>>99' },
            { type: 'text', text: ' 我的留言' },
          ],
          ipDatetime: '12/27 21:01',
          isOp: false,
          media: [],
          mode: 'nest',
        },
      ],
    });
    const view = mount(
      <AppStoreProvider>
        <ArticleReader
          article={art}
          loading={false}
          error={null}
          onRefresh={vi.fn()}
          onNotify={onNotify}
          onSearchInBoard={vi.fn()}
          onOpenLogin={vi.fn()}
        />
      </AppStoreProvider>,
    );

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="floor-ref-1"]')?.click();
    });
    expect(onNotify).toHaveBeenLastCalledWith('err', expect.stringContaining('已封鎖'));

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="floor-ref-99"]')?.click();
    });
    expect(onNotify).toHaveBeenLastCalledWith('err', expect.stringContaining('找不到 99F'));

    // Inline Nest edit IME guard & 1000-byte limit
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="edit-comment-btn-2"]')?.click();
    });
    const editInput = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="edit-comment-input-2"]',
    )!;
    const saveBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="save-comment-btn-2"]',
    )!;
    const counter = view.container.querySelector('[data-testid="edit-comment-counter-2"]')!;
    expect(counter.textContent).toContain('/1000 B');

    const composingEvt = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true });
    Object.defineProperty(composingEvt, 'isComposing', { value: true });
    await act(async () => {
      editInput.dispatchEvent(composingEvt);
      await Promise.resolve();
    });
    expect(mocks.editMyComment).not.toHaveBeenCalled();

    act(() => {
      setTextareaValue(editInput, '字'.repeat(334));
    });
    expect(counter.textContent).toContain('1002/1000 B');
    expect(saveBtn.disabled).toBe(true);
    view.unmount();

    // Fixed UTC+8 formatting regardless of host timezone
    expect(formatOptimisticPushTime(new Date('2026-12-26T17:05:00Z'))).toBe('12/27 01:05');
    expect(formatOptimisticPushTime(new Date('2026-07-15T16:30:00Z'))).toBe('07/16 00:30');

    // Board mode CSS invariants
    const css = fs.readFileSync(path.resolve(__dirname, '../../index.css'), 'utf8');
    expect(css).toContain('font-size: clamp(0.8125rem, 1.96cqi, 0.9375rem);');
    expect(css).toMatch(/\[data-theme="light"\].*\.ptt-ansi-b0/);
    expect(css).toContain('.ptt-board-mode');
    expect(css).toContain('.ptt-ansi-f0, .ptt-ansi-f1');
  });

  it('keeps ResizeObserver stable across incoming pushes and isolates push drafts per account owner', () => {
    const prevRO = globalThis.ResizeObserver;
    const roCtor = vi.fn();
    class CountingResizeObserver {
      constructor(_cb: ResizeObserverCallback) {
        roCtor();
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', CountingResizeObserver);
    const prevUser = mocks.bbsSnapshot.username;
    const prevEff = mocks.bbsSnapshot.effectiveUsername;
    try {
      mocks.bbsSnapshot.username = 'alice';
      mocks.bbsSnapshot.effectiveUsername = 'alice';
      const base = makeArticle({ id: 'M.1798372886.A.CC3', aid: '#1eArtCC3', pushes: [] });
      const view = mount(
        <AppStoreProvider>
          <ArticleReader
            article={base}
            loading={false}
            error={null}
            showBackButton={true}
            onBack={vi.fn()}
            onRefresh={vi.fn()}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );

      const initialCount = roCtor.mock.calls.length;
      expect(initialCount).toBeGreaterThanOrEqual(1);

      // Type a draft as alice
      const input = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
      act(() => {
        setTextareaValue(input, 'alice private draft');
        vi.advanceTimersByTime(300);
      });

      // Rerender with an incoming push — ResizeObserver count for the reader must NOT increase
      const withPush = makeArticle({
        id: 'M.1798372886.A.CC3',
        aid: '#1eArtCC3',
        pushes: [
          {
            floor: 1,
            tag: '推',
            userId: 'other',
            content: 'hello',
            segments: [{ type: 'text', text: 'hello' }],
            ipDatetime: '12/29 12:00',
            isOp: false,
            media: [],
          },
        ],
        stats: { total: 1, push: 1, boo: 0, arrow: 0, score: 1 },
      });
      view.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={withPush}
            loading={false}
            error={null}
            showBackButton={true}
            onBack={vi.fn()}
            onRefresh={vi.fn()}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );
      expect(roCtor.mock.calls.length).toBe(initialCount);

      // Switch account to bob on the same article -> alice's draft must NOT leak
      mocks.bbsSnapshot.username = 'bob';
      mocks.bbsSnapshot.effectiveUsername = 'bob';
      view.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={withPush}
            loading={false}
            error={null}
            showBackButton={true}
            onBack={vi.fn()}
            onRefresh={vi.fn()}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );
      expect(view.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');

      // Switch back to alice -> alice's draft is restored
      mocks.bbsSnapshot.username = 'alice';
      mocks.bbsSnapshot.effectiveUsername = 'alice';
      view.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={withPush}
            loading={false}
            error={null}
            showBackButton={true}
            onBack={vi.fn()}
            onRefresh={vi.fn()}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );
      expect(view.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(
        'alice private draft',
      );

      // Mobile idle pill vertically centers single-line placeholder inside h-9 (py-0 + leading-[calc(2.25rem-2px)])
      const idleView = mount(
        <AppStoreProvider>
          <ArticleReader
            article={{ ...withPush, id: 'M.1798600999.A.001' }}
            loading={false}
            error={null}
            showBackButton={true}
            onBack={vi.fn()}
            onRefresh={vi.fn()}
            onSearchInBoard={vi.fn()}
            onOpenLogin={vi.fn()}
          />
        </AppStoreProvider>,
      );
      const idleTextarea = idleView.container.querySelector<HTMLTextAreaElement>(
        '[data-testid="quick-push-input"]',
      )!;
      expect(idleTextarea.className).toContain('h-9');
      expect(idleTextarea.className).toContain('py-0');
      expect(idleTextarea.className).toContain('leading-[calc(2.25rem-2px)]');
      idleView.unmount();

      view.unmount();
    } finally {
      mocks.bbsSnapshot.username = prevUser;
      mocks.bbsSnapshot.effectiveUsername = prevEff;
      vi.stubGlobal('ResizeObserver', prevRO);
    }
  });
});

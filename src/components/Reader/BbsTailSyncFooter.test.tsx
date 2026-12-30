// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, BbsAuthStatus, PushItem } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  demoMode: false,
  bbsSnapshot: {
    status: 'disconnected' as BbsAuthStatus,
    statusText: '未登入',
    username: null as string | null,
    effectiveUsername: null as string | null,
    isAuthenticated: false,
    isBusy: false,
    hasSavedCredentials: false,
    accountState: 'logged_out' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    lastError: null as string | null,
  },
}));

vi.mock('../../api/linkPreview', () => ({
  getCachedLinkPreview: vi.fn(() => undefined),
  fetchLinkPreview: vi.fn(async () => null),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    pushArticle: vi.fn(async () => 1),
    deleteArticle: vi.fn(async () => {}),
    tryAutoLogin: vi.fn(async () => {}),
    handleAppResume: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => mocks.demoMode,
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
import { preserveSyncedPushesOnRefresh, resolvePolledPushDelta } from '../../App';
import { ArticleReader } from './ArticleReader';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makePush(floor: number): PushItem {
  return {
    floor,
    tag: '推',
    userId: `user${floor}`,
    content: `測試推文 ${floor}`,
    segments: [{ type: 'text', text: `測試推文 ${floor}` }],
    ipDatetime: '12/27 22:00',
    isOp: false,
    media: [],
  };
}

function makeArticle(overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    id: 'M.1798372886.A.FE7',
    aid: '#1eBbsSync',
    board: 'Gossiping',
    title: '[問卦] 測試 BBS 即時補抓推文',
    cleanTitle: '測試 BBS 即時補抓推文',
    category: '問卦',
    author: 'opUser (原PO)',
    authorId: 'opUser',
    date: 'Sun Dec 27 22:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798372886.A.FE7.html',
    hasAnsiArt: false,
    lines: [{ segments: [{ type: 'text', text: '測試內文' }] }],
    pushes: [makePush(1), makePush(2)],
    stats: { total: 2, push: 2, boo: 0, arrow: 0, score: 2 },
    media: [],
    ...overrides,
  };
}

function renderNode(ui: React.ReactElement) {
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

function dispatchPointerEvent(
  el: HTMLElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { clientX?: number; clientY?: number; pointerId?: number; pointerType?: string; button?: number } = {},
) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const ev = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 100,
    clientY: init.clientY ?? 100,
    button: init.button ?? 0,
  });
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, 'pointerType', { value: init.pointerType ?? 'touch' });
  el.dispatchEvent(ev);
}

describe('ArticleReader live-bottom-footer BBS tail push sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.demoMode = false;
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusText: '未登入',
      username: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isBusy: false,
      hasSavedCredentials: false,
      accountState: 'logged_out',
      lastError: null,
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('renders clean idle footer with normal prompt and zero extra buttons', () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      hasSavedCredentials: true,
      effectiveUsername: 'tester',
      accountState: 'offline_ready',
    };
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 0, updatedInlineReplies: 0 }));

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    expect(footer).not.toBeNull();
    // Strictly 2 buttons: left refresh action + right Live toggle (zero extra clutter buttons)
    const buttons = footer.querySelectorAll('button');
    expect(buttons.length).toBe(2);
    expect(footer.textContent).toContain('點擊或上拉更新推文');
    expect(footer.textContent).toContain('Live');
    expect(footer.querySelector('[data-testid="bbs-tail-sync-hint"]')).toBeNull();

    view.unmount();
  });

  it('shows 6s inline hint for standby signed-in user after 0-delta HTTP refresh, and 2nd tap invokes onBbsTailSync', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      isAuthenticated: false,
      hasSavedCredentials: true,
      effectiveUsername: 'standbyUser',
      accountState: 'offline_ready',
    };

    const article = makeArticle();
    const onRefresh = vi.fn();
    let resolveSync!: (v: { addedCount: number; updatedInlineReplies: number }) => void;
    const onBbsTailSync = vi.fn(
      () =>
        new Promise<{ addedCount: number; updatedInlineReplies: number }>((resolve) => {
          resolveSync = resolve;
        }),
    );

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    // 1st tap -> normal HTTP refresh
    act(() => {
      refreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onBbsTailSync).not.toHaveBeenCalled();

    // HTTP refresh cycles loading true -> false with 0 new pushes
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={true}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    // Inline 6s hint appears inside the same footer
    const hint = footer.querySelector('[data-testid="bbs-tail-sync-hint"]');
    expect(hint).not.toBeNull();
    expect(hint?.textContent).toBe('目前無新推文 · 再點或長按從 BBS 即時抓');
    expect(onBbsTailSync).not.toHaveBeenCalled();

    // 2nd tap while offer is active immediately triggers BBS tail sync (without re-running HTTP refresh)
    act(() => {
      refreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onBbsTailSync).toHaveBeenCalledTimes(1);
    expect(footer.textContent).toContain('從 BBS 同步最新推文中…');

    // Resolve BBS sync with +3 new pushes
    await act(async () => {
      resolveSync({ addedCount: 3, updatedInlineReplies: 0 });
      await Promise.resolve();
    });
    expect(footer.textContent).toContain('已從 BBS 補抓 +3 則最新推文');

    view.unmount();
  });

  it('auto-clears the 6s standby BBS hint back to idle when not tapped', () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      isAuthenticated: false,
      hasSavedCredentials: true,
      effectiveUsername: 'standbyUser',
      accountState: 'offline_ready',
    };
    const article = makeArticle();
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 0, updatedInlineReplies: 0 }));

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    act(() => {
      refreshBtn.click();
    });
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={true}
          error={null}
          onRefresh={() => {}}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    expect(footer.querySelector('[data-testid="bbs-tail-sync-hint"]')).not.toBeNull();

    // Still visible at 5.5s, cleared after 6s
    act(() => {
      vi.advanceTimersByTime(5500);
    });
    expect(footer.querySelector('[data-testid="bbs-tail-sync-hint"]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(footer.querySelector('[data-testid="bbs-tail-sync-hint"]')).toBeNull();
    expect(footer.textContent).toContain('點擊或上拉更新推文');

    view.unmount();
  });

  it('auto-falls back to onBbsTailSync seamlessly in 1 tap when already authenticated to BBS', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'connectedUser',
      effectiveUsername: 'connectedUser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      accountState: 'connected',
    };

    const article = makeArticle();
    const onRefresh = vi.fn();
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 2, updatedInlineReplies: 0 }));

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    act(() => {
      refreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={true}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await act(async () => {
      view.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={article}
            loading={false}
            error={null}
            onRefresh={onRefresh}
            onBbsTailSync={onBbsTailSync}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );
      await Promise.resolve();
    });

    // Seamlessly triggered without requiring a 2nd tap
    expect(onBbsTailSync).toHaveBeenCalledTimes(1);
    expect(footer.querySelector('[data-testid="bbs-tail-sync-hint"]')).toBeNull();
    expect(footer.textContent).toContain('已從 BBS 補抓 +2 則最新推文');

    view.unmount();
  });

  it('invokes onBbsTailSync directly on ~500ms long-press without triggering HTTP refresh', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      isAuthenticated: false,
      hasSavedCredentials: true,
      effectiveUsername: 'powerUser',
      accountState: 'offline_ready',
    };

    const onRefresh = vi.fn();
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 0, updatedInlineReplies: 1 }));

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle()}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    act(() => {
      dispatchPointerEvent(refreshBtn, 'pointerdown', { clientX: 120, clientY: 500, pointerId: 7 });
    });

    // Not triggered before 500ms
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(onBbsTailSync).not.toHaveBeenCalled();

    // Fires at >= 500ms
    await act(async () => {
      vi.advanceTimersByTime(60);
      await Promise.resolve();
    });
    expect(onBbsTailSync).toHaveBeenCalledTimes(1);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(footer.textContent).toContain('已從 BBS 更新最新回覆');

    // Subsequent pointerup + synthetic click MUST NOT double-fire HTTP refresh
    act(() => {
      dispatchPointerEvent(refreshBtn, 'pointerup', { clientX: 120, clientY: 500, pointerId: 7 });
      refreshBtn.click();
    });
    expect(onRefresh).not.toHaveBeenCalled();

    view.unmount();
  });

  it('cancels long-press if pointer drags more than 10px', () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      isAuthenticated: false,
      hasSavedCredentials: true,
      effectiveUsername: 'powerUser',
      accountState: 'offline_ready',
    };

    const onBbsTailSync = vi.fn(async () => ({ addedCount: 1, updatedInlineReplies: 0 }));

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    act(() => {
      dispatchPointerEvent(refreshBtn, 'pointerdown', { clientX: 100, clientY: 500, pointerId: 3 });
      dispatchPointerEvent(refreshBtn, 'pointermove', { clientX: 100, clientY: 485, pointerId: 3 });
      vi.advanceTimersByTime(600);
    });

    expect(onBbsTailSync).not.toHaveBeenCalled();
    view.unmount();
  });

  it('shows calm 已是最新推文 for signed-out guests and never shows BBS hint or calls onBbsTailSync', () => {
    // Default snapshot is signed-out guest
    const article = makeArticle();
    const onRefresh = vi.fn();
    const onBbsTailSync = vi.fn(async () => ({ addedCount: 2, updatedInlineReplies: 0 }));

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    act(() => {
      refreshBtn.click();
    });
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={true}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    view.rerender(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    expect(footer.textContent).toContain('目前已是最新推文');
    expect(footer.querySelector('[data-testid="bbs-tail-sync-hint"]')).toBeNull();
    expect(onBbsTailSync).not.toHaveBeenCalled();

    // Long-press also does nothing for signed-out guests
    act(() => {
      dispatchPointerEvent(refreshBtn, 'pointerdown', { clientX: 100, clientY: 500, pointerId: 9 });
      vi.advanceTimersByTime(600);
      dispatchPointerEvent(refreshBtn, 'pointerup', { clientX: 100, clientY: 500, pointerId: 9 });
    });
    expect(onBbsTailSync).not.toHaveBeenCalled();

    view.unmount();
  });

  it('handles onBbsTailSync errors gracefully inside the footer and auto-clears after 3.5s', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'connectedUser',
      effectiveUsername: 'connectedUser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      accountState: 'connected',
    };

    const article = makeArticle();
    const onBbsTailSync = vi.fn(async () => {
      throw new Error('BBS 連線逾時');
    });

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onBbsTailSync={onBbsTailSync}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;

    act(() => {
      dispatchPointerEvent(refreshBtn, 'pointerdown', { clientX: 100, clientY: 500, pointerId: 5 });
    });
    await act(async () => {
      vi.advanceTimersByTime(520);
      await Promise.resolve();
    });

    expect(footer.textContent).toContain('BBS 同步失敗：BBS 連線逾時');

    act(() => {
      vi.advanceTimersByTime(3600);
    });
    expect(footer.textContent).toContain('點擊或上拉更新推文');

    view.unmount();
  });

  it('preserves BBS-synced pushes & inlineReplies across stale HTTP refresh and cleanly appends new Live push #14 with 0 duplicates', () => {
    const makeTimedPush = (floor: number, minute: number, overrides?: Partial<PushItem>): PushItem => ({
      floor,
      tag: '推',
      userId: `user${floor}`,
      content: `推文內容 ${floor}`,
      segments: [{ type: 'text', text: `推文內容 ${floor}` }],
      ipDatetime: `12/27 22:${String(minute).padStart(2, '0')}`,
      isOp: false,
      media: [],
      ...overrides,
    });

    const stalePushes = Array.from({ length: 10 }, (_, idx) => makeTimedPush(idx + 1, idx + 1));
    const staleDetail = makeArticle({
      pushes: stalePushes,
      stats: { total: 10, push: 10, boo: 0, arrow: 0, score: 10 },
    });

    // User ran BBS tail sync -> now has 13 pushes (#1..#13) plus an OP inline reply on #10
    const bbsSyncedPushes: PushItem[] = [
      ...stalePushes.slice(0, 9),
      {
        ...stalePushes[9],
        inlineReplies: [{ segments: [{ type: 'text', text: '原 PO 剛補上的回覆' }] }],
      },
      makeTimedPush(11, 11),
      makeTimedPush(12, 12),
      makeTimedPush(13, 13),
    ];
    const bbsSyncedDetail = makeArticle({
      pushes: bbsSyncedPushes,
      stats: { total: 13, push: 13, boo: 0, arrow: 0, score: 13 },
    });

    // 1. Stale HTTP refresh returns only 10 pushes -> preserveSyncedPushesOnRefresh keeps all 13 + inlineReply
    const refreshed = preserveSyncedPushesOnRefresh(bbsSyncedDetail, staleDetail);
    expect(refreshed.preserved).toBe(true);
    expect(refreshed.detail.pushes).toHaveLength(13);
    expect(refreshed.detail.pushes[9].inlineReplies?.[0].segments[0]).toEqual({
      type: 'text',
      text: '原 PO 剛補上的回覆',
    });
    expect(refreshed.detail.pushes.map((p) => p.content)).toEqual(
      bbsSyncedPushes.map((p) => p.content),
    );

    // 2. Live nchan delta arrives with stale basePushCount=10 containing brand-new push #14
    const push14 = makeTimedPush(14, 14);
    const afterLive = resolvePolledPushDelta(refreshed.detail, {
      status: 'updated',
      basePushCount: 10,
      pushes: [push14],
      media: [],
    }).detail;
    expect(afterLive.pushes).toHaveLength(14);
    expect(afterLive.pushes[13].floor).toBe(14);
    expect(afterLive.pushes[13].content).toBe('推文內容 14');

    // 3. Replaying overlapping Live delta (#12, #13, #14) produces 0 duplicates
    const afterReplay = resolvePolledPushDelta(afterLive, {
      status: 'updated',
      basePushCount: 11,
      pushes: [makeTimedPush(12, 12), makeTimedPush(13, 13), push14],
      media: [],
    }).detail;
    expect(afterReplay).toBe(afterLive);
    expect(afterReplay.pushes).toHaveLength(14);
  });
});

// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, BbsAuthStatus, PushItem } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  demoMode: false,
  pushArticle: vi.fn<(...args: unknown[]) => Promise<number>>(async () => 1),
  fetchLinkPreview: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
  getCachedLinkPreview: vi.fn<(...args: unknown[]) => unknown>(() => undefined),
  bbsSnapshot: {
    status: 'logged_in' as BbsAuthStatus,
    statusText: '已連線',
    username: 'tester' as string | null,
    effectiveUsername: 'tester' as string | null,
    isAuthenticated: true,
    isBusy: false,
    hasSavedCredentials: true,
    accountState: 'connected' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    lastError: null as string | null,
  },
}));

vi.mock('../../api/linkPreview', () => ({
  getCachedLinkPreview: (...args: unknown[]) => mocks.getCachedLinkPreview(...args),
  fetchLinkPreview: (...args: unknown[]) => mocks.fetchLinkPreview(...args),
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
    pushArticle: (...args: unknown[]) => mocks.pushArticle(...args),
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
import {
  ArticleReader,
  reconcileOptimisticPushes,
  type OptimisticPushEntry,
} from './ArticleReader';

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

function makePush(floor: number, overrides?: Partial<PushItem>): PushItem {
  const content = overrides?.content ?? `測試推文內容 ${floor}`;
  return {
    floor,
    tag: '推',
    userId: `user${floor}`,
    content,
    segments: [{ type: 'text', text: content }],
    ipDatetime: '12/28 08:00',
    isOp: false,
    media: [],
    ...overrides,
  };
}

function makeArticle(pushCount = 12, overrides?: Partial<ArticleDetail>): ArticleDetail {
  const pushes = Array.from({ length: pushCount }, (_, i) => makePush(i + 1));
  return {
    id: 'M.1798372886.A.FE7',
    aid: '#1eJumpTest',
    board: 'Gossiping',
    title: '[問卦] 測試跳轉與推文防重',
    cleanTitle: '測試跳轉與推文防重',
    category: '問卦',
    author: 'opUser (原PO)',
    authorId: 'opUser',
    date: 'Mon Dec 28 08:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798372886.A.FE7.html',
    hasAnsiArt: false,
    lines: [{ segments: [{ type: 'text', text: '測試內文第一行' }] }],
    pushes,
    stats: { total: pushes.length, push: pushes.length, boo: 0, arrow: 0, score: pushes.length },
    media: [],
    ...overrides,
  };
}

const mountedViews: Array<{ unmount: () => void }> = [];

function renderNode(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(ui);
  });
  let unmounted = false;
  const view = {
    container,
    rerender(nextUi: React.ReactElement) {
      act(() => {
        root.render(nextUi);
      });
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
  mountedViews.push(view);
  return view;
}

function seedLastReadFloor(board: string, id: string, floor: number) {
  window.localStorage.setItem(
    'minptt_state_v1',
    JSON.stringify({
      lastReadFloors: { [`${board.toLowerCase()}:${id}`]: floor },
    }),
  );
}

interface MockResizeObserverInstance {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
  disconnected: boolean;
}

function installMockResizeObserver() {
  const instances: MockResizeObserverInstance[] = [];
  class MockResizeObserver implements ResizeObserver {
    private rec: MockResizeObserverInstance;
    constructor(callback: ResizeObserverCallback) {
      this.rec = { callback, targets: new Set(), disconnected: false };
      instances.push(this.rec);
    }
    observe(target: Element) {
      this.rec.targets.add(target);
    }
    unobserve(target: Element) {
      this.rec.targets.delete(target);
    }
    disconnect() {
      this.rec.disconnected = true;
      this.rec.targets.clear();
    }
  }
  const prev = globalThis.ResizeObserver;
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  return {
    instances,
    triggerFor(target: Element) {
      for (const inst of [...instances]) {
        if (!inst.disconnected && inst.targets.has(target)) {
          inst.callback(
            [{ target } as ResizeObserverEntry],
            {} as ResizeObserver,
          );
        }
      }
    },
    restore() {
      if (prev) {
        vi.stubGlobal('ResizeObserver', prev);
      } else {
        vi.unstubAllGlobals();
      }
    },
  };
}

function setInputValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function createTouchEvent(type: 'touchstart' | 'touchmove' | 'touchend', clientY: number): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const touch = { clientX: 120, clientY };
  Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [touch] });
  Object.defineProperty(ev, 'changedTouches', { value: [touch] });
  return ev;
}

describe('ArticleReader jump-to-new-pushes scroll anchoring & push hardening', () => {
  let storage: Storage;

  beforeEach(() => {
    vi.useFakeTimers();
    storage = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: storage,
    });
    mocks.demoMode = false;
    mocks.pushArticle.mockReset();
    mocks.pushArticle.mockResolvedValue(1);
    mocks.fetchLinkPreview.mockReset();
    mocks.fetchLinkPreview.mockResolvedValue(null);
    mocks.getCachedLinkPreview.mockReset();
    mocks.getCachedLinkPreview.mockReturnValue(undefined);
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已連線',
      username: 'tester',
      effectiveUsername: 'tester',
      isAuthenticated: true,
      isBusy: false,
      hasSavedCredentials: true,
      accountState: 'connected',
      lastError: null,
    };
  });

  afterEach(() => {
    while (mountedViews.length > 0) {
      mountedViews.pop()?.unmount();
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('jumps accurately to #minptt-new-pushes-divider, re-aligns when images/previews expand layout, and stops after 1800ms cap', () => {
    const ro = installMockResizeObserver();
    try {
      seedLastReadFloor('Gossiping', 'M.1798372886.A.FE7', 5);
      const article = makeArticle(12);

      const view = renderNode(
        <AppStoreProvider>
          <ArticleReader
            article={article}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );

      const articleEl = view.container.querySelector('article') as HTMLElement;
      const scrollEl = articleEl.parentElement as HTMLDivElement;
      const dividerEl = view.container.querySelector('#minptt-new-pushes-divider') as HTMLElement;
      expect(dividerEl).not.toBeNull();

      // Simulate scroller viewport (top=56, height=600) and content height with divider at contentY=1400
      let layoutScrollHeight = 3200;
      let dividerContentY = 1400;
      let currentScrollTop = 0;

      Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
      Object.defineProperty(scrollEl, 'scrollHeight', {
        configurable: true,
        get: () => layoutScrollHeight,
      });
      Object.defineProperty(scrollEl, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = v;
        },
      });
      scrollEl.getBoundingClientRect = () =>
        ({ top: 56, bottom: 656, left: 0, right: 400, width: 400, height: 600, x: 0, y: 56, toJSON: () => ({}) }) as DOMRect;
      dividerEl.getBoundingClientRect = () => {
        const top = 56 + dividerContentY - currentScrollTop;
        return {
          top,
          bottom: top + 28,
          left: 0,
          right: 400,
          width: 400,
          height: 28,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      };

      const jumpBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('跳至新推文 ↓'),
      );
      expect(jumpBtn).toBeDefined();

      act(() => {
        jumpBtn!.click();
      });

      // Run raf1 -> raf2 to perform initial scroll jump
      act(() => {
        vi.advanceTimersByTime(50);
      });

      // Places divider cleanly 16px from top of scrollEl: 1400 - 16 = 1384
      expect(scrollEl.scrollTop).toBe(1384);

      // Simulate AutoImage above divider expanding (160px -> 520px => +360px)
      layoutScrollHeight += 360;
      dividerContentY += 360; // 1760
      act(() => {
        ro.triggerFor(articleEl);
      });
      expect(scrollEl.scrollTop).toBe(1744); // 1760 - 16

      // Simulate LinkPreviewCard above divider expanding (0px -> 240px => +240px)
      layoutScrollHeight += 240;
      dividerContentY += 240; // 2000
      act(() => {
        ro.triggerFor(articleEl);
      });
      expect(scrollEl.scrollTop).toBe(1984); // 2000 - 16

      // After 1800ms hard cap, settle loop terminates and no longer moves scrollTop
      act(() => {
        vi.advanceTimersByTime(1900);
      });
      scrollEl.scrollTop = 1984;
      layoutScrollHeight += 300;
      dividerContentY += 300;
      act(() => {
        ro.triggerFor(articleEl);
      });
      expect(scrollEl.scrollTop).toBe(1984);

      view.unmount();
    } finally {
      ro.restore();
    }
  });

  it.each(['touchstart', 'wheel', 'pointerdown', 'keydown'] as const)(
    'immediately cancels re-anchor settle loop when user fires %s on scrollEl',
    (gestureEvent) => {
      const ro = installMockResizeObserver();
      try {
        seedLastReadFloor('Gossiping', 'M.1798372886.A.FE7', 5);
        const article = makeArticle(12);

        const view = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={article}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );

        const articleEl = view.container.querySelector('article') as HTMLElement;
        const scrollEl = articleEl.parentElement as HTMLDivElement;
        const dividerEl = view.container.querySelector('#minptt-new-pushes-divider') as HTMLElement;

        let layoutScrollHeight = 3200;
        let dividerContentY = 1200;
        let currentScrollTop = 0;

        Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(scrollEl, 'scrollHeight', {
          configurable: true,
          get: () => layoutScrollHeight,
        });
        Object.defineProperty(scrollEl, 'scrollTop', {
          configurable: true,
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
        });
        scrollEl.getBoundingClientRect = () =>
          ({ top: 48, bottom: 648, left: 0, right: 400, width: 400, height: 600, x: 0, y: 48, toJSON: () => ({}) }) as DOMRect;
        dividerEl.getBoundingClientRect = () => {
          const top = 48 + dividerContentY - currentScrollTop;
          return {
            top,
            bottom: top + 28,
            left: 0,
            right: 400,
            width: 400,
            height: 28,
            x: 0,
            y: top,
            toJSON: () => ({}),
          } as DOMRect;
        };

        const jumpBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('跳至新推文 ↓'),
        );
        act(() => {
          jumpBtn!.click();
          vi.advanceTimersByTime(50);
        });
        expect(scrollEl.scrollTop).toBe(1184); // 1200 - 16

        // User starts interacting manually -> immediately cancels re-anchor!
        act(() => {
          const ev =
            gestureEvent === 'touchstart'
              ? createTouchEvent('touchstart', 200)
              : new Event(gestureEvent, { bubbles: true });
          scrollEl.dispatchEvent(ev);
          scrollEl.scrollTop = 750;
        });

        // Subsequent image expansion & settle ticks must NOT fight user's manual scrollTop
        layoutScrollHeight += 400;
        dividerContentY += 400;
        act(() => {
          ro.triggerFor(articleEl);
          vi.advanceTimersByTime(1000);
        });
        expect(scrollEl.scrollTop).toBe(750);

        view.unmount();
      } finally {
        ro.restore();
      }
    },
  );

  it('cancels active re-anchor settle loop when another jump action (scroll-to-top) is triggered', () => {
    const ro = installMockResizeObserver();
    try {
      seedLastReadFloor('Gossiping', 'M.1798372886.A.FE7', 5);
      const article = makeArticle(12);

      const view = renderNode(
        <AppStoreProvider>
          <ArticleReader
            article={article}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );

      const articleEl = view.container.querySelector('article') as HTMLElement;
      const scrollEl = articleEl.parentElement as HTMLDivElement;
      const dividerEl = view.container.querySelector('#minptt-new-pushes-divider') as HTMLElement;

      let layoutScrollHeight = 3200;
      let dividerContentY = 1200;
      let currentScrollTop = 0;

      Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
      Object.defineProperty(scrollEl, 'scrollHeight', {
        configurable: true,
        get: () => layoutScrollHeight,
      });
      Object.defineProperty(scrollEl, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = v;
        },
      });
      scrollEl.scrollTo = vi.fn((opts?: ScrollToOptions | number) => {
        if (typeof opts === 'number') {
          currentScrollTop = opts;
        } else if (opts && typeof opts.top === 'number') {
          currentScrollTop = opts.top;
        }
      }) as typeof scrollEl.scrollTo;
      scrollEl.getBoundingClientRect = () =>
        ({ top: 48, bottom: 648, left: 0, right: 400, width: 400, height: 600, x: 0, y: 48, toJSON: () => ({}) }) as DOMRect;
      dividerEl.getBoundingClientRect = () => {
        const top = 48 + dividerContentY - currentScrollTop;
        return {
          top,
          bottom: top + 28,
          left: 0,
          right: 400,
          width: 400,
          height: 28,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      };

      const jumpBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('跳至新推文 ↓'),
      );
      act(() => {
        jumpBtn!.click();
        vi.advanceTimersByTime(50);
      });
      expect(scrollEl.scrollTop).toBe(1184);

      // Click another jump action (scroll-to-top button in QuickPushBar / header)
      const topBtn = Array.from(view.container.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label')?.includes('頂部') || b.getAttribute('title')?.includes('頂部'),
      );
      expect(topBtn).toBeDefined();
      act(() => {
        topBtn!.click();
      });
      expect(scrollEl.scrollTop).toBe(0);

      // Subsequent layout expansion must NOT yank user back to divider
      layoutScrollHeight += 400;
      dividerContentY += 400;
      act(() => {
        ro.triggerFor(articleEl);
        vi.advanceTimersByTime(1000);
      });
      expect(scrollEl.scrollTop).toBe(0);

      view.unmount();
    } finally {
      ro.restore();
    }
  });

  it('falls back gracefully to scrollIntoView({ block: "start" }) when scrollEl has no measurable layout', () => {
    seedLastReadFloor('Gossiping', 'M.1798372886.A.FE7', 5);
    const article = makeArticle(12);

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const dividerEl = view.container.querySelector('#minptt-new-pushes-divider') as HTMLElement;
    const scrollIntoViewSpy = vi.fn();
    dividerEl.scrollIntoView = scrollIntoViewSpy;

    const jumpBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('跳至新推文 ↓'),
    );
    act(() => {
      jumpBtn!.click();
      vi.advanceTimersByTime(60);
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'start' });
    view.unmount();
  });

  it('cancels pending post-push auto-refresh timers (t1=650ms / t2=2400ms) on manual bottom refresh and PTR', async () => {
    const onRefresh = vi.fn();
    const article = makeArticle(3);

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const input = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    const submitBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="quick-push-submit"]',
    )!;

    // 1. Submit a push -> schedules t1 (650ms) and t2 (2400ms)
    act(() => {
      setInputValue(input, '測試第一則推文');
    });
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    expect(mocks.pushArticle).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(0);

    // Trigger manual bottom refresh before t1 fires -> cancels t1 & t2
    const bottomFooter = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
    const bottomRefreshBtn = bottomFooter.querySelector('button') as HTMLButtonElement;
    act(() => {
      vi.advanceTimersByTime(200);
      bottomRefreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Advancing well past t1 (650ms) and t2 (2400ms) must NOT trigger duplicate auto-refreshes
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // 2. Submit a second push, then trigger manual Pull-To-Refresh gesture on scrollEl -> cancels t1 & t2
    act(() => {
      setInputValue(input, '測試第二則推文');
    });
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    expect(mocks.pushArticle).toHaveBeenCalledTimes(2);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const articleEl = view.container.querySelector('article') as HTMLElement;
    const scrollEl = articleEl.parentElement as HTMLDivElement;
    scrollEl.scrollTop = 0;

    act(() => {
      vi.advanceTimersByTime(200);
      scrollEl.dispatchEvent(createTouchEvent('touchstart', 50));
      scrollEl.dispatchEvent(createTouchEvent('touchmove', 260));
      scrollEl.dispatchEvent(createTouchEvent('touchend', 260));
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // Advancing past t1 & t2 must NOT fire any extra refreshes
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);

    view.unmount();
  });

  it('prevents rapid double-submit in QuickPushBar via synchronous pushingRef guard', async () => {
    let resolvePush!: (lines: number) => void;
    mocks.pushArticle.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePush = resolve;
        }),
    );

    const onPushCommitted = vi.fn();
    const article = makeArticle(2);

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onPushCommitted={onPushCommitted}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const input = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    const form = input.closest('form')!;

    act(() => {
      setInputValue(input, '不要重複送出');
    });

    // Dispatch two submit events back-to-back synchronously before React re-renders `pushing`
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(mocks.pushArticle).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePush(1);
      await Promise.resolve();
    });

    expect(onPushCommitted).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  describe('reconcileOptimisticPushes deduplication hardening', () => {
    it('tags appended optimistic pushes with isOptimistic: true', () => {
      const real = [makePush(1, { userId: 'bob', content: '原本推文' })];
      const opt: OptimisticPushEntry[] = [
        {
          id: 'opt-1',
          tag: '推',
          userId: 'alice',
          content: '剛送出的推文',
          ipDatetime: '12/28 08:01',
          baseCount: 1,
        },
      ];
      const res = reconcileOptimisticPushes(real, opt, 'opUser');
      expect(res.mergedPushes).toHaveLength(2);
      expect((res.mergedPushes[1] as PushItem & { isOptimistic?: boolean }).isOptimistic).toBe(true);
      expect(res.remainingOptimistic).toHaveLength(1);
    });

    it('deduplicates cleanly when OP deleted earlier pushes (real push shifted earlier than baseCount)', () => {
      // Originally 10 pushes (baseCount=10); OP deleted 2 earlier pushes, and alice's new push landed at index 8
      const real = [
        ...Array.from({ length: 8 }, (_, i) => makePush(i + 1, { userId: `u${i}`, content: `舊推文 ${i + 1}` })),
        makePush(9, { userId: 'alice', content: '剛推的新留言' }),
      ];
      const opt: OptimisticPushEntry[] = [
        {
          id: 'opt-shift',
          tag: '推',
          userId: 'alice',
          content: '剛推的新留言',
          ipDatetime: '12/28 08:02',
          baseCount: 10,
        },
      ];
      const res = reconcileOptimisticPushes(real, opt, 'opUser');
      expect(res.mergedPushes).toHaveLength(9);
      expect(res.remainingOptimistic).toHaveLength(0);
    });

    it('deduplicates truncated or slightly altered real pushes via two-way substring match (>=4 chars)', () => {
      const real = [
        makePush(1, { userId: 'bob', content: '前一個推文' }),
        // PTT truncated trailing characters from the optimistic string
        makePush(2, { userId: 'alice', content: '這是一段很長會被截斷的推文內' }),
      ];
      const opt: OptimisticPushEntry[] = [
        {
          id: 'opt-trunc',
          tag: '推',
          userId: 'alice',
          content: '這是一段很長會被截斷的推文內容尾巴',
          ipDatetime: '12/28 08:03',
          baseCount: 1,
        },
      ];
      const res = reconcileOptimisticPushes(real, opt, 'opUser');
      expect(res.mergedPushes).toHaveLength(2);
      expect(res.remainingOptimistic).toHaveLength(0);
    });

    it('deduplicates fallback userId "你" by matching content near tail', () => {
      const real = [
        makePush(1, { userId: 'bob', content: '路人推文' }),
        makePush(2, { userId: 'actualUser', content: '匿名占位時的推文內容' }),
      ];
      const opt: OptimisticPushEntry[] = [
        {
          id: 'opt-anon',
          tag: '推',
          userId: '你',
          content: '匿名占位時的推文內容',
          ipDatetime: '12/28 08:04',
          baseCount: 1,
        },
      ];
      const res = reconcileOptimisticPushes(real, opt, 'opUser');
      expect(res.mergedPushes).toHaveLength(2);
      expect(res.remainingOptimistic).toHaveLength(0);
    });

    it('reconciles Big5 "?" substitution parity with App.tsx and rejects unanchored false matches', () => {
      const real = [
        makePush(1, { userId: 'alice', content: '這篇超讚?感謝分享', ipDatetime: '12/28 08:05' }),
      ];
      const optMatch: OptimisticPushEntry[] = [
        {
          id: 'opt-big5',
          tag: '推',
          userId: 'alice',
          content: '這篇超讚👍感謝分享',
          ipDatetime: '12/28 08:05',
          baseCount: 0,
        },
      ];
      const matched = reconcileOptimisticPushes(real, optMatch, 'opUser');
      expect(matched.mergedPushes).toHaveLength(1);
      expect(matched.remainingOptimistic).toHaveLength(0);

      // Unanchored trailing "?" must NOT false-match a longer unrelated comment
      const realQ = [
        makePush(1, { userId: 'alice', content: '這是真的嗎?', ipDatetime: '12/28 08:05' }),
      ];
      const optNoMatch: OptimisticPushEntry[] = [
        {
          id: 'opt-unanchored',
          tag: '推',
          userId: 'alice',
          content: '前面一大堆字這是真的嗎',
          ipDatetime: '12/28 08:05',
          baseCount: 0,
        },
      ];
      const unmatched = reconcileOptimisticPushes(realQ, optNoMatch, 'opUser');
      expect(unmatched.remainingOptimistic).toHaveLength(1);
    });

    it('bounds -5 lookback by ±2 min timestamp proximity so stale refreshes never false-match old pushes', () => {
      // Stale refresh: alice had sent "推" 20 minutes ago at floor 2 (index 1); new push not landed yet
      const staleReal = [
        makePush(1, { userId: 'bob', content: '路人甲', ipDatetime: '12/28 07:35' }),
        makePush(2, { userId: 'alice', content: '推', ipDatetime: '12/28 07:40' }),
      ];
      const optNew: OptimisticPushEntry[] = [
        {
          id: 'opt-stale',
          tag: '推',
          userId: 'alice',
          content: '推',
          ipDatetime: '12/28 08:00',
          baseCount: 2,
        },
      ];
      const res = reconcileOptimisticPushes(staleReal, optNew, 'opUser');
      expect(res.remainingOptimistic).toHaveLength(1);
      expect(res.mergedPushes).toHaveLength(3);
    });
  });

  describe('Timeout-free above-viewport scroll anchoring (AutoImage & LinkPreviewCard)', () => {
    it('sets overflowAnchor: none on scrollEl and synchronously compensates AutoImage height expansion above viewport when idle (zero compensation when touching or in cooldown)', () => {
      const imgUrl = 'https://i.imgur.com/test123.jpg';
      const article = makeArticle(6, {
        lines: [
          { segments: [{ type: 'image', url: imgUrl, originalUrl: imgUrl }] },
          { segments: [{ type: 'text', text: '內文段落' }] },
        ],
        media: [{ id: 'm1', url: imgUrl, originalUrl: imgUrl, source: 'body' }],
      });

      const view = renderNode(
        <AppStoreProvider>
          <ArticleReader
            article={article}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );

      const articleEl = view.container.querySelector('article') as HTMLElement;
      const scrollEl = articleEl.parentElement as HTMLDivElement;
      expect(scrollEl.style.overflowAnchor).toBe('none');

      const imgEl = view.container.querySelector<HTMLImageElement>('article img')!;
      expect(imgEl).not.toBeNull();
      const wrapperEl = imgEl.closest('div') as HTMLElement;

      let currentScrollTop = 1200;
      let wrapperHeight = 160;
      const wrapperContentTop = 200; // strictly above scrollTop=1200

      Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
      Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, get: () => 3000 });
      Object.defineProperty(scrollEl, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = v;
        },
      });
      scrollEl.getBoundingClientRect = () =>
        ({ top: 56, bottom: 656, left: 0, right: 400, width: 400, height: 600, x: 0, y: 56, toJSON: () => ({}) }) as DOMRect;
      Object.defineProperty(wrapperEl, 'offsetHeight', {
        configurable: true,
        get: () => wrapperHeight,
      });
      wrapperEl.getBoundingClientRect = () => {
        const top = 56 + wrapperContentTop - currentScrollTop;
        return {
          top,
          bottom: top + wrapperHeight,
          left: 0,
          right: 400,
          width: 400,
          height: wrapperHeight,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      };

      // Re-mount-like baseline measurement happened with 0 before we defined offsetHeight;
      // simulate initial expanded baseline by setting height=160 and firing a no-op load? Better:
      // test with a fresh render where offsetHeight is set via prototype spy OR expand from 0 -> 160 -> 520:
      // Advance 6 seconds (> any timeout!) to confirm compensation is completely timeout-free!
      act(() => {
        vi.advanceTimersByTime(6000);
      });

      // Image loads and expands from 0 (initial happy-dom measurement) -> 520px while strictly above viewport
      wrapperHeight = 520;
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      // Synchronously compensated: 1200 + 520 = 1720
      expect(scrollEl.scrollTop).toBe(1720);

      // Now user touches screen -> HARD RULE: zero scrollTop mutation while touching OR within 350ms cooldown
      act(() => {
        scrollEl.dispatchEvent(createTouchEvent('touchstart', 200));
      });
      wrapperHeight = 680; // +160px expansion while finger is down
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(1720);

      // Lift finger -> still within 350ms cooldown -> still 0 scrollTop mutation
      act(() => {
        scrollEl.dispatchEvent(createTouchEvent('touchend', 200));
        vi.advanceTimersByTime(200);
      });
      wrapperHeight = 760; // +80px during cooldown
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(1720);

      // After 350ms cooldown expires -> idle again -> compensation resumes cleanly
      act(() => {
        vi.advanceTimersByTime(200);
      });
      wrapperHeight = 860; // +100px after cooldown
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(1820);
    });

    it('synchronously compensates LinkPreviewCard expansion (0px -> 240px) above viewport when idle, and skips during touch', async () => {
      const linkUrl = 'https://example.com/news/123';
      let resolvePreview!: (val: unknown) => void;
      mocks.fetchLinkPreview.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePreview = resolve;
          }),
      );

      // Force IntersectionObserver undefined so LinkPreviewCard fetches immediately
      const prevIO = globalThis.IntersectionObserver;
      vi.stubGlobal('IntersectionObserver', undefined);
      try {
        const article = makeArticle(4, {
          lines: [{ segments: [{ type: 'link', url: linkUrl, label: linkUrl }] }],
        });

        // Case 1: Idle user -> compensates scrollTop += 240
        const view1 = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={article}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        const articleEl1 = view1.container.querySelector('article') as HTMLElement;
        const scrollEl1 = articleEl1.parentElement as HTMLDivElement;
        let scrollTop1 = 1200;
        Object.defineProperty(scrollEl1, 'clientHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(scrollEl1, 'scrollHeight', { configurable: true, get: () => 3000 });
        Object.defineProperty(scrollEl1, 'scrollTop', {
          configurable: true,
          get: () => scrollTop1,
          set: (v: number) => {
            scrollTop1 = v;
          },
        });
        scrollEl1.getBoundingClientRect = () =>
          ({ top: 56, bottom: 656, left: 0, right: 400, width: 400, height: 600, x: 0, y: 56, toJSON: () => ({}) }) as DOMRect;

        // Mock HTMLElement.prototype.getBoundingClientRect for the newly mounted link-preview-card
        const origGetRect = HTMLElement.prototype.getBoundingClientRect;
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
          this: HTMLElement,
        ) {
          if (this.getAttribute('data-testid') === 'link-preview-card') {
            const top = 56 + 300 - scrollTop1; // strictly above scrollTop=1200
            return {
              top,
              bottom: top + 240,
              left: 0,
              right: 400,
              width: 400,
              height: 240,
              x: 0,
              y: top,
              toJSON: () => ({}),
            } as DOMRect;
          }
          return origGetRect.call(this);
        });

        await act(async () => {
          resolvePreview({
            url: linkUrl,
            title: '測試新聞標題',
            description: '測試新聞摘要內容',
          });
          await Promise.resolve();
        });
        expect(view1.container.querySelector('[data-testid="link-preview-card"]')).not.toBeNull();
        expect(scrollEl1.scrollTop).toBe(1440); // 1200 + 240
        view1.unmount();

        // Case 2: User touching screen -> 0 scrollTop mutation
        let resolvePreview2!: (val: unknown) => void;
        mocks.fetchLinkPreview.mockImplementation(
          () =>
            new Promise((resolve) => {
              resolvePreview2 = resolve;
            }),
        );
        const view2 = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={article}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        const articleEl2 = view2.container.querySelector('article') as HTMLElement;
        const scrollEl2 = articleEl2.parentElement as HTMLDivElement;
        let scrollTop2 = 1200;
        scrollTop1 = 1200;
        Object.defineProperty(scrollEl2, 'clientHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(scrollEl2, 'scrollHeight', { configurable: true, get: () => 3000 });
        Object.defineProperty(scrollEl2, 'scrollTop', {
          configurable: true,
          get: () => scrollTop2,
          set: (v: number) => {
            scrollTop2 = v;
          },
        });
        scrollEl2.getBoundingClientRect = () =>
          ({ top: 56, bottom: 656, left: 0, right: 400, width: 400, height: 600, x: 0, y: 56, toJSON: () => ({}) }) as DOMRect;

        act(() => {
          scrollEl2.dispatchEvent(createTouchEvent('touchstart', 200));
        });

        await act(async () => {
          resolvePreview2({
            url: linkUrl,
            title: '測試新聞標題 2',
            description: '測試新聞摘要內容 2',
          });
          await Promise.resolve();
        });
        expect(view2.container.querySelector('[data-testid="link-preview-card"]')).not.toBeNull();
        expect(scrollEl2.scrollTop).toBe(1200);
        view2.unmount();
      } finally {
        vi.stubGlobal('IntersectionObserver', prevIO);
      }
    });
  });

  describe('Issue #9: Live mode immediate jump-to-bottom & user-priority auto-follow', () => {
    it('jumps to bottom when toggling Live ON, keeps following arriving pushes even when scrollHeight grows > 48px with ResizeObserver, unpins on user upward scroll, and re-pins via pill or scrolling to bottom', () => {
      const ro = installMockResizeObserver();
      try {
        const baseArticle = makeArticle(5);
        const view = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={baseArticle}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );

        const articleEl = view.container.querySelector('article') as HTMLElement;
        const scrollEl = articleEl.parentElement as HTMLDivElement;

        let scrollHeight = 2000;
        let currentScrollTop = 0;
        const scrollToSpy = vi.fn((opts?: ScrollToOptions | number) => {
          const target = typeof opts === 'number' ? opts : (opts?.top ?? 0);
          currentScrollTop = Math.max(0, Math.min(scrollHeight - 600, target));
        });

        Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(scrollEl, 'scrollHeight', {
          configurable: true,
          get: () => scrollHeight,
        });
        Object.defineProperty(scrollEl, 'scrollTop', {
          configurable: true,
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
        });
        scrollEl.scrollTo = scrollToSpy as typeof scrollEl.scrollTo;

        // 1. Toggle Live ON from top of article -> immediately schedules scroll to bottom
        const liveBtn = view.container.querySelector<HTMLButtonElement>(
          'button[aria-label="開啟 Live 自動更新"]',
        )!;
        expect(liveBtn).not.toBeNull();

        act(() => {
          liveBtn.click();
          vi.advanceTimersByTime(100);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 2000, behavior: 'smooth' });
        expect(scrollEl.scrollTop).toBe(1400); // 2000 - 600

        // Advance past initial programmatic window (900ms) so we are cleanly idle at bottom
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        scrollToSpy.mockClear();

        // 2. New push arrives and grows scrollHeight by 80px (> 48px BOTTOM_NEAR_THRESHOLD_PX!)
        // Even if ResizeObserver fires BEFORE/AFTER the update and marks isAtBottom=false,
        // liveFollowPinnedRef stays true and auto-scrolls to the new bottom!
        scrollHeight = 2080;
        act(() => {
          ro.triggerFor(articleEl);
        });
        const articleWith6 = makeArticle(6);
        view.rerender(
          <AppStoreProvider>
            <ArticleReader
              article={articleWith6}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        act(() => {
          vi.advanceTimersByTime(100);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 2080, behavior: 'smooth' });
        expect(scrollEl.scrollTop).toBe(1480);

        // Advance past programmatic window
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        scrollToSpy.mockClear();

        // 3. User scrolls upward away from bottom (distanceFromBottom = 2080 - (900 + 600) = 580 > 120)
        act(() => {
          scrollEl.dispatchEvent(createTouchEvent('touchstart', 300));
          currentScrollTop = 900;
          scrollEl.dispatchEvent(new Event('scroll'));
          scrollEl.dispatchEvent(createTouchEvent('touchend', 300));
          vi.advanceTimersByTime(400); // wait past cooldown
        });

        // Another 2 pushes arrive while user is reading up above -> MUST NOT hijack scroll!
        scrollHeight = 2240;
        const articleWith8 = makeArticle(8);
        view.rerender(
          <AppStoreProvider>
            <ArticleReader
              article={articleWith8}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        act(() => {
          vi.advanceTimersByTime(200);
        });
        expect(scrollToSpy).not.toHaveBeenCalled();
        expect(scrollEl.scrollTop).toBe(900);

        // Floating pill appears with count = 2
        const pill = view.container.querySelector<HTMLButtonElement>(
          '[data-testid="live-paused-new-pushes-pill"]',
        );
        expect(pill).not.toBeNull();
        expect(pill?.textContent).toContain('↓ 2 則新推文');

        // 4. Tapping the pill jumps to bottom, hides pill, and re-pins auto-follow
        act(() => {
          pill!.click();
          vi.advanceTimersByTime(100);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 2240, behavior: 'smooth' });
        expect(scrollEl.scrollTop).toBe(1640);
        expect(view.container.querySelector('[data-testid="live-paused-new-pushes-pill"]')).toBeNull();

        // Further push auto-scrolls again because Live is re-pinned!
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        scrollToSpy.mockClear();
        scrollHeight = 2320;
        view.rerender(
          <AppStoreProvider>
            <ArticleReader
              article={makeArticle(9)}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        act(() => {
          vi.advanceTimersByTime(100);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 2320, behavior: 'smooth' });

        // 5. User unpins again via wheel upward, receives 1 push, then manually scrolls back near bottom (<= 80px) -> re-pins & clears pill!
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        scrollToSpy.mockClear();
        act(() => {
          const wheelUp = new Event('wheel', { bubbles: true });
          Object.defineProperty(wheelUp, 'deltaY', { value: -120 });
          scrollEl.dispatchEvent(wheelUp);
          currentScrollTop = 1000;
          scrollEl.dispatchEvent(new Event('scroll'));
          vi.advanceTimersByTime(400);
        });
        scrollHeight = 2400;
        view.rerender(
          <AppStoreProvider>
            <ArticleReader
              article={makeArticle(10)}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        expect(scrollToSpy).not.toHaveBeenCalled();
        expect(
          view.container.querySelector('[data-testid="live-paused-new-pushes-pill"]')?.textContent,
        ).toContain('↓ 1 則新推文');

        // User scrolls back down near bottom (distanceFromBottom = 2400 - (1760 + 600) = 40 <= 80)
        act(() => {
          currentScrollTop = 1760;
          scrollEl.dispatchEvent(new Event('scroll'));
        });
        expect(view.container.querySelector('[data-testid="live-paused-new-pushes-pill"]')).toBeNull();

        // Next push auto-follows again!
        scrollHeight = 2480;
        view.rerender(
          <AppStoreProvider>
            <ArticleReader
              article={makeArticle(11)}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );
        act(() => {
          vi.advanceTimersByTime(100);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 2480, behavior: 'smooth' });
      } finally {
        ro.restore();
      }
    });

    it('keeps Live pinned on mobile touchstart+touchend+click on Live toggle (no self-unpin during smooth scroll or immediate arriving pushes)', () => {
      const baseArticle = makeArticle(5);
      const view = renderNode(
        <AppStoreProvider>
          <ArticleReader
            article={baseArticle}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );

      const articleEl = view.container.querySelector('article') as HTMLElement;
      const scrollEl = articleEl.parentElement as HTMLDivElement;

      let scrollHeight = 2000;
      let currentScrollTop = 0;
      const scrollToSpy = vi.fn((opts?: ScrollToOptions | number) => {
        const target = typeof opts === 'number' ? opts : (opts?.top ?? 0);
        // Simulate intermediate smooth-scroll frame still > 120px from bottom before reaching bottom
        currentScrollTop = Math.min(400, target);
        scrollEl.dispatchEvent(new Event('scroll'));
        currentScrollTop = Math.max(0, Math.min(scrollHeight - 600, target));
        scrollEl.dispatchEvent(new Event('scroll'));
      });

      Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
      Object.defineProperty(scrollEl, 'scrollHeight', {
        configurable: true,
        get: () => scrollHeight,
      });
      Object.defineProperty(scrollEl, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = v;
        },
      });
      scrollEl.scrollTo = scrollToSpy as typeof scrollEl.scrollTo;

      const footer = view.container.querySelector('[data-testid="live-bottom-footer"]')!;
      const liveBtn = footer.querySelector<HTMLButtonElement>(
        'button[aria-label="開啟 Live 自動更新"]',
      )!;

      // Mobile tap sequence: touchstart -> touchend -> click on Live toggle button
      act(() => {
        liveBtn.dispatchEvent(createTouchEvent('touchstart', 500));
        liveBtn.dispatchEvent(createTouchEvent('touchend', 500));
        liveBtn.click();
        vi.advanceTimersByTime(100);
      });

      expect(scrollToSpy).toHaveBeenCalledWith({ top: 2000, behavior: 'smooth' });
      expect(scrollEl.scrollTop).toBe(1400);

      // New push arrives within the 350ms window right after tap -> MUST still auto-follow (no self-unpin / no paused pill)
      scrollToSpy.mockClear();
      scrollHeight = 2080;
      view.rerender(
        <AppStoreProvider>
          <ArticleReader
            article={makeArticle(6)}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 2080, behavior: 'smooth' });
      expect(view.container.querySelector('[data-testid="live-paused-new-pushes-pill"]')).toBeNull();
    });

    it('preserves active touch across mobile pointercancel and clears stuck pointer state on window blur / contextmenu', () => {
      const imgUrl = 'https://i.imgur.com/touchcancel.jpg';
      const article = makeArticle(4, {
        lines: [{ segments: [{ type: 'image', url: imgUrl, originalUrl: imgUrl }] }],
        media: [{ id: 'm1', url: imgUrl, originalUrl: imgUrl, source: 'body' }],
      });

      const view = renderNode(
        <AppStoreProvider>
          <ArticleReader
            article={article}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );

      const articleEl = view.container.querySelector('article') as HTMLElement;
      const scrollEl = articleEl.parentElement as HTMLDivElement;
      const imgEl = view.container.querySelector<HTMLImageElement>('article img')!;
      const wrapperEl = imgEl.closest('div') as HTMLElement;

      let currentScrollTop = 1200;
      let wrapperHeight = 0;
      const wrapperContentTop = 200;

      Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
      Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, get: () => 3000 });
      Object.defineProperty(scrollEl, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = v;
        },
      });
      scrollEl.getBoundingClientRect = () =>
        ({ top: 56, bottom: 656, left: 0, right: 400, width: 400, height: 600, x: 0, y: 56, toJSON: () => ({}) }) as DOMRect;
      Object.defineProperty(wrapperEl, 'offsetHeight', {
        configurable: true,
        get: () => wrapperHeight,
      });
      wrapperEl.getBoundingClientRect = () => {
        const top = 56 + wrapperContentTop - currentScrollTop;
        return {
          top,
          bottom: top + wrapperHeight,
          left: 0,
          right: 400,
          width: 400,
          height: wrapperHeight,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      };

      // 1. Mobile touchstart followed by native-scroll pointercancel while finger stays down > 500ms:
      //    userInteractingRef must stay TRUE so image expansion does NOT mutate scrollTop.
      act(() => {
        scrollEl.dispatchEvent(createTouchEvent('touchstart', 200));
        const pc = new Event('pointercancel', { bubbles: true });
        Object.defineProperty(pc, 'pointerType', { value: 'touch' });
        scrollEl.dispatchEvent(pc);
        vi.advanceTimersByTime(600);
      });
      wrapperHeight = 300;
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(1200);

      // 2. window blur cleanly clears active touch/pointer state immediately -> compensation resumes
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      wrapperHeight = 450; // +150px
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(1350);

      // 3. Desktop primary pointerdown followed by contextmenu (without pointerup) clears cleanly -> not stuck true
      act(() => {
        const pd = new Event('pointerdown', { bubbles: true });
        Object.defineProperty(pd, 'pointerType', { value: 'mouse' });
        Object.defineProperty(pd, 'button', { value: 0 });
        scrollEl.dispatchEvent(pd);
        window.dispatchEvent(new Event('contextmenu'));
      });
      wrapperHeight = 550; // +100px
      act(() => {
        imgEl.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(1450);
    });

    it('omits content-visibility on push rows and OP inline replies so jumping to bottom and scrolling up causes zero scrollHeight drift, and cancels pending scroll-to-bottom on touch in non-Live mode (#54)', () => {
      const article = makeArticle(20);
      article.pushes[0] = { ...article.pushes[0], userId: 'same', tag: '推', ipDatetime: '12/28 19:00' };
      article.pushes[1] = {
        ...article.pushes[1],
        userId: 'same',
        tag: '→',
        ipDatetime: '12/28 19:00',
        inlineReplies: [{ segments: [{ type: 'text', text: '作者補充內容' }] }],
      };

      const view = renderNode(
        <AppStoreProvider>
          <ArticleReader
            article={article}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );

      const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
      const row2 = view.container.querySelector<HTMLElement>('#minptt-floor-2')!;
      const inlineReply = view.container.querySelector<HTMLElement>('[data-testid="inline-reply-2"]')!;
      expect(row1.style.contentVisibility).toBe('');
      expect(row1.style.containIntrinsicSize).toBe('');
      expect(row2.style.contentVisibility).toBe('');
      expect(row2.style.containIntrinsicSize).toBe('');
      expect(inlineReply.style.contentVisibility).toBe('');
      expect(inlineReply.style.containIntrinsicSize).toBe('');

      const articleEl = view.container.querySelector('article') as HTMLElement;
      const scrollEl = articleEl.parentElement as HTMLDivElement;
      const scrollToSpy = vi.fn();
      scrollEl.scrollTo = scrollToSpy;
      Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, get: () => 4000 });
      Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });

      const bottomBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('到底'),
      )!;
      expect(bottomBtn).toBeTruthy();

      // 1. Tapping 「到底」 followed immediately by touchstart cancels pending jump-to-bottom even outside Live mode
      act(() => {
        bottomBtn.click();
        scrollEl.dispatchEvent(createTouchEvent('touchstart', 300));
        vi.advanceTimersByTime(120);
      });
      expect(scrollToSpy).not.toHaveBeenCalled();

      // 2. Same when pressing PageUp/ArrowUp during the pending jump window
      act(() => {
        bottomBtn.click();
        scrollEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        vi.advanceTimersByTime(120);
      });
      expect(scrollToSpy).not.toHaveBeenCalled();

      // 3. Normal uninterrupted tap on 「到底」 (touchstart -> touchend -> click) jumps immediately when far (> 2.5x viewport)
      act(() => {
        bottomBtn.dispatchEvent(createTouchEvent('touchstart', 300));
        bottomBtn.dispatchEvent(createTouchEvent('touchend', 300));
        bottomBtn.click();
        vi.advanceTimersByTime(120);
      });
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 4000, behavior: 'auto' });
    });

    it('uses instant jump + ResizeObserver bottom settle on long threads, cancels immediately on upward scroll/touch, and preserves smooth scroll for short jumps', () => {
      const ro = installMockResizeObserver();
      try {
        const view = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={makeArticle(20)}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );

        const articleEl = view.container.querySelector('article') as HTMLElement;
        const scrollEl = articleEl.parentElement as HTMLDivElement;
        let scrollHeight = 8000;
        let currentScrollTop = 0;
        const scrollToSpy = vi.fn((opts?: ScrollToOptions | number) => {
          const target = typeof opts === 'number' ? opts : (opts?.top ?? 0);
          currentScrollTop = Math.max(0, Math.min(scrollHeight - 700, target));
        });
        Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 700 });
        Object.defineProperty(scrollEl, 'scrollHeight', {
          configurable: true,
          get: () => scrollHeight,
        });
        Object.defineProperty(scrollEl, 'scrollTop', {
          configurable: true,
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
        });
        scrollEl.scrollTo = scrollToSpy as typeof scrollEl.scrollTo;

        const bottomBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('到底'),
        )!;
        act(() => {
          bottomBtn.click();
          vi.advanceTimersByTime(80);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 8000, behavior: 'auto' });
        expect(currentScrollTop).toBe(7300);

        // Late layout growth (e.g. deferred push batch or lazy image decode) re-pins to the new true bottom
        scrollHeight = 9600;
        act(() => {
          ro.triggerFor(articleEl);
        });
        expect(currentScrollTop).toBe(8900);

        // Once the user scrolls upward (even without touchstart, e.g. scrollbar drag), settle stops and never yanks back
        currentScrollTop = 8500;
        act(() => {
          scrollEl.dispatchEvent(new Event('scroll'));
        });
        scrollHeight = 10400;
        act(() => {
          ro.triggerFor(articleEl);
          vi.advanceTimersByTime(1500);
        });
        expect(currentScrollTop).toBe(8500);

        // Short jump (<= 2.5x viewport) stays smooth and still re-targets if height grows during settle
        scrollHeight = 9600;
        currentScrollTop = 8400; // maxTop = 8900, distance = 500
        scrollToSpy.mockClear();
        act(() => {
          bottomBtn.click();
          vi.advanceTimersByTime(80);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 9600, behavior: 'smooth' });
        expect(currentScrollTop).toBe(8900);

        // Touch cancels active settle even before any upward scroll
        act(() => {
          scrollEl.dispatchEvent(createTouchEvent('touchstart', 300));
        });
        scrollHeight = 10100;
        act(() => {
          ro.triggerFor(articleEl);
          vi.advanceTimersByTime(1500);
        });
        expect(currentScrollTop).toBe(8900);
      } finally {
        ro.restore();
      }
    });

    it('forces instant jump when expanding pushes past INITIAL_PUSH_BATCH, anchors long-body jump to push section, and pauses above-viewport scroll compensation during smooth scroll', () => {
      const ro = installMockResizeObserver();
      try {
        const imgUrl = 'https://i.imgur.com/smooth-guard.jpg';
        const view = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={makeArticle(220, {
                lines: [{ segments: [{ type: 'image', url: imgUrl, originalUrl: imgUrl }] }],
                media: [{ id: 'm-guard', url: imgUrl, originalUrl: imgUrl, source: 'body' }],
              })}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );

        const articleEl = view.container.querySelector('article') as HTMLElement;
        const scrollEl = articleEl.parentElement as HTMLDivElement;
        const pushSection = view.container.querySelector('#minptt-pushes') as HTMLElement;
        let scrollHeight = 6000;
        let currentScrollTop = 0;
        let pushTop = 3200;
        const scrollToSpy = vi.fn((opts?: ScrollToOptions | number) => {
          const target = typeof opts === 'number' ? opts : (opts?.top ?? 0);
          currentScrollTop = Math.max(0, Math.min(scrollHeight - 600, target));
        });
        Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(scrollEl, 'scrollHeight', {
          configurable: true,
          get: () => scrollHeight,
        });
        Object.defineProperty(scrollEl, 'scrollTop', {
          configurable: true,
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
        });
        scrollEl.scrollTo = scrollToSpy as typeof scrollEl.scrollTo;
        Object.defineProperty(pushSection, 'offsetTop', {
          configurable: true,
          get: () => pushTop,
        });

        // 1. Long-body jump to push section (> 2.5x viewport) snaps directly and re-aligns when body grows
        const toPushesBtn = view.container.querySelector<HTMLButtonElement>(
          'button[title="跳至推文區 (g)"]',
        )!;
        act(() => {
          toPushesBtn.click();
        });
        expect(currentScrollTop).toBe(3192); // 3200 - 8 topPaddingPx
        pushTop = 3550;
        act(() => {
          ro.triggerFor(articleEl);
        });
        expect(currentScrollTop).toBe(3542);

        // 2. Short smooth jump-to-top pauses above-viewport image height compensation so the animation is never cancelled
        currentScrollTop = 800;
        const img = view.container.querySelector<HTMLImageElement>('img')!;
        const imgWrapper = img.closest('div') as HTMLElement;
        let imgHeight = 160;
        Object.defineProperty(imgWrapper, 'offsetHeight', {
          configurable: true,
          get: () => imgHeight,
        });
        imgWrapper.getBoundingClientRect = () =>
          ({
            top: -400,
            bottom: -400 + imgHeight,
            left: 0,
            right: 300,
            width: 300,
            height: imgHeight,
            x: 0,
            y: -400,
            toJSON: () => ({}),
          }) as DOMRect;
        scrollEl.getBoundingClientRect = () =>
          ({
            top: 0,
            bottom: 600,
            left: 0,
            right: 390,
            width: 390,
            height: 600,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect;
        const toTopBtn = view.container.querySelector<HTMLButtonElement>('button[title="回到頂部"]')!;
        scrollToSpy.mockClear();
        // Stub scrollTo without jumping synchronously to 0 to simulate mid-smooth-scroll
        scrollEl.scrollTo = vi.fn() as typeof scrollEl.scrollTo;
        act(() => {
          toTopBtn.click();
        });
        expect(scrollEl.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
        imgHeight = 420;
        Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 600 });
        Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 840 });
        act(() => {
          img.dispatchEvent(new Event('load'));
        });
        expect(currentScrollTop).toBe(800); // NOT bumped by +260 during smooth scroll

        // 3. Expanding 220 pushes past INITIAL_PUSH_BATCH (180) forces instant jump even if measured scrollHeight is tiny
        scrollEl.scrollTo = scrollToSpy as typeof scrollEl.scrollTo;
        scrollHeight = 1200;
        currentScrollTop = 200;
        scrollToSpy.mockClear();
        const bottomBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('到底'),
        )!;
        act(() => {
          bottomBtn.click();
          vi.advanceTimersByTime(80);
        });
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 1200, behavior: 'auto' });
      } finally {
        ro.restore();
      }
    });

    it('keeps bottom settle pinned across browser shrink-clamping and omits pt-safe on header More dialog', () => {
      const ro = installMockResizeObserver();
      try {
        const view = renderNode(
          <AppStoreProvider>
            <ArticleReader
              article={makeArticle(40)}
              loading={false}
              error={null}
              onRefresh={() => {}}
              onSearchInBoard={() => {}}
              onOpenLogin={() => {}}
            />
          </AppStoreProvider>,
        );

        const articleEl = view.container.querySelector('article') as HTMLElement;
        const scrollEl = articleEl.parentElement as HTMLDivElement;
        let scrollHeight = 6000;
        let currentScrollTop = 0;
        scrollEl.scrollTo = vi.fn((opts?: ScrollToOptions | number) => {
          const target = typeof opts === 'number' ? opts : (opts?.top ?? 0);
          currentScrollTop = Math.max(0, Math.min(scrollHeight - 600, target));
        }) as typeof scrollEl.scrollTo;
        Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(scrollEl, 'scrollHeight', {
          configurable: true,
          get: () => scrollHeight,
        });
        Object.defineProperty(scrollEl, 'scrollTop', {
          configurable: true,
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
        });

        const bottomBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('到底'),
        )!;
        act(() => {
          bottomBtn.click();
          vi.advanceTimersByTime(80);
        });
        expect(currentScrollTop).toBe(5400);

        // Simulate keyboard close / shorter image shrinking scrollHeight while browser clamps scrollTop
        scrollHeight = 5000;
        currentScrollTop = 4400;
        act(() => {
          scrollEl.dispatchEvent(new Event('scroll'));
          ro.triggerFor(articleEl);
        });

        // Subsequent growth should still snap to the new bottom because shrink-clamp did not cancel settle
        scrollHeight = 6400;
        act(() => {
          ro.triggerFor(articleEl);
        });
        expect(currentScrollTop).toBe(5800);

        // Header More dialog must omit pt-safe/pl-safe/pr-safe so Tailwind v4 @utility doesn't clobber pt-[calc(...)]
        const headerMoreBtn = view.container.querySelector<HTMLButtonElement>(
          '[data-testid="reader-header-more"]',
        )!;
        act(() => {
          headerMoreBtn.click();
        });
        const headerDialog = view.container.querySelector<HTMLElement>(
          '[role="dialog"][data-anchor="header"]',
        )!;
        expect(headerDialog).not.toBeNull();
        expect(headerDialog.classList.contains('pt-safe')).toBe(false);
        expect(headerDialog.classList.contains('pl-safe')).toBe(false);
        expect(headerDialog.classList.contains('pr-safe')).toBe(false);

        act(() => {
          headerDialog.click();
        });

        // Bottom More dialog retains safe-area padding utilities
        const bottomMoreBtn = view.container.querySelector<HTMLButtonElement>(
          '[data-testid="reader-bottom-more"]',
        )!;
        act(() => {
          bottomMoreBtn.click();
        });
        const bottomDialog = view.container.querySelector<HTMLElement>(
          '[role="dialog"][data-anchor="bottom"]',
        )!;
        expect(bottomDialog).not.toBeNull();
        expect(bottomDialog.classList.contains('pt-safe')).toBe(true);
        expect(bottomDialog.classList.contains('pl-safe')).toBe(true);
        expect(bottomDialog.classList.contains('pr-safe')).toBe(true);
      } finally {
        ro.restore();
      }
    });
  });
});

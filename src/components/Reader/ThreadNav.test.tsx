// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary, BbsAuthStatus, BoardPageResponse } from '../../../shared/types';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';
import { invalidateBoardPageCache } from '../../lib/boardPageCache';
import { clearThreadNavCache } from '../../lib/threadNav';

const mocks = vi.hoisted(() => ({
  fetchBoardPage: vi.fn<(...args: unknown[]) => Promise<BoardPageResponse>>(),
  bbsSnapshot: {
    status: 'logged_out' as BbsAuthStatus,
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

vi.mock('../../api/pttApi', async () => {
  const actual = await vi.importActual<typeof import('../../api/pttApi')>('../../api/pttApi');
  return {
    ...actual,
    fetchBoardPage: (...args: unknown[]) => mocks.fetchBoardPage(...args),
  };
});

vi.mock('../../api/linkPreview', () => ({
  getCachedLinkPreview: () => undefined,
  fetchLinkPreview: async () => null,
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
  isDemoMode: () => false,
  DEMO_APP_DOWNLOAD_URL: 'https://github.com/example/minptt/releases',
}));

import { AppStoreProvider, useAppStoreActions } from '../../store/useAppStore';
import { ArticleReader, type ArticlePreviewMeta } from './ArticleReader';
import { useArticleThreadNav } from './useArticleThreadNav';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSummary(id: string, overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    id,
    board: 'MobileComm',
    title: 'Re: [討論] 大家換機怎麼轉資料',
    category: '討論',
    cleanTitle: '[討論] 大家換機怎麼轉資料',
    isReply: true,
    author: 'linwei',
    date: '01/01',
    pushRaw: '42',
    pushScore: 42,
    url: `https://www.ptt.cc/bbs/MobileComm/${id}.html`,
    aid: '#1hCFuM_2',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeDetail(id: string, overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id,
    board: 'MobileComm',
    aid: '#1hCFuM_2',
    author: 'linwei (林威)',
    authorId: 'linwei',
    title: 'Re: [討論] 大家換機怎麼轉資料',
    category: '討論',
    cleanTitle: '[討論] 大家換機怎麼轉資料',
    date: 'Fri Jan 01 10:08:00 2027',
    url: `https://www.ptt.cc/bbs/MobileComm/${id}.html`,
    lines: [],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    ...overrides,
  };
}

function touch(el: EventTarget, type: 'touchstart' | 'touchmove' | 'touchend', x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
  const list = type === 'touchend' ? [] : [{ clientX: x, clientY: y }];
  Object.defineProperty(ev, 'touches', { value: list });
  Object.defineProperty(ev, 'changedTouches', { value: [{ clientX: x, clientY: y }] });
  el.dispatchEvent(ev);
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe('ArticleReader same-title thread navigation (Issue #90)', () => {
  const originalInnerWidth = window.innerWidth;
  let activeRoot: Root | null = null;
  let activeContainer: HTMLDivElement | null = null;

  beforeEach(() => {
    clearThreadNavCache();
    clearAllBackHandlers();
    mocks.fetchBoardPage.mockReset();
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
      },
    });
  });

  afterEach(() => {
    if (activeRoot) {
      act(() => activeRoot!.unmount());
      activeRoot = null;
    }
    if (activeContainer) {
      activeContainer.remove();
      activeContainer = null;
    }
    clearThreadNavCache();
    clearAllBackHandlers();
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    });
  });

  function mountReader(initialProps: {
    article: ArticleDetail | null;
    preview?: ArticlePreviewMeta | null;
    loading?: boolean;
    requiresOver18?: boolean;
    isVisible?: boolean;
    showBackButton?: boolean;
    sameThreadArticles?: readonly ArticleSummary[];
    onConfirmOver18?: () => void;
    onBack?: () => void;
    onSearchInBoard?: (query: string, board?: string) => void;
    onSwitchArticleInReader?: (
      board: string,
      articleId: string,
      meta?: { title?: string; author?: string; date?: string },
    ) => void;
    onNotify?: (kind: 'ok' | 'err', text: string) => void;
  }) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeContainer = container;
    activeRoot = root;

    const onBack = vi.fn();
    const onConfirmOver18 = vi.fn();
    const onSearchInBoard = vi.fn();
    const onSwitchArticleInReader = vi.fn();
    const onNotify = vi.fn();
    let capturedActions!: ReturnType<typeof useAppStoreActions>;
    function StoreActionsProbe() {
      capturedActions = useAppStoreActions();
      return null;
    }
    const defaults = {
      error: null,
      loading: false,
      requiresOver18: false,
      isVisible: true,
      showBackButton: true,
      preferCompactDock: true,
      onRefresh: vi.fn(),
      onOpenLogin: vi.fn(),
      onConfirmOver18,
      onBack,
      onSearchInBoard,
      onSwitchArticleInReader,
      onNotify,
    };
    let current = { ...defaults, ...initialProps };

    const renderNode = () =>
      React.createElement(
        AppStoreProvider,
        null,
        React.createElement(StoreActionsProbe),
        React.createElement(ArticleReader, current),
      );

    act(() => {
      root.render(renderNode());
    });

    return {
      container,
      actions: () => capturedActions,
      spies: {
        onBack,
        onConfirmOver18,
        onSearchInBoard,
        onSwitchArticleInReader,
        onNotify,
      },
      rerender(patch: Partial<typeof initialProps>) {
        current = { ...current, ...patch };
        act(() => {
          root.render(renderNode());
        });
      },
    };
  }

  it('triggers zero background requests on mount, hydrates lazily on chip tap, caches, and switches via origin-preserving callback', async () => {
    const a1 = makeSummary('M.1798700100.A.001', {
      isReply: false,
      author: 'smallkai',
      pushRaw: '爆',
      pushScore: 100,
      aid: '#1hCFuM_1',
    });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'linwei', aid: '#1hCFuM_2' });
    const a3 = makeSummary('M.1798700300.A.003', { author: 'yuchen', aid: '#1hCFuM_3' });

    let resolveFetch!: (res: BoardPageResponse) => void;
    mocks.fetchBoardPage.mockImplementationOnce(
      () => new Promise<BoardPageResponse>((r) => { resolveFetch = r; }),
    );

    const view = mountReader({
      article: makeDetail(a2.id),
      sameThreadArticles: [a3, a2],
    });

    // Zero fetch on mount
    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();
    const chip = view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.textContent).toContain('同標題');

    // Open sheet: instant seeded rows visible before network resolves
    act(() => {
      chip.click();
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);
    expect(mocks.fetchBoardPage).toHaveBeenCalledWith(
      expect.objectContaining({
        board: 'MobileComm',
        page: 1,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        over18: false,
      }),
    );
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeTruthy();
    expect(view.container.querySelector(`[data-testid="thread-sheet-row-${a2.id}"]`)).toBeTruthy();

    // Hydrate from PTT search (newest-first -> rendered oldest-first)
    await act(async () => {
      resolveFetch({
        board: 'MobileComm',
        page: 1,
        prevPage: null,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a3, a2, a1],
        pinnedArticles: [],
      });
      await flushMicrotasks();
    });

    const rows = Array.from(view.container.querySelectorAll('[data-testid^="thread-sheet-row-"]'));
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      `thread-sheet-row-${a1.id}`,
      `thread-sheet-row-${a2.id}`,
      `thread-sheet-row-${a3.id}`,
    ]);
    expect(rows[0].textContent).toContain('#1');
    expect(rows[0].textContent).toContain('原文');
    expect(rows[1].getAttribute('data-thread-current')).toBe('true');
    expect(view.container.querySelector('[data-testid="thread-sheet-count"]')?.textContent).toBe('2 / 3');

    // Click row 3 -> origin-preserving switch, NOT onSearchInBoard
    act(() => {
      (rows[2] as HTMLButtonElement).click();
    });
    expect(view.spies.onSearchInBoard).not.toHaveBeenCalled();
    expect(view.spies.onSwitchArticleInReader).toHaveBeenCalledWith(
      'MobileComm',
      a3.id,
      { title: a3.title, author: a3.author, date: a3.date },
    );
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();

    // Intermediate pre-effect commit (article === null, loading === false, preview already updated)
    // followed by loading === true must NOT wipe the thread session once loading starts.
    const nextPreview = {
      board: 'MobileComm',
      id: a3.id,
      title: a3.title,
      author: a3.author,
      date: a3.date,
    };
    view.rerender({ article: null, loading: false, preview: nextPreview });
    view.rerender({ article: null, loading: true, preview: nextPreview });
    expect(view.container.querySelector('[data-testid="thread-nav-capsule"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="thread-capsule-count"]')?.textContent).toBe('3 / 3');

    // Once article 3 resolves, capsule remains and next is disabled at newest
    view.rerender({
      article: makeDetail(a3.id, { author: 'yuchen (宇辰)', authorId: 'yuchen', aid: '#1hCFuM_3' }),
      loading: false,
    });
    expect(view.container.querySelector('[data-testid="reader-thread-chip"]')?.textContent).toContain('3/3');
    const nextBtn = view.container.querySelector('[data-testid="thread-capsule-next"]') as HTMLButtonElement;
    expect(nextBtn.disabled).toBe(true);

    // Reopening the sheet reuses 3-min cache (still 1 fetch)
    act(() => {
      (view.container.querySelector('[data-testid="thread-capsule-open"]') as HTMLButtonElement).click();
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);

    // Unrelated article clears thread session & capsule
    view.rerender({
      article: makeDetail('M.1798799999.A.999', {
        title: '[情報] 完全無關的新文章',
        cleanTitle: '[情報] 完全無關的新文章',
      }),
      sameThreadArticles: [],
    });
    expect(view.container.querySelector('[data-testid="thread-nav-capsule"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="reader-thread-chip"]')).toBeNull();
  });

  it('opens sheet on inner-left swipe, ignores far-right 36px OS edge, and lets right-swipe trigger onBack', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op' });
    mocks.fetchBoardPage.mockResolvedValue({
      board: 'MobileComm',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a1],
      pinnedArticles: [],
    });

    const view = mountReader({
      article: makeDetail(a1.id, {
        title: '[討論] 大家換機怎麼轉資料',
        author: 'op',
        authorId: 'op',
      }),
    });
    const articleEl = view.container.querySelector('article')!;

    // 1. Far-right edge (x = 376 -> 280): ignored
    act(() => {
      touch(articleEl, 'touchstart', 376, 260);
      touch(articleEl, 'touchmove', 280, 260);
      touch(articleEl, 'touchend', 280, 260);
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();

    // 2. Inner-left swipe (x = 310 -> 210): arms peek pill imperatively & opens sheet
    act(() => {
      touch(articleEl, 'touchstart', 310, 260);
      touch(articleEl, 'touchmove', 230, 260);
    });
    const peek = view.container.querySelector('[data-testid="thread-swipe-peek-pill"]') as HTMLDivElement;
    expect(peek.dataset.armed).toBe('true');

    await act(async () => {
      touch(articleEl, 'touchend', 210, 260);
      await flushMicrotasks();
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeTruthy();

    // 3. LIFO Android back dismisses the sheet instead of calling onBack
    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();
    expect(view.spies.onBack).not.toHaveBeenCalled();

    // 4. Right-swipe back works unimpeded
    act(() => {
      touch(articleEl, 'touchstart', 80, 260);
      touch(articleEl, 'touchmove', 110, 260);
      touch(articleEl, 'touchmove', 280, 260);
      touch(articleEl, 'touchend', 280, 260);
    });
    expect(view.spies.onBack).toHaveBeenCalledTimes(1);
  });

  it('supports [, ], = keyboard shortcuts (including direct oldestPage jump), Escape dismiss, dock links, and hides thread entry on bare category titles', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op', aid: '#1hCFuM_1' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'linwei', aid: '#1hCFuM_2' });
    const a3 = makeSummary('M.1798700300.A.003', { author: 'yuchen', aid: '#1hCFuM_3' });

    mocks.fetchBoardPage
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 1,
        prevPage: 2,
        nextPage: null,
        oldestPage: 4,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a3, a2],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 4,
        prevPage: null,
        nextPage: 3,
        oldestPage: 4,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a1],
        pinnedArticles: [],
      });

    const view = mountReader({ article: makeDetail(a3.id, { author: 'yuchen', authorId: 'yuchen' }) });

    // `]` at newest triggers lazy fetch & boundary toast
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(view.spies.onNotify).toHaveBeenCalledWith('ok', '已是此討論串最新一篇');

    // `=` jumps directly to oldestPage (page 4) in 1 request instead of scanning 2 and 3
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(2);
    expect(mocks.fetchBoardPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 4 }),
    );
    expect(view.spies.onSwitchArticleInReader).toHaveBeenCalledWith(
      'MobileComm',
      a1.id,
      expect.objectContaining({ author: 'op' }),
    );

    // Inside textarea, `[` is ignored
    const textarea = view.container.querySelector('textarea')!;
    view.spies.onSwitchArticleInReader.mockClear();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }));
    });
    expect(view.spies.onSwitchArticleInReader).not.toHaveBeenCalled();

    // Open sheet, verify gap marker, search-author & Escape dismiss
    act(() => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
    });
    expect(view.container.querySelector('[data-testid="thread-sheet-load-gap"]')?.textContent).toContain('2 頁');
    act(() => {
      (view.container.querySelector('[data-testid="thread-sheet-search-author"]') as HTMLButtonElement).click();
    });
    expect(view.spies.onSearchInBoard).toHaveBeenCalledWith('author:yuchen', 'MobileComm');

    act(() => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();

    // Bare category title `[公告]` hides chip and `⋯` thread item
    view.rerender({
      article: makeDetail('M.1798700999.A.999', {
        title: '[公告]',
        cleanTitle: '[公告]',
        category: '公告',
      }),
    });
    expect(view.container.querySelector('[data-testid="reader-thread-chip"]')).toBeNull();
    act(() => {
      (view.container.querySelector('[data-testid="reader-bottom-more"]') as HTMLButtonElement).click();
    });
    expect(view.container.querySelector('[data-testid="reader-more-thread"]')).toBeNull();
  });

  it('plays directional slide classes once (preview -> settle), suppresses left-swipe in boardMode, resets on hide, and handles ⋯ entry & single-post toast', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op', aid: '#1hCFuM_1' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'linwei', aid: '#1hCFuM_2' });
    mocks.fetchBoardPage.mockResolvedValue({
      board: 'MobileComm',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a2, a1],
      pinnedArticles: [],
    });

    const view = mountReader({
      article: makeDetail(a1.id, { title: '[討論] 大家換機怎麼轉資料', author: 'op', authorId: 'op' }),
    });

    // Open via ⋯ -> 同標題討論串
    act(() => {
      (view.container.querySelector('[data-testid="reader-bottom-more"]') as HTMLButtonElement).click();
    });
    const moreThreadBtn = view.container.querySelector('[data-testid="reader-more-thread"]') as HTMLButtonElement;
    expect(moreThreadBtn?.textContent).toContain('同標題討論串');
    await act(async () => {
      moreThreadBtn.click();
      await flushMicrotasks();
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeTruthy();

    // 在看板開啟搜尋 escape hatch
    act(() => {
      (view.container.querySelector('[data-testid="thread-sheet-open-board-search"]') as HTMLButtonElement).click();
    });
    expect(view.spies.onSearchInBoard).toHaveBeenCalledWith('thread:[討論] 大家換機怎麼轉資料', 'MobileComm');

    // Step next -> preview gets enter-next, arrival gets body-settle (no double-slide)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    view.rerender({
      article: null,
      loading: true,
      preview: { board: 'MobileComm', id: a2.id, title: a2.title, author: a2.author, date: a2.date },
    });
    const previewWrap = view.container.querySelector('[data-testid="reader-loading-preview"]')?.parentElement;
    expect(previewWrap?.classList.contains('minptt-thread-enter-next')).toBe(true);

    view.rerender({ article: makeDetail(a2.id), loading: false });
    const articleNode = view.container.querySelector('article')!;
    expect(articleNode.classList.contains('minptt-thread-body-settle')).toBe(true);

    // Cached step prev directly updates article -> enter-prev
    act(() => {
      (view.container.querySelector('[data-testid="thread-capsule-prev"]') as HTMLButtonElement).click();
    });
    view.rerender({
      article: makeDetail(a1.id, { title: '[討論] 大家換機怎麼轉資料', author: 'op', authorId: 'op' }),
    });
    expect(view.container.querySelector('article')?.classList.contains('minptt-thread-enter-prev')).toBe(true);

    // Switch to 80-col board mode -> left-swipe is suppressed
    act(() => {
      (view.container.querySelector('[data-testid="thread-capsule-dismiss"]') as HTMLButtonElement).click();
      (view.container.querySelector('[data-testid="reader-mode-board"]') as HTMLButtonElement).click();
    });
    expect(view.container.querySelector('[data-testid="thread-nav-capsule"]')).toBeNull();
    act(() => {
      const el = view.container.querySelector('article')!;
      touch(el, 'touchstart', 300, 240);
      touch(el, 'touchmove', 180, 240);
      touch(el, 'touchend', 180, 240);
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();

    // Hiding Reader clears thread session
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="thread-nav-capsule"]')).toBeTruthy();
    view.rerender({ isVisible: false });
    view.rerender({ isVisible: true });
    expect(view.container.querySelector('[data-testid="thread-nav-capsule"]')).toBeNull();
  });

  it('respects over18Confirmed, renders 18+ notice instead of empty hint, suppresses refresh toast, and closes on requiresOver18 prop', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op', board: 'Gossiping' });
    mocks.fetchBoardPage.mockResolvedValueOnce({
      board: 'Gossiping',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [],
      pinnedArticles: [],
      requiresOver18: true,
    });

    const view = mountReader({
      article: makeDetail(a1.id, { board: 'Gossiping', title: 'Re: [討論] 大家換機怎麼轉資料' }),
    });

    await act(async () => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
      await flushMicrotasks();
    });
    expect(mocks.fetchBoardPage).toHaveBeenLastCalledWith(expect.objectContaining({ over18: false }));
    expect(view.container.querySelector('[data-testid="thread-sheet-over18"]')).toBeTruthy();
    expect(view.container.textContent).not.toContain('目前查無同標題討論串文章');

    // Refresh while still gated must not emit "已更新討論串" toast
    mocks.fetchBoardPage.mockResolvedValueOnce({
      board: 'Gossiping',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [],
      pinnedArticles: [],
      requiresOver18: true,
    });
    await act(async () => {
      (view.container.querySelector('[data-testid="thread-sheet-refresh"]') as HTMLButtonElement).click();
      await flushMicrotasks();
    });
    expect(view.spies.onNotify).not.toHaveBeenCalledWith('ok', expect.stringContaining('已更新討論串'));

    // Confirming over18 triggers onConfirmOver18 and updating store passes over18: true
    act(() => {
      (view.container.querySelector('[data-testid="thread-sheet-confirm-over18"]') as HTMLButtonElement).click();
    });
    expect(view.spies.onConfirmOver18).toHaveBeenCalledTimes(1);

    mocks.fetchBoardPage.mockResolvedValueOnce({
      board: 'Gossiping',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a1],
      pinnedArticles: [],
    });
    await act(async () => {
      view.actions().updateSettings({ over18Confirmed: true });
      await flushMicrotasks();
    });
    expect(mocks.fetchBoardPage).toHaveBeenLastCalledWith(expect.objectContaining({ over18: true }));
    expect(view.container.querySelector(`[data-testid="thread-sheet-row-${a1.id}"]`)).toBeTruthy();

    // Switching requiresOver18 prop to true closes the sheet immediately
    view.rerender({ requiresOver18: true });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();
  });

  it('filters blocked authors and hidden articles from sheet rows and keyboard stepping without dropping non-blocked replies', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'troll' });
    const a3 = makeSummary('M.1798700300.A.003', { author: 'alice' });
    const a4 = makeSummary('M.1798700400.A.004', { author: 'bob' });

    mocks.fetchBoardPage.mockResolvedValueOnce({
      board: 'MobileComm',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a4, a3, a2, a1],
      pinnedArticles: [],
    });

    const view = mountReader({
      article: makeDetail(a1.id, { title: 'Re: [討論] 大家換機怎麼轉資料', author: 'op', authorId: 'op' }),
    });
    act(() => {
      view.actions().addBlockedAuthor('troll');
      view.actions().hideArticle('MobileComm', a3.id);
    });

    // `]` from a1 skips blocked a2 and hidden a3, landing directly on a4
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(view.spies.onSwitchArticleInReader).toHaveBeenCalledWith(
      'MobileComm',
      a4.id,
      expect.objectContaining({ author: 'bob' }),
    );
    expect(view.container.querySelector('[data-testid="reader-thread-chip"]')?.textContent).toContain('1/2');
  });

  it('cancels in-flight stepThread on article switch, caps combined scan to 3 pages (skipping locate for =), ignores repeat/IME/unverified-preview keys, and keeps sheet open on preview resolve', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'u2' });
    const a3 = makeSummary('M.1798700300.A.003', { author: 'u3' });

    // Unverified preview without active snapshot ignores keyboard shortcut
    const view = mountReader({
      article: null,
      loading: true,
      preview: { board: 'MobileComm', id: a2.id, title: a2.title, author: a2.author, date: a2.date },
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }));
    });
    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();

    // Switch to full article a2; repeat and IME keyCode 229 are ignored
    view.rerender({ article: makeDetail(a2.id), loading: false });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', repeat: true, bubbles: true, cancelable: true }));
      const imeEv = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true });
      Object.defineProperty(imeEv, 'keyCode', { value: 229 });
      window.dispatchEvent(imeEv);
    });
    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();

    // Start in-flight stepThread on a2, then switch to unrelated article -> aborted & no navigation
    let resolvePending!: (v: BoardPageResponse) => void;
    mocks.fetchBoardPage.mockImplementationOnce(
      () => new Promise<BoardPageResponse>((r) => { resolvePending = r; }),
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);
    view.rerender({
      article: makeDetail('M.1798799999.A.999', {
        title: '[情報] 另一篇',
        cleanTitle: '[情報] 另一篇',
      }),
    });
    await act(async () => {
      resolvePending({
        board: 'MobileComm',
        page: 1,
        prevPage: null,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a3, a2, a1],
        pinnedArticles: [],
      });
      await flushMicrotasks();
    });
    expect(view.spies.onSwitchArticleInReader).not.toHaveBeenCalled();

    // `=` on a long thread without oldestPage makes at most 3 fetches total and skips locate scan when oldestPage is known
    clearThreadNavCache();
    mocks.fetchBoardPage.mockReset();
    const oldPost = makeSummary('M.1798600001.A.001', { isReply: false, author: 'first_op' });
    mocks.fetchBoardPage
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 1,
        prevPage: 2,
        nextPage: null,
        oldestPage: 10,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a3],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 10,
        prevPage: null,
        nextPage: 9,
        oldestPage: 10,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [oldPost],
        pinnedArticles: [],
      });
    // Current article `a2` is NOT on page 1, yet `=` skips scanning pages 2–3 and jumps straight to page 10 (2 requests total)
    view.rerender({ article: makeDetail(a2.id) });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(2);
    expect(mocks.fetchBoardPage.mock.calls.map((c) => (c[0] as { page: number }).page)).toEqual([1, 10]);

    // Opening the sheet while preview is loading stays open once preview resolves to the matching article, and blurs active input
    view.rerender({
      article: null,
      loading: true,
      preview: { board: 'MobileComm', id: oldPost.id, title: oldPost.title, author: oldPost.author, date: oldPost.date },
    });
    const probeInput = document.createElement('input');
    document.body.appendChild(probeInput);
    probeInput.focus();
    const blurSpy = vi.spyOn(probeInput, 'blur');
    act(() => {
      (view.container.querySelector('[data-testid="thread-capsule-open"]') as HTMLButtonElement).click();
    });
    expect(blurSpy).toHaveBeenCalled();
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeTruthy();
    view.rerender({ article: makeDetail(oldPost.id, { author: 'first_op', authorId: 'first_op' }), loading: false });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeTruthy();
    probeInput.remove();
  });

  it('preserves ThreadNavSheet scrollTop when loading an older page, caps unhinted = scan at 3 pages, and preserves loading on reopen during refresh', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'u2' });
    const a3 = makeSummary('M.1798700300.A.003', { author: 'u3' });
    const a4 = makeSummary('M.1798700400.A.004', { author: 'u4' });
    mocks.fetchBoardPage
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 1,
        prevPage: 2,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a4],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 2,
        prevPage: 3,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a3],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 3,
        prevPage: 4,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a2],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 4,
        prevPage: null,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a1],
        pinnedArticles: [],
      });

    const view = mountReader({ article: makeDetail(a4.id) });
    const chSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
    const shSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
    const otSpy = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(450);
    const ohSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50);

    try {
      // Unhinted `=` scan stops at 3 total requests (pages 1, 2, 3) and opens sheet
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true }));
        await flushMicrotasks(8);
      });
      expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(3);
      const listEl = view.container.querySelector('[data-testid="thread-sheet-list"]') as HTMLDivElement;
      expect(listEl).toBeTruthy();
      // Initial centering ran once (450 - (200 - 50) / 2 = 375)
      expect(listEl.scrollTop).toBe(375);

      // User scrolls to top to tap "載入較舊的回文" -> loading page 4 must preserve scrollTop
      listEl.scrollTop = 18;
      await act(async () => {
        (view.container.querySelector('[data-testid="thread-sheet-load-older"]') as HTMLButtonElement).click();
        await flushMicrotasks();
      });
      expect(view.container.querySelector(`[data-testid="thread-sheet-row-${a1.id}"]`)).toBeTruthy();
      expect(listEl.scrollTop).toBe(18);

      // Trigger refresh, close sheet, reopen while refresh is in flight -> refresh button stays disabled/loading
      mocks.fetchBoardPage.mockImplementationOnce(() => new Promise<BoardPageResponse>(() => {}));
      act(() => {
        (view.container.querySelector('[data-testid="thread-sheet-refresh"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="thread-sheet-close"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
      });
      const refreshBtn = view.container.querySelector('[data-testid="thread-sheet-refresh"]') as HTMLButtonElement;
      expect(refreshBtn.disabled).toBe(true);
    } finally {
      chSpy.mockRestore();
      shSpy.mockRestore();
      otSpy.mockRestore();
      ohSpy.mockRestore();
    }
  });

  it('clears threadLoadingPage when opening sheet cancels an in-flight stepThread, re-hydrates from page 1 after invalidation, and keeps first (=) enabled when visible items are empty above unloaded older pages', async () => {
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'u2' });
    const a3 = makeSummary('M.1798700300.A.003', { author: 'troll' });
    const a4 = makeSummary('M.1798700400.A.004', { author: 'u4' });

    // 1. Page 1 hydrated without a1; `=` starts fetching page 4 (`threadLoadingPage = 4`);
    //    opening sheet cancels stepThread and MUST clear threadLoadingPage so controls don't deadlock.
    let resolvePage4!: (v: BoardPageResponse) => void;
    mocks.fetchBoardPage
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 1,
        prevPage: 2,
        nextPage: null,
        oldestPage: 4,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a4],
        pinnedArticles: [],
      })
      .mockImplementationOnce(
        () => new Promise<BoardPageResponse>((r) => { resolvePage4 = r; }),
      )
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 2,
        prevPage: null,
        nextPage: 1,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a2, a1],
        pinnedArticles: [],
      });

    // Hydrate page 1 into cache first (so stepThread('first') immediately jumps to page 4)
    const view = mountReader({ article: makeDetail(a2.id, { author: 'u2', authorId: 'u2' }) });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true }));
      await flushMicrotasks(2);
    });
    // Now stepThread is waiting on page 4 with threadLoadingPage = 4; open sheet to cancel it
    await act(async () => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
      await flushMicrotasks(6);
    });
    resolvePage4({
      board: 'MobileComm',
      page: 4,
      prevPage: null,
      nextPage: 3,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a1],
      pinnedArticles: [],
    });
    await act(async () => {
      await flushMicrotasks(4);
    });
    const refreshBtn = view.container.querySelector('[data-testid="thread-sheet-refresh"]') as HTMLButtonElement;
    expect(refreshBtn.disabled).toBe(false);

    // 2. When page 1 only contains blocked/hidden articles while older pages remain,
    //    do not show "目前查無同標題討論串文章" and keep `第一篇` enabled.
    clearThreadNavCache();
    mocks.fetchBoardPage.mockReset();
    mocks.fetchBoardPage
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 1,
        prevPage: 2,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a3],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 2,
        prevPage: 3,
        nextPage: 1,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [makeSummary('M.1798700290.A.003', { author: 'troll' })],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 3,
        prevPage: 4,
        nextPage: 2,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [makeSummary('M.1798700280.A.003', { author: 'troll' })],
        pinnedArticles: [],
      })
      .mockResolvedValueOnce({
        board: 'MobileComm',
        page: 1,
        prevPage: null,
        nextPage: null,
        query: 'thread:[討論] 大家換機怎麼轉資料',
        articles: [a4, a1],
        pinnedArticles: [],
      });
    act(() => {
      view.actions().addBlockedAuthor('troll');
      (view.container.querySelector('[data-testid="thread-sheet-close"]') as HTMLButtonElement).click();
    });
    invalidateBoardPageCache('MobileComm');
    await act(async () => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
      await flushMicrotasks(4);
    });
    expect(view.container.textContent).not.toContain('目前查無同標題討論串文章');
    const firstBtn = view.container.querySelector('[data-testid="thread-sheet-first"]') as HTMLButtonElement;
    expect(firstBtn.disabled).toBe(false);

    // 3. Clicking load-older after board cache invalidation re-hydrates from page 1 instead of fetching orphan page 2
    invalidateBoardPageCache('MobileComm');
    await act(async () => {
      (view.container.querySelector('[data-testid="thread-sheet-load-older"]') as HTMLButtonElement).click();
      await flushMicrotasks(4);
    });
    expect(mocks.fetchBoardPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, refresh: true }));
    expect(view.container.querySelector(`[data-testid="thread-sheet-row-${a4.id}"]`)).toBeTruthy();

    // 4. Reopening the sheet after mid-flight board invalidation cancels the stale-epoch hydrate and starts a fresh fetch
    let resolveStaleHydrate!: (v: BoardPageResponse) => void;
    mocks.fetchBoardPage.mockImplementationOnce(
      () => new Promise<BoardPageResponse>((r) => { resolveStaleHydrate = r; }),
    );
    mocks.fetchBoardPage.mockResolvedValueOnce({
      board: 'MobileComm',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a4, a2, a1],
      pinnedArticles: [],
    });
    const callsBeforeStale = mocks.fetchBoardPage.mock.calls.length;
    act(() => {
      (view.container.querySelector('[data-testid="thread-sheet-refresh"]') as HTMLButtonElement).click();
    });
    act(() => {
      (view.container.querySelector('[data-testid="thread-sheet-close"]') as HTMLButtonElement).click();
    });
    invalidateBoardPageCache('MobileComm');
    await act(async () => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
      await flushMicrotasks(4);
    });
    expect(mocks.fetchBoardPage.mock.calls.length).toBe(callsBeforeStale + 2);
    resolveStaleHydrate({
      board: 'MobileComm',
      page: 1,
      prevPage: null,
      nextPage: null,
      query: 'thread:[討論] 大家換機怎麼轉資料',
      articles: [a4],
      pinnedArticles: [],
    });
    await act(async () => {
      await flushMicrotasks(4);
    });
    expect(view.container.querySelector(`[data-testid="thread-sheet-row-${a1.id}"]`)).toBeTruthy();

    // 5. Hiding the current article closes the sheet and omits reader-more-thread on desktop More menu
    view.rerender({ article: makeDetail(a2.id, { author: 'u2', authorId: 'u2' }), preferCompactDock: false } as never);
    act(() => {
      view.actions().hideArticle('MobileComm', a2.id);
    });
    expect(view.container.querySelector('[data-testid="reader-thread-sheet"]')).toBeNull();
    const headerMore = view.container.querySelector('[data-testid="reader-header-more"]') as HTMLButtonElement | null;
    expect(headerMore).toBeTruthy();
    act(() => headerMore!.click());
    expect(view.container.querySelector('[data-testid="reader-more-thread"]')).toBeNull();

    // 6. Two consecutive mid-flight board invalidations clear the unhydrated seed and surface an inline retry prompt
    clearThreadNavCache();
    mocks.fetchBoardPage.mockReset();
    mocks.fetchBoardPage
      .mockImplementationOnce(async () => {
        invalidateBoardPageCache('MobileComm');
        return {
          board: 'MobileComm',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: 'thread:[討論] 大家換機怎麼轉資料',
          articles: [a4],
          pinnedArticles: [],
        };
      })
      .mockImplementationOnce(async () => {
        invalidateBoardPageCache('MobileComm');
        return {
          board: 'MobileComm',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: 'thread:[討論] 大家換機怎麼轉資料',
          articles: [a4],
          pinnedArticles: [],
        };
      });
    view.rerender({ article: makeDetail(a4.id, { author: 'u4', authorId: 'u4' }), sameThreadArticles: [a4] });
    await act(async () => {
      (view.container.querySelector('[data-testid="reader-thread-chip"]') as HTMLButtonElement).click();
      await flushMicrotasks(16);
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('[data-testid="thread-sheet-retry-empty"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="thread-sheet-count"]')?.textContent).toBe('0 篇');

    // 7. Non-discrete batched openThreadSheet() settles both stale fetches before React commits the
    //    seeded snapshot (snapshotRef.current is still null), verifying the functional updater clears it.
    clearThreadNavCache();
    mocks.fetchBoardPage.mockReset();
    mocks.fetchBoardPage
      .mockImplementationOnce(async () => {
        invalidateBoardPageCache('MobileComm');
        return {
          board: 'MobileComm',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: 'thread:[討論] 大家換機怎麼轉資料',
          articles: [a4],
          pinnedArticles: [],
        };
      })
      .mockImplementationOnce(async () => {
        invalidateBoardPageCache('MobileComm');
        return {
          board: 'MobileComm',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: 'thread:[討論] 大家換機怎麼轉資料',
          articles: [a4],
          pinnedArticles: [],
        };
      });
    let hookApi!: ReturnType<typeof useArticleThreadNav>;
    const detail4 = makeDetail(a4.id, { author: 'u4', authorId: 'u4' });
    const seed4 = [a4];
    const noop = () => {};
    function HookHarness() {
      hookApi = useArticleThreadNav({
        article: detail4,
        loading: false,
        isVisible: true,
        boardMode: false,
        requiresOver18: false,
        over18Confirmed: false,
        isCurrentArticleHidden: false,
        isPushing: false,
        readerSearchOpen: false,
        hasOtherOverlay: false,
        hasExternalModal: false,
        scrollEl: null,
        articleContentEl: null,
        sameThreadArticles: seed4,
        attachSwipe: false,
        onCloseOtherSheets: noop,
        onNotify: noop,
      });
      return null;
    }
    const hookHost = document.createElement('div');
    document.body.appendChild(hookHost);
    const hookRoot = createRoot(hookHost);
    try {
      act(() => {
        hookRoot.render(React.createElement(HookHarness));
      });
      await act(async () => {
        hookApi.openThreadSheet();
        await flushMicrotasks(16);
      });
      expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(2);
      expect(hookApi.threadLoading).toBe(false);
      expect(hookApi.activeSnapshot).toBeNull();
    } finally {
      act(() => hookRoot.unmount());
      hookHost.remove();
    }
  });
});

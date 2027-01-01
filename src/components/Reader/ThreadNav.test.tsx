// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary, BbsAuthStatus, BoardPageResponse } from '../../../shared/types';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';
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

import { AppStoreProvider } from '../../store/useAppStore';
import { ArticleReader, type ArticlePreviewMeta } from './ArticleReader';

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
    isVisible?: boolean;
    showBackButton?: boolean;
    sameThreadArticles?: readonly ArticleSummary[];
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
    const onSearchInBoard = vi.fn();
    const onSwitchArticleInReader = vi.fn();
    const onNotify = vi.fn();
    const defaults = {
      error: null,
      loading: false,
      isVisible: true,
      showBackButton: true,
      preferCompactDock: true,
      onRefresh: vi.fn(),
      onOpenLogin: vi.fn(),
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
        React.createElement(ArticleReader, current),
      );

    act(() => {
      root.render(renderNode());
    });

    return {
      container,
      spies: {
        onBack,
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
        over18: true,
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
});

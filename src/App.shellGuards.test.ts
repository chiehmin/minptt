// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary, BoardInfo, MailSummary } from '../shared/types';
import { clearAllBackHandlers } from './lib/backButton';

const mocks = vi.hoisted(() => ({
  readerRenderCount: 0,
  lastArticleListProps: null as null | {
    onComposePost?: (board: string) => void;
    onArticleDeleted?: (board: string, articleId: string) => void;
    onSelectArticle?: (article: ArticleSummary) => void;
  },
  lastArticleReaderProps: null as null | {
    article: ArticleDetail | null;
    loading?: boolean;
    onRefresh?: () => void;
    onLiveModeChange?: (active: boolean) => void;
    onBbsTailSync?: () => Promise<{ addedCount: number; updatedInlineReplies: number }>;
    onPushCommitted?: (board: string, articleId: string, entries: unknown[]) => void;
  },
  lastComposerProps: null as null | {
    target: { kind: string; board: string } | null;
    onPublished?: (info: unknown) => void;
    onEdited?: (info: unknown) => void;
  },
  bbsSnapshot: {
    status: 'logged_in' as
      | 'disconnected'
      | 'connecting'
      | 'logging_in'
      | 'logged_in'
      | 'busy'
      | 'error'
      | 'needs_2fa'
      | 'needs_kick_confirm',
    statusMessage: '已登入',
    username: 'alice' as string | null,
    savedUsername: 'alice' as string | null,
    effectiveUsername: 'alice' as string | null,
    isAuthenticated: true,
    isReconnecting: false,
    accountState: 'connected' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    hasSavedCredentials: true,
    savedAccounts: ['alice', 'bob'] as string[],
    isBusy: false,
    lastError: null as string | null,
  },
  hotBoards: [{ name: 'Test', className: '測試', title: '測試板', nuser: 10, nuserRaw: '10' }] as BoardInfo[],
  boardArticles: [] as ArticleSummary[],
  cachedMails: [] as MailSummary[],
  reconnectNow: vi.fn(async () => true),
  fetchHotArticles: vi.fn(async () => ({
    articles: [] as ArticleSummary[],
    scannedBoards: ['Test'],
    skippedOver18Boards: [] as string[],
    updatedAt: Date.now(),
  })),
  fetchBoardPage: vi.fn(),
  fetchArticleDetail: vi.fn(),
  invalidateArticleCache: vi.fn(),
  invalidateBoardCache: vi.fn(),
  pollArticlePushesOnce: vi.fn<(params?: unknown) => Promise<unknown>>(async () => null),
  syncCachedArticleDetail: vi.fn(),
  fetchArticleTailPushes: vi.fn<(...args: unknown[]) => Promise<{ pushes: unknown[] }>>(
    async () => ({ pushes: [] }),
  ),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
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

vi.mock('./native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('./native/pttNative')>('./native/pttNative');
  return {
    ...actual,
    isNativeApp: () => true,
    getNativeDeviceInfo: vi.fn(async () => null),
    openExternalUrl: vi.fn(async () => {}),
    shareArticleNative: vi.fn(async () => 'copied'),
  };
});

vi.mock('./hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('./backend/bbsSessionProxy', () => ({
  isEditPartialError: () => false,
  pttBbsSession: {
    setAllowOver18: vi.fn(),
    getSnapshot: () => mocks.bbsSnapshot,
    subscribe: () => () => {},
    getLastUsername: () => 'alice',
    getCachedFavorites: () => ['Test'],
    getCachedFavoriteTree: vi.fn(() => null),
    fetchFavorites: vi.fn(async () => ['Test']),
    fetchFavoriteTree: vi.fn(async () => ({
      boards: ['Test'],
      tree: [{ kind: 'board' as const, board: 'Test' }],
    })),
    addFavoriteBoard: vi.fn(async () => {}),
    removeFavoriteBoard: vi.fn(async () => {}),
    moveFavoriteBoard: vi.fn(async () => {}),
    getCachedMailList: () => ({ mails: mocks.cachedMails, updatedAt: Date.now() }),
    getCachedMailDetail: () => null,
    markCachedMailRead: vi.fn(),
    fetchMailList: vi.fn(async () => mocks.cachedMails),
    fetchOlderMails: vi.fn(async () => []),
    disconnect: vi.fn(),
    reconnectNow: () => mocks.reconnectNow(),
    tryAutoLogin: vi.fn(async () => false),
    refreshSavedAccounts: vi.fn(async () => ['alice', 'bob']),
    handleAppResume: vi.fn(async () => {}),
    fetchArticleTailPushes: (...args: unknown[]) => mocks.fetchArticleTailPushes(...args),
  },
}));

vi.mock('./api/hotFeed', () => ({
  clearHotFeedSwrCache: vi.fn(),
  getStaleHotArticles: () => ({
    articles: [],
    scannedBoards: ['Test'],
    skippedOver18Boards: [],
    updatedAt: Date.now(),
  }),
  fetchHotArticles: () => mocks.fetchHotArticles(),
  fetchMissingFavoriteHotBoards: vi.fn(async () => null),
}));

vi.mock('./api/pttApi', () => ({
  getStaleHotBoards: () => mocks.hotBoards,
  fetchHotBoards: vi.fn(async () => mocks.hotBoards),
  fetchBoardClass: vi.fn(async () => ({ classId: 1, entries: [] })),
  fetchBoardPage: (params: unknown) => mocks.fetchBoardPage(params),
  fetchArticleDetail: (params: unknown) => mocks.fetchArticleDetail(params),
  invalidateArticleCache: (board: string, articleId?: string, opts?: unknown) =>
    mocks.invalidateArticleCache(board, articleId, opts),
  invalidateBoardCache: (board: string) => mocks.invalidateBoardCache(board),
  pollArticlePushesOnce: (params: unknown) => mocks.pollArticlePushesOnce(params),
  hasNativePollingSession: () => false,
  syncCachedArticleDetail: (...args: unknown[]) => mocks.syncCachedArticleDetail(...args),
}));

vi.mock('./lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: () => () => {},
}));

vi.mock('./lib/analytics', () => ({
  trackHeartbeat: vi.fn(async () => {}),
  isAnalyticsDisabledByBuild: () => false,
  isAnalyticsOptedOut: () => false,
  setAnalyticsOptOut: vi.fn(),
}));

vi.mock('./lib/update', () => ({
  useAppUpdate: () => ({
    enabled: false,
    status: 'idle' as const,
    update: null,
    dismissed: false,
    currentVersion: '0.4.0',
    checkNow: vi.fn(async () => {}),
    dismissUpdate: vi.fn(),
    openDownload: vi.fn(),
  }),
}));

vi.mock('./components/Articles/ArticleList', () => ({
  ArticleList: (props: {
    articles: ArticleSummary[];
    onComposePost?: (board: string) => void;
    onArticleDeleted?: (board: string, articleId: string) => void;
    onSelectArticle?: (article: ArticleSummary) => void;
  }) => {
    mocks.lastArticleListProps = props;
    return React.createElement(
      'div',
      { 'data-testid': 'stub-article-list' },
      props.articles.map((a) =>
        React.createElement(
          'div',
          { key: `${a.board}:${a.id}`, 'data-article-id': a.id, 'data-deleted': String(a.isDeleted) },
          a.title,
        ),
      ),
    );
  },
}));

vi.mock('./components/Reader/ArticleReader', () => ({
  ArticleReader: (props: {
    article: ArticleDetail | null;
    loading?: boolean;
    onRefresh?: () => void;
    onLiveModeChange?: (active: boolean) => void;
    onBbsTailSync?: () => Promise<{ addedCount: number; updatedInlineReplies: number }>;
    onPushCommitted?: (board: string, articleId: string, entries: unknown[]) => void;
  }) => {
    mocks.readerRenderCount += 1;
    mocks.lastArticleReaderProps = props;
    return React.createElement('div', {
      'data-testid': 'stub-article-reader',
      'data-title': props.article?.title ?? '',
      'data-loading': String(Boolean(props.loading)),
      'data-push-count': String(props.article?.pushes.length ?? 0),
    });
  },
}));

vi.mock('./components/Mail/MailPanel', () => ({
  MailPanel: () => React.createElement('div', { 'data-testid': 'stub-mail-panel' }),
}));

vi.mock('./components/Composer/PostComposerModal', () => ({
  PostComposerModal: (props: {
    target: { kind: string; board: string } | null;
    onPublished?: (info: unknown) => void;
    onEdited?: (info: unknown) => void;
  }) => {
    mocks.lastComposerProps = props;
    return props.target ? React.createElement('div', { 'data-testid': 'stub-composer' }) : null;
  },
}));

vi.mock('./components/Boards/BoardsPanel', () => ({
  BoardsPanel: () => React.createElement('div', { 'data-testid': 'stub-boards-panel' }),
}));

import App, {
  isMeaningfulArticleTitle,
  RECENTLY_DELETED_STORAGE_KEY,
  resolveAnchoredAccountUsername,
} from './App';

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

function mockDesktopViewport() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('768px') || query.includes('1280px'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

async function renderApp() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(App));
    await flushMicrotasks();
  });
  return {
    container,
    async rerender() {
      await act(async () => {
        root.render(React.createElement(App));
        await flushMicrotasks();
      });
    },
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('App shell guards (APP-1, APP-2, APP-4, delete cache sync)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAllBackHandlers();
    mockDesktopViewport();
    const mem = createMemoryStorage();
    vi.stubGlobal('localStorage', mem);
    Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
    window.history.replaceState(null, '', '#/Test');
    mocks.readerRenderCount = 0;
    mocks.lastArticleListProps = null;
    mocks.lastArticleReaderProps = null;
    mocks.lastComposerProps = null;
    mocks.pollArticlePushesOnce.mockReset();
    mocks.pollArticlePushesOnce.mockResolvedValue(null);
    mocks.fetchArticleTailPushes.mockReset();
    mocks.fetchArticleTailPushes.mockResolvedValue({ pushes: [] });
    mocks.boardArticles = [];
    mocks.cachedMails = [];
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusMessage: '已登入',
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['alice', 'bob'],
      isBusy: false,
      lastError: null,
    };
    mocks.fetchBoardPage.mockImplementation(async () => ({
      board: 'Test',
      articles: mocks.boardArticles,
      pinnedArticles: [],
      prevPage: null,
      requiresOver18: false,
    }));
    mocks.fetchArticleDetail.mockResolvedValue({
      id: 'M.1798265200.A.111',
      board: 'Test',
      aid: '#1bcdefgh',
      author: 'tester',
      authorId: 'tester',
      title: '',
      category: null,
      cleanTitle: '',
      date: 'Mon Dec 28 00:00:00 2026',
      url: 'https://www.ptt.cc/bbs/Test/M.1798265200.A.111.html',
      lines: [],
      pushes: [],
      media: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    } satisfies ArticleDetail);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    clearAllBackHandlers();
  });

  it('rejects empty and literal (無標題) titles and anchors unauthenticated snapshots to savedUsername', () => {
    expect(isMeaningfulArticleTitle('')).toBe(false);
    expect(isMeaningfulArticleTitle('   ')).toBe(false);
    expect(isMeaningfulArticleTitle('(無標題)')).toBe(false);
    expect(isMeaningfulArticleTitle(' (無標題) ')).toBe(false);
    expect(isMeaningfulArticleTitle(null)).toBe(false);
    expect(isMeaningfulArticleTitle('[測試] 正常標題')).toBe(true);

    expect(
      resolveAnchoredAccountUsername({
        isAuthenticated: false,
        accountState: 'offline_ready',
        username: 'bob',
        savedUsername: 'alice',
      }),
    ).toBe('alice');
    expect(
      resolveAnchoredAccountUsername({
        isAuthenticated: false,
        accountState: 'logged_out',
        username: 'bob',
        savedUsername: 'alice',
      }),
    ).toBeNull();
    expect(
      resolveAnchoredAccountUsername({
        isAuthenticated: true,
        accountState: 'connected',
        username: 'bob',
        savedUsername: 'alice',
      }),
    ).toBe('bob');
  });

  it('does not enter an infinite render loop or call recordArticleVisit in a loop when opening a (無標題) article (APP-2)', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const untitledSummary: ArticleSummary = {
      id: 'M.1798265200.A.111',
      board: 'Test',
      title: '(無標題)',
      category: null,
      cleanTitle: '(無標題)',
      isReply: false,
      author: 'tester',
      date: '12/28',
      pushRaw: '',
      pushScore: 0,
      url: 'https://www.ptt.cc/bbs/Test/M.1798265200.A.111.html',
      aid: '#1bcdefgh',
      isPinned: false,
      isDeleted: false,
    };
    mocks.boardArticles = [untitledSummary];

    const view = await renderApp();
    await act(async () => {
      mocks.lastArticleListProps?.onSelectArticle?.(untitledSummary);
      await flushMicrotasks(10);
      vi.advanceTimersByTime(500);
      await flushMicrotasks(10);
    });

    const reader = view.container.querySelector('[data-testid="stub-article-reader"]');
    expect(reader).not.toBeNull();
    expect(mocks.readerRenderCount).toBeLessThan(15);
    expect(errorSpy).not.toHaveBeenCalled();

    errorSpy.mockRestore();
    view.unmount();
  });

  it('does not remount MailPanel during an unauthenticated account switch (needs_2fa / needs_kick_confirm) and remounts only once authenticated (APP-1)', async () => {
    const view = await renderApp();
    const rail = view.container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement;
    const mailBtn = Array.from(rail.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '信箱',
    )!;
    await act(async () => {
      mailBtn.click();
      await flushMicrotasks();
    });
    const mailNodeAlice = view.container.querySelector('[data-testid="stub-mail-panel"]');
    expect(mailNodeAlice).not.toBeNull();

    // Unauthenticated switch to bob paused at needs_2fa & needs_kick_confirm must NOT remount MailPanel
    for (const status of ['connecting', 'needs_2fa', 'needs_kick_confirm'] as const) {
      mocks.bbsSnapshot = {
        ...mocks.bbsSnapshot,
        status,
        username: 'bob',
        savedUsername: 'alice',
        effectiveUsername: 'bob',
        isAuthenticated: false,
        isReconnecting: status === 'connecting',
        accountState: status === 'connecting' ? 'reconnecting' : 'offline_ready',
        lastError: null,
      };
      await view.rerender();
      expect(view.container.querySelector('[data-testid="stub-mail-panel"]')).toBe(mailNodeAlice);
    }

    // Once bob finishes authenticating, activeAccountKey flips and MailPanel remounts
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'bob',
      savedUsername: 'bob',
      effectiveUsername: 'bob',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
    };
    await view.rerender();
    const mailNodeBob = view.container.querySelector('[data-testid="stub-mail-panel"]');
    expect(mailNodeBob).not.toBeNull();
    expect(mailNodeBob).not.toBe(mailNodeAlice);

    view.unmount();
  });

  it('keeps composerTarget open on logged_out <-> user transitions and closes it on alice -> bob and alice -> logged_out -> bob (APP-4)', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
    };
    const view = await renderApp();
    await act(async () => {
      mocks.lastArticleListProps?.onComposePost?.('Test');
      await flushMicrotasks();
    });
    expect(view.container.querySelector('[data-testid="stub-composer"]')).not.toBeNull();

    // guest -> alice (inline login): composer stays open
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      savedUsername: null,
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: false,
    };
    await view.rerender();
    expect(view.container.querySelector('[data-testid="stub-composer"]')).not.toBeNull();

    // alice -> logged_out (passive disconnect): composer stays open
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
    };
    await view.rerender();
    expect(view.container.querySelector('[data-testid="stub-composer"]')).not.toBeNull();

    // logged_out -> alice (same user re-login): composer stays open
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      savedUsername: null,
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: false,
    };
    await view.rerender();
    expect(view.container.querySelector('[data-testid="stub-composer"]')).not.toBeNull();

    // alice -> bob (different signed-in account): composer closes
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'bob',
      savedUsername: null,
      effectiveUsername: 'bob',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: false,
    };
    await view.rerender();
    expect(view.container.querySelector('[data-testid="stub-composer"]')).toBeNull();

    // Reopen as bob, passively disconnect to logged_out, then sign in as alice: composer closes
    await act(async () => {
      mocks.lastArticleListProps?.onComposePost?.('Test');
      await flushMicrotasks();
    });
    expect(view.container.querySelector('[data-testid="stub-composer"]')).not.toBeNull();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
    };
    await view.rerender();
    expect(view.container.querySelector('[data-testid="stub-composer"]')).not.toBeNull();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      savedUsername: null,
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: false,
    };
    await view.rerender();
    expect(view.container.querySelector('[data-testid="stub-composer"]')).toBeNull();

    view.unmount();
  });

  it('persists deleted article, invalidates article cache, and schedules a 1500ms silent board reload on handleArticleDeleted', async () => {
    vi.useFakeTimers();
    const article: ArticleSummary = {
      id: 'M.1798265200.A.DF0',
      board: 'Test',
      title: '[測試] 待刪文章',
      category: '測試',
      cleanTitle: '待刪文章',
      isReply: false,
      author: 'alice',
      date: '12/28',
      pushRaw: '',
      pushScore: 0,
      url: 'https://www.ptt.cc/bbs/Test/M.1798265200.A.DF0.html',
      aid: '#1bcdefgh',
      isPinned: false,
      isDeleted: false,
    };
    mocks.boardArticles = [article];

    const view = await renderApp();
    mocks.fetchBoardPage.mockClear();

    await act(async () => {
      mocks.lastArticleListProps?.onArticleDeleted?.('Test', 'M.1798265200.A.df0');
      await flushMicrotasks();
    });

    expect(mocks.invalidateArticleCache).toHaveBeenCalledWith('Test', 'M.1798265200.A.df0', {
      evictHotFeed: true,
    });
    const saved = JSON.parse(window.localStorage.getItem(RECENTLY_DELETED_STORAGE_KEY) || '{}') as Record<
      string,
      { author: string }
    >;
    expect(saved['test:M.1798265200.A.DF0']?.author).toBe('alice');
    const row = view.container.querySelector('[data-article-id="M.1798265200.A.DF0"]');
    expect(row?.getAttribute('data-deleted')).toBe('true');
    expect(row?.textContent).toBe('(本文已被刪除) [alice]');

    // Before 1500ms: no reload yet; at 1500ms: silent refresh runs
    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1_500);
      await flushMicrotasks();
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);
    expect(mocks.fetchBoardPage.mock.calls[0]?.[0]).toMatchObject({
      board: 'Test',
      refresh: true,
    });

    // Stale reload still shows the tombstone (never resurrected)
    const rowAfter = view.container.querySelector('[data-article-id="M.1798265200.A.DF0"]');
    expect(rowAfter?.getAttribute('data-deleted')).toBe('true');

    view.unmount();
  });

  it('clears loadingArticle when a silent Live refetch preempts a manual refresh, and handles initial poll refetch & Nest tail sync skip (#17)', async () => {
    const summary: ArticleSummary = {
      id: 'M.1798265200.A.222',
      board: 'Test',
      title: '[測試] Sync',
      category: '測試',
      cleanTitle: 'Sync',
      isReply: false,
      author: 'tester',
      date: '12/28',
      pushRaw: '',
      pushScore: 0,
      url: 'https://www.ptt.cc/bbs/Test/M.1798265200.A.222.html',
      aid: '#1bcdef22',
      isPinned: false,
      isDeleted: false,
    };
    mocks.boardArticles = [summary];

    const baseDetail: ArticleDetail = {
      id: summary.id,
      board: 'Test',
      aid: summary.aid,
      author: 'tester',
      authorId: 'tester',
      title: summary.title,
      category: '測試',
      cleanTitle: 'Sync',
      date: 'Mon Dec 28 00:00:00 2026',
      url: summary.url,
      lines: [],
      pushes: [
        {
          floor: 1,
          tag: '推',
          userId: 'u1',
          content: 'p1',
          segments: [{ type: 'text', text: 'p1' }],
          ipDatetime: '12/28 08:01',
          isOp: false,
          media: [],
        },
      ],
      media: [],
      stats: { total: 1, push: 1, boo: 0, arrow: 0, score: 1 },
    };

    const deferredFetches: Array<{ resolve: (d: ArticleDetail) => void; signal?: AbortSignal }> = [];
    let fetchCall = 0;
    mocks.fetchArticleDetail.mockImplementation(
      async (params: { signal?: AbortSignal }) => {
        fetchCall++;
        if (fetchCall === 1) return baseDetail;
        if (fetchCall === 2) {
          // Triggered by initial poll refetch -> returns shrunk 0-push detail
          return { ...baseDetail, pushes: [], stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 } };
        }
        return new Promise<ArticleDetail>((resolve, reject) => {
          deferredFetches.push({ resolve, signal: params.signal });
          params.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        });
      },
    );

    let resolveLivePoll!: (v: unknown) => void;
    let pollCall = 0;
    mocks.pollArticlePushesOnce.mockImplementation(async () => {
      pollCall++;
      if (pollCall === 1) {
        // Initial open background poll returns 'refetch'
        return { status: 'refetch' };
      }
      if (pollCall === 2) {
        return new Promise((resolve) => {
          resolveLivePoll = resolve;
        });
      }
      return new Promise(() => {});
    });

    const view = await renderApp();
    await act(async () => {
      mocks.lastArticleListProps?.onSelectArticle?.(summary);
      await flushMicrotasks(12);
    });

    // Initial poll 'refetch' must have triggered a silent refresh: true and cleared the deleted push
    expect(mocks.fetchArticleDetail).toHaveBeenCalledTimes(2);
    expect(mocks.fetchArticleDetail.mock.calls[1]?.[0]).toMatchObject({
      board: 'Test',
      articleId: summary.id,
      refresh: true,
    });
    expect(mocks.pollArticlePushesOnce.mock.calls[0]?.[0]).toMatchObject({ sincePushCount: 1 });
    expect(mocks.lastArticleReaderProps?.article?.pushes).toHaveLength(0);

    // Enable Live mode, then trigger a manual refresh (sets loadingArticle = true)
    await act(async () => {
      mocks.lastArticleReaderProps?.onLiveModeChange?.(true);
      await flushMicrotasks(8);
    });
    await act(async () => {
      mocks.lastArticleReaderProps?.onRefresh?.();
      await flushMicrotasks(4);
    });
    expect(mocks.lastArticleReaderProps?.loading).toBe(true);
    expect(deferredFetches).toHaveLength(1);

    // While manual refresh is pending, Live poll returns 'refetch' -> silent loadArticle preempts it!
    await act(async () => {
      resolveLivePoll({ status: 'refetch' });
      await flushMicrotasks(10);
    });
    expect(deferredFetches[0].signal?.aborted).toBe(true);
    expect(deferredFetches).toHaveLength(2);
    // Resolve the preempting silent refresh with a Nest article
    await act(async () => {
      deferredFetches[1].resolve({
        ...baseDetail,
        commentMode: 'nest',
        pushes: [],
        stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      });
      await flushMicrotasks(10);
    });

    // loadingArticle MUST be false (never stuck true!) and Nest disables manual onBbsTailSync
    expect(mocks.lastArticleReaderProps?.loading).toBe(false);
    expect(mocks.lastArticleReaderProps?.onBbsTailSync).toBeUndefined();
    expect(mocks.fetchArticleTailPushes).not.toHaveBeenCalled();

    // Write-success invalidation: push, publish, edit
    mocks.invalidateArticleCache.mockClear();
    mocks.invalidateBoardCache.mockClear();
    await act(async () => {
      mocks.lastArticleReaderProps?.onPushCommitted?.('Test', summary.id, [
        { id: 'o1', tag: '推', userId: 'alice', content: 'hi', ipDatetime: '12/28 08:05', baseCount: 0 },
      ]);
      mocks.lastArticleListProps?.onComposePost?.('Test');
      await flushMicrotasks(6);
    });
    expect(mocks.invalidateArticleCache).toHaveBeenCalledWith('Test', summary.id, undefined);
    await act(async () => {
      mocks.lastComposerProps?.onPublished?.({
        board: 'Test',
        title: '[測試] New',
        author: 'alice',
        body: 'body',
      });
      mocks.lastComposerProps?.onEdited?.({
        board: 'Test',
        articleId: summary.id,
        title: '[測試] Edited',
        titleChanged: true,
        bodyChanged: false,
      });
      await flushMicrotasks(6);
    });
    expect(mocks.invalidateBoardCache).toHaveBeenCalledWith('Test');
    expect(mocks.invalidateArticleCache).toHaveBeenCalledWith('Test', summary.id, undefined);

    view.unmount();
  });
});

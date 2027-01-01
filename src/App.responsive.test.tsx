// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary, BoardInfo, MailSummary } from '../shared/types';
import { clearAllBackHandlers, registerBackHandler } from './lib/backButton';
import { trackedThreadsStore } from './lib/trackedThreadsStore';

const appMocks = vi.hoisted(() => ({
  isNative: false,
  backButtonListeners: new Set<() => void>(),
  appStateListeners: new Set<(state: { isActive: boolean }) => void>(),
  exitApp: vi.fn(async () => {}),
  tryAutoLogin: vi.fn(async () => false),
  refreshSavedAccounts: vi.fn(async () => ['myuser']),
  handleAppResume: vi.fn(async () => {}),
  tryDailyAutoLogin: vi.fn<(opts?: { isForeground?: () => boolean }) => Promise<boolean>>(
    async () => false,
  ),
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusMessage: '已登入',
    username: 'myuser' as string | null,
    savedUsername: 'myuser' as string | null,
    effectiveUsername: 'myuser' as string | null,
    isAuthenticated: true,
    isReconnecting: false,
    accountState: 'connected' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    hasSavedCredentials: true,
    savedAccounts: ['myuser'] as string[],
    isBusy: false,
    lastError: null as string | null,
  },
  hotBoards: [
    { name: 'Gossiping', className: '綜合', title: '八卦板', nuser: 12000, nuserRaw: '爆' },
    { name: 'NBA', className: '籃球', title: 'NBA 板', nuser: 4500, nuserRaw: '4500' },
  ] as BoardInfo[],
  hotArticles: [
    {
      id: 'M.1798265140.A.C62',
      board: 'NBA',
      title: '[Live] 熱門測試文章',
      category: 'Live',
      cleanTitle: '熱門測試文章',
      isReply: false,
      author: 'tester',
      date: '12/27',
      pushRaw: '爆',
      pushScore: 100,
      url: 'https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html',
      aid: '#1abcdefg',
      isPinned: false,
      isDeleted: false,
    },
  ] as ArticleSummary[],
  boardArticles: [
    {
      id: 'M.1798265200.A.111',
      board: 'NBA',
      title: '[討論] 看板文章測試',
      category: '討論',
      cleanTitle: '看板文章測試',
      isReply: false,
      author: 'fan1',
      date: '12/27',
      pushRaw: '35',
      pushScore: 35,
      url: 'https://www.ptt.cc/bbs/NBA/M.1798265200.A.111.html',
      aid: '#1bcdefgh',
      isPinned: false,
      isDeleted: false,
    },
  ] as ArticleSummary[],
  cachedMails: [
    {
      index: 1,
      date: '12/27',
      author: 'friend1',
      title: '歡迎使用 MinPtt',
      isUnread: true,
      isReplied: false,
      isMarked: false,
      isReply: false,
    },
  ] as MailSummary[],
  cachedMailUpdatedAt: Date.now(),
  fetchHotArticles: vi.fn(),
  fetchBoardPage: vi.fn(),
  fetchArticleDetail: vi.fn(),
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
    addListener: vi.fn(async (eventName: string, cb: (...args: unknown[]) => void) => {
      if (eventName === 'backButton') {
        const fn = cb as () => void;
        appMocks.backButtonListeners.add(fn);
        return {
          remove: async () => {
            appMocks.backButtonListeners.delete(fn);
          },
        };
      }
      if (eventName === 'appStateChange') {
        const fn = cb as (state: { isActive: boolean }) => void;
        appMocks.appStateListeners.add(fn);
        return {
          remove: async () => {
            appMocks.appStateListeners.delete(fn);
          },
        };
      }
      return { remove: async () => {} };
    }),
    exitApp: () => appMocks.exitApp(),
  },
}));

vi.mock('./native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('./native/pttNative')>('./native/pttNative');
  return {
    ...actual,
    isNativeApp: () => appMocks.isNative,
    getNativeDeviceInfo: vi.fn(async () => null),
    openExternalUrl: vi.fn(async () => {}),
    shareArticleNative: vi.fn(async () => 'copied'),
  };
});

vi.mock('./hooks/useBbsSession', () => ({
  useBbsSession: () => appMocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(appMocks.bbsSnapshot),
}));

vi.mock('./backend/bbsSessionProxy', () => ({
  isEditPartialError: () => false,
  pttBbsSession: {
    setAllowOver18: vi.fn(),
    getSnapshot: () => appMocks.bbsSnapshot,
    subscribe: () => () => {},
    getLastUsername: () => 'myuser',
    getDdosBlockedUntil: vi.fn<(u?: string | null) => number | null>(() => null),
    getCachedFavorites: () => ['NBA', 'Gossiping'],
    getCachedFavoriteTree: vi.fn(() => null),
    fetchFavorites: vi.fn(async () => ['NBA', 'Gossiping']),
    fetchFavoriteTree: vi.fn(async () => ({
      boards: ['NBA', 'Gossiping'],
      tree: [
        { kind: 'board' as const, board: 'NBA' },
        { kind: 'board' as const, board: 'Gossiping' },
      ],
    })),
    addFavoriteBoard: vi.fn(async () => {}),
    removeFavoriteBoard: vi.fn(async () => {}),
    moveFavoriteBoard: vi.fn(async () => {}),
    getCachedMailList: () => ({ mails: appMocks.cachedMails, updatedAt: appMocks.cachedMailUpdatedAt }),
    getCachedMailDetail: () => null,
    markCachedMailRead: vi.fn(),
    fetchMailList: vi.fn(async () => appMocks.cachedMails),
    fetchOlderMails: vi.fn(async () => []),
    fetchMailDetail: vi.fn(async (index: number) => ({
      index,
      author: 'friend1',
      authorId: 'friend1',
      title: '歡迎使用 MinPtt',
      date: '12/27',
      lines: ['站內信內文'],
    })),
    sendMail: vi.fn(async () => {}),
    deleteMail: vi.fn(async () => {}),
    disconnect: vi.fn(),
    reconnectNow: vi.fn(async () => true),
    tryAutoLogin: (...args: unknown[]) => appMocks.tryAutoLogin(...(args as [])),
    refreshSavedAccounts: () => appMocks.refreshSavedAccounts(),
    handleAppResume: () => appMocks.handleAppResume(),
    tryDailyAutoLogin: (opts?: { isForeground?: () => boolean }) =>
      appMocks.tryDailyAutoLogin(opts),
  },
}));

vi.mock('./api/hotFeed', () => ({
  clearHotFeedSwrCache: vi.fn(),
  getStaleHotArticles: () => ({
    articles: appMocks.hotArticles,
    scannedBoards: ['NBA', 'Gossiping'],
    skippedOver18Boards: [],
    updatedAt: Date.now(),
  }),
  fetchHotArticles: (...args: unknown[]) => appMocks.fetchHotArticles(...args),
  fetchMissingFavoriteHotBoards: vi.fn(async () => null),
}));

vi.mock('./api/pttApi', () => ({
  getStaleHotBoards: () => appMocks.hotBoards,
  fetchHotBoards: vi.fn(async () => appMocks.hotBoards),
  fetchBoardClass: vi.fn(async () => ({ classId: 1, entries: [] })),
  fetchBoardPage: (...args: unknown[]) => appMocks.fetchBoardPage(...args),
  fetchArticleDetail: (...args: unknown[]) => appMocks.fetchArticleDetail(...args),
  fetchTrackedArticleHtml: vi.fn(),
  getNativePollingHtmlStamp: () => null,
  hasNativePollingSession: () => false,
  pollArticlePushesOnce: vi.fn(async () => ({ status: 'idle' as const })),
  probeArticleLongPollOnce: vi.fn(async () => ({ status: 'idle' as const })),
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
    currentVersion: '0.3.15',
    checkNow: vi.fn(async () => {}),
    dismissUpdate: vi.fn(),
    openDownload: vi.fn(),
  }),
}));

import App, {
  EXIT_BACK_CONFIRM_WINDOW_MS,
  EXIT_BACK_PROMPT_MESSAGE,
  hasExplicitHashRoute,
  resolveInitialLaunch,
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

function mockViewport(width: number) {
  const listeners = new Map<string, Set<(e: MediaQueryListEvent) => void>>();
  window.matchMedia = vi.fn((query: string) => {
    const matchMin = /min-width:\s*(\d+)px/.exec(query);
    const matches = matchMin ? width >= Number(matchMin[1]) : false;
    if (!listeners.has(query)) listeners.set(query, new Set());
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        listeners.get(query)!.add(cb);
      },
      removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        listeners.get(query)!.delete(cb);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  });
}

async function waitForSelector(container: HTMLElement, selector: string, maxTurns = 150) {
  for (let i = 0; i < maxTurns; i++) {
    const found = container.querySelector(selector);
    if (found) return found as HTMLElement;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  return container.querySelector(selector) as HTMLElement | null;
}

async function renderApp() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(<App />);
    await Promise.resolve();
    await Promise.resolve();
  });
  return {
    container,
    async rerender() {
      await act(async () => {
        root.render(<App />);
        await Promise.resolve();
        await Promise.resolve();
      });
    },
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('Unified responsive 4-tab App navigation shell', () => {
  beforeEach(() => {
    clearAllBackHandlers();
    appMocks.isNative = false;
    appMocks.backButtonListeners.clear();
    appMocks.appStateListeners.clear();
    appMocks.exitApp.mockReset();
    appMocks.exitApp.mockResolvedValue(undefined);
    appMocks.cachedMailUpdatedAt = Date.now();
    appMocks.cachedMails = [
      {
        index: 1,
        date: '12/27',
        author: 'friend1',
        title: '歡迎使用 MinPtt',
        isUnread: true,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'logged_in',
      username: 'myuser',
      savedUsername: 'myuser',
      effectiveUsername: 'myuser',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['myuser'],
      lastError: null,
    };
    appMocks.tryAutoLogin.mockReset();
    appMocks.tryAutoLogin.mockResolvedValue(false);
    appMocks.refreshSavedAccounts.mockReset();
    appMocks.refreshSavedAccounts.mockResolvedValue(['myuser']);
    appMocks.handleAppResume.mockReset();
    appMocks.handleAppResume.mockResolvedValue(undefined);
    appMocks.tryDailyAutoLogin.mockReset();
    appMocks.tryDailyAutoLogin.mockResolvedValue(false);
    window.history.replaceState(null, '', '#/_hot');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    appMocks.fetchHotArticles.mockReset();
    appMocks.fetchHotArticles.mockResolvedValue({
      articles: appMocks.hotArticles,
      scannedBoards: ['NBA', 'Gossiping'],
      skippedOver18Boards: [],
      updatedAt: Date.now(),
    });
    appMocks.fetchBoardPage.mockReset();
    appMocks.fetchBoardPage.mockResolvedValue({
      board: 'NBA',
      articles: appMocks.boardArticles,
      pinnedArticles: [],
      prevPage: null,
      requiresOver18: false,
    });
    appMocks.fetchArticleDetail.mockReset();
    appMocks.fetchArticleDetail.mockResolvedValue({
      id: 'M.1798265140.A.C62',
      board: 'NBA',
      aid: '#1abcdefg',
      author: 'tester (測試)',
      authorId: 'tester',
      title: '[Live] 熱門測試文章',
      category: 'Live',
      cleanTitle: '熱門測試文章',
      date: 'Sun Dec 27 09:00:00 2026',
      url: 'https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html',
      lines: [{ segments: [{ type: 'text', text: '內文' }] }],
      pushes: [],
      media: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearAllBackHandlers();
    appMocks.backButtonListeners.clear();
    appMocks.appStateListeners.clear();
    document.body.innerHTML = '';
  });

  it('Desktop (1440px): renders Left Nav Rail with 4 shared tabs, unified 2-pane browsing switching cleanly between Hot & Boards, inline Settings & Mail, and guards shortcuts', async () => {
    mockViewport(1440);
    const { container, unmount } = await renderApp();

    // Left Nav Rail present, Mobile Bottom Nav absent
    const rail = container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement;
    expect(rail).not.toBeNull();
    expect(rail.className).toContain('w-[4.5rem]');
    expect(rail.className).toContain('pl-safe');
    expect(container.querySelector('[data-testid="mobile-bottom-nav"]')).toBeNull();

    // Exact 4 shared tabs in Left Nav Rail
    const railButtons = Array.from(rail.querySelectorAll('button'));
    const tabLabels = railButtons
      .filter((b) => ['熱門', '看板', '信箱', '設定'].includes(b.textContent?.trim() || ''))
      .map((b) => b.textContent?.trim());
    expect(tabLabels).toEqual(['熱門', '看板', '信箱', '設定']);

    // Bottom account status button present
    expect(rail.querySelector('[data-testid="nav-rail-account-btn"]')).not.toBeNull();

    // Starts on 熱門: unified 2-pane (ArticleList + ArticleReader, NO stuck BoardsPanel!)
    expect(container.querySelector('[data-testid="boards-pane"]')).toBeNull();
    const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
    const readerPane = container.querySelector('[data-testid="article-reader-pane"]') as HTMLElement;
    expect(listPane.classList.contains('hidden')).toBe(false);
    expect(readerPane.classList.contains('hidden')).toBe(false);
    expect(listPane.className).toContain('w-[clamp(18.5rem,35vw,25rem)]');
    expect(listPane.querySelector('button[aria-label="返回看板列表"]')).toBeNull();
    expect(listPane.querySelector('button[aria-label="切換看板"]')).toBeNull();

    // Click 看板 -> switches master pane cleanly to BoardsPanel with identical width class (no jump)
    const boardsBtn = railButtons.find((b) => b.textContent?.trim() === '看板')!;
    act(() => boardsBtn.click());
    const boardsPane = container.querySelector('[data-testid="boards-pane"]') as HTMLElement;
    expect(boardsPane).not.toBeNull();
    expect(boardsPane.className).toContain('w-[clamp(18.5rem,35vw,25rem)]');
    expect(listPane.classList.contains('hidden')).toBe(true);

    // Keyboard shortcuts j / k MUST NOT navigate the hidden article list while BoardsPanel is open
    appMocks.fetchArticleDetail.mockClear();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    });
    expect(appMocks.fetchArticleDetail).not.toHaveBeenCalled();

    // Selecting a board drills into ArticleList with ← back arrow (even at 1440px)
    const nbaRowBtn = container.querySelector(
      '[data-favorite-board="NBA"] button',
    ) as HTMLButtonElement;
    expect(nbaRowBtn).not.toBeNull();
    await act(async () => {
      nbaRowBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="boards-pane"]')).toBeNull();
    expect(listPane.classList.contains('hidden')).toBe(false);
    const backBtn = listPane.querySelector(
      'button[aria-label="返回看板列表"]',
    ) as HTMLButtonElement;
    expect(backBtn).not.toBeNull();

    // Clicking ← returns to BoardsPanel
    act(() => backBtn.click());
    expect(container.querySelector('[data-testid="boards-pane"]')).not.toBeNull();
    expect(listPane.classList.contains('hidden')).toBe(true);

    // Click 設定 -> mounts ONE inline scrollable SettingsPanel (NO modal dialog!)
    const settingsBtn = railButtons.find((b) => b.textContent?.trim() === '設定')!;
    act(() => settingsBtn.click());
    const settingsRoot = await waitForSelector(container, '[data-testid="settings-panel-root"]');
    expect(settingsRoot).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="個人化設定"]')).toBeNull();
    expect(settingsRoot!.className).toContain('min-h-0');
    expect(settingsRoot!.className).toContain('flex-1');
    const settingsScroll = container.querySelector(
      '[data-testid="settings-panel-scroll"]',
    ) as HTMLElement;
    expect(settingsScroll.className).toContain('min-h-0');
    expect(settingsScroll.className).toContain('flex-1');
    expect(settingsScroll.className).toContain('overflow-y-auto');

    // Keyboard shortcuts (j / r) MUST NOT fire while in settings
    appMocks.fetchArticleDetail.mockClear();
    appMocks.fetchHotArticles.mockClear();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    });
    expect(appMocks.fetchArticleDetail).not.toHaveBeenCalled();
    expect(appMocks.fetchHotArticles).not.toHaveBeenCalled();

    // Click 信箱 -> mounts ONE inline MailPanel (NO modal dialog!)
    const mailBtn = railButtons.find((b) => b.textContent?.trim() === '信箱')!;
    act(() => mailBtn.click());
    const mailRoot = await waitForSelector(container, '[data-testid="mail-panel-root"]');
    expect(mailRoot).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="PTT 站內信"]')).toBeNull();
    expect(mailRoot!.className).toContain('min-h-0');
    expect(mailRoot!.className).toContain('flex-1');

    // Click 熱門 -> returns to 2-pane Hot Articles workspace (BoardsPanel stays closed)
    const hotBtn = railButtons.find((b) => b.textContent?.trim() === '熱門')!;
    act(() => hotBtn.click());
    expect(container.querySelector('[data-testid="mail-panel-root"]')).toBeNull();
    expect(container.querySelector('[data-testid="boards-pane"]')).toBeNull();
    expect(listPane.classList.contains('hidden')).toBe(false);

    unmount();
  });

  it('Foldable / iPhone Duo (768px): engages unified 2-pane split view and keeps BoardsPanel open when picking a saved bookmark', async () => {
    mockViewport(768);
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        bookmarks: [
          {
            id: 'M.1798265140.A.C62',
            board: 'NBA',
            title: '[Live] 熱門測試文章',
            author: 'tester',
            date: '12/27',
            savedAt: Date.now(),
          },
        ],
      }),
    );
    const { container, unmount } = await renderApp();

    const rail = container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement;
    expect(rail).not.toBeNull();
    expect(container.querySelector('[data-testid="mobile-bottom-nav"]')).toBeNull();

    const boardsBtn = Array.from(rail.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '看板',
    )!;
    act(() => boardsBtn.click());
    expect(container.querySelector('[data-testid="boards-pane"]')).not.toBeNull();

    // Switch to 收藏 tab and click the bookmark -> reader opens while BoardsPanel stays visible
    const bookmarksTab = Array.from(container.querySelectorAll('[data-testid="boards-pane"] button')).find(
      (b) => b.textContent?.trim() === '收藏',
    ) as HTMLButtonElement;
    expect(bookmarksTab).toBeDefined();
    act(() => bookmarksTab.click());

    const bookmarkBtn = Array.from(container.querySelectorAll('[data-testid="boards-pane"] button')).find(
      (b) => b.textContent?.includes('熱門測試文章'),
    ) as HTMLButtonElement;
    expect(bookmarkBtn).toBeDefined();
    appMocks.fetchBoardPage.mockClear();
    await act(async () => {
      bookmarkBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="boards-pane"]')).not.toBeNull();
    expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();
    expect(appMocks.fetchArticleDetail).toHaveBeenCalledWith(
      expect.objectContaining({ board: 'NBA', articleId: 'M.1798265140.A.C62' }),
    );

    unmount();
  });

  it('Tablet (md..xl): uses Left Nav Rail + 2-pane layout without hidden drawer, with ← back on drilled board', async () => {
    mockViewport(1024);
    const { container, unmount } = await renderApp();

    const rail = container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement;
    expect(rail).not.toBeNull();

    // Starts on 熱門: ArticleList + ArticleReader (no BoardsPanel, no menu icon)
    expect(container.querySelector('[data-testid="boards-pane"]')).toBeNull();
    const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
    const readerPane = container.querySelector('[data-testid="article-reader-pane"]') as HTMLElement;
    expect(listPane.classList.contains('hidden')).toBe(false);
    expect(readerPane.classList.contains('hidden')).toBe(false);
    expect(listPane.querySelector('button[aria-label="切換看板"]')).toBeNull();
    expect(listPane.querySelector('button[aria-label="返回看板列表"]')).toBeNull();

    // Click 看板 -> left pane becomes BoardsPanel alongside ArticleReader
    const boardsBtn = Array.from(rail.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '看板',
    )!;
    act(() => boardsBtn.click());
    expect(container.querySelector('[data-testid="boards-pane"]')).not.toBeNull();
    expect(listPane.classList.contains('hidden')).toBe(true);
    expect(readerPane.classList.contains('hidden')).toBe(false);

    // Select a board -> drills into ArticleList with ← back-to-boards button
    const nbaRowBtn = container.querySelector(
      '[data-favorite-board="NBA"] button',
    ) as HTMLButtonElement;
    expect(nbaRowBtn).not.toBeNull();
    await act(async () => {
      nbaRowBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="boards-pane"]')).toBeNull();
    expect(listPane.classList.contains('hidden')).toBe(false);

    const backBtn = listPane.querySelector(
      'button[aria-label="返回看板列表"]',
    ) as HTMLButtonElement;
    expect(backBtn).not.toBeNull();

    // Clicking ← returns cleanly to BoardsPanel
    act(() => backBtn.click());
    expect(container.querySelector('[data-testid="boards-pane"]')).not.toBeNull();
    expect(listPane.classList.contains('hidden')).toBe(true);

    unmount();
  });

  it('Mobile (< md): renders shared 4-tab Bottom Nav and switches smoothly to inline Settings & Boards', async () => {
    mockViewport(390);
    const { container, unmount } = await renderApp();

    expect(container.querySelector('[data-testid="desktop-nav-rail"]')).toBeNull();
    const bottomNav = container.querySelector('[data-testid="mobile-bottom-nav"]') as HTMLElement;
    expect(bottomNav).not.toBeNull();
    const labels = Array.from(bottomNav.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).toEqual(['熱門', '看板', '信箱', '設定']);

    // Tap 設定 -> renders inline SettingsPanel
    const settingsBtn = Array.from(bottomNav.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '設定',
    )!;
    act(() => settingsBtn.click());
    const settingsRoot = await waitForSelector(container, '[data-testid="settings-panel-root"]');
    expect(settingsRoot).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="個人化設定"]')).toBeNull();

    unmount();
  });

  it('Native cold boot hydrates saved accounts via refreshSavedAccounts() without eagerly calling tryAutoLogin()', async () => {
    mockViewport(390);
    appMocks.isNative = true;
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'disconnected' as unknown as 'logged_in',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedUsername: 'myuser',
      effectiveUsername: 'myuser',
    };
    const { unmount } = await renderApp();

    expect(appMocks.refreshSavedAccounts).toHaveBeenCalledTimes(1);
    expect(appMocks.tryAutoLogin).not.toHaveBeenCalled();

    // Restore default connected snapshot for any subsequent tests
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'logged_in',
      isAuthenticated: true,
      accountState: 'connected',
    };
    unmount();
  });

  it('Syncs unread mail dot while MailPanel is unmounted, keeps MailPanel mounted on same-user reconnect, and resets/remounts on direct account switch and logout', async () => {
    mockViewport(1440);
    appMocks.cachedMails = [
      {
        index: 10,
        date: '12/27',
        author: 'aliceFriend',
        title: 'userA 未讀信',
        isUnread: true,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    appMocks.cachedMailUpdatedAt = Date.now();
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'disconnected' as unknown as 'logged_in',
      username: null,
      savedUsername: 'userA',
      effectiveUsername: 'userA',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['userA', 'userB'],
    };

    const { container, rerender, unmount } = await renderApp();
    // MailPanel is unmounted (on 熱門), yet unread dot reflects userA's cached unread mail
    expect(container.querySelector('[data-testid="mail-panel-root"]')).toBeNull();
    expect(container.querySelector('[data-testid="mail-nav-dot"]')).not.toBeNull();

    // Open Mail tab and capture the mounted DOM node
    const rail = container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement;
    const mailBtn = Array.from(rail.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '信箱',
    )!;
    act(() => mailBtn.click());
    const mailRootBefore = await waitForSelector(container, '[data-testid="mail-panel-root"]');
    expect(mailRootBefore).not.toBeNull();

    // Same userA: offline_ready -> connected must keep activeAccountKey === 'usera' (NO remount!)
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'logged_in',
      username: 'userA',
      savedUsername: 'userA',
      effectiveUsername: 'userA',
      isAuthenticated: true,
      accountState: 'connected',
    };
    await rerender();
    const mailRootAfterReconnect = container.querySelector('[data-testid="mail-panel-root"]');
    expect(mailRootAfterReconnect).toBe(mailRootBefore);

    // Direct userA -> userB switch (skipping logged_out) remounts MailPanel and clears unread dot when userB cache is empty
    appMocks.cachedMails = [];
    appMocks.cachedMailUpdatedAt = 0;
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'logged_in',
      username: 'userB',
      savedUsername: 'userB',
      effectiveUsername: 'userB',
      isAuthenticated: true,
      accountState: 'connected',
      savedAccounts: ['userB', 'userA'],
    };
    await rerender();
    const mailRootUserB = container.querySelector('[data-testid="mail-panel-root"]');
    expect(mailRootUserB).not.toBeNull();
    expect(mailRootUserB).not.toBe(mailRootBefore);
    expect(container.querySelector('[data-testid="mail-nav-dot"]')).toBeNull();
    expect(container.textContent).not.toContain('userA 未讀信');

    // Return to 熱門 (unmount MailPanel), simulate userB receiving a cached unread mail, then log out
    const hotBtn = Array.from(rail.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '熱門',
    )!;
    act(() => hotBtn.click());
    expect(container.querySelector('[data-testid="mail-panel-root"]')).toBeNull();

    appMocks.cachedMails = [
      {
        index: 1,
        date: '12/27',
        author: 'bobFriend',
        title: 'userB 未讀信',
        isUnread: true,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    appMocks.cachedMailUpdatedAt = Date.now();
    appMocks.bbsSnapshot = { ...appMocks.bbsSnapshot };
    await rerender();
    expect(container.querySelector('[data-testid="mail-nav-dot"]')).not.toBeNull();

    appMocks.cachedMails = [];
    appMocks.cachedMailUpdatedAt = 0;
    appMocks.bbsSnapshot = {
      ...appMocks.bbsSnapshot,
      status: 'disconnected' as unknown as 'logged_in',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: [],
    };
    await rerender();
    expect(container.querySelector('[data-testid="mail-nav-dot"]')).toBeNull();

    unmount();
  });

  it('resolves startupPage cleanly across viewports and defers Hot Articles fetch on mobile Favorites launch (#50)', async () => {
    expect(hasExplicitHashRoute('')).toBe(false);
    expect(hasExplicitHashRoute('#/')).toBe(false);
    expect(hasExplicitHashRoute('#/MobileComm')).toBe(true);
    expect(hasExplicitHashRoute('#/_hot')).toBe(true);

    // Explicit hash always wins over startupPage
    expect(
      resolveInitialLaunch({
        initialRoute: { board: 'NBA', article: null },
        hasExplicitHash: true,
        startupPage: 'favorites',
        lastVisitedBoard: 'MobileComm',
        favorites: ['Gossiping'],
      }),
    ).toMatchObject({ board: 'NBA', activeSection: 'boards', boardDrillOpen: true, skipInitialBoardFetch: false });

    // Favorites startup launches straight into BoardsPanel (both phone & unified 2-pane) and defers hot fetch
    expect(
      resolveInitialLaunch({
        initialRoute: { board: '__HOT__', article: null },
        hasExplicitHash: false,
        startupPage: 'favorites',
        lastVisitedBoard: null,
        favorites: ['Gossiping'],
      }),
    ).toMatchObject({ activeSection: 'boards', boardDrillOpen: false, boardTab: 'favorites', skipInitialBoardFetch: true });

    // Hot boards startup lands cleanly on BoardsPanel 'hot' tab
    expect(
      resolveInitialLaunch({
        initialRoute: { board: '__HOT__', article: null },
        hasExplicitHash: false,
        startupPage: 'hot_boards',
        lastVisitedBoard: 'MobileComm',
        favorites: ['Gossiping'],
      }),
    ).toMatchObject({ activeSection: 'boards', boardDrillOpen: false, boardTab: 'hot', skipInitialBoardFetch: true });

    // last_board opens directly into lastVisitedBoard
    expect(
      resolveInitialLaunch({
        initialRoute: { board: '__HOT__', article: null },
        hasExplicitHash: false,
        startupPage: 'last_board',
        lastVisitedBoard: 'MobileComm',
        favorites: ['Gossiping'],
      }),
    ).toMatchObject({ board: 'MobileComm', activeSection: 'boards', boardDrillOpen: true, skipInitialBoardFetch: false });

    // End-to-end mobile boot with startupPage: 'favorites' skips fetchHotArticles & preserves empty hash
    mockViewport(390);
    window.history.replaceState(null, '', window.location.pathname);
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { startupPage: 'favorites' } }),
    );
    appMocks.fetchHotArticles.mockClear();
    const { container, unmount } = await renderApp();
    expect(appMocks.fetchHotArticles).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');

    // Clicking the Hot nav tab hydrates Hot Articles on demand
    const hotBtn = Array.from(container.querySelectorAll('nav button')).find((b) =>
      b.textContent?.includes('熱門'),
    ) as HTMLButtonElement | undefined;
    expect(hotBtn).toBeDefined();
    await act(async () => {
      hotBtn!.click();
      await Promise.resolve();
    });
    expect(appMocks.fetchHotArticles).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/_hot');
    unmount();
  });

  it('Android native back button requires double-back within 2s at root Hot screen, expires cleanly, and resets on navigation/overlay/background', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));
    mockViewport(390);
    appMocks.isNative = true;
    const { container, unmount } = await renderApp();

    const triggerBack = async () => {
      await act(async () => {
        for (const fn of Array.from(appMocks.backButtonListeners)) {
          fn();
        }
        await Promise.resolve();
      });
    };

    expect(appMocks.backButtonListeners.size).toBe(1);

    // 1. LIFO overlay handler intercepts without showing exit prompt or exiting
    const overlayDismiss = vi.fn(() => true);
    const unregOverlay = registerBackHandler(overlayDismiss);
    await triggerBack();
    expect(overlayDismiss).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="global-toast"]')).toBeNull();
    expect(appMocks.exitApp).not.toHaveBeenCalled();
    unregOverlay();

    // 2. First root back shows confirmation toast and does NOT exit
    await triggerBack();
    const toast1 = container.querySelector('[data-testid="global-toast"]');
    expect(toast1?.textContent).toBe(EXIT_BACK_PROMPT_MESSAGE);
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // 3. Waiting full EXIT_BACK_CONFIRM_WINDOW_MS clears toast and disarms exit
    await act(async () => {
      vi.advanceTimersByTime(EXIT_BACK_CONFIRM_WINDOW_MS);
    });
    expect(container.querySelector('[data-testid="global-toast"]')).toBeNull();

    // Pressing back right after expiry re-arms instead of exiting
    await triggerBack();
    expect(container.querySelector('[data-testid="global-toast"]')?.textContent).toBe(
      EXIT_BACK_PROMPT_MESSAGE,
    );
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // 4. Navigating away immediately clears the exit toast and disarms exit
    const bottomNav = container.querySelector('[data-testid="mobile-bottom-nav"]') as HTMLElement;
    const settingsBtn = Array.from(bottomNav.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '設定',
    )!;
    await act(async () => {
      settingsBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="global-toast"]')).toBeNull();

    // Back from Settings returns to Hot (no exit, no toast)
    await triggerBack();
    expect(container.querySelector('[data-testid="global-toast"]')).toBeNull();
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // 5. Arming again and moving app to background disarms exit
    await triggerBack();
    expect(container.querySelector('[data-testid="global-toast"]')?.textContent).toBe(
      EXIT_BACK_PROMPT_MESSAGE,
    );
    await act(async () => {
      for (const fn of Array.from(appMocks.appStateListeners)) {
        fn({ isActive: false });
      }
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="global-toast"]')).toBeNull();

    // After resume, a single back only re-arms (does not immediately exit)
    await triggerBack();
    expect(container.querySelector('[data-testid="global-toast"]')?.textContent).toBe(
      EXIT_BACK_PROMPT_MESSAGE,
    );
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // 6. Second back within window exits cleanly and dismisses toast
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    await triggerBack();
    expect(appMocks.exitApp).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="global-toast"]')).toBeNull();

    unmount();
  });

  it('Android native double-back-to-exit supports custom Boards startup root and tablet navigation hierarchy', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T10:05:00.000Z'));

    // A. Mobile with custom startupPage = 'favorites': Boards root prompts once, exits on 2nd back
    mockViewport(390);
    appMocks.isNative = true;
    window.history.replaceState(null, '', window.location.pathname);
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { startupPage: 'favorites' } }),
    );
    const mobileView = await renderApp();
    const fireBack = async () => {
      await act(async () => {
        for (const fn of Array.from(appMocks.backButtonListeners)) {
          fn();
        }
        await Promise.resolve();
      });
    };

    await fireBack();
    expect(mobileView.container.querySelector('[data-testid="global-toast"]')?.textContent).toBe(
      EXIT_BACK_PROMPT_MESSAGE,
    );
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await fireBack();
    expect(appMocks.exitApp).toHaveBeenCalledTimes(1);
    mobileView.unmount();

    // B. Tablet (1024px) with default startupPage = 'hot': NBA drill -> Boards -> Hot -> prompt -> exit
    appMocks.exitApp.mockClear();
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/NBA');
    mockViewport(1024);
    const tabletView = await renderApp();

    // Back 1: NBA drill -> Boards list
    await fireBack();
    expect(tabletView.container.querySelector('[data-testid="boards-pane"]')).not.toBeNull();
    expect(tabletView.container.querySelector('[data-testid="global-toast"]')).toBeNull();
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // Back 2: Boards list -> Hot Articles root
    await fireBack();
    expect(tabletView.container.querySelector('[data-testid="boards-pane"]')).toBeNull();
    expect(tabletView.container.querySelector('[data-testid="global-toast"]')).toBeNull();
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // Back 3: Hot Articles root -> toast prompt
    await fireBack();
    expect(tabletView.container.querySelector('[data-testid="global-toast"]')?.textContent).toBe(
      EXIT_BACK_PROMPT_MESSAGE,
    );
    expect(appMocks.exitApp).not.toHaveBeenCalled();

    // Back 4 within window: exits
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await fireBack();
    expect(appMocks.exitApp).toHaveBeenCalledTimes(1);
    tabletView.unmount();
  });

  it('Mobile (< md): interactive swipe-back on a drilled board slides the full article-list pane over the peeking BoardsPanel with scrim and clears transforms after commit', async () => {
    vi.useFakeTimers();
    try {
      window.localStorage.clear();
      window.history.replaceState(null, '', '#/NBA');
      mockViewport(390);
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      const { container, unmount } = await renderApp();

      const boardsPane = container.querySelector('[data-testid="boards-pane"]') as HTMLElement;
      const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
      expect(boardsPane).not.toBeNull();
      expect(boardsPane.classList.contains('hidden')).toBe(true);
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(container.querySelector('[data-testid="boards-swipe-scrim"]')).toBeNull();

      vi.spyOn(listPane, 'getBoundingClientRect').mockReturnValue({
        width: 390,
        height: 780,
        top: 0,
        left: 0,
        right: 390,
        bottom: 780,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const makeTouch = (type: string, x: number, y: number) => {
        const list = type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 1, target: listPane }];
        const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
        Object.defineProperty(ev, 'touches', { value: list });
        Object.defineProperty(ev, 'changedTouches', {
          value: [{ clientX: x, clientY: y, identifier: 1, target: listPane }],
        });
        return ev;
      };

      const swipeTarget = listPane.firstElementChild as HTMLElement;
      act(() => {
        swipeTarget.dispatchEvent(makeTouch('touchstart', 60, 240));
        vi.advanceTimersByTime(16);
        swipeTarget.dispatchEvent(makeTouch('touchmove', 76, 240)); // lock at x=76
        vi.advanceTimersByTime(200);
        swipeTarget.dispatchEvent(makeTouch('touchmove', 276, 240)); // offset 200px
      });

      expect(boardsPane.classList.contains('hidden')).toBe(false);
      expect(container.querySelector('[data-testid="boards-swipe-scrim"]')).not.toBeNull();
      expect(listPane.classList.contains('swipe-back-surface-active')).toBe(true);
      expect(listPane.style.transform).toBe('translate3d(200px, 0, 0)');

      act(() => {
        vi.advanceTimersByTime(16);
        swipeTarget.dispatchEvent(makeTouch('touchend', 276, 240));
      });
      // Still animating out before commit fires
      expect(listPane.style.transform).toBe('translate3d(390px, 0, 0)');
      expect(listPane.classList.contains('hidden')).toBe(false);

      await act(async () => {
        vi.advanceTimersByTime(320);
      });
      // After commit: BoardsPanel visible, ArticleList hidden, inline transforms cleared
      expect(boardsPane.classList.contains('hidden')).toBe(false);
      expect(listPane.classList.contains('hidden')).toBe(true);
      expect(container.querySelector('[data-testid="boards-swipe-scrim"]')).toBeNull();
      expect(boardsPane.style.transform).toBe('');
      expect(listPane.style.transform).toBe('');

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('iPhone Duo adaptive layout: outer 466px puts nav rail on right edge (1-pane), unfolding to 669px Regular upgrades live to 2-pane, and sideways 951px keeps full 2-pane + right rail', async () => {
    try {
      // 1. Folded Outer Display (466×678): compact width + trailing vertical bar -> 1-pane + right rail (no bottom bar)
      mockViewport(466);
      document.documentElement.setAttribute('data-platform', 'ios');
      document.documentElement.setAttribute('data-ios-h-size-class', 'compact');
      document.documentElement.setAttribute('data-ios-vertical-bar-edge', 'trailing');

      const { container, unmount } = await renderApp();
      let rail = container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement | null;
      expect(rail).not.toBeNull();
      expect(rail!.getAttribute('data-nav-edge')).toBe('trailing');
      expect(rail!.getAttribute('data-native-vertical-bar')).toBe('true');
      expect(rail!.className).toContain('border-l');
      expect(rail!.className).not.toContain('pr-safe');
      expect(rail!.className).not.toContain('pt-safe');
      expect(container.querySelector('[data-testid="mobile-bottom-nav"]')).toBeNull();

      // Verify right rail sits AFTER panes stage in DOM flex order (trailing right edge)
      const workspaceFlex = rail!.parentElement as HTMLElement;
      expect(workspaceFlex.lastElementChild).toBe(rail);

      // 1-pane: article list visible, reader hidden until user picks an article
      const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
      const readerPane = container.querySelector('[data-testid="article-reader-pane"]') as HTMLElement;
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(readerPane.classList.contains('hidden')).toBe(true);

      // 2. Unfold live to Inner Display Upright (669×951): still < 768px, but Regular width -> 2-pane Master + Reader!
      await act(async () => {
        mockViewport(669);
        document.documentElement.setAttribute('data-ios-h-size-class', 'regular');
        document.documentElement.setAttribute('data-ios-vertical-bar-edge', 'trailing');
        window.dispatchEvent(new CustomEvent('minptt:ios-traits-change'));
        await Promise.resolve();
      });

      rail = container.querySelector('[data-testid="desktop-nav-rail"]') as HTMLElement | null;
      expect(rail).not.toBeNull();
      expect(rail!.getAttribute('data-nav-edge')).toBe('trailing');
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(readerPane.classList.contains('hidden')).toBe(false);
      expect(listPane.className).toContain('border-r');

      // 3. Fold back to standard candy-bar iPhone (390px, compact, verticalBarEdge=none) -> restores bottom nav
      await act(async () => {
        mockViewport(390);
        document.documentElement.setAttribute('data-ios-h-size-class', 'compact');
        document.documentElement.setAttribute('data-ios-vertical-bar-edge', 'none');
        window.dispatchEvent(new CustomEvent('minptt:ios-traits-change'));
        await Promise.resolve();
      });

      expect(container.querySelector('[data-testid="desktop-nav-rail"]')).toBeNull();
      expect(container.querySelector('[data-testid="mobile-bottom-nav"]')).not.toBeNull();

      unmount();
    } finally {
      document.documentElement.removeAttribute('data-platform');
      document.documentElement.removeAttribute('data-ios-h-size-class');
      document.documentElement.removeAttribute('data-ios-vertical-bar-edge');
    }
  });

  it('Mobile (390px): returns directly to BoardsPanel (收藏/紀錄) with swipe-back underlay & zero board fetch, while normal board articles still return to ArticleList', async () => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/_hot');
    const now = Date.now();
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['NBA', 'Gossiping'],
        bookmarks: [
          {
            id: 'M.1798600001.A.111',
            board: 'C_Chat',
            title: '[閒聊] 收藏測試文章',
            author: 'chatuser',
            date: '12/30',
            savedAt: now,
          },
        ],
        history: [
          {
            id: 'M.1798600002.A.222',
            board: 'Gossiping',
            title: '[問卦] 紀錄測試文章',
            author: 'gossipuser',
            date: '12/30',
            visitedAt: now - 60_000,
          },
        ],
      }),
    );
    mockViewport(390);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    appMocks.isNative = true;
    appMocks.fetchArticleDetail.mockImplementation(
      async ({ board, articleId }: { board: string; articleId: string }) => ({
        id: articleId,
        board,
        aid: '#1abcdefg',
        author: 'tester (測試)',
        authorId: 'tester',
        title: `[測試] ${board} ${articleId}`,
        category: '測試',
        cleanTitle: `${board} ${articleId}`,
        date: 'Wed Dec 30 09:00:00 2026',
        url: `https://www.ptt.cc/bbs/${board}/${articleId}.html`,
        lines: [{ segments: [{ type: 'text', text: '內文' }] }],
        pushes: [],
        media: [],
        stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      }),
    );
    const { container, unmount } = await renderApp();
    try {
      const bottomNav = container.querySelector('[data-testid="mobile-bottom-nav"]') as HTMLElement;
      const boardsNavBtn = Array.from(bottomNav.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('看板'),
      )!;
      await act(async () => {
        boardsNavBtn.click();
        await Promise.resolve();
      });

      const boardsPane = container.querySelector('[data-testid="boards-pane"]') as HTMLElement;
      const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
      const readerPane = container.querySelector('[data-testid="article-reader-pane"]') as HTMLElement;
      expect(boardsPane.classList.contains('hidden')).toBe(false);

      // Switch to 收藏 and scroll down
      act(() => {
        (container.querySelector('[data-testid="boards-tab-bookmarks"]') as HTMLButtonElement).click();
      });
      const boardsScroll = container.querySelector(
        '[data-testid="boards-list-scroll"]',
      ) as HTMLElement;
      boardsScroll.scrollTop = 180;
      act(() => {
        boardsScroll.dispatchEvent(new Event('scroll'));
      });

      const bookmarkRow = container.querySelector(
        '[data-bookmark-item="C_Chat:M.1798600001.A.111"]',
      ) as HTMLElement;
      expect(bookmarkRow).not.toBeNull();
      appMocks.fetchBoardPage.mockClear();

      // Open bookmark -> stays anchored on BoardsPanel, zero fetchBoardPage for C_Chat
      await act(async () => {
        (bookmarkRow.querySelector('button') as HTMLButtonElement).click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitForSelector(container, '[aria-label="返回列表"]');
      await act(async () => {
        await new Promise((r) => setTimeout(r, 260));
      });

      expect(readerPane.classList.contains('hidden')).toBe(false);
      expect(listPane.classList.contains('hidden')).toBe(true);
      expect(boardsPane.getAttribute('aria-hidden')).toBe('true');
      expect(container.querySelector('[data-testid="boards-pane"]')).toBe(boardsPane);
      expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();
      expect(appMocks.fetchArticleDetail).toHaveBeenCalledWith(
        expect.objectContaining({ board: 'C_Chat', articleId: 'M.1798600001.A.111' }),
      );

      // Simulate WebKit resetting scrollTop to 0 while hidden
      boardsScroll.scrollTop = 0;

      vi.spyOn(readerPane, 'getBoundingClientRect').mockReturnValue({
        width: 390,
        height: 844,
        top: 0,
        left: 0,
        right: 390,
        bottom: 844,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const makeTouch = (type: string, x: number, y: number) => {
        const list =
          type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 1, target: readerPane }];
        const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
        Object.defineProperty(ev, 'touches', { value: list });
        Object.defineProperty(ev, 'changedTouches', {
          value: [{ clientX: x, clientY: y, identifier: 1, target: readerPane }],
        });
        return ev;
      };
      const swipeTarget = () => readerPane.firstElementChild as HTMLElement;

      // Interactive swipe-back from bookmark reveals BoardsPanel (not ArticleList) with scrollTop restored
      vi.useFakeTimers();
      try {
        act(() => {
          swipeTarget().dispatchEvent(makeTouch('touchstart', 40, 240));
          vi.advanceTimersByTime(16);
          swipeTarget().dispatchEvent(makeTouch('touchmove', 58, 240));
          vi.advanceTimersByTime(200);
          swipeTarget().dispatchEvent(makeTouch('touchmove', 258, 240));
        });
        expect(boardsPane.classList.contains('hidden')).toBe(false);
        expect(boardsPane.className).toContain('pointer-events-none');
        expect(boardsPane.style.transform).toContain('translate3d(');
        expect(boardsScroll.scrollTop).toBe(180);
        expect(listPane.classList.contains('hidden')).toBe(true);

        act(() => {
          vi.advanceTimersByTime(16);
          swipeTarget().dispatchEvent(makeTouch('touchend', 258, 240));
          vi.advanceTimersByTime(400);
        });
      } finally {
        vi.useRealTimers();
      }

      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(boardsPane.classList.contains('hidden')).toBe(false);
      expect(boardsPane.style.transform).toBe('');
      expect(listPane.classList.contains('hidden')).toBe(true);
      expect(boardsScroll.scrollTop).toBe(180);
      expect(container.querySelector('[data-bookmark-item="C_Chat:M.1798600001.A.111"]')).not.toBeNull();
      expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();

      // Switch to 紀錄 -> open article -> header ← and Android backButton both return directly to 紀錄
      act(() => {
        (container.querySelector('[data-testid="boards-tab-history"]') as HTMLButtonElement).click();
      });
      const historyBtn = container.querySelector(
        '[data-history-item="Gossiping:M.1798600002.A.222"] button',
      ) as HTMLButtonElement;
      expect(historyBtn).not.toBeNull();
      await act(async () => {
        historyBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      const backBtn = (await waitForSelector(container, '[aria-label="返回列表"]')) as HTMLButtonElement;
      expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();
      await act(async () => {
        backBtn.click();
        await Promise.resolve();
      });
      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(boardsPane.classList.contains('hidden')).toBe(false);
      expect(listPane.classList.contains('hidden')).toBe(true);
      expect(container.querySelector('[data-history-item="Gossiping:M.1798600002.A.222"]')).not.toBeNull();

      // Re-open history article and press Android backButton
      await act(async () => {
        (
          container.querySelector(
            '[data-history-item="Gossiping:M.1798600002.A.222"] button',
          ) as HTMLButtonElement
        ).click();
        await Promise.resolve();
      });
      await waitForSelector(container, '[aria-label="返回列表"]');
      await act(async () => {
        for (const cb of appMocks.backButtonListeners) cb();
        await Promise.resolve();
      });
      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(boardsPane.classList.contains('hidden')).toBe(false);
      expect(listPane.classList.contains('hidden')).toBe(true);
      expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();

      // Tapping the board pill inside ArticleReader explicitly drills into that board
      act(() => {
        (container.querySelector('[data-testid="boards-tab-bookmarks"]') as HTMLButtonElement).click();
      });
      await act(async () => {
        (
          container.querySelector(
            '[data-bookmark-item="C_Chat:M.1798600001.A.111"] button',
          ) as HTMLButtonElement
        ).click();
        await Promise.resolve();
        await Promise.resolve();
      });
      const boardPill = (await waitForSelector(
        container,
        'button[title="前往 C_Chat 看板"]',
      )) as HTMLButtonElement;
      await act(async () => {
        boardPill.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(appMocks.fetchBoardPage).toHaveBeenCalledWith(
        expect.objectContaining({ board: 'C_Chat' }),
      );

      // No regression: return to 最愛, drill into NBA, open article -> swipe-back & ← still return to ArticleList (NBA)
      await act(async () => {
        (container.querySelector('button[aria-label="返回看板列表"]') as HTMLButtonElement).click();
        await Promise.resolve();
      });
      const favTab = Array.from(boardsPane.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '最愛',
      ) as HTMLButtonElement;
      act(() => favTab.click());
      await act(async () => {
        (container.querySelector('[data-favorite-board="NBA"] button') as HTMLButtonElement).click();
        await Promise.resolve();
        await Promise.resolve();
      });
      const nbaArticleBtn = Array.from(listPane.querySelectorAll('button, [data-article-key]')).find(
        (el) => el.textContent?.includes('看板文章測試'),
      ) as HTMLElement;
      expect(nbaArticleBtn).toBeDefined();
      await act(async () => {
        nbaArticleBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitForSelector(container, '[aria-label="返回列表"]');
      await act(async () => {
        await new Promise((r) => setTimeout(r, 260));
      });

      vi.useFakeTimers();
      try {
        act(() => {
          swipeTarget().dispatchEvent(makeTouch('touchstart', 40, 240));
          vi.advanceTimersByTime(16);
          swipeTarget().dispatchEvent(makeTouch('touchmove', 58, 240));
          vi.advanceTimersByTime(200);
          swipeTarget().dispatchEvent(makeTouch('touchmove', 258, 240));
        });
        expect(listPane.classList.contains('hidden')).toBe(false);
        expect(listPane.style.transform).toContain('translate3d(');
        expect(boardsPane.classList.contains('hidden')).toBe(true);

        act(() => {
          vi.advanceTimersByTime(16);
          swipeTarget().dispatchEvent(makeTouch('touchend', 258, 240));
          vi.advanceTimersByTime(400);
        });
      } finally {
        vi.useRealTimers();
      }

      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(listPane.style.transform).toBe('');
      expect(boardsPane.classList.contains('hidden')).toBe(true);

      // Header ← on drilled board article also returns to ArticleList
      await act(async () => {
        const btn = Array.from(listPane.querySelectorAll('button, [data-article-key]')).find((el) =>
          el.textContent?.includes('看板文章測試'),
        ) as HTMLElement;
        btn.click();
        await Promise.resolve();
      });
      const nbaBackBtn = (await waitForSelector(
        container,
        '[aria-label="返回列表"]',
      )) as HTMLButtonElement;
      await act(async () => {
        nbaBackBtn.click();
        await Promise.resolve();
      });
      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(boardsPane.classList.contains('hidden')).toBe(true);
    } finally {
      vi.useRealTimers();
      unmount();
    }
  });

  it('Mobile (390px): keeps MailPanel mounted as the push/swipe-back underlay when opening a tracked article without fetching the target board', async () => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/_hot');
    mockViewport(390);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    appMocks.isNative = true;
    trackedThreadsStore.resetForTests();
    const checkSpy = vi
      .spyOn(trackedThreadsStore, 'checkForUpdates')
      .mockResolvedValue({ checkedCount: 0, updatedCount: 0, skippedByCooldown: true });
    const now = Date.now();
    trackedThreadsStore.upsert('myuser', {
      board: 'Test',
      articleId: 'M.1798500001.A.123',
      title: '[測試] 34g',
      author: 'starahsu',
      source: 'auto_push',
      lastSeenFloor: 2,
      latestKnownFloor: 2,
      now,
    });
    const { container, unmount } = await renderApp();
    try {
      const bottomNav = container.querySelector('[data-testid="mobile-bottom-nav"]') as HTMLElement;
      expect(bottomNav).not.toBeNull();
      const mailNavBtn = Array.from(bottomNav.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('信箱'),
      )!;
      await act(async () => {
        mailNavBtn.click();
        await Promise.resolve();
      });

      const trackedTab = (await waitForSelector(
        container,
        '[data-testid="mail-subtab-tracked"]',
      )) as HTMLButtonElement;
      expect(trackedTab).not.toBeNull();
      await act(async () => {
        trackedTab.click();
        await Promise.resolve();
      });

      const row = (await waitForSelector(
        container,
        '[data-testid="tracked-row-test:M.1798500001.A.123"]',
      )) as HTMLElement;
      expect(row).not.toBeNull();

      // Simulate scrolling down inside 追蹤 before opening an article (WebKit resets scrollTop on display:none)
      const trackedScroll = container.querySelector(
        '[data-testid="tracked-threads-scroll"]',
      ) as HTMLElement;
      trackedScroll.scrollTop = 180;
      act(() => {
        trackedScroll.dispatchEvent(new Event('scroll'));
      });

      const mailPane = container.querySelector('[data-testid="mail-pane"]') as HTMLElement;
      expect(mailPane).not.toBeNull();
      appMocks.fetchBoardPage.mockClear();

      // Open tracked article -> stays inside 信箱, reader pushes over MailPanel, zero board fetch for Test
      await act(async () => {
        row.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitForSelector(container, '[aria-label="返回列表"]');
      // Wait for push transition timer (230ms) to finish settling so MailPanel enters hidden state
      await act(async () => {
        await new Promise((r) => setTimeout(r, 260));
      });

      const readerPane = container.querySelector('[data-testid="article-reader-pane"]') as HTMLElement;
      const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
      expect(readerPane.classList.contains('hidden')).toBe(false);
      expect(listPane.classList.contains('hidden')).toBe(true);
      expect(container.querySelector('[data-testid="boards-pane"]')).toBeNull();
      expect(container.querySelector('[data-testid="mail-pane"]')).toBe(mailPane);
      expect(mailPane.getAttribute('aria-hidden')).toBe('true');
      expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();
      expect(appMocks.fetchArticleDetail).toHaveBeenCalledWith(
        expect.objectContaining({ board: 'Test', articleId: 'M.1798500001.A.123' }),
      );

      // Simulate WebKit resetting scrollTop to 0 while MailPanel was display:none
      trackedScroll.scrollTop = 0;

      // Start interactive swipe-back on ArticleReader -> MailPanel (not ArticleList) peeks as underlay
      vi.spyOn(readerPane, 'getBoundingClientRect').mockReturnValue({
        width: 390,
        height: 844,
        top: 0,
        left: 0,
        right: 390,
        bottom: 844,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const makeTouch = (type: string, x: number, y: number) => {
        const list =
          type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 1, target: readerPane }];
        const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
        Object.defineProperty(ev, 'touches', { value: list });
        Object.defineProperty(ev, 'changedTouches', {
          value: [{ clientX: x, clientY: y, identifier: 1, target: readerPane }],
        });
        return ev;
      };
      const swipeTarget = readerPane.firstElementChild as HTMLElement;
      vi.useFakeTimers();
      try {
        act(() => {
          swipeTarget.dispatchEvent(makeTouch('touchstart', 40, 240));
          vi.advanceTimersByTime(16);
          swipeTarget.dispatchEvent(makeTouch('touchmove', 58, 240));
          vi.advanceTimersByTime(200);
          swipeTarget.dispatchEvent(makeTouch('touchmove', 258, 240));
        });

        expect(mailPane.classList.contains('hidden')).toBe(false);
        expect(mailPane.className).toContain('pointer-events-none');
        expect(mailPane.style.transform).toContain('translate3d(');
        expect(trackedScroll.scrollTop).toBe(180);
        expect(listPane.classList.contains('hidden')).toBe(true);
        expect(container.querySelector('[data-testid="reader-swipe-scrim"]')).not.toBeNull();
        const peekingNav = container.querySelector('[data-testid="mobile-bottom-nav"]')!;
        const activeMailBtn = Array.from(peekingNav.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('信箱'),
        );
        expect(activeMailBtn?.getAttribute('aria-current')).toBe('page');

        // Release past commit threshold -> settles cleanly back to MailPanel 追蹤 tab with transforms cleared
        act(() => {
          vi.advanceTimersByTime(16);
          swipeTarget.dispatchEvent(makeTouch('touchend', 258, 240));
          vi.advanceTimersByTime(400);
        });
      } finally {
        vi.useRealTimers();
      }

      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(container.querySelector('[data-testid="mail-pane"]')).toBe(mailPane);
      expect(mailPane.classList.contains('hidden')).toBe(false);
      expect(mailPane.style.transform).toBe('');
      expect(trackedScroll.scrollTop).toBe(180);
      expect(
        container
          .querySelector<HTMLButtonElement>('[data-testid="mail-subtab-tracked"]')
          ?.getAttribute('aria-selected'),
      ).toBe('true');

      // Re-open and press Android hardware backButton -> also returns directly to 追蹤 without exiting
      await act(async () => {
        (
          container.querySelector('[data-testid="tracked-row-test:M.1798500001.A.123"]') as HTMLElement
        ).click();
        await Promise.resolve();
      });
      await waitForSelector(container, '[aria-label="返回列表"]');
      expect(readerPane.classList.contains('hidden')).toBe(false);
      expect(appMocks.backButtonListeners.size).toBeGreaterThan(0);
      await act(async () => {
        for (const cb of appMocks.backButtonListeners) cb();
        await Promise.resolve();
      });
      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(mailPane.classList.contains('hidden')).toBe(false);
      expect(appMocks.fetchBoardPage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      checkSpy.mockRestore();
      trackedThreadsStore.resetForTests();
      unmount();
    }
  });

  it('Tablet (>= md): toggles single-pane phone layout from Settings, persists it, uses compact dock, and supports swipe-back above 768px (#71)', async () => {
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 820, configurable: true, writable: true });
    mockViewport(820);

    const { container, unmount } = await renderApp();
    try {
      // Initially 2-pane with left rail
      expect(container.querySelector('[data-testid="desktop-nav-rail"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="mobile-bottom-nav"]')).toBeNull();

      // Open Settings and verify layout-mode toggle is visible
      const rail = container.querySelector('[data-testid="desktop-nav-rail"]')!;
      const settingsBtn = Array.from(rail.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('設定'),
      )!;
      await act(async () => {
        settingsBtn.click();
        await Promise.resolve();
      });

      const layoutRow = await waitForSelector(container, '[data-testid="settings-layout-mode-row"]');
      expect(layoutRow).not.toBeNull();
      expect(
        container
          .querySelector<HTMLButtonElement>('[data-testid="settings-layout-mode-auto"]')
          ?.getAttribute('aria-pressed'),
      ).toBe('true');

      // Switch to single-pane -> left rail swaps to bottom 4-tab nav; toggle stays visible
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="settings-layout-mode-single"]')!
          .click();
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="desktop-nav-rail"]')).toBeNull();
      const bottomNav = container.querySelector('[data-testid="mobile-bottom-nav"]')!;
      expect(bottomNav).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-layout-mode-row"]')).not.toBeNull();
      expect(
        container
          .querySelector<HTMLButtonElement>('[data-testid="settings-layout-mode-single"]')
          ?.getAttribute('aria-pressed'),
      ).toBe('true');

      // Return to 熱門 -> single-pane list (reader hidden)
      const hotBtn = Array.from(bottomNav.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('熱門'),
      )!;
      await act(async () => {
        hotBtn.click();
        await Promise.resolve();
      });
      const listPane = container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
      const readerPane = container.querySelector('[data-testid="article-reader-pane"]') as HTMLElement;
      expect(listPane.classList.contains('hidden')).toBe(false);
      expect(readerPane.classList.contains('hidden')).toBe(true);

      // Open article -> full-width reader with visible back button and forced compact dock
      const articleBtn = await waitForSelector(container, 'button');
      expect(articleBtn).not.toBeNull();
      const hotItem = Array.from(listPane.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('熱門測試文章'),
      )!;
      await act(async () => {
        hotItem.click();
        await Promise.resolve();
      });

      const backBtn = (await waitForSelector(container, '[aria-label="返回列表"]')) as HTMLButtonElement;
      expect(backBtn).not.toBeNull();
      expect(backBtn.className.split(/\s+/)).not.toContain('md:hidden');
      const mobileDock = (await waitForSelector(
        container,
        '[data-testid="reader-mobile-bottom-actions"]',
      )) as HTMLElement;
      expect(mobileDock).not.toBeNull();
      expect(mobileDock.className.split(/\s+/)).not.toContain('@[30rem]/reader:hidden');
      const headerMore = container.querySelector<HTMLButtonElement>(
        '[data-testid="reader-header-more"]',
      )!;
      expect(headerMore.className.split(/\s+/)).not.toContain('@[30rem]/reader:flex');

      // Wait for push transition to settle, then swipe back across 820px width (>= 768px)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 260));
      });
      vi.spyOn(readerPane, 'getBoundingClientRect').mockReturnValue({
        width: 820,
        height: 1180,
        top: 0,
        left: 0,
        right: 820,
        bottom: 1180,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const makeTouch = (type: string, x: number, y: number) => {
        const list =
          type === 'touchend' ? [] : [{ clientX: x, clientY: y, identifier: 1, target: readerPane }];
        const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
        Object.defineProperty(ev, 'touches', { value: list });
        Object.defineProperty(ev, 'changedTouches', {
          value: [{ clientX: x, clientY: y, identifier: 1, target: readerPane }],
        });
        return ev;
      };
      const swipeTarget = readerPane.firstElementChild as HTMLElement;
      vi.useFakeTimers();
      try {
        act(() => {
          swipeTarget.dispatchEvent(makeTouch('touchstart', 40, 300));
          vi.advanceTimersByTime(16);
          swipeTarget.dispatchEvent(makeTouch('touchmove', 60, 300));
          vi.advanceTimersByTime(200);
          swipeTarget.dispatchEvent(makeTouch('touchmove', 420, 300));
        });
        expect(listPane.classList.contains('hidden')).toBe(false);
        expect(listPane.style.transform).toContain('translate3d(');
        act(() => {
          vi.advanceTimersByTime(16);
          swipeTarget.dispatchEvent(makeTouch('touchend', 420, 300));
          vi.advanceTimersByTime(400);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(readerPane.classList.contains('hidden')).toBe(true);
      expect(listPane.classList.contains('hidden')).toBe(false);
    } finally {
      vi.useRealTimers();
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
      unmount();
    }

    // Persists across remount at 820px
    const prevInnerWidth2 = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 820, configurable: true, writable: true });
    mockViewport(820);
    const second = await renderApp();
    try {
      expect(second.container.querySelector('[data-testid="desktop-nav-rail"]')).toBeNull();
      expect(second.container.querySelector('[data-testid="mobile-bottom-nav"]')).not.toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth2,
        configurable: true,
        writable: true,
      });
      second.unmount();
    }

    // Phone (< md): hides the large-screen layout-mode toggle in Settings
    mockViewport(390);
    const phone = await renderApp();
    try {
      const phoneNav = phone.container.querySelector('[data-testid="mobile-bottom-nav"]')!;
      const phoneSettingsBtn = Array.from(phoneNav.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('設定'),
      )!;
      await act(async () => {
        phoneSettingsBtn.click();
        await Promise.resolve();
      });
      await waitForSelector(phone.container, '[data-testid="settings-reader-dock-side"]');
      expect(phone.container.querySelector('[data-testid="settings-layout-mode-row"]')).toBeNull();
    } finally {
      phone.unmount();
    }
  });

  it('preserves BoardsPanel scrollTop after drilling into a board, opening an article, and navigating back twice (mobile + 2-pane)', async () => {
    // 1. Mobile single-pane: 看板 (scroll 420) -> NBA -> article -> back #1 -> back #2 -> still 420
    mockViewport(390);
    const mobile = await renderApp();
    try {
      const bottomNav = mobile.container.querySelector('[data-testid="mobile-bottom-nav"]')!;
      const boardsBtn = Array.from(bottomNav.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('看板'),
      )!;
      act(() => boardsBtn.click());

      const boardsPane = mobile.container.querySelector('[data-testid="boards-pane"]') as HTMLElement;
      const boardsScroll = mobile.container.querySelector(
        '[data-testid="boards-list-scroll"]',
      ) as HTMLElement;
      expect(boardsPane).not.toBeNull();
      expect(boardsScroll).not.toBeNull();

      boardsScroll.scrollTop = 420;
      act(() => {
        boardsScroll.dispatchEvent(new Event('scroll'));
      });

      // Drill into NBA
      const nbaRowBtn = mobile.container.querySelector(
        '[data-favorite-board="NBA"] button',
      ) as HTMLButtonElement;
      await act(async () => {
        nbaRowBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 260));
      });
      expect(mobile.container.querySelector('[data-testid="boards-pane"]')).toBe(boardsPane);

      // Open an article inside NBA -> BoardsPanel MUST stay mounted (hidden), not unmount!
      const listPane = mobile.container.querySelector('[data-testid="article-list-pane"]') as HTMLElement;
      const articleRow = Array.from(listPane.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('看板文章測試'),
      )!;
      expect(articleRow).toBeTruthy();
      await act(async () => {
        articleRow.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitForSelector(mobile.container, '[aria-label="返回列表"]');
      expect(mobile.container.querySelector('[data-testid="boards-pane"]')).toBe(boardsPane);

      // Simulate WebKit resetting scrollTop to 0 while BoardsPanel is display:none
      boardsScroll.scrollTop = 0;

      // Back #1: reader -> NBA article list
      await act(async () => {
        mobile.container.querySelector<HTMLButtonElement>('[aria-label="返回列表"]')!.click();
        await Promise.resolve();
      });
      expect(mobile.container.querySelector('[data-testid="boards-pane"]')).toBe(boardsPane);

      // Back #2: NBA article list -> 看板 (hold rAF so we can simulate a stale WebKit scrollTop=0 before first paint)
      const pendingRafs: FrameRequestCallback[] = [];
      const rafSpy = vi
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation((cb: FrameRequestCallback) => {
          pendingRafs.push(cb);
          return pendingRafs.length;
        });
      try {
        const backToBoardsBtn = listPane.querySelector<HTMLButtonElement>(
          'button[aria-label="返回看板列表"]',
        )!;
        act(() => {
          backToBoardsBtn.click();
        });
        expect(mobile.container.querySelector('[data-testid="boards-pane"]')).toBe(boardsPane);
        expect(boardsScroll.scrollTop).toBe(420);

        // Stale WebKit scrollTop=0 right after reveal (before next frame) must not wipe saved 420
        boardsScroll.scrollTop = 0;
        act(() => {
          boardsScroll.dispatchEvent(new Event('scroll'));
        });
        act(() => {
          while (pendingRafs.length > 0) {
            pendingRafs.shift()!(performance.now());
          }
        });
        expect(boardsScroll.scrollTop).toBe(420);
      } finally {
        rafSpy.mockRestore();
      }
    } finally {
      mobile.unmount();
    }

    // 2. Tablet/Desktop 2-pane: BoardsPanel unmounts when drilling in, yet remount restores 360
    mockViewport(1024);
    const tablet = await renderApp();
    try {
      const rail = tablet.container.querySelector('[data-testid="desktop-nav-rail"]')!;
      const boardsBtn = Array.from(rail.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('看板'),
      )!;
      act(() => boardsBtn.click());

      const boardsScroll = tablet.container.querySelector(
        '[data-testid="boards-list-scroll"]',
      ) as HTMLElement;
      boardsScroll.scrollTop = 360;
      act(() => {
        boardsScroll.dispatchEvent(new Event('scroll'));
      });

      const nbaRowBtn = tablet.container.querySelector(
        '[data-favorite-board="NBA"] button',
      ) as HTMLButtonElement;
      await act(async () => {
        nbaRowBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(tablet.container.querySelector('[data-testid="boards-pane"]')).toBeNull();

      const backToBoardsBtn = tablet.container.querySelector<HTMLButtonElement>(
        'button[aria-label="返回看板列表"]',
      )!;
      act(() => backToBoardsBtn.click());

      const remountedScroll = tablet.container.querySelector(
        '[data-testid="boards-list-scroll"]',
      ) as HTMLElement;
      expect(remountedScroll).not.toBeNull();
      expect(remountedScroll.scrollTop).toBe(360);
    } finally {
      tablet.unmount();
    }
  });

  it('applies explicit Hot Articles refresh immediately even when scrolled down (>= 120px) instead of deferring to pending banner', async () => {
    mockViewport(390);
    const refreshedHot: ArticleSummary[] = [
      {
        ...appMocks.hotArticles[0],
        id: 'M.1798269999.A.NEW',
        title: '[爆卦] 手動刷新立即顯示的新熱門',
        cleanTitle: '手動刷新立即顯示的新熱門',
        aid: '#1newhot1',
      },
    ];
    let callCount = 0;
    appMocks.fetchHotArticles.mockImplementation(async () => {
      callCount += 1;
      return {
        articles: callCount >= 2 ? refreshedHot : appMocks.hotArticles,
        scannedBoards: ['NBA', 'Gossiping'],
        skippedOver18Boards: [],
        updatedAt: Date.now(),
      };
    });

    const view = await renderApp();
    try {
      const scrollEl = view.container.querySelector<HTMLDivElement>(
        '[data-testid="article-list-scroll"]',
      )!;
      expect(scrollEl).not.toBeNull();
      expect(view.container.textContent).toContain('熱門測試文章');

      // Scroll down past the 120px defer threshold
      scrollEl.scrollTop = 360;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });

      // Click explicit Refresh button -> opts.refresh=true must update list immediately
      const refreshBtn = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="重新整理文章列表"]',
      )!;
      expect(refreshBtn).not.toBeNull();
      await act(async () => {
        refreshBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(view.container.textContent).toContain('手動刷新立即顯示的新熱門');
      expect(view.container.textContent).not.toContain('有新熱門文章');
    } finally {
      view.unmount();
    }
  });

  it('schedules opt-in dailyAutoLogin with 2-5s jitter after hydration, deduplicates resume, and cancels on backgrounding (Issue #97)', async () => {
    vi.useFakeTimers();
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5); // 3,500ms jitter
    let view: Awaited<ReturnType<typeof renderApp>> | null = null;
    try {
      mockViewport(390);
      appMocks.isNative = true;
      appMocks.bbsSnapshot = {
        ...appMocks.bbsSnapshot,
        status: 'disconnected' as unknown as 'logged_in',
        isAuthenticated: false,
        accountState: 'offline_ready',
        hasSavedCredentials: true,
        savedUsername: 'myuser',
        effectiveUsername: 'myuser',
      };

      // 1. Default OFF: never calls tryDailyAutoLogin even after jitter
      view = await renderApp();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(appMocks.tryDailyAutoLogin).not.toHaveBeenCalled();
      view.unmount();
      view = null;

      // 2. Enabled in settings: waits for refreshSavedAccounts(), deduplicates cold boot + appStateChange(true), fires after 3,500ms
      window.localStorage.setItem(
        'minptt_state_v1',
        JSON.stringify({ settings: { dailyAutoLogin: true } }),
      );
      let resolveRefresh!: (accounts: string[]) => void;
      appMocks.refreshSavedAccounts.mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            resolveRefresh = resolve;
          }),
      );
      view = await renderApp();
      // Early appStateChange(true) before hydration resolves must NOT schedule yet
      act(() => {
        for (const fn of Array.from(appMocks.appStateListeners)) fn({ isActive: true });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(appMocks.tryDailyAutoLogin).not.toHaveBeenCalled();

      // Finish hydration and immediately emit duplicate appStateChange(true)
      await act(async () => {
        resolveRefresh(['myuser']);
        await Promise.resolve();
        await Promise.resolve();
        for (const fn of Array.from(appMocks.appStateListeners)) fn({ isActive: true });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_400);
      });
      expect(appMocks.tryDailyAutoLogin).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(appMocks.tryDailyAutoLogin).toHaveBeenCalledTimes(1);
      expect(appMocks.tryDailyAutoLogin.mock.calls[0]?.[0]?.isForeground?.()).toBe(true);

      // 3. Backgrounding during jitter cancels the pending call
      appMocks.tryDailyAutoLogin.mockClear();
      act(() => {
        for (const fn of Array.from(appMocks.appStateListeners)) fn({ isActive: false });
        for (const fn of Array.from(appMocks.appStateListeners)) fn({ isActive: true });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      act(() => {
        for (const fn of Array.from(appMocks.appStateListeners)) fn({ isActive: false });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(appMocks.tryDailyAutoLogin).not.toHaveBeenCalled();

      // 4. Resume when WKWebView visibilityState briefly lags behind appStateChange(true) still schedules
      const visDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      try {
        act(() => {
          for (const fn of Array.from(appMocks.appStateListeners)) fn({ isActive: true });
        });
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_600);
        });
        expect(appMocks.tryDailyAutoLogin).toHaveBeenCalledTimes(1);
      } finally {
        if (visDesc) {
          Object.defineProperty(document, 'visibilityState', visDesc);
        } else {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        }
      }
    } finally {
      view?.unmount();
      randomSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

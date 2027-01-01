// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary, HotArticleItem, MailSummary, MediaItem } from '../../shared/types';
import { HOT_ARTICLES_BOARD } from '../../shared/types';
import { getBig5ByteLength } from '../../shared/aid';
import { clearAllBackHandlers, dispatchBackButton } from '../lib/backButton';
import { SHEET_DISMISS_OUT_MS } from '../hooks/useSheetSwipeDismiss';

const mocks = vi.hoisted(() => ({
  isNativeApp: false,
  bbsRev: 0,
  bbsListeners: new Set<() => void>(),
  bbsSnapshot: {
    status: 'logged_in',
    statusMessage: '已登入',
    username: 'myuser',
    savedUsername: 'myuser',
    effectiveUsername: 'myuser',
    isAuthenticated: true,
    isReconnecting: false,
    accountState: 'connected',
    hasSavedCredentials: true,
    savedAccounts: [],
    isBusy: false,
    lastError: null,
    autoLoginBlockedUntil: null,
    ddosBlockedUntil: null,
    lastConnectedAt: null,
  } as {
    status:
      | 'disconnected'
      | 'connecting'
      | 'logging_in'
      | 'logged_in'
      | 'busy'
      | 'error'
      | 'needs_kick_confirm'
      | 'needs_2fa';
    statusMessage: string;
    username: string | null;
    savedUsername: string | null;
    effectiveUsername: string | null;
    isAuthenticated: boolean;
    isReconnecting: boolean;
    accountState: 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected';
    hasSavedCredentials: boolean;
    savedAccounts: string[];
    isBusy: boolean;
    lastError: string | null;
    autoLoginBlockedUntil?: number | null;
    ddosBlockedUntil?: number | null;
    lastConnectedAt?: number | null;
  },
  cachedMails: [] as MailSummary[],
  fetchMailList: vi.fn<() => Promise<MailSummary[]>>(async () => []),
  fetchOlderMails: vi.fn<(minIndex: number) => Promise<MailSummary[]>>(async () => []),
  fetchMailDetail: vi.fn<(index: number, fallback?: unknown) => Promise<{ index: number; author: string; authorId: string; title: string; date: string; lines: string[] }>>(
    async (index) => ({
      index,
      author: 'friend1',
      authorId: 'friend1',
      title: '測試站內信',
      date: '12/27',
      lines: ['信件內容'],
    }),
  ),
  sendMail: vi.fn<(opts: unknown) => Promise<void>>(async () => {}),
  deleteMail: vi.fn<(index: number) => Promise<void>>(async () => {}),
  login: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  reconnectNow: vi.fn<() => Promise<boolean>>(async () => true),
  respondKickDuplicate: vi.fn<(kick: boolean) => Promise<void>>(async () => {}),
  submit2faCode: vi.fn<(code: string) => Promise<void>>(async () => {}),
  disconnect: vi.fn<(...args: unknown[]) => void>(),
  cancelPendingAuth: vi.fn<() => void>(),
  refreshSavedAccounts: vi.fn<() => Promise<string[]>>(async () => []),
  loginSavedAccount: vi.fn<(username: string) => Promise<void>>(async () => {}),
  switchAccount: vi.fn<(username: string) => Promise<void>>(async () => {}),
  removeSavedAccount: vi.fn<(username: string) => Promise<void>>(async () => {}),
  deleteArticle: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  pushArticle: vi.fn<(...args: unknown[]) => Promise<number>>(async () => 1),
  postArticle: vi.fn<(opts: { board: string; category?: string; title: string; body: string }) => Promise<{ aid: string; articleId: string }>>(
    async () => ({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' }),
  ),
  replyArticle: vi.fn<(opts: { board: string; aid: string; title?: string; body: string; quoteOriginal?: boolean }) => Promise<{ aid: string; articleId: string }>>(
    async () => ({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' }),
  ),
  editArticle: vi.fn<
    (opts: { board: string; aid: string; title?: string; body?: string; originalBody?: string }) => Promise<void>
  >(async () => {}),
  fetchArticleDetail: vi.fn<(params: { board: string; articleId: string; over18?: boolean; refresh?: boolean; signal?: AbortSignal }) => Promise<ArticleDetail>>(),
  getNativeDeviceInfo: vi.fn<() => Promise<{ platform: 'ios' | 'android'; model: string } | null>>(
    async () => null,
  ),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.isNativeApp,
    getPlatform: () => (mocks.isNativeApp ? 'ios' : 'web'),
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

vi.mock('../hooks/useBbsSession', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (fn: () => void) => {
    mocks.bbsListeners.add(fn);
    return () => {
      mocks.bbsListeners.delete(fn);
    };
  };
  return {
    useBbsSession: () => {
      useSyncExternalStore(subscribe, () => mocks.bbsRev);
      return mocks.bbsSnapshot;
    },
    useBbsSessionSelector: (selector: (snap: unknown) => unknown) => {
      useSyncExternalStore(subscribe, () => mocks.bbsRev);
      return selector(mocks.bbsSnapshot);
    },
  };
});

vi.mock('../backend/bbsSessionProxy', async () => {
  const actual = await vi.importActual<typeof import('../bbs/session')>('../bbs/session');
  return {
    EditPartialError: actual.EditPartialError,
    isEditPartialError: actual.isEditPartialError,
    pttBbsSession: {
      getSnapshot: () => mocks.bbsSnapshot,
      getLastUsername: () => 'myuser',
      getDdosBlockedUntil: vi.fn<(u?: string | null) => number | null>(() => null),
      getCachedMailList: () => ({ mails: mocks.cachedMails, updatedAt: Date.now() }),
      getCachedMailDetail: () => null,
      markCachedMailRead: vi.fn(),
      setAllowOver18: vi.fn(),
      fetchMailList: () => mocks.fetchMailList(),
      fetchOlderMails: (minIndex: number) => mocks.fetchOlderMails(minIndex),
      fetchMailDetail: (index: number, fallback?: unknown) => mocks.fetchMailDetail(index, fallback),
      sendMail: (opts: unknown) => mocks.sendMail(opts),
      deleteMail: (index: number) => mocks.deleteMail(index),
      login: (...args: unknown[]) => mocks.login(...args),
      reconnectNow: () => mocks.reconnectNow(),
      respondKickDuplicate: (kick: boolean) => mocks.respondKickDuplicate(kick),
      submit2faCode: (code: string) => mocks.submit2faCode(code),
      disconnect: (...args: unknown[]) => mocks.disconnect(...args),
      cancelPendingAuth: () => mocks.cancelPendingAuth(),
      refreshSavedAccounts: () => mocks.refreshSavedAccounts(),
      loginSavedAccount: (username: string) => mocks.loginSavedAccount(username),
      switchAccount: (username: string) => mocks.switchAccount(username),
      removeSavedAccount: (username: string) => mocks.removeSavedAccount(username),
      deleteArticle: (...args: unknown[]) => mocks.deleteArticle(...args),
      postArticle: (opts: { board: string; category?: string; title: string; body: string }) =>
        mocks.postArticle(opts),
      replyArticle: (opts: { board: string; aid: string; title?: string; body: string; quoteOriginal?: boolean }) =>
        mocks.replyArticle(opts),
      editArticle: (opts: {
        board: string;
        aid: string;
        title?: string;
        body?: string;
        originalBody?: string;
      }) => mocks.editArticle(opts),
      pushArticle: (...args: unknown[]) => mocks.pushArticle(...args),
      tryAutoLogin: vi.fn(async () => false),
      handleAppResume: vi.fn(async () => {}),
      tryDailyAutoLogin: vi.fn(async () => false),
    },
  };
});

vi.mock('../api/pttApi', async () => {
  const actual = await vi.importActual<typeof import('../api/pttApi')>('../api/pttApi');
  return {
    ...actual,
    fetchArticleDetail: (params: {
      board: string;
      articleId: string;
      over18?: boolean;
      refresh?: boolean;
      signal?: AbortSignal;
    }) => mocks.fetchArticleDetail(params),
  };
});

vi.mock('../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: () => () => {},
}));

vi.mock('../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../native/pttNative')>('../native/pttNative');
  return {
    ...actual,
    isNativeApp: () => mocks.isNativeApp,
    getNativeDeviceInfo: () => mocks.getNativeDeviceInfo(),
    shareArticleNative: vi.fn(async () => 'copied'),
    openExternalUrl: vi.fn(async () => {}),
  };
});

import { EditPartialError } from '../bbs/session';
import { resetDeviceSignatureCacheForTests } from '../lib/deviceSignature';

import { AppStoreProvider, useAppStore } from '../store/useAppStore';
import { ArticleList } from './Articles/ArticleList';
import { BoardsPanel } from './Boards/BoardsPanel';
import { ArticleReader } from './Reader/ArticleReader';
import {
  AutoImage,
  ImageLightbox,
  LIGHTBOX_FADE_OUT_MS,
  isValidYouTubeVideoId,
  safeHttpUrl,
  YouTubeCard,
} from './Reader/MediaWidgets';
import { LoginModal } from './Terminal/LoginModal';
import { MailPanel } from './Mail/MailPanel';
import {
  extractEditableArticleBody,
  PostComposerModal,
  type EditedArticleInfo,
  type PostComposerTarget,
} from './Composer/PostComposerModal';
import { SettingsPanel } from './Settings/SettingsPanel';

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

function makeTouchEvent(type: string, x: number, y: number): Event {
  const evt = new Event(type, { bubbles: true, cancelable: true });
  const touchList = [{ clientX: x, clientY: y }];
  Object.defineProperty(evt, 'touches', { value: type === 'touchend' ? [] : touchList });
  Object.defineProperty(evt, 'changedTouches', { value: touchList });
  return evt;
}

function swipeDown(el: Element, distance = 120, durationMs = 60, startY = 120) {
  act(() => {
    el.dispatchEvent(makeTouchEvent('touchstart', 180, startY));
    vi.advanceTimersByTime(durationMs);
    el.dispatchEvent(makeTouchEvent('touchmove', 180, startY + distance));
    el.dispatchEvent(makeTouchEvent('touchend', 180, startY + distance));
  });
  act(() => {
    vi.advanceTimersByTime(SHEET_DISMISS_OUT_MS + 20);
  });
}

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function renderWithStore(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(<AppStoreProvider>{ui}</AppStoreProvider>);
  });
  return {
    container,
    rerender(nextUi: React.ReactElement) {
      act(() => {
        mocks.bbsRev += 1;
        mocks.bbsListeners.forEach((fn) => fn());
        root.render(<AppStoreProvider>{nextUi}</AppStoreProvider>);
      });
    },
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function makeHotArticle(overrides: Partial<HotArticleItem> = {}): HotArticleItem {
  return {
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
    hotScore: 120,
    ageHours: 2,
    createdAt: Math.floor(Date.now() / 1000) - 7200,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1419434423.A.DF0',
    board: 'NBA',
    aid: '#1Kcjcttm',
    author: 'authorOne (作者暱稱)',
    authorId: 'authorOne',
    title: '[討論] 範例文章標題',
    category: '討論',
    cleanTitle: '範例文章標題',
    date: 'Sun Dec 27 09:00:00 2026',
    url: 'https://www.ptt.cc/bbs/NBA/M.1419434423.A.DF0.html',
    lines: [{ segments: [{ type: 'text', text: '內文測試' }] }],
    pushes: [
      {
        floor: 1,
        tag: '推',
        userId: 'commenterA',
        content: '推一個好文',
        segments: [{ type: 'text', text: '推一個好文' }],
        ipDatetime: '1.2.3.4 12/27 10:00',
        isOp: false,
        media: [],
      },
      {
        floor: 2,
        tag: '推',
        userId: 'myuser',
        content: '自己推一下',
        segments: [{ type: 'text', text: '自己推一下' }],
        ipDatetime: '1.2.3.5 12/27 10:05',
        isOp: false,
        media: [],
      },
    ],
    media: [],
    stats: { total: 2, push: 2, boo: 0, arrow: 0, score: 2 },
    ...overrides,
  };
}

describe('Bottom sheets, modals & UI audit regression tests', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T12:00:00.000Z'));
    clearAllBackHandlers();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mocks.isNativeApp = false;
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusMessage: '已登入',
      username: 'myuser',
      savedUsername: 'myuser',
      effectiveUsername: 'myuser',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
    };
    mocks.cachedMails = [
      {
        index: 1,
        date: '12/27',
        author: 'friend1',
        title: '測試站內信',
        isUnread: false,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    mocks.fetchMailList.mockReset();
    mocks.fetchMailList.mockResolvedValue(mocks.cachedMails);
    mocks.fetchOlderMails.mockReset();
    mocks.fetchOlderMails.mockResolvedValue([]);
    mocks.fetchMailDetail.mockReset();
    mocks.fetchMailDetail.mockResolvedValue({
      index: 1,
      author: 'friend1',
      authorId: 'friend1',
      title: '測試站內信',
      date: '12/27',
      lines: ['信件內容'],
    });
    mocks.sendMail.mockReset();
    mocks.sendMail.mockResolvedValue(undefined);
    mocks.deleteMail.mockReset();
    mocks.deleteMail.mockResolvedValue(undefined);
    mocks.reconnectNow.mockReset();
    mocks.reconnectNow.mockResolvedValue(true);
    mocks.disconnect.mockReset();
    mocks.cancelPendingAuth.mockReset();
    mocks.refreshSavedAccounts.mockReset();
    mocks.refreshSavedAccounts.mockResolvedValue([]);
    mocks.loginSavedAccount.mockReset();
    mocks.loginSavedAccount.mockResolvedValue(undefined);
    mocks.switchAccount.mockReset();
    mocks.switchAccount.mockResolvedValue(undefined);
    mocks.removeSavedAccount.mockReset();
    mocks.removeSavedAccount.mockResolvedValue(undefined);
    mocks.deleteArticle.mockReset();
    mocks.deleteArticle.mockResolvedValue(undefined);
    mocks.pushArticle.mockReset();
    mocks.pushArticle.mockResolvedValue(1);
    mocks.respondKickDuplicate.mockReset();
    mocks.respondKickDuplicate.mockResolvedValue(undefined);
    mocks.submit2faCode.mockReset();
    mocks.submit2faCode.mockResolvedValue(undefined);
    mocks.postArticle.mockReset();
    mocks.postArticle.mockResolvedValue({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' });
    mocks.replyArticle.mockReset();
    mocks.replyArticle.mockResolvedValue({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' });
    mocks.editArticle.mockReset();
    mocks.editArticle.mockResolvedValue(undefined);
    mocks.fetchArticleDetail.mockReset();
    mocks.fetchArticleDetail.mockResolvedValue(makeDetail());
    mocks.getNativeDeviceInfo.mockReset();
    mocks.getNativeDeviceInfo.mockResolvedValue(null);
    resetDeviceSignatureCacheForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearAllBackHandlers();
    document.body.innerHTML = '';
  });

  it('Hot Feed renders streamlined filter strip without BoardFilterSheet and dismisses local search bar on Android Back', () => {
    const articles: ArticleSummary[] = [
      makeHotArticle({ id: 'M.1.A.001', board: 'Gossiping', title: '[問卦] 八卦熱文' }),
      makeHotArticle({ id: 'M.1.A.002', board: 'NBA', title: '[Live] NBA 熱文' }),
      makeHotArticle({ id: 'M.1.A.003', board: 'Stock', title: '[新聞] 股板熱文' }),
    ];

    const { container, unmount } = renderWithStore(
      <ArticleList
        board={HOT_ARTICLES_BOARD}
        isHotFeed
        hotMode="all"
        articles={articles}
        pinnedArticles={[]}
        selectedArticleKey={null}
        loading={false}
        loadingMore={false}
        error={null}
        requiresOver18={false}
        activeQuery=""
        hasMore={false}
        onSelectArticle={() => {}}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSearch={() => {}}
        onConfirmOver18={() => {}}
      />,
    );

    // Streamlined Row 2: no 依看板 trigger, no quick board chips, no BoardFilterSheet dialog
    const strip = container.querySelector('[data-testid="hot-filter-strip"]') as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.textContent).not.toContain('依看板');
    expect(container.querySelectorAll('[data-quick-hot-board]').length).toBe(0);
    expect(container.querySelector('[role="dialog"][aria-label="依看板篩選"]')).toBeNull();
    expect(Array.from(strip.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      '我的最愛',
      '全站',
      '分區',
      '混搭',
    ]);

    // Local search bar filters hot articles by board name and clears on Android Back
    const searchBtn = container.querySelector(
      'button[aria-label="過濾熱門文章"]',
    ) as HTMLButtonElement;
    expect(searchBtn).not.toBeNull();
    act(() => searchBtn.click());

    const searchInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    act(() => setNativeInputValue(searchInput, 'stock'));
    expect(container.textContent).toContain('股板熱文');
    expect(container.textContent).not.toContain('八卦熱文');

    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(container.querySelector('input[type="text"]')).toBeNull();
    expect(container.textContent).toContain('八卦熱文');

    unmount();
  });

  it('ArticleActionSheet dismisses via swipe-down on grabber handle', () => {
    const art = makeHotArticle({ id: 'M.1419434423.A.DF0', board: 'Test', title: '[測試] 下滑測試' });
    const { container, unmount } = renderWithStore(
      <ArticleList
        board="Test"
        articles={[art]}
        pinnedArticles={[]}
        selectedArticleKey={null}
        loading={false}
        loadingMore={false}
        error={null}
        requiresOver18={false}
        activeQuery=""
        hasMore={false}
        onSelectArticle={() => {}}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSearch={() => {}}
        onConfirmOver18={() => {}}
      />,
    );

    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('下滑測試'),
    )!;
    act(() => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const dialog = container.querySelector('[role="dialog"][aria-label="文章快捷選單"]')!;
    expect(dialog).not.toBeNull();

    const grabber = dialog.querySelector('[data-sheet-grabber="true"]')!;
    swipeDown(grabber, 120);
    expect(container.querySelector('[role="dialog"][aria-label="文章快捷選單"]')).toBeNull();

    unmount();
  });

  it('BoardsPanel supports BoardActionSheet swipe-down, bookmark search filtering, and 2-step clear-history confirmation', () => {
    function SeededBoardsPanel() {
      const { toggleBookmark, recordArticleVisit } = useAppStore();
      const seededRef = React.useRef(false);
      React.useEffect(() => {
        if (seededRef.current) return;
        seededRef.current = true;
        toggleBookmark({ id: 'M.1.A.001', board: 'NBA', title: '金塊逆轉勝', author: 'a1', date: '12/27' });
        toggleBookmark({ id: 'M.1.A.002', board: 'Stock', title: '台積電法說', author: 'a2', date: '12/27' });
        recordArticleVisit({ id: 'M.1.A.003', board: 'Tech_Job', title: '面試心得分享', author: 'a3', date: '12/27' });
      }, [toggleBookmark, recordArticleVisit]);
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard="Gossiping"
          onSelectBoard={() => {}}
          onSelectBookmark={() => {}}
          onRefreshHot={() => {}}
        />
      );
    }

    const { container, unmount } = renderWithStore(<SeededBoardsPanel />);

    // 1. BoardActionSheet swipe-down & Escape
    const favRow = container.querySelector('[data-favorite-board="NBA"]') as HTMLElement;
    expect(favRow).toBeTruthy();
    act(() => {
      favRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const dialog = container.querySelector('[role="dialog"][aria-label="看板快捷選單"]')!;
    expect(dialog).not.toBeNull();
    swipeDown(dialog.querySelector('[data-sheet-grabber="true"]')!, 110);
    expect(container.querySelector('[role="dialog"][aria-label="看板快捷選單"]')).toBeNull();

    // 2. Bookmarks tab keeps search bar mounted and filters bookmarks cleanly
    const bookmarksTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('收藏'),
    )!;
    act(() => bookmarksTab.click());
    const searchInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    expect(container.textContent).toContain('金塊逆轉勝');
    expect(container.textContent).toContain('台積電法說');
    act(() => setNativeInputValue(searchInput, '台積電'));
    expect(container.textContent).toContain('台積電法說');
    expect(container.textContent).not.toContain('金塊逆轉勝');
    act(() => setNativeInputValue(searchInput, ''));

    // 3. History tab requires 2-step confirmation before wiping browsing history
    const historyTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('紀錄'),
    )!;
    act(() => historyTab.click());
    expect(container.textContent).toContain('面試心得分享');

    const clearBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '清除紀錄',
    )!;
    act(() => clearBtn.click());
    // Still visible until confirmed
    expect(container.textContent).toContain('面試心得分享');
    expect(container.textContent).toContain('確認清除？');

    const confirmClearBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '確認清除？',
    )!;
    act(() => confirmClearBtn.click());
    expect(container.textContent).toContain('尚無瀏覽紀錄');

    unmount();
  });

  it('ArticleReader sheets swipe down, strip redundant title category, hide self-block, and guard empty authorId', () => {
    const { container, rerender, unmount } = renderWithStore(
      <ArticleReader
        article={makeDetail()}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );

    // Stripped redundant [討論] in <h1> beneath the category badge
    const h1 = container.querySelector('h1')!;
    expect(h1.textContent?.trim()).toBe('範例文章標題');

    // 1. PushUserSheet for other user shows block option & dismisses on swipe-down
    const otherPushBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'commenterA',
    )!;
    act(() => otherPushBtn.click());
    const pushDialog = container.querySelector('[role="dialog"][aria-label="commenterA 操作選單"]')!;
    expect(pushDialog).not.toBeNull();
    expect(pushDialog.textContent).toContain('封鎖 commenterA');
    swipeDown(pushDialog.querySelector('[data-sheet-grabber="true"]')!, 115);
    expect(container.querySelector('[role="dialog"][aria-label="commenterA 操作選單"]')).toBeNull();

    // 2. PushUserSheet for own username hides self-block option!
    const selfPushBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'myuser',
    )!;
    act(() => selfPushBtn.click());
    const selfPushDialog = container.querySelector('[role="dialog"][aria-label="myuser 操作選單"]')!;
    expect(selfPushDialog).not.toBeNull();
    expect(selfPushDialog.textContent).not.toContain('封鎖 myuser');
    swipeDown(selfPushDialog.querySelector('[data-sheet-grabber="true"]')!, 115);

    // 3. MoreMenu opens as swipe-dismissible bottom sheet from the bottom dock trigger
    const moreBtn = container.querySelector('[data-testid="reader-bottom-more"]') as HTMLButtonElement;
    act(() => moreBtn.click());
    const moreDialog = container.querySelector('[role="dialog"][aria-label="文章更多功能"]')!;
    expect(moreDialog).not.toBeNull();
    swipeDown(moreDialog.querySelector('[data-sheet-grabber="true"]')!, 115);
    expect(container.querySelector('[role="dialog"][aria-label="文章更多功能"]')).toBeNull();

    // 4. AuthorMenu opens & dismisses via swipe-down
    const authorBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('authorOne'),
    )!;
    act(() => authorBtn.click());
    const authorDialog = container.querySelector('[role="dialog"][aria-label="作者快捷選單"]')!;
    expect(authorDialog).not.toBeNull();
    swipeDown(authorDialog.querySelector('[data-sheet-grabber="true"]')!, 115);
    expect(container.querySelector('[role="dialog"][aria-label="作者快捷選單"]')).toBeNull();

    // 5. Author pill with empty authorId is disabled & never mounts a broken dialog
    rerender(
      <ArticleReader
        article={makeDetail({ author: '匿名作者', authorId: '' })}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    const anonBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('匿名作者'),
    ) as HTMLButtonElement;
    expect(anonBtn.disabled).toBe(true);
    act(() => anonBtn.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    unmount();
  });

  it('ImageLightbox supports swipe-down/flick, horizontal swipe, zoom lock, backdrop tap, non-clipped thumb strip, and error fallback', () => {
    const onClose = vi.fn();
    const media: MediaItem[] = [
      { id: '1', url: 'https://example.com/1.jpg', originalUrl: 'https://example.com/1.jpg', source: 'body' },
      { id: '2', url: 'https://example.com/2.jpg', originalUrl: 'https://example.com/2.jpg', source: 'push', floor: 5, author: 'u1' },
    ];

    const { container, unmount } = renderWithStore(
      <ImageLightbox media={media} initialIndex={0} onClose={onClose} />,
    );

    const stage = container.querySelector('[data-testid="lightbox-stage"]') as HTMLElement;
    const thumbStrip = container.querySelector('[data-testid="lightbox-thumb-strip"]') as HTMLElement;
    expect(container.textContent).toContain('1 / 2');
    expect(thumbStrip.className).toContain('shrink-0');
    expect(thumbStrip.firstElementChild?.className).toContain('w-max');

    // Horizontal swipe left -> advances to photo 2
    act(() => {
      stage.dispatchEvent(makeTouchEvent('touchstart', 260, 300));
      vi.advanceTimersByTime(60);
      stage.dispatchEvent(makeTouchEvent('touchmove', 160, 305));
      stage.dispatchEvent(makeTouchEvent('touchend', 160, 305));
    });
    expect(container.textContent).toContain('2 / 2');
    expect(onClose).not.toHaveBeenCalled();

    // Toolbar zoom button works right after swipe (never blocked by image-click guard)
    const zoomBtn = container.querySelector('button[aria-label="放大圖片"]') as HTMLButtonElement;
    act(() => zoomBtn.click());
    expect(container.querySelector('button[aria-label="縮小圖片"]')).not.toBeNull();

    // While zoomed -> swipe down MUST NOT dismiss!
    swipeDown(stage, 140);
    expect(onClose).not.toHaveBeenCalled();

    // Zoom back out -> failed image displays fallback UI with 開啟原圖
    act(() => {
      (container.querySelector('button[aria-label="縮小圖片"]') as HTMLButtonElement).click();
    });
    const img = stage.querySelector('img')!;
    act(() => {
      img.dispatchEvent(new Event('error'));
    });
    expect(container.textContent).toContain('圖片無法載入');
    expect(container.textContent).toContain('開啟原圖');

    // Fast downward flick dismisses cleanly!
    swipeDown(stage, 48, 50);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Stage backdrop click also closes cleanly after the subtle fade-out when not zoomed
    onClose.mockReset();
    act(() => {
      vi.advanceTimersByTime(400);
      stage.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(LIGHTBOX_FADE_OUT_MS + 10);
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('LoginModal supports swipe-down, password visibility toggle, busy lock, and capture-phase Escape isolation over PostComposerModal', () => {
    const onCloseLogin = vi.fn();
    const onCloseComposer = vi.fn();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      isBusy: false,
    };

    const { container, rerender, unmount } = renderWithStore(
      <>
        <PostComposerModal
          target={{ kind: 'post', board: 'Test' }}
          onClose={onCloseComposer}
          onOpenLogin={() => {}}
          onPublished={() => {}}
        />
        <LoginModal open={false} onClose={onCloseLogin} />
      </>,
    );

    // Sequentially open LoginModal AFTER PostComposerModal is already mounted (mirrors clicking
    // "登入" inside PostComposerModal in App.tsx) -> Escape must close ONLY LoginModal!
    rerender(
      <>
        <PostComposerModal
          target={{ kind: 'post', board: 'Test' }}
          onClose={onCloseComposer}
          onOpenLogin={() => {}}
          onPublished={() => {}}
        />
        <LoginModal open onClose={onCloseLogin} />
      </>,
    );

    // Pressing Escape while LoginModal is stacked over PostComposerModal closes ONLY LoginModal!
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(onCloseLogin).toHaveBeenCalledTimes(1);
    expect(onCloseComposer).not.toHaveBeenCalled();

    // Password toggle switches input type between password and text
    const loginDialog = container.querySelector('[role="dialog"][aria-label="PTT 帳號"]') as HTMLElement;
    const pwdInput = loginDialog.querySelector('input[placeholder="輸入密碼"]') as HTMLInputElement;
    expect(pwdInput.type).toBe('password');
    const toggleBtn = loginDialog.querySelector('button[aria-label="顯示密碼"]') as HTMLButtonElement;
    act(() => toggleBtn.click());
    expect(pwdInput.type).toBe('text');

    // Swipe down dismisses LoginModal
    onCloseLogin.mockReset();
    swipeDown(loginDialog.querySelector('[data-sheet-grabber="true"]')!, 120);
    expect(onCloseLogin).toHaveBeenCalledTimes(1);

    // While busy connecting -> swipe & backdrop click do not close
    onCloseLogin.mockReset();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'connecting',
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      isBusy: true,
    };
    rerender(<LoginModal open onClose={onCloseLogin} />);
    const busyDialog = container.querySelector('[role="dialog"][aria-label="PTT 帳號"]') as HTMLElement;
    swipeDown(busyDialog.querySelector('[data-sheet-grabber="true"]')!, 140);
    act(() => busyDialog.click());
    const closeBtnWhileBusy = busyDialog.querySelector('button[aria-label="關閉"]') as HTMLButtonElement;
    expect(closeBtnWhileBusy.disabled).toBe(true);
    act(() => closeBtnWhileBusy.click());
    expect(onCloseLogin).not.toHaveBeenCalled();

    unmount();
  });

  it('LoginModal handles kick-confirm buttons with disabled loading state, centered logging_in view, and clean error display', async () => {
    const onCloseLogin = vi.fn();
    let resolveKick: (() => void) | null = null;
    mocks.respondKickDuplicate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveKick = resolve;
        }),
    );

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'needs_kick_confirm',
      statusMessage: '偵測到其他重複登入連線，是否刪除？',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      isBusy: false,
      lastError: null,
    };

    const { container, rerender, unmount } = renderWithStore(
      <LoginModal open onClose={onCloseLogin} />,
    );

    const kickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('刪除其他連線 (Y)'),
    ) as HTMLButtonElement;
    const keepBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保留並共存 (N)'),
    ) as HTMLButtonElement;
    expect(kickBtn).toBeTruthy();
    expect(keepBtn).toBeTruthy();
    expect(kickBtn.disabled).toBe(false);
    expect(keepBtn.disabled).toBe(false);

    // Click kick -> calls respondKickDuplicate(true) once and disables both buttons while pending
    act(() => kickBtn.click());
    expect(mocks.respondKickDuplicate).toHaveBeenCalledTimes(1);
    expect(mocks.respondKickDuplicate).toHaveBeenCalledWith(true);
    expect(kickBtn.disabled).toBe(true);
    expect(keepBtn.disabled).toBe(true);

    // Clicking again while in-flight is blocked
    act(() => keepBtn.click());
    expect(mocks.respondKickDuplicate).toHaveBeenCalledTimes(1);

    // When session transitions needs_kick_confirm -> logging_in, show centered loading state (NOT empty login form!)
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logging_in',
      statusMessage: '正在剔除其他重複登入...',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      isBusy: false,
      lastError: null,
    };
    rerender(<LoginModal open onClose={onCloseLogin} />);
    const loadingBox = container.querySelector('[data-testid="login-loading-state"]') as HTMLElement;
    expect(loadingBox).not.toBeNull();
    expect(loadingBox.textContent).toContain('正在剔除其他重複登入...');
    expect(container.querySelector('input[placeholder="輸入你的 PTT 帳號"]')).toBeNull();
    expect(container.querySelector('input[placeholder="輸入密碼"]')).toBeNull();

    // Finish pending kick promise
    await act(async () => {
      resolveKick?.();
      await Promise.resolve();
    });

    // Test keep (N) failure surfaces error cleanly via try/catch without unhandled rejection
    mocks.respondKickDuplicate.mockReset();
    mocks.respondKickDuplicate.mockRejectedValueOnce(new Error('已超過 PTT 最大重複登入連線數上限'));
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'needs_kick_confirm',
      statusMessage: '偵測到其他重複登入連線，是否刪除？',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      isBusy: false,
      lastError: null,
    };
    rerender(<LoginModal open onClose={onCloseLogin} />);

    const keepBtn2 = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保留並共存 (N)'),
    ) as HTMLButtonElement;
    await act(async () => {
      keepBtn2.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.respondKickDuplicate).toHaveBeenCalledWith(false);
    expect(container.textContent).toContain('已超過 PTT 最大重複登入連線數上限');

    unmount();
  });

  it('MailPanel compose sheet swipes down when empty, guards unsaved draft, and handles Escape on mobile', () => {
    const { container, unmount } = renderWithStore(
      <MailPanel onOpenLogin={() => {}} />,
    );

    const openCompose = () => {
      const btn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('寫信'),
      )!;
      act(() => btn.click());
      return container.querySelector('[role="dialog"][aria-label="撰寫站內信"]') as HTMLElement;
    };

    // 1. Empty compose sheet dismisses immediately on swipe-down
    let dialog = openCompose();
    swipeDown(dialog.querySelector('[data-sheet-grabber="true"]')!, 120);
    expect(container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    // 2. Empty compose sheet dismisses on Escape even when asModal=false!
    openCompose();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    // 3. Dirty compose sheet shows discard confirmation guard instead of silently closing
    dialog = openCompose();
    const textarea = dialog.querySelector('textarea') as HTMLTextAreaElement;
    act(() => setNativeInputValue(textarea, '還沒寄出的站內信'));

    swipeDown(dialog.querySelector('[data-sheet-grabber="true"]')!, 120);
    expect(container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).not.toBeNull();
    expect(dialog.textContent).toContain('尚有未寄出的信件內容，確定要放棄嗎？');

    // Keep editing preserves draft
    const keepBtn = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '繼續編輯',
    )!;
    act(() => keepBtn.click());
    expect((dialog.querySelector('textarea') as HTMLTextAreaElement).value).toBe('還沒寄出的站內信');

    // Trigger again and confirm discard
    swipeDown(dialog.querySelector('[data-sheet-grabber="true"]')!, 120);
    const discardBtn = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '放棄草稿',
    )!;
    act(() => discardBtn.click());
    expect(container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    unmount();
  });

  it('PostComposerModal swipes down when empty, flushes draft synchronously & confirms on dirty grabber drag', () => {
    const onClose = vi.fn();
    const { container, unmount } = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );

    const dialog = container.querySelector('[role="dialog"]')!;
    const grabber = dialog.querySelector('[data-sheet-grabber="true"]')!;

    // 1. Empty composer dismisses cleanly on grabber swipe
    swipeDown(grabber, 120);
    expect(onClose).toHaveBeenCalledTimes(1);

    // 2. Remount & type draft -> grabber swipe flushes draft synchronously & prompts confirmation!
    unmount();
    onClose.mockReset();

    const second = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );

    const dialog2 = second.container.querySelector('[role="dialog"]')!;
    const bodyTa = dialog2.querySelector('textarea') as HTMLTextAreaElement;
    act(() => setNativeInputValue(bodyTa, '重要未發表文章'));

    swipeDown(dialog2.querySelector('[data-sheet-grabber="true"]')!, 120);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog2.textContent).toContain('草稿已暫存於本機，確定離開撰文？');
    expect(window.localStorage.getItem('minptt_draft_myuser_post_test')).toContain('重要未發表文章');

    // Click 保留並離開 -> closes while keeping saved draft
    const leaveBtn = Array.from(dialog2.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '保留並離開',
    )!;
    act(() => leaveBtn.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('minptt_draft_myuser_post_test')).toContain('重要未發表文章');

    second.unmount();
  });

  it('SettingsPanel disables blank blacklist submissions and adds valid blocked IDs cleanly', () => {
    const { container, unmount } = renderWithStore(
      <SettingsPanel />,
    );

    const panel = container.querySelector('[data-testid="settings-panel-root"]') as HTMLElement;
    expect(panel).not.toBeNull();

    // Blacklist buttons disabled while inputs are blank
    const blockIdBtn = Array.from(panel.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('封鎖 ID'),
    ) as HTMLButtonElement;
    const blockKwBtn = Array.from(panel.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('過濾詞'),
    ) as HTMLButtonElement;
    const blockBoardBtn = Array.from(panel.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('隱藏看板'),
    ) as HTMLButtonElement;
    expect(blockIdBtn.disabled).toBe(true);
    expect(blockKwBtn.disabled).toBe(true);
    expect(blockBoardBtn.disabled).toBe(true);
    // Stacked filter submit buttons share the same minimum width & left alignment so `+` icons line up
    for (const btn of [blockIdBtn, blockKwBtn, blockBoardBtn]) {
      expect(btn.className).toContain('min-w-[6.25rem]');
      expect(btn.className).toContain('justify-start');
    }

    // Typing an ID enables submit & adds chip
    const idInput = panel.querySelector('input[placeholder="新增封鎖 PTT ID..."]') as HTMLInputElement;
    act(() => setNativeInputValue(idInput, 'trollUser'));
    expect(blockIdBtn.disabled).toBe(false);
    act(() => {
      idInput.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(panel.textContent).toContain('trollUser');

    unmount();
  });

  it('SettingsPanel renders 發文附上裝置簽名檔 toggle with live signature preview and toggles appendPostSignature', async () => {
    mocks.getNativeDeviceInfo.mockResolvedValue({
      platform: 'ios',
      model: 'iPhone 17 Pro Max',
    });

    const { container, unmount } = renderWithStore(
      <SettingsPanel />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const panel = container.querySelector('[data-testid="settings-panel-root"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('發文附上裝置簽名檔');
    const sigPreview = panel.querySelector(
      '[data-testid="settings-signature-preview"]',
    ) as HTMLElement;
    expect(sigPreview).not.toBeNull();
    expect(sigPreview.textContent).toBe('-----\nSent from MinPtt on my iPhone 17 Pro Max');
    expect(sigPreview.className).toContain('break-words');
    expect(sigPreview.className).toContain('whitespace-pre-wrap');
    expect(sigPreview.className).not.toContain('truncate');

    const sigSwitch = panel.querySelector(
      'button[role="switch"][aria-label="發文附上裝置簽名檔"]',
    ) as HTMLButtonElement;
    expect(sigSwitch).not.toBeNull();
    expect(sigSwitch.getAttribute('aria-checked')).toBe('true');

    // Toggle off
    act(() => sigSwitch.click());
    expect(sigSwitch.getAttribute('aria-checked')).toBe('false');

    // Toggle back on
    act(() => sigSwitch.click());
    expect(sigSwitch.getAttribute('aria-checked')).toBe('true');

    unmount();
  });

  it('PostComposerModal appends device signature on new post & reply, keeps drafts clean, and respects per-post omit & global off setting', async () => {
    mocks.getNativeDeviceInfo.mockResolvedValue({
      platform: 'ios',
      model: 'iPhone 17 Pro Max',
    });

    // 1. New post with default enabled setting: appends signature on submit & never pollutes saved draft
    const onClose = vi.fn();
    const onPublished = vi.fn();
    const first = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const dialog1 = first.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog1.textContent).toContain('Sent from MinPtt on my iPhone 17 Pro Max');
    expect(dialog1.textContent).toContain('附上簽名檔');

    const titleInput1 = dialog1.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTa1 = dialog1.querySelector('textarea') as HTMLTextAreaElement;
    const form1 = dialog1.querySelector('form') as HTMLFormElement;
    act(() => {
      setNativeInputValue(titleInput1, '新文測試');
      setNativeInputValue(bodyTa1, '這是內文\n');
      vi.advanceTimersByTime(350);
    });

    // Draft must contain raw user text only (no auto-appended signature)
    const savedDraft = JSON.parse(window.localStorage.getItem('minptt_draft_myuser_post_test') || '{}');
    expect(savedDraft.body).toBe('這是內文\n');
    expect(savedDraft.body).not.toContain('Sent from MinPtt');

    await act(async () => {
      form1.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.postArticle).toHaveBeenCalledTimes(1);
    expect(mocks.postArticle.mock.calls[0]?.[0].body).toBe(
      '這是內文\n\n-----\nSent from MinPtt on my iPhone 17 Pro Max',
    );
    first.unmount();

    // 2. Reply mode also appends signature when enabled
    const second = renderWithStore(
      <PostComposerModal
        target={{ kind: 'reply', board: 'Test', aid: '#1Kcjcttm', originalTitle: '[討論] 原文標題' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const dialog2 = second.container.querySelector('[role="dialog"]') as HTMLElement;
    const bodyTa2 = dialog2.querySelector('textarea') as HTMLTextAreaElement;
    const form2 = dialog2.querySelector('form') as HTMLFormElement;
    act(() => setNativeInputValue(bodyTa2, '回文測試內容'));

    await act(async () => {
      form2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.replyArticle).toHaveBeenCalledTimes(1);
    expect(mocks.replyArticle.mock.calls[0]?.[0].body).toBe(
      '回文測試內容\n\n-----\nSent from MinPtt on my iPhone 17 Pro Max',
    );
    second.unmount();

    // 3. Per-post omit pill suppresses signature for that submission only (and resets cleanly on reopen)
    mocks.postArticle.mockClear();
    const third = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const dialog3 = third.container.querySelector('[role="dialog"]') as HTMLElement;
    const omitBtn = Array.from(dialog3.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '附上簽名檔',
    ) as HTMLButtonElement;
    expect(omitBtn).toBeTruthy();
    act(() => omitBtn.click());
    expect(omitBtn.textContent?.trim()).toBe('本次省略');
    expect(omitBtn.getAttribute('aria-pressed')).toBe('false');

    const titleInput3 = dialog3.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTa3 = dialog3.querySelector('textarea') as HTMLTextAreaElement;
    const form3 = dialog3.querySelector('form') as HTMLFormElement;
    act(() => {
      setNativeInputValue(titleInput3, '不附簽名');
      setNativeInputValue(bodyTa3, '純文字內文');
    });

    await act(async () => {
      form3.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.postArticle).toHaveBeenCalledTimes(1);
    expect(mocks.postArticle.mock.calls[0]?.[0].body).toBe('純文字內文');

    // Reopening the same mounted modal instance resets per-post toggle back to global default (true)
    third.rerender(
      <PostComposerModal
        target={null}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );
    third.rerender(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );
    const reopenedDialog = third.container.querySelector('[role="dialog"]') as HTMLElement;
    const reopenedPill = Array.from(reopenedDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '附上簽名檔',
    ) as HTMLButtonElement;
    expect(reopenedPill).toBeTruthy();
    expect(reopenedPill.getAttribute('aria-pressed')).toBe('true');
    third.unmount();

    // 4. Global setting appendPostSignature=false hides preview bar and omits signature on submit
    mocks.postArticle.mockClear();
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { appendPostSignature: false } }),
    );
    const fourth = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const dialog4 = fourth.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog4.textContent).not.toContain('Sent from MinPtt');
    expect(dialog4.textContent).not.toContain('附上簽名檔');

    const titleInput4 = dialog4.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTa4 = dialog4.querySelector('textarea') as HTMLTextAreaElement;
    const form4 = dialog4.querySelector('form') as HTMLFormElement;
    act(() => {
      setNativeInputValue(titleInput4, '全域關閉測試');
      setNativeInputValue(bodyTa4, '無簽名內文');
    });

    await act(async () => {
      form4.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.postArticle).toHaveBeenCalledTimes(1);
    expect(mocks.postArticle.mock.calls[0]?.[0].body).toBe('無簽名內文');
    fourth.unmount();
  });

  it('SettingsPanel renders all 4 accountStates clearly and never shows 尚未登入 PTT during reconnecting or offline_ready', () => {
    // 1. logged_out
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '尚未連線至 PTT',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };
    const onOpenLogin = vi.fn();
    const { container, rerender, unmount } = renderWithStore(
      <SettingsPanel onOpenLogin={onOpenLogin} />,
    );
    const getCard = () =>
      container.querySelector('[data-testid="settings-ptt-account-card"]') as HTMLElement;

    expect(getCard().dataset.accountState).toBe('logged_out');
    expect(getCard().textContent).toContain('尚未登入 PTT');
    expect(getCard().textContent).toContain('登入後可使用推文、信箱與同步最愛');
    expect(getCard().textContent).toContain('登入');

    // 2. reconnecting -> shows username + spinner, NEVER 尚未登入 PTT or green 登入 button
    mocks.bbsSnapshot = {
      status: 'connecting',
      statusMessage: '正在自動重連 PTT…',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} />);
    expect(getCard().dataset.accountState).toBe('reconnecting');
    expect(getCard().textContent).toContain('cmturtle');
    expect(getCard().textContent).toContain('正在自動重連 PTT…');
    expect(getCard().textContent).toContain('登出');
    expect(getCard().textContent).not.toContain('尚未登入 PTT');

    // 3. offline_ready -> shows username + calm standby copy + 立即重連 button calling reconnectNow()
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '待命中 · 操作時自動連線',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} />);
    expect(getCard().dataset.accountState).toBe('offline_ready');
    expect(getCard().textContent).toContain('cmturtle');
    expect(getCard().textContent).toContain('待命中 · 操作時自動連線');
    expect(getCard().textContent).not.toContain('尚未登入 PTT');
    const reconnectBtn = Array.from(getCard().querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即重連'),
    ) as HTMLButtonElement;
    expect(reconnectBtn).toBeTruthy();
    act(() => reconnectBtn.click());
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);

    // 4. connected -> shows username + 已連線 · 按需連線保護中 + 登出
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusMessage: '已登入',
      username: 'cmturtle',
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} />);
    expect(getCard().dataset.accountState).toBe('connected');
    expect(getCard().textContent).toContain('cmturtle');
    expect(getCard().textContent).toContain('已連線 · 按需連線保護中');
    expect(getCard().textContent).toContain('登出');

    // 5. Daily auto-login toggle visibility + lastConnectedAt metadata (Issue #97)
    // Web (non-native) hides the toggle even when signed in
    expect(container.querySelector('[data-testid="settings-daily-auto-login-row"]')).toBeNull();
    // Native + active saved account -> visible, default OFF, persists to settings when toggled
    mocks.isNativeApp = true;
    const now = Date.now();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      lastConnectedAt: now - 3 * 3_600_000,
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} />);
    expect(
      container.querySelector('[data-testid="settings-ptt-last-connected"]')?.textContent,
    ).toContain('上次連線：3 小時前');
    const switchCard = container.querySelector('[data-testid="settings-switch-accounts"]')!;
    const dailyRow = container.querySelector('[data-testid="settings-daily-auto-login-row"]')!;
    expect(switchCard).not.toBeNull();
    expect(dailyRow).not.toBeNull();
    expect(switchCard.compareDocumentPosition(dailyRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const toggleBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-daily-auto-login-toggle"]',
    )!;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.getAttribute('aria-checked')).toBe('false');
    act(() => toggleBtn.click());
    expect(toggleBtn.getAttribute('aria-checked')).toBe('true');

    // Native + logged_out or session without saved credentials -> toggle hidden
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      hasSavedCredentials: false,
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} />);
    expect(container.querySelector('[data-testid="settings-daily-auto-login-row"]')).toBeNull();

    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '尚未連線至 PTT',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
      lastConnectedAt: null,
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} />);
    expect(container.querySelector('[data-testid="settings-daily-auto-login-row"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-ptt-last-connected"]')).toBeNull();

    unmount();
  });

  it('BoardsPanel displays waiting_reconnect, saving (move & toggle), saved, and error favoriteSyncState banners', async () => {
    let connected = false;
    const listeners = new Set<() => void>();
    let resolveMove!: () => void;
    let rejectToggle!: (err: Error) => void;
    let storeApi!: ReturnType<typeof useAppStore>;

    function WiredBoardsPanel() {
      const store = useAppStore();
      storeApi = store;
      React.useEffect(() => {
        store.syncPttFavorites('cmturtle', ['Gossiping', 'NBA', 'Stock']);
        store.setFavoriteSyncDelegate({
          getSignedInUser: () => 'cmturtle',
          isConnected: () => connected,
          subscribeConnection: (cb) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
          },
          moveBoard: () =>
            new Promise<void>((resolve) => {
              resolveMove = resolve;
            }),
          addFavoriteBoard: () =>
            new Promise<void>((_, reject) => {
              rejectToggle = reject;
            }),
        });
        return () => store.setFavoriteSyncDelegate(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard="Gossiping"
          onSelectBoard={() => {}}
          onSelectBookmark={() => {}}
          onRefreshHot={() => {}}
        />
      );
    }

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'connecting',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
    };

    const { container, unmount } = renderWithStore(<WiredBoardsPanel />);

    // 1. Reorder while disconnected -> waiting_reconnect banner!
    act(() => {
      storeApi.reorderFavorite(0, 2);
    });
    let statusEl = container.querySelector('[data-testid="favorite-sync-status"]') as HTMLElement;
    expect(statusEl).not.toBeNull();
    expect(statusEl.dataset.syncPhase).toBe('waiting_reconnect');
    expect(statusEl.textContent).toContain('等待自動重連，連線後自動儲存至 PTT…');

    // 2. Auto-reconnect succeeds -> transitions cleanly to saving (move)!
    act(() => {
      connected = true;
      for (const cb of listeners) cb();
    });
    statusEl = container.querySelector('[data-testid="favorite-sync-status"]') as HTMLElement;
    expect(statusEl.dataset.syncPhase).toBe('saving');
    expect(statusEl.textContent).toContain('正在儲存最愛排序至 PTT…');

    // 3. Move resolves -> transitions cleanly to saved!
    await act(async () => {
      resolveMove();
      await Promise.resolve();
      await Promise.resolve();
    });
    statusEl = container.querySelector('[data-testid="favorite-sync-status"]') as HTMLElement;
    expect(statusEl.dataset.syncPhase).toBe('saved');
    expect(statusEl.textContent).toContain('已同步至 PTT');

    // 4. Toggle favorite while connected -> saving (add), then reject -> error banner!
    act(() => {
      storeApi.toggleFavorite('C_Chat');
    });
    statusEl = container.querySelector('[data-testid="favorite-sync-status"]') as HTMLElement;
    expect(statusEl.dataset.syncPhase).toBe('saving');
    expect(statusEl.textContent).toContain('正在同步最愛變更至 PTT…');

    await act(async () => {
      rejectToggle(new Error('PTT 最愛寫入失敗'));
      await Promise.resolve();
      await Promise.resolve();
    });
    statusEl = container.querySelector('[data-testid="favorite-sync-status"]') as HTMLElement;
    expect(statusEl.dataset.syncPhase).toBe('error');
    expect(statusEl.textContent).toContain('PTT 最愛寫入失敗');

    unmount();
  });

  it('MailPanel handles reconnecting & offline_ready without flashing guest login, and shows reconnect progress for detail, send & delete', async () => {
    mocks.cachedMails = [];
    mocks.bbsSnapshot = {
      status: 'connecting',
      statusMessage: '正在自動重連 PTT…',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };

    const onOpenLogin = vi.fn();
    const { container, rerender, unmount } = renderWithStore(
      <MailPanel onOpenLogin={onOpenLogin} />,
    );

    // 1. Reconnecting with no cache -> centered spinner, NEVER guest login!
    expect(container.querySelector('[data-testid="mail-reconnecting-state"]')).not.toBeNull();
    expect(container.textContent).toContain('正在自動重連 PTT 信箱…');
    expect(container.textContent).not.toContain('登入 PTT 帳號');

    // 2. Offline-ready with no cache -> offline card with 立即重連, NEVER guest login!
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      isReconnecting: false,
      accountState: 'offline_ready',
      lastError: '連線逾時',
    };
    rerender(<MailPanel onOpenLogin={onOpenLogin} />);
    expect(container.querySelector('[data-testid="mail-offline-ready-state"]')).not.toBeNull();
    expect(container.textContent).toContain('已離線 · 點擊立即重連');
    expect(container.textContent).not.toContain('登入 PTT 帳號');
    const reconnectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即重連'),
    ) as HTMLButtonElement;
    act(() => reconnectBtn.click());
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);

    // 3. Compose mail while offline_ready -> opens freely, shows reconnect status on submit!
    let resolveSend!: () => void;
    mocks.sendMail.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const composeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    expect(composeBtn).toBeTruthy();
    act(() => composeBtn.click());
    const composeDialog = container.querySelector('[role="dialog"][aria-label="撰寫站內信"]') as HTMLElement;
    expect(composeDialog.textContent).toContain('送出時將自動重連');
    act(() => {
      setNativeInputValue(
        composeDialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement,
        'friend1',
      );
      setNativeInputValue(
        composeDialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement,
        '哈囉',
      );
    });
    const composeForm = composeDialog.querySelector('form') as HTMLFormElement;
    act(() => {
      composeForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(composeDialog.textContent).toContain('等待自動重連…');

    // Transition to connected while sendMail is still in flight -> shows 寄送中…
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'busy',
      username: 'cmturtle',
      isAuthenticated: true,
      accountState: 'connected',
      lastError: null,
    };
    rerender(<MailPanel onOpenLogin={onOpenLogin} />);
    expect(composeDialog.textContent).toContain('寄送中…');
    await act(async () => {
      resolveSend();
      await Promise.resolve();
      await Promise.resolve();
    });
    unmount();

    // 4. Cached mail list while offline_ready: open detail & delete show 等待自動重連…
    mocks.cachedMails = [
      {
        index: 1,
        date: '12/27',
        author: 'friend1',
        title: '快取站內信',
        isUnread: false,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '已離線，操作時將自動重連',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: '網路中斷',
    };
    let resolveDetail!: (d: { index: number; author: string; authorId: string; title: string; date: string; lines: string[] }) => void;
    mocks.fetchMailDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDetail = resolve;
        }),
    );
    let resolveDelete!: () => void;
    mocks.deleteMail.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );

    const cachedView = renderWithStore(<MailPanel onOpenLogin={onOpenLogin} />);
    expect(cachedView.container.querySelector('[data-testid="mail-offline-ready-banner"]')).not.toBeNull();
    const mailRow = Array.from(cachedView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('快取站內信'),
    ) as HTMLButtonElement;
    act(() => mailRow.click());
    expect(cachedView.container.textContent).toContain('等待自動重連並讀取信件…');

    await act(async () => {
      resolveDetail({
        index: 1,
        author: 'friend1',
        authorId: 'friend1',
        title: '快取站內信',
        date: '12/27',
        lines: ['測試內文'],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // 2-step delete mail while offline_ready -> shows 等待自動重連…
    const delBtn = cachedView.container.querySelector('button[aria-label="刪除信件"]') as HTMLButtonElement;
    act(() => delBtn.click());
    const confirmDelBtn = cachedView.container.querySelector('button[aria-label="確認刪除此封信件"]') as HTMLButtonElement;
    act(() => confirmDelBtn.click());
    expect(cachedView.container.textContent).toContain('等待自動重連…');

    await act(async () => {
      resolveDelete();
      await Promise.resolve();
      await Promise.resolve();
    });
    cachedView.unmount();
  });

  it('LoginModal renders dedicated reconnecting & offline_ready views without empty credential form', async () => {
    mocks.isNativeApp = true;
    mocks.bbsSnapshot = {
      status: 'connecting',
      statusMessage: '正在自動重連 PTT…',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
    };

    const { container, rerender, unmount } = renderWithStore(
      <LoginModal open onClose={() => {}} />,
    );
    expect(container.querySelector('[data-testid="login-reconnecting-state"]')).not.toBeNull();
    expect(container.textContent).toContain('正在自動重連 cmturtle…');
    expect(container.textContent).toContain('登出並切換帳號');
    expect(container.querySelector('input[placeholder="輸入密碼"]')).toBeNull();

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      isReconnecting: false,
      accountState: 'offline_ready',
    };
    rerender(<LoginModal open onClose={() => {}} />);
    expect(container.querySelector('[data-testid="login-offline-ready-state"]')).not.toBeNull();
    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!;
    expect(closeBtn.className).toContain('h-9');
    expect(closeBtn.className).toContain('w-9');
    expect(container.textContent).toContain('cmturtle');
    expect(container.textContent).toContain('立即重連');
    expect(container.textContent).toContain('登出（保留登入資訊）');
    expect(container.querySelector('input[placeholder="輸入密碼"]')).toBeNull();

    const reconnectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即重連'),
    ) as HTMLButtonElement;
    await act(async () => {
      reconnectBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);

    const logoutOfflineBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('登出（保留登入資訊）'),
    ) as HTMLButtonElement;
    act(() => logoutOfflineBtn.click());
    expect(mocks.disconnect).toHaveBeenCalledWith(false);

    unmount();
  });

  it('QuickPushBar, PostComposerModal, ArticleReader MoreMenu & ArticleList ActionSheet support actions & live reconnect progress during reconnecting/offline_ready', async () => {
    mocks.bbsSnapshot = {
      status: 'connecting',
      statusMessage: '正在自動重連 PTT…',
      username: null,
      savedUsername: 'myuser',
      effectiveUsername: 'myuser',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };

    // 1. QuickPushBar + ArticleReader MoreMenu delete during reconnecting
    let resolvePush!: (lines: number) => void;
    mocks.pushArticle.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolvePush = resolve;
        }),
    );
    let resolveDelReader!: () => void;
    mocks.deleteArticle.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveDelReader = resolve;
        }),
    );
    const onOpenLogin = vi.fn();
    const reader = renderWithStore(
      <ArticleReader
        article={makeDetail({ author: 'myuser (我)', authorId: 'myuser' })}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onOpenLogin={onOpenLogin}
      />,
    );

    const pushInput = reader.container.querySelector(
      'textarea[placeholder="自動重連中，可先輸入推文…"]',
    ) as HTMLTextAreaElement;
    expect(pushInput).not.toBeNull();
    act(() => setNativeInputValue(pushInput, '加油！'));
    act(() => {
      pushInput.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onOpenLogin).not.toHaveBeenCalled();
    expect(reader.container.querySelector('[data-testid="quick-push-progress"]')?.textContent).toContain(
      '等待自動重連 PTT…',
    );

    // Reader MoreMenu keeps 刪除文章 visible for own article during reconnecting!
    const moreBtn = reader.container.querySelector('button[aria-label="更多功能"]') as HTMLButtonElement;
    act(() => moreBtn.click());
    const moreDeleteBtn = Array.from(reader.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刪除文章',
    ) as HTMLButtonElement;
    expect(moreDeleteBtn).toBeTruthy();
    act(() => moreDeleteBtn.click());
    const moreConfirmBtn = Array.from(reader.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '確認刪除',
    ) as HTMLButtonElement;
    act(() => moreConfirmBtn.click());
    expect(reader.container.textContent).toContain('等待自動重連…');

    await act(async () => {
      resolvePush(1);
      resolveDelReader();
      await Promise.resolve();
      await Promise.resolve();
    });
    reader.unmount();

    // 2. PostComposerModal during reconnecting -> header shows 自動重連中, submit shows 等待自動重連… -> 發表中…
    let resolvePost!: (res: { aid: string; articleId: string }) => void;
    mocks.postArticle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        }),
    );
    const postTarget = { kind: 'post', board: 'Test' } as const;
    const composer = renderWithStore(
      <PostComposerModal
        target={postTarget}
        onClose={() => {}}
        onOpenLogin={onOpenLogin}
        onPublished={() => {}}
      />,
    );
    const compDialog = composer.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(compDialog.textContent).toContain('以 myuser 身份送出（自動重連中）');
    expect(compDialog.textContent).not.toContain('需要先登入 PTT 帳號');
    act(() => {
      setNativeInputValue(compDialog.querySelector('input[type="text"]') as HTMLInputElement, '重連發文測試');
      setNativeInputValue(compDialog.querySelector('textarea') as HTMLTextAreaElement, '測試內容');
    });
    await act(async () => {
      compDialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onOpenLogin).not.toHaveBeenCalled();
    expect(compDialog.textContent).toContain('等待自動重連…');

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'busy',
      username: 'myuser',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
    };
    composer.rerender(
      <PostComposerModal
        target={postTarget}
        onClose={() => {}}
        onOpenLogin={onOpenLogin}
        onPublished={() => {}}
      />,
    );
    expect(compDialog.textContent).toContain('發表中…');

    await act(async () => {
      resolvePost({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' });
      await Promise.resolve();
      await Promise.resolve();
    });
    composer.unmount();

    // 3. ArticleList ArticleActionSheet during offline_ready -> keeps 刪除文章 visible & shows 等待自動重連…
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '已離線，操作時將自動重連',
      username: null,
      savedUsername: 'myuser',
      effectiveUsername: 'myuser',
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: [],
      isBusy: false,
      lastError: null,
    };
    let resolveListDelete!: () => void;
    mocks.deleteArticle.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveListDelete = resolve;
        }),
    );
    const ownArt = makeHotArticle({
      id: 'M.1419434423.A.DF0',
      board: 'Test',
      author: 'myuser',
      title: '[測試] 我自己的文',
    });
    const listView = renderWithStore(
      <ArticleList
        board="Test"
        articles={[ownArt]}
        pinnedArticles={[]}
        selectedArticleKey={null}
        loading={false}
        loadingMore={false}
        error={null}
        requiresOver18={false}
        activeQuery=""
        hasMore={false}
        onSelectArticle={() => {}}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSearch={() => {}}
        onConfirmOver18={() => {}}
      />,
    );
    const rowBtn = Array.from(listView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('我自己的文'),
    )!;
    act(() => {
      rowBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const sheet = listView.container.querySelector('[role="dialog"][aria-label="文章快捷選單"]') as HTMLElement;
    expect(sheet.textContent).toContain('刪除文章');
    expect(sheet.textContent).not.toContain('封鎖作者');
    const delSheetBtn = Array.from(sheet.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刪除文章',
    ) as HTMLButtonElement;
    act(() => delSheetBtn.click());
    const confirmSheetBtn = Array.from(sheet.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '確認刪除',
    ) as HTMLButtonElement;
    act(() => confirmSheetBtn.click());
    expect(sheet.textContent).toContain('等待自動重連…');

    await act(async () => {
      resolveListDelete();
      await Promise.resolve();
      await Promise.resolve();
    });
    listView.unmount();
  });

  it('PostComposerModal never resurrects deleted drafts on unmount after publish or discard', async () => {
    const draftKey = 'minptt_draft_myuser_post_test';

    // 1. Publish -> onClose unmounts immediately -> draft MUST NOT be resurrected in localStorage
    function ComposerHarness() {
      const [open, setOpen] = React.useState(true);
      return open ? (
        <PostComposerModal
          target={{ kind: 'post', board: 'Test' }}
          onClose={() => setOpen(false)}
          onOpenLogin={() => {}}
          onPublished={() => {}}
        />
      ) : null;
    }

    const pubView = renderWithStore(<ComposerHarness />);
    const titleInput = pubView.container.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyInput = pubView.container.querySelector('textarea') as HTMLTextAreaElement;
    const form = pubView.container.querySelector('form') as HTMLFormElement;

    act(() => {
      setNativeInputValue(titleInput, '即將發表的標題');
      setNativeInputValue(bodyInput, '即將發表的內文');
      vi.advanceTimersByTime(350);
    });
    expect(window.localStorage.getItem(draftKey)).toContain('即將發表的內文');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    // Modal unmounted synchronously via onClose; draft must remain deleted
    expect(pubView.container.querySelector('[role="dialog"]')).toBeNull();
    expect(window.localStorage.getItem(draftKey)).toBeNull();
    pubView.unmount();

    // 2. Discard draft ("捨棄草稿") -> onClose unmounts immediately -> draft MUST NOT be resurrected
    const discView = renderWithStore(<ComposerHarness />);
    const dTitle = discView.container.querySelector('input[type="text"]') as HTMLInputElement;
    const dBody = discView.container.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      setNativeInputValue(dTitle, '不要的標題');
      setNativeInputValue(dBody, '不要的內文');
      vi.advanceTimersByTime(350);
    });
    expect(window.localStorage.getItem(draftKey)).toContain('不要的內文');

    // Click backdrop to open unsaved-draft confirmation banner
    const dialog = discView.container.querySelector('[role="dialog"]') as HTMLElement;
    act(() => {
      dialog.click();
    });
    const discardBtn = Array.from(discView.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '捨棄草稿',
    ) as HTMLButtonElement;
    expect(discardBtn).toBeTruthy();
    act(() => {
      discardBtn.click();
    });
    expect(discView.container.querySelector('[role="dialog"]')).toBeNull();
    expect(window.localStorage.getItem(draftKey)).toBeNull();
    discView.unmount();
  });

  it('MediaWidgets validates http(s) URLs & YouTube videoIds, resets playing on videoId change, and clamps ImageLightbox on shrink', () => {
    expect(safeHttpUrl('https://example.com/a.jpg')).toBe('https://example.com/a.jpg');
    expect(safeHttpUrl('http://example.com/a.jpg')).toBe('http://example.com/a.jpg');
    expect(safeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(safeHttpUrl('not a url')).toBeUndefined();

    expect(isValidYouTubeVideoId('dQw4w9WgXcQ')).toBe(true);
    expect(isValidYouTubeVideoId('../../evil?a=1')).toBe(false);
    expect(isValidYouTubeVideoId('short')).toBe(false);

    // AutoImage rejects javascript: URLs without rendering <a href> or <img src>
    const badImg = renderWithStore(
      <AutoImage
        url="javascript:alert(1)"
        originalUrl="javascript:alert(1)"
        autoLoad
        onOpenLightbox={() => {}}
      />,
    );
    expect(badImg.container.querySelector('a')).toBeNull();
    expect(badImg.container.querySelector('img')).toBeNull();
    badImg.unmount();

    // YouTubeCard blocks invalid videoId & resets playing when videoId changes
    const yt = renderWithStore(
      <YouTubeCard videoId="../bad/id?x=1" url="https://youtu.be/bad" />,
    );
    expect(yt.container.querySelector('iframe')).toBeNull();
    expect(yt.container.querySelector('img')).toBeNull();

    yt.rerender(<YouTubeCard videoId="dQw4w9WgXcQ" url="https://youtu.be/dQw4w9WgXcQ" />);
    const playBtn = yt.container.querySelector('button') as HTMLButtonElement;
    const origConsoleError = console.error;
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      const first = args[0];
      const msg = first instanceof Error ? first.message : String(first ?? '');
      if (msg.includes('Failed to load iframe page') && msg.includes('youtube.com/embed/')) {
        return;
      }
      origConsoleError(...args);
    });
    try {
      act(() => playBtn.click());
      expect(yt.container.querySelector('iframe')?.getAttribute('src')).toContain('dQw4w9WgXcQ');
    } finally {
      consoleErrorSpy.mockRestore();
    }

    // Switching videoId must reset playing back to false (no auto-play of new video)
    yt.rerender(<YouTubeCard videoId="9bZkp7q19f0" url="https://youtu.be/9bZkp7q19f0" />);
    expect(yt.container.querySelector('iframe')).toBeNull();
    expect(yt.container.querySelector('img')?.getAttribute('src')).toContain('9bZkp7q19f0');
    yt.unmount();

    // ImageLightbox clamps index when media shrinks and invokes onClose when emptied
    const onClose = vi.fn();
    const media3: MediaItem[] = [
      { id: '1', url: 'https://example.com/1.jpg', originalUrl: 'https://example.com/1.jpg', source: 'body' },
      { id: '2', url: 'https://example.com/2.jpg', originalUrl: 'https://example.com/2.jpg', source: 'body' },
      { id: '3', url: 'https://example.com/3.jpg', originalUrl: 'https://example.com/3.jpg', source: 'body' },
    ];
    const lb = renderWithStore(
      <ImageLightbox media={media3} initialIndex={2} onClose={onClose} />,
    );
    expect(lb.container.textContent).toContain('3 / 3');

    lb.rerender(<ImageLightbox media={media3.slice(0, 1)} initialIndex={2} onClose={onClose} />);
    expect(lb.container.textContent).toContain('1 / 1');
    expect(onClose).not.toHaveBeenCalled();

    lb.rerender(<ImageLightbox media={[]} initialIndex={2} onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);
    lb.unmount();
  });

  it('ArticleReader resets lightbox/liveMode/filters on null transition & article switch, renders Over-18 gate with mobile back, and pauses Live polling when hidden', async () => {
    const mediaItem: MediaItem = {
      id: 'm1',
      url: 'https://example.com/pic.jpg',
      originalUrl: 'https://example.com/pic.jpg',
      source: 'body',
    };
    const artA = makeDetail({
      id: 'M.1000000001.A.AAA',
      board: 'Gossiping',
      media: [mediaItem],
    });
    const artB = makeDetail({
      id: 'M.1000000002.A.BBB',
      board: 'Gossiping',
      title: '[問卦] 文章 B',
      media: [],
    });
    const onRefresh = vi.fn();
    const onConfirmOver18 = vi.fn();
    const onBack = vi.fn();

    const view = renderWithStore(
      <ArticleReader
        article={artA}
        loading={false}
        error={null}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );

    // Enable Live mode, open lightbox via More menu -> 整篇相冊
    const liveBtn = view.container.querySelector('button[aria-label="開啟 Live 自動更新"]') as HTMLButtonElement;
    act(() => liveBtn.click());
    expect(liveBtn.getAttribute('aria-pressed')).toBe('true');

    // Inline onRefresh prop change must NOT reset the 15s interval
    act(() => vi.advanceTimersByTime(10_000));
    view.rerender(
      <ArticleReader
        article={artA}
        loading={false}
        error={null}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={() => onRefresh()}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    act(() => vi.advanceTimersByTime(5_500));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Hiding reader (`isVisible={false}`) pauses Live polling
    onRefresh.mockClear();
    view.rerender(
      <ArticleReader
        article={artA}
        loading={false}
        error={null}
        showBackButton
        isVisible={false}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    act(() => vi.advanceTimersByTime(30_000));
    expect(onRefresh).not.toHaveBeenCalled();

    // Restore visibility and open lightbox
    view.rerender(
      <ArticleReader
        article={artA}
        loading={false}
        error={null}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    const moreBtn = view.container.querySelector('button[aria-label="更多功能"]') as HTMLButtonElement;
    act(() => moreBtn.click());
    const albumBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('整篇相冊'),
    ) as HTMLButtonElement;
    act(() => albumBtn.click());
    expect(view.container.querySelector('[role="dialog"][aria-label="圖片檢視器"]')).not.toBeNull();

    // Transition through article={null} then re-open SAME article -> lightbox & liveMode must be reset!
    view.rerender(
      <ArticleReader
        article={null}
        loading={false}
        error={null}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    view.rerender(
      <ArticleReader
        article={artA}
        loading={false}
        error={null}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    expect(view.container.querySelector('[role="dialog"][aria-label="圖片檢視器"]')).toBeNull();
    const resetLiveBtn = view.container.querySelector('button[aria-label="開啟 Live 自動更新"]') as HTMLButtonElement;
    expect(resetLiveBtn.getAttribute('aria-pressed')).toBe('false');

    // QuickPushBar cross-article isolation: mid-push switch from A to B does not clear B's input
    let resolvePush!: (lines: number) => void;
    mocks.pushArticle.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolvePush = resolve;
        }),
    );
    const pushInputA = view.container.querySelector(
      '[data-testid="quick-push-input"]',
    ) as HTMLTextAreaElement;
    const pushFormA = pushInputA.closest('form') as HTMLFormElement;
    act(() => setNativeInputValue(pushInputA, '文章 A 的推文'));
    act(() => {
      pushFormA.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    // Switch to article B while push on A is in-flight
    view.rerender(
      <ArticleReader
        article={artB}
        loading={false}
        error={null}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    const pushInputB = view.container.querySelector(
      '[data-testid="quick-push-input"]',
    ) as HTMLTextAreaElement;
    expect(pushInputB.value).toBe('');
    act(() => setNativeInputValue(pushInputB, '文章 B 的草稿'));
    await act(async () => {
      resolvePush(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      (view.container.querySelector('[data-testid="quick-push-input"]') as HTMLTextAreaElement)
        .value,
    ).toBe(
      '文章 B 的草稿',
    );

    // Over-18 gate renders with mobile Back button and invokes onConfirmOver18
    view.rerender(
      <ArticleReader
        article={null}
        loading={false}
        error={null}
        requiresOver18={true}
        onConfirmOver18={onConfirmOver18}
        showBackButton
        isVisible={true}
        onBack={onBack}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    const gate = view.container.querySelector('[data-testid="reader-over18-gate"]') as HTMLElement;
    expect(gate).not.toBeNull();
    const confirmBtn = Array.from(gate.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('我已年滿 18 歲'),
    ) as HTMLButtonElement;
    act(() => confirmBtn.click());
    expect(onConfirmOver18).toHaveBeenCalledTimes(1);
    const headerBack = view.container.querySelector('button[aria-label="返回列表"]') as HTMLButtonElement;
    expect(headerBack).toBeTruthy();
    act(() => headerBack.click());
    expect(onBack).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  it('MailPanel syncs unread count cleanly via useEffect, guards mid-delete/mid-send dismissal, and sequence-guards handleLoadOlder', async () => {
    mocks.cachedMails = [
      {
        index: 2,
        date: '12/27',
        author: 'friend1',
        title: '未讀信件',
        isUnread: true,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
      {
        index: 1,
        date: '12/26',
        author: 'friend2',
        title: '已讀信件',
        isUnread: false,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    mocks.fetchMailList.mockResolvedValue(mocks.cachedMails);
    const onUnread = vi.fn();

    const mailView = renderWithStore(
      <MailPanel
        onOpenLogin={() => {}}
        onUnreadCountChange={onUnread}
      />,
    );
    expect(onUnread).toHaveBeenLastCalledWith(1);

    // Open unread mail -> marks read and syncs unreadCount to 0 via useEffect
    const unreadBtn = Array.from(mailView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('未讀信件'),
    ) as HTMLButtonElement;
    await act(async () => {
      unreadBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onUnread).toHaveBeenLastCalledWith(0);

    // Start delete -> while deleting, Back button / Escape / Android Back / backdrop MUST NOT dismiss
    let resolveDelete!: () => void;
    mocks.deleteMail.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const delBtn = mailView.container.querySelector('button[aria-label="刪除信件"]') as HTMLButtonElement;
    act(() => delBtn.click());
    const confirmDelBtn = mailView.container.querySelector('button[aria-label="確認刪除此封信件"]') as HTMLButtonElement;
    act(() => confirmDelBtn.click());

    const backBtn = mailView.container.querySelector('button[aria-label="返回收件匣"]') as HTMLButtonElement;
    expect(backBtn.disabled).toBe(true);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      dispatchBackButton();
    });
    expect(mailView.container.textContent).toContain('刪除中…');

    await act(async () => {
      resolveDelete();
      await Promise.resolve();
      await Promise.resolve();
    });

    // handleLoadOlder sequence guard: logging out mid-fetch discards stale result
    mocks.cachedMails = [
      {
        index: 10,
        date: '12/27',
        author: 'friend1',
        title: '第 10 封',
        isUnread: false,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
    ];
    mocks.fetchMailList.mockResolvedValue(mocks.cachedMails);
    mailView.unmount();

    let resolveOlder!: (items: MailSummary[]) => void;
    mocks.fetchOlderMails.mockImplementationOnce(
      () =>
        new Promise<MailSummary[]>((resolve) => {
          resolveOlder = resolve;
        }),
    );
    const mailView2 = renderWithStore(
      <MailPanel onOpenLogin={() => {}} onUnreadCountChange={onUnread} />,
    );
    const loadOlderBtn = Array.from(mailView2.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('載入更早信件'),
    ) as HTMLButtonElement;
    expect(loadOlderBtn).toBeTruthy();
    act(() => loadOlderBtn.click());

    // Log out mid-request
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
    mailView2.rerender(<MailPanel onOpenLogin={() => {}} onUnreadCountChange={onUnread} />);
    await act(async () => {
      resolveOlder([
        {
          index: 9,
          date: '12/20',
          author: 'staleUser',
          title: '不應復活的舊信',
          isUnread: true,
          isReplied: false,
          isMarked: false,
          isReply: false,
        },
      ]);
      await Promise.resolve();
    });
    expect(mailView2.container.textContent).not.toContain('不應復活的舊信');
    expect(onUnread).toHaveBeenLastCalledWith(0);
    mailView2.unmount();
  });

  it('LoginModal registers internal useBackHandler respecting isBusy & BoardsPanel honors isVisible', () => {
    const onCloseLogin = vi.fn();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      isAuthenticated: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      isBusy: false,
    };
    const loginView = renderWithStore(<LoginModal open onClose={onCloseLogin} />);
    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(onCloseLogin).toHaveBeenCalledTimes(1);

    // While isBusy -> Android Back is consumed (returns true) but MUST NOT close LoginModal
    onCloseLogin.mockClear();
    mocks.bbsSnapshot = { ...mocks.bbsSnapshot, status: 'logging_in', isBusy: true };
    loginView.rerender(<LoginModal open onClose={onCloseLogin} />);
    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(onCloseLogin).not.toHaveBeenCalled();
    loginView.unmount();

    // Hidden BoardsPanel (`isVisible={false}`) does NOT intercept Android Back or Escape
    const boardsView = renderWithStore(
      <BoardsPanel
        hotBoards={[]}
        loadingHot={false}
        hotError={null}
        selectedBoard="Gossiping"
        isVisible={false}
        onSelectBoard={() => {}}
        onSelectBookmark={() => {}}
        onRefreshHot={() => {}}
      />,
    );
    const favRow = boardsView.container.querySelector('[data-favorite-board="NBA"]') as HTMLElement;
    act(() => {
      favRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(boardsView.container.querySelector('[role="dialog"][aria-label="看板快捷選單"]')).not.toBeNull();
    act(() => {
      expect(dispatchBackButton()).toBe(false);
    });
    boardsView.unmount();
  });

  it('PostComposerModal edit mode supports title-only, body-only, combined edits, unchanged guard, no duplicate signature, and draft non-resurrection', async () => {
    const draftKey = 'minptt_draft_myuser_edit_test_#1Kcjcttm';
    const onEdited = vi.fn<(info: EditedArticleInfo) => void>();

    function EditHarness({
      originalTitle = '[測試] 原始標題',
      originalBody = '第一行\n第二行',
    }: {
      originalTitle?: string;
      originalBody?: string;
    }) {
      const [open, setOpen] = React.useState(true);
      const target = React.useMemo(
        () => ({
          kind: 'edit' as const,
          board: 'Test',
          aid: '#1Kcjcttm',
          articleId: 'M.1419434423.A.DF0',
          originalTitle,
          originalBody,
        }),
        [originalTitle, originalBody],
      );
      return open ? (
        <PostComposerModal
          target={target}
          onClose={() => setOpen(false)}
          onOpenLogin={() => {}}
          onPublished={() => {}}
          onEdited={onEdited}
        />
      ) : null;
    }

    // 1. Initial unchanged state: header shows 編輯文章 + board/#aid pill, 64 bytes counter, no signature toggle, submit disabled
    const view1 = renderWithStore(<EditHarness />);
    const dialog1 = view1.container.querySelector('[role="dialog"][aria-label="編輯文章 · Test"]') as HTMLElement;
    expect(dialog1).not.toBeNull();
    expect(dialog1.textContent).toContain('編輯文章');
    expect(dialog1.textContent).toContain('Test · #1Kcjcttm');
    expect(dialog1.textContent).toContain('/ 64 bytes');
    expect(dialog1.textContent).toContain('保留原有推文與發信站資訊，僅更新標題或內文');
    expect(dialog1.textContent).not.toContain('附上簽名檔');
    expect(dialog1.textContent).not.toContain('Sent from MinPtt');

    const submitBtn1 = dialog1.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn1.disabled).toBe(true);

    // Unchanged state never writes draft to localStorage
    act(() => vi.advanceTimersByTime(400));
    expect(window.localStorage.getItem(draftKey)).toBeNull();

    // 2. Title-only edit sends ONLY { board, aid, title } (no body!) and clears draft without resurrection
    const titleInput1 = dialog1.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      setNativeInputValue(titleInput1, '[測試] 修改後標題');
      vi.advanceTimersByTime(350);
    });
    expect(submitBtn1.disabled).toBe(false);
    expect(window.localStorage.getItem(draftKey)).toContain('修改後標題');

    await act(async () => {
      dialog1.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.editArticle).toHaveBeenCalledTimes(1);
    const titleOnlyPayload = mocks.editArticle.mock.calls[0][0];
    expect(titleOnlyPayload).toEqual({
      board: 'Test',
      aid: '#1Kcjcttm',
      title: '[測試] 修改後標題',
    });
    expect('body' in titleOnlyPayload).toBe(false);
    expect(onEdited).toHaveBeenCalledWith({
      board: 'Test',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
      title: '[測試] 修改後標題',
      titleChanged: true,
      bodyChanged: false,
    });
    expect(view1.container.querySelector('[role="dialog"]')).toBeNull();
    expect(window.localStorage.getItem(draftKey)).toBeNull();
    view1.unmount();

    // 3. Body-only edit sends ONLY { board, aid, body } with NO signature appended
    mocks.editArticle.mockClear();
    onEdited.mockClear();
    const view2 = renderWithStore(<EditHarness />);
    const dialog2 = view2.container.querySelector('[role="dialog"]') as HTMLElement;
    const bodyTa2 = dialog2.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      setNativeInputValue(bodyTa2, '第一行\n更新後第二行');
    });
    await act(async () => {
      dialog2.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.editArticle).toHaveBeenCalledTimes(1);
    const bodyOnlyPayload = mocks.editArticle.mock.calls[0][0];
    expect(bodyOnlyPayload).toEqual({
      board: 'Test',
      aid: '#1Kcjcttm',
      body: '第一行\n更新後第二行',
      originalBody: '第一行\n第二行',
    });
    expect('title' in bodyOnlyPayload).toBe(false);
    expect(bodyOnlyPayload.body).not.toContain('Sent from MinPtt');
    expect(onEdited).toHaveBeenCalledWith({
      board: 'Test',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
      title: '[測試] 原始標題',
      titleChanged: false,
      body: '第一行\n更新後第二行',
      bodyChanged: true,
    });
    view2.unmount();

    // 4. Combined title + body edit sends both, and >64 bytes title disables submit
    mocks.editArticle.mockClear();
    onEdited.mockClear();
    const view3 = renderWithStore(<EditHarness />);
    const dialog3 = view3.container.querySelector('[role="dialog"]') as HTMLElement;
    const titleInput3 = dialog3.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTa3 = dialog3.querySelector('textarea') as HTMLTextAreaElement;
    const submitBtn3 = dialog3.querySelector('button[type="submit"]') as HTMLButtonElement;

    act(() => {
      setNativeInputValue(titleInput3, '這是一個超過六十四位元組限制的非常非常非常非常非常非常非常長的文章標題測試');
    });
    expect(submitBtn3.disabled).toBe(true);

    act(() => {
      setNativeInputValue(titleInput3, '[測試] 雙修改標題');
      setNativeInputValue(bodyTa3, '全新內文內容');
    });
    expect(submitBtn3.disabled).toBe(false);
    await act(async () => {
      dialog3.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.editArticle).toHaveBeenCalledWith({
      board: 'Test',
      aid: '#1Kcjcttm',
      title: '[測試] 雙修改標題',
      body: '全新內文內容',
      originalBody: '第一行\n第二行',
    });
    expect(onEdited).toHaveBeenCalledWith({
      board: 'Test',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
      title: '[測試] 雙修改標題',
      titleChanged: true,
      body: '全新內文內容',
      bodyChanged: true,
    });
    view3.unmount();

    // 5. Discard draft in edit mode clears draft without resurrection on unmount
    const view4 = renderWithStore(<EditHarness />);
    const dialog4 = view4.container.querySelector('[role="dialog"]') as HTMLElement;
    act(() => {
      setNativeInputValue(dialog4.querySelector('input[type="text"]') as HTMLInputElement, '[測試] 捨棄的標題');
      vi.advanceTimersByTime(350);
    });
    expect(window.localStorage.getItem(draftKey)).toContain('捨棄的標題');
    act(() => dialog4.click());
    const discardBtn = Array.from(dialog4.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '捨棄草稿',
    ) as HTMLButtonElement;
    act(() => discardBtn.click());
    expect(view4.container.querySelector('[role="dialog"]')).toBeNull();
    expect(window.localStorage.getItem(draftKey)).toBeNull();
    view4.unmount();
  });

  it('PostComposerModal edit mode fetches body via fetchArticleDetail when originalBody is omitted, supports title-only fallback on fetch failure, and renders 4-state accountState UX', async () => {
    // 1. Opening without originalBody loads via fetchArticleDetail & strips trailing PTT origin footer cleanly
    let resolveDetail!: (d: ArticleDetail) => void;
    mocks.fetchArticleDetail.mockImplementationOnce(
      () =>
        new Promise<ArticleDetail>((resolve) => {
          resolveDetail = resolve;
        }),
    );

    const listEditTarget = {
      kind: 'edit' as const,
      board: 'Test',
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
      originalTitle: '[測試] 列表開啟標題',
    };

    const view = renderWithStore(
      <PostComposerModal
        target={listEditTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );

    expect(mocks.fetchArticleDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        board: 'Test',
        articleId: 'M.1419434423.A.DF0',
        over18: true,
        refresh: true,
      }),
    );
    expect(view.container.querySelector('[data-testid="edit-body-loading"]')).not.toBeNull();
    // Title input stays immediately usable while body loads
    const titleInput = view.container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(titleInput.disabled).toBe(false);

    await act(async () => {
      resolveDetail(
        makeDetail({
          lines: [
            { segments: [{ type: 'text', text: '載入的第一行' }] },
            { segments: [{ type: 'link', url: 'https://example.com', label: 'https://example.com' }] },
            { segments: [{ type: 'text', text: '--' }], isSignature: true },
            { segments: [{ type: 'text', text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4' }], isMeta: true },
            { segments: [{ type: 'text', text: '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1419434423.A.DF0.html' }], isMeta: true },
          ],
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.querySelector('[data-testid="edit-body-loading"]')).toBeNull();
    const ta = view.container.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.disabled).toBe(false);
    expect(ta.value).toBe('載入的第一行\nhttps://example.com');
    expect(ta.value).not.toContain('※ 發信站:');
    view.unmount();

    // 2. Body fetch failure shows gentle warning + retry button while STILL allowing title-only editing
    mocks.fetchArticleDetail.mockRejectedValueOnce(new Error('網路逾時'));
    const failView = renderWithStore(
      <PostComposerModal
        target={listEditTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(failView.container.querySelector('[data-testid="edit-body-load-error"]')?.textContent).toContain(
      '網路逾時',
    );
    const failTitle = failView.container.querySelector('input[type="text"]') as HTMLInputElement;
    const failSubmit = failView.container.querySelector('button[type="submit"]') as HTMLButtonElement;
    act(() => setNativeInputValue(failTitle, '[測試] 僅改標題成功'));
    expect(failSubmit.disabled).toBe(false);

    // Retry loads body cleanly
    mocks.fetchArticleDetail.mockResolvedValueOnce(
      makeDetail({ lines: [{ segments: [{ type: 'text', text: '重試成功內文' }] }] }),
    );
    const retryBtn = Array.from(failView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重試載入'),
    ) as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((failView.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
      '重試成功內文',
    );
    failView.unmount();

    // 3. 4-state accountState UX in edit mode: reconnecting, offline_ready, logged_out, submitting
    const onOpenLogin = vi.fn();
    const inlineTarget = {
      kind: 'edit' as const,
      board: 'Test',
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
      originalTitle: '[測試] 狀態測試',
      originalBody: '原文',
    };

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'connecting',
      username: null,
      effectiveUsername: 'myuser',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
    };
    const stateView = renderWithStore(
      <PostComposerModal
        target={inlineTarget}
        onClose={() => {}}
        onOpenLogin={onOpenLogin}
        onPublished={() => {}}
      />,
    );
    expect(stateView.container.textContent).toContain('連線中，將自動儲存…');

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      isReconnecting: false,
      accountState: 'offline_ready',
    };
    stateView.rerender(
      <PostComposerModal
        target={inlineTarget}
        onClose={() => {}}
        onOpenLogin={onOpenLogin}
        onPublished={() => {}}
      />,
    );
    expect(stateView.container.textContent).toContain('離線，點擊後自動重連並儲存');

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
    stateView.rerender(
      <PostComposerModal
        target={inlineTarget}
        onClose={() => {}}
        onOpenLogin={onOpenLogin}
        onPublished={() => {}}
      />,
    );
    expect(stateView.container.textContent).toContain('編輯文章需要先登入 PTT 帳號');

    // Connected + submitting -> shows 正在儲存修改…
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'myuser',
      effectiveUsername: 'myuser',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
    };
    let resolveEdit!: () => void;
    mocks.editArticle.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveEdit = resolve;
        }),
    );
    stateView.rerender(
      <PostComposerModal
        target={inlineTarget}
        onClose={() => {}}
        onOpenLogin={onOpenLogin}
        onPublished={() => {}}
      />,
    );
    act(() => {
      setNativeInputValue(stateView.container.querySelector('textarea') as HTMLTextAreaElement, '修改後內文');
    });
    act(() => {
      stateView.container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(stateView.container.querySelector('[data-testid="composer-submitting-status"]')?.textContent).toContain(
      '正在儲存修改…',
    );
    await act(async () => {
      resolveEdit();
      await Promise.resolve();
      await Promise.resolve();
    });
    stateView.unmount();

    // 4. extractEditableArticleBody preserves user's own signature while stripping only PTT's origin footer
    expect(
      extractEditableArticleBody([
        { segments: [{ type: 'text', text: '正文' }] },
        { segments: [{ type: 'text', text: '--' }], isSignature: true },
        { segments: [{ type: 'text', text: 'Sent from MinPtt' }], isSignature: true },
        { segments: [{ type: 'text', text: '--' }], isSignature: true },
        { segments: [{ type: 'text', text: '※ 發信站: 批踢踢實業坊(ptt.cc)' }], isMeta: true },
        { segments: [{ type: 'text', text: '※ 編輯: myuser (1.2.3.4)' }], isMeta: true },
      ]),
    ).toBe('正文\n--\nSent from MinPtt');
  });

  it('SettingsPanel supports non-destructive logout, 1-tap saved account re-login, account switching, remove, and add account', async () => {
    const onOpenLogin = vi.fn();
    const onAddAccount = vi.fn();

    // 1. Connected view with multiple saved accounts: logout calls disconnect(false), shows other accounts to switch + 新增帳號
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['alice', 'bob', 'charlie'],
      isBusy: false,
      lastError: null,
    };

    const { container, rerender, unmount } = renderWithStore(
      <SettingsPanel onOpenLogin={onOpenLogin}
        onAddAccount={onAddAccount}
      />,
    );

    const card = container.querySelector('[data-testid="settings-ptt-account-card"]') as HTMLElement;
    const logoutBtn = Array.from(card.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '登出',
    ) as HTMLButtonElement;
    expect(logoutBtn).toBeTruthy();
    act(() => logoutBtn.click());
    expect(mocks.disconnect).toHaveBeenCalledTimes(1);
    expect(mocks.disconnect).toHaveBeenCalledWith(false);

    const switchCard = container.querySelector(
      '[data-testid="settings-switch-accounts"]',
    ) as HTMLElement;
    expect(switchCard).not.toBeNull();
    expect(switchCard.textContent).toContain('切換帳號');
    expect(switchCard.textContent).toContain('bob');
    expect(switchCard.textContent).toContain('charlie');
    expect(switchCard.textContent).not.toContain('alice');

    // 1-tap 切換 calls switchAccount('bob'), shows 切換中… spinner, and opens LoginModal if PTT asks for 2FA
    let resolveSwitch!: () => void;
    mocks.switchAccount.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSwitch = resolve;
        }),
    );
    const switchButtons = Array.from(switchCard.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === '切換',
    ) as HTMLButtonElement[];
    expect(switchButtons.length).toBe(2);
    act(() => switchButtons[0].click());
    expect(mocks.switchAccount).toHaveBeenCalledWith('bob');
    expect(switchCard.textContent).toContain('切換中…');

    mocks.bbsSnapshot = { ...mocks.bbsSnapshot, status: 'needs_2fa', isAuthenticated: false };
    await act(async () => {
      resolveSwitch();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onOpenLogin).toHaveBeenCalledTimes(1);

    // Switch failure shows inline error banner
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      isAuthenticated: true,
      accountState: 'connected',
    };
    rerender(
      <SettingsPanel onOpenLogin={onOpenLogin}
        onAddAccount={onAddAccount}
      />,
    );
    mocks.switchAccount.mockRejectedValueOnce(new Error('帳號暫時冷卻中'));
    const switchBtnAgain = Array.from(
      container.querySelectorAll('[data-testid="settings-switch-accounts"] button'),
    ).find((b) => b.textContent?.trim() === '切換') as HTMLButtonElement;
    await act(async () => {
      switchBtnAgain.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="settings-account-action-error"]')?.textContent,
    ).toContain('切換至 bob 失敗：帳號暫時冷卻中');

    // Trash icon requires inline 2-step confirmation before calling removeSavedAccount('charlie')
    const removeCharlieBtn = container.querySelector(
      'button[aria-label="移除帳號 charlie"]',
    ) as HTMLButtonElement;
    expect(removeCharlieBtn).not.toBeNull();
    act(() => {
      removeCharlieBtn.click();
    });
    expect(mocks.removeSavedAccount).not.toHaveBeenCalled();
    const confirmCharlieBtn = container.querySelector(
      'button[data-testid="confirm-remove-account-charlie"]',
    ) as HTMLButtonElement;
    expect(confirmCharlieBtn).not.toBeNull();
    await act(async () => {
      confirmCharlieBtn.click();
      await Promise.resolve();
    });
    expect(mocks.removeSavedAccount).toHaveBeenCalledWith('charlie');

    // ＋ 新增帳號 and 清除憑證 share a single compact row; ＋ 新增帳號 calls onAddAccount
    const addAccBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('新增帳號'),
    ) as HTMLButtonElement;
    expect(addAccBtn).toBeTruthy();
    const removeActiveBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="settings-remove-active-account"]',
    );
    expect(removeActiveBtn?.textContent?.trim()).toBe('清除憑證');
    expect(removeActiveBtn?.getAttribute('aria-label')).toBe('清除憑證（移除本機已存帳號憑證）');
    expect(addAccBtn.parentElement).toBe(removeActiveBtn?.parentElement);

    // Clicking 清除憑證 expands inline 2-step confirmation bar; 取消 restores row, 確定清除 calls removeSavedAccount
    act(() => removeActiveBtn!.click());
    expect(container.querySelector('button[data-testid="settings-confirm-remove-active-account"]')).toBeTruthy();
    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '取消',
    ) as HTMLButtonElement;
    expect(cancelBtn).toBeTruthy();
    act(() => cancelBtn.click());
    expect(container.querySelector('button[data-testid="settings-remove-active-account"]')).toBeTruthy();
    expect(mocks.removeSavedAccount).not.toHaveBeenCalledWith('alice');

    act(() => {
      (container.querySelector('button[data-testid="settings-remove-active-account"]') as HTMLButtonElement).click();
    });
    const confirmActiveBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="settings-confirm-remove-active-account"]',
    )!;
    expect(confirmActiveBtn.getAttribute('aria-label')).toBe('確定清除 alice 本機憑證');
    await act(async () => {
      confirmActiveBtn.click();
      await Promise.resolve();
    });
    expect(mocks.removeSavedAccount).toHaveBeenCalledWith('alice');

    const addAccBtnAfter = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('新增帳號'),
    ) as HTMLButtonElement;
    act(() => addAccBtnAfter.click());
    expect(onAddAccount).toHaveBeenCalledTimes(1);

    // 1b. Signed-in with no matching saved account (!activeSavedAccount): single full-width 新增帳號 without 清除憑證
    onAddAccount.mockClear();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      savedUsername: null,
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: false,
      savedAccounts: [],
    };
    rerender(<SettingsPanel onOpenLogin={onOpenLogin} onAddAccount={onAddAccount} />);
    const switchCardNoActive = container.querySelector(
      '[data-testid="settings-switch-accounts"]',
    ) as HTMLElement;
    expect(switchCardNoActive).not.toBeNull();
    expect(
      switchCardNoActive.querySelector('button[data-testid="settings-remove-active-account"]'),
    ).toBeNull();
    const singleAddBtn = Array.from(switchCardNoActive.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('新增帳號'),
    ) as HTMLButtonElement;
    expect(singleAddBtn).toBeTruthy();
    act(() => singleAddBtn.click());
    expect(onAddAccount).toHaveBeenCalledTimes(1);

    // 2. Logged-out view with savedAccounts renders 已儲存的帳號 with 1-tap loginSavedAccount & remove
    onOpenLogin.mockClear();
    onAddAccount.mockClear();
    mocks.removeSavedAccount.mockClear();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: ['alice', 'bob'],
      isBusy: false,
      lastError: null,
    };
    rerender(
      <SettingsPanel onOpenLogin={onOpenLogin}
        onAddAccount={onAddAccount}
      />,
    );

    const savedCard = container.querySelector(
      '[data-testid="settings-saved-accounts"]',
    ) as HTMLElement;
    expect(savedCard).not.toBeNull();
    expect(savedCard.textContent).toContain('已儲存的帳號');
    expect(savedCard.textContent).toContain('alice');
    expect(savedCard.textContent).toContain('bob');

    let resolveSavedLogin!: () => void;
    mocks.loginSavedAccount.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSavedLogin = resolve;
        }),
    );
    const savedLoginBtns = Array.from(savedCard.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === '登入',
    ) as HTMLButtonElement[];
    expect(savedLoginBtns.length).toBe(2);
    act(() => savedLoginBtns[0].click());
    expect(mocks.loginSavedAccount).toHaveBeenCalledWith('alice');
    expect(savedCard.textContent).toContain('登入中…');
    await act(async () => {
      resolveSavedLogin();
      await Promise.resolve();
      await Promise.resolve();
    });

    const removeBobBtn = savedCard.querySelector(
      'button[aria-label="移除帳號 bob"]',
    ) as HTMLButtonElement;
    act(() => {
      removeBobBtn.click();
    });
    expect(mocks.removeSavedAccount).not.toHaveBeenCalled();
    await act(async () => {
      savedCard
        .querySelector<HTMLButtonElement>('button[data-testid="confirm-remove-account-bob"]')!
        .click();
      await Promise.resolve();
    });
    expect(mocks.removeSavedAccount).toHaveBeenCalledWith('bob');

    const otherAccBtn = Array.from(savedCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('使用其他帳號登入'),
    ) as HTMLButtonElement;
    act(() => otherAccBtn.click());
    expect(onAddAccount).toHaveBeenCalledTimes(1);

    // 3. Offline cooldown status uses line-clamp-3 break-words and logout calls disconnect(false)
    mocks.disconnect.mockClear();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['alice'],
      lastError: 'PTT 暫時限制連線，約 1440 小時後再試',
    };
    rerender(
      <SettingsPanel onOpenLogin={onOpenLogin}
        onAddAccount={onAddAccount}
      />,
    );
    const offlineSpan = container.querySelector(
      '[data-testid="settings-ptt-account-card"] span.line-clamp-3',
    ) as HTMLElement;
    expect(offlineSpan).not.toBeNull();
    expect(offlineSpan.className).toContain('break-words');
    expect(offlineSpan.textContent).toContain('約 1440 小時後再試');

    const offlineLogout = Array.from(
      container.querySelectorAll('[data-testid="settings-ptt-account-card"] button'),
    ).find((b) => b.textContent?.trim() === '登出') as HTMLButtonElement;
    act(() => offlineLogout.click());
    expect(mocks.disconnect).toHaveBeenCalledWith(false);

    unmount();
  });

  it('SettingsPanel prefixes failed switchAccount("cmturtle") inline error without polluting gorilla1234 account card', async () => {
    const ddosMsg =
      'PTT 防護系統暫停連線（約 1439 小時後恢復），已暫停自動重連以避免延長限制，請稍後再試';
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'gorilla1234',
      savedUsername: 'gorilla1234',
      effectiveUsername: 'gorilla1234',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['gorilla1234', 'cmturtle'],
      isBusy: false,
      lastError: null,
    };

    const { container, rerender, unmount } = renderWithStore(
      <SettingsPanel onOpenLogin={vi.fn()} onAddAccount={vi.fn()} />,
    );

    mocks.switchAccount.mockImplementationOnce(async () => {
      // Simulate clean isolation in PttBbsSession: gorilla1234 drops to clean offline_ready with lastError=null
      mocks.bbsSnapshot = {
        ...mocks.bbsSnapshot,
        status: 'disconnected',
        username: null,
        savedUsername: 'gorilla1234',
        effectiveUsername: 'gorilla1234',
        isAuthenticated: false,
        isReconnecting: false,
        accountState: 'offline_ready',
        hasSavedCredentials: true,
        statusMessage: '已離線，操作時將自動重連',
        lastError: null,
      };
      throw new Error(ddosMsg);
    });

    const switchBtn = Array.from(
      container.querySelectorAll('[data-testid="settings-switch-accounts"] button'),
    ).find((b) => b.textContent?.trim() === '切換') as HTMLButtonElement;
    expect(switchBtn).toBeTruthy();

    await act(async () => {
      switchBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    rerender(<SettingsPanel onOpenLogin={vi.fn()} onAddAccount={vi.fn()} />);

    // Inline error clearly identifies cmturtle and survives isAuthenticated true->false transition!
    const actionErr = container.querySelector('[data-testid="settings-account-action-error"]');
    expect(actionErr?.textContent).toBe(`切換至 cmturtle 失敗：${ddosMsg}`);

    // gorilla1234's PTT account card stays completely clean (no cmturtle error!)
    const accountCard = container.querySelector('[data-testid="settings-ptt-account-card"]');
    expect(accountCard?.textContent).toContain('gorilla1234');
    expect(accountCard?.textContent).toContain('待命中 · 操作時自動連線');
    expect(accountCard?.textContent).not.toContain('1439');
    expect(accountCard?.textContent).not.toContain('cmturtle');

    unmount();
  });

  it('LoginModal supports 1-tap saved account quick-login, remove, connected account switching, and initialMode="add_account" auto-close on new user', async () => {
    mocks.isNativeApp = true;
    const onClose = vi.fn();

    // 1. Logged out with savedAccounts: renders quick-login list at top, 0-password 1-tap login, remove, divider
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: ['alice', 'bob'],
      isBusy: false,
      lastError: null,
    };

    const view1 = renderWithStore(<LoginModal open onClose={onClose} />);
    const savedList = view1.container.querySelector(
      '[data-testid="login-saved-accounts"]',
    ) as HTMLElement;
    expect(savedList).not.toBeNull();
    expect(savedList.textContent).toContain('已儲存的帳號（一鍵登入）');
    expect(view1.container.textContent).toContain('或使用其他帳號登入');

    // Click alice quick-login row -> calls loginSavedAccount('alice') without typing any password
    const aliceBtn = Array.from(savedList.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('alice'),
    ) as HTMLButtonElement;
    expect(aliceBtn).toBeTruthy();
    await act(async () => {
      aliceBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.loginSavedAccount).toHaveBeenCalledWith('alice');
    expect(mocks.login).not.toHaveBeenCalled();

    // Remove button requires inline 2-step confirmation before calling removeSavedAccount('bob')
    const removeBobBtn = savedList.querySelector(
      'button[aria-label="移除帳號 bob"]',
    ) as HTMLButtonElement;
    expect(removeBobBtn).not.toBeNull();
    act(() => {
      removeBobBtn.click();
    });
    expect(mocks.removeSavedAccount).not.toHaveBeenCalled();
    await act(async () => {
      savedList
        .querySelector<HTMLButtonElement>('button[data-testid="confirm-remove-account-bob"]')!
        .click();
      await Promise.resolve();
    });
    expect(mocks.removeSavedAccount).toHaveBeenCalledWith('bob');
    view1.unmount();

    // 2. initialMode="add_account" while connected as alice -> shows empty form, does NOT auto-close while still alice, auto-closes when authenticated as bob!
    onClose.mockClear();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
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

    const view2 = renderWithStore(
      <LoginModal open initialMode="add_account" onClose={onClose} />,
    );
    const idInput = view2.container.querySelector(
      'input[placeholder="輸入你的 PTT 帳號"]',
    ) as HTMLInputElement;
    const pwdInput = view2.container.querySelector(
      'input[placeholder="輸入密碼"]',
    ) as HTMLInputElement;
    expect(idInput).not.toBeNull();
    expect(pwdInput).not.toBeNull();
    expect(idInput.value).toBe('');
    expect(pwdInput.value).toBe('');
    expect(onClose).not.toHaveBeenCalled();

    // Transition to bob authenticated -> auto-closes cleanly!
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      username: 'bob',
      savedUsername: 'bob',
      effectiveUsername: 'bob',
      isAuthenticated: true,
      accountState: 'connected',
    };
    view2.rerender(<LoginModal open initialMode="add_account" onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);
    view2.unmount();

    // 3. Connected view (default mode): shows current user, other accounts switch list, ＋ 新增其他帳號, and 登出（保留登入資訊）
    onClose.mockClear();
    mocks.disconnect.mockClear();
    mocks.switchAccount.mockClear();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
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

    const view3 = renderWithStore(<LoginModal open onClose={onClose} />);
    expect(view3.container.textContent).toContain('alice');
    const switchList = view3.container.querySelector(
      '[data-testid="login-switch-accounts"]',
    ) as HTMLElement;
    expect(switchList).not.toBeNull();
    expect(switchList.textContent).toContain('bob');

    const switchBtn = Array.from(switchList.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '切換',
    ) as HTMLButtonElement;
    await act(async () => {
      switchBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.switchAccount).toHaveBeenCalledWith('bob');

    const logoutBtn = Array.from(view3.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('登出（保留登入資訊）'),
    ) as HTMLButtonElement;
    expect(logoutBtn).toBeTruthy();
    act(() => logoutBtn.click());
    expect(mocks.disconnect).toHaveBeenCalledWith(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    view3.unmount();
  });

  it('SettingsPanel and MailPanel enforce min-h-0 flex-1 overflow-y-auto scroll geometry', () => {
    // 1. SettingsPanel: root has min-h-0 flex-1, scroll body has min-h-0 flex-1 overflow-y-auto, centered max-w-2xl
    const settingsInline = renderWithStore(<SettingsPanel />);
    const inlineRoot = settingsInline.container.querySelector(
      '[data-testid="settings-panel-root"]',
    ) as HTMLElement;
    const inlineScroll = settingsInline.container.querySelector(
      '[data-testid="settings-panel-scroll"]',
    ) as HTMLElement;
    expect(inlineRoot.className).toContain('min-h-0');
    expect(inlineRoot.className).toContain('flex-1');
    expect(inlineScroll.className).toContain('min-h-0');
    expect(inlineScroll.className).toContain('flex-1');
    expect(inlineScroll.className).toContain('overflow-y-auto');
    expect(inlineScroll.firstElementChild?.className).toContain('max-w-2xl');
    settingsInline.unmount();

    // 2. MailPanel enforces min-h-0 flex-1 scroll geometry & comfortable max-w-4xl inline width
    const mailInline = renderWithStore(<MailPanel onOpenLogin={() => {}} />);
    const mailRoot = mailInline.container.querySelector(
      '[data-testid="mail-panel-root"]',
    ) as HTMLElement;
    const mailScroll = mailInline.container.querySelector(
      '[data-testid="mail-panel-scroll"]',
    ) as HTMLElement;
    expect(mailRoot.className).toContain('min-h-0');
    expect(mailRoot.className).toContain('flex-1');
    expect(mailScroll.className).toContain('min-h-0');
    expect(mailScroll.className).toContain('flex-1');
    expect(mailScroll.className).toContain('overflow-y-auto');
    expect(mailScroll.innerHTML).toContain('max-w-4xl');
    mailInline.unmount();
  });

  it('ArticleReader merges pull-up gesture into a single bottom refresh card with zero duplicate indicator below it', () => {
    const onRefresh = vi.fn();
    const article = makeDetail({
      pushes: [
        {
          floor: 1,
          tag: '推',
          userId: 'fan1',
          content: '第一樓',
          segments: [{ type: 'text', text: '第一樓' }],
          ipDatetime: '12/27 10:00',
          isOp: false,
          media: [],
        },
      ],
      stats: { total: 1, push: 1, boo: 0, arrow: 0, score: 1 },
    });

    const view = renderWithStore(
      <ArticleReader
        article={article}
        loading={false}
        error={null}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );

    // 1. Only ONE bottom refresh control exists; ZERO separate stacked/clipped pull-up indicator below it
    expect(view.container.querySelector('[data-testid="pull-up-indicator"]')).toBeNull();
    const footers = view.container.querySelectorAll('[data-testid="live-bottom-footer"]');
    expect(footers.length).toBe(1);
    const footer = footers[0] as HTMLElement;
    expect(footer.nextElementSibling).toBeNull();
    expect(footer.textContent).toContain('點擊或上拉更新推文');
    expect(footer.getAttribute('data-pull-state')).toBe('idle');

    const scroller = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    const articleEl = view.container.querySelector('article') as HTMLElement;
    expect(scroller).toBeTruthy();
    expect(articleEl).toBeTruthy();

    // Position scroller at the bottom
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1400 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 800 });

    // 2. Pull up moderately (dy = -70 -> damped ~34px > 8, < 56) -> SAME card transitions to pulling state
    act(() => {
      scroller.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      scroller.dispatchEvent(makeTouchEvent('touchmove', 180, 430));
    });
    expect(view.container.querySelector('[data-testid="pull-up-indicator"]')).toBeNull();
    expect(footer.getAttribute('data-pull-state')).toBe('pulling');
    expect(footer.textContent).toContain('繼續上拉更新推文');
    expect(footer.className).toContain('border-emerald-500/30');
    // Upward pull gently translates content UP (negative Y), never downward behind QuickPushBar
    expect(articleEl.style.transform).toMatch(/^translate3d\(0,\s*-\d+px,\s*0\)$/);
    const pullingIcon = footer.querySelector('[data-testid="bottom-refresh-icon"]') as HTMLElement;
    expect(pullingIcon.style.transform).toMatch(/^rotate\(\d+deg\)$/);

    // 3. Pull up past threshold (dy = -160 -> damped >= 56px) -> SAME card highlights emerald & ready
    act(() => {
      scroller.dispatchEvent(makeTouchEvent('touchmove', 180, 340));
    });
    expect(footer.getAttribute('data-pull-state')).toBe('ready');
    expect(footer.textContent).toContain('放開載入最新推文');
    expect(footer.className).toContain('border-emerald-500/45');
    expect(footer.className).toContain('bg-emerald-500/12');
    expect(footer.className).toContain('text-emerald-400');

    // 4. Release -> triggers onRefresh and SAME card transitions to refreshing state with zero downward clipping
    act(() => {
      scroller.dispatchEvent(makeTouchEvent('touchend', 180, 340));
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(footer.getAttribute('data-pull-state')).toBe('refreshing');
    expect(footer.textContent).toContain('更新推文中…');
    expect(articleEl.style.transform).toBe('');

    // Parent toggles loading -> done with 1 new push -> SAME card shows feedback cleanly
    view.rerender(
      <ArticleReader
        article={article}
        loading={true}
        error={null}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    expect(footer.textContent).toContain('更新推文中…');

    view.rerender(
      <ArticleReader
        article={{
          ...article,
          pushes: [
            ...article.pushes,
            {
              floor: 2,
              tag: '推',
              userId: 'fan2',
              content: '最新推文',
              segments: [{ type: 'text', text: '最新推文' }],
              ipDatetime: '12/27 10:01',
              isOp: false,
              media: [],
            },
          ],
          stats: { total: 2, push: 2, boo: 0, arrow: 0, score: 2 },
        }}
        loading={false}
        error={null}
        onRefresh={onRefresh}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );
    expect(footer.getAttribute('data-pull-state')).toBe('idle');
    expect(footer.textContent).toContain('+1 則新推文');
    expect(view.container.querySelector('[data-testid="pull-up-indicator"]')).toBeNull();

    view.unmount();
  });

  it('PostComposerModal namespaces draft keys by lowercase username and isolates drafts across userA, userB, and guest while sharing offline_ready/connected', () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      username: 'UserA',
      savedUsername: 'UserA',
      effectiveUsername: 'UserA',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
    };

    const viewA = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    const titleA = viewA.container.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyA = viewA.container.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      setNativeInputValue(titleA, 'A 的秘密標題');
      setNativeInputValue(bodyA, 'A 的秘密草稿');
      vi.advanceTimersByTime(350);
    });
    expect(window.localStorage.getItem('minptt_draft_usera_post_test')).toContain('A 的秘密草稿');
    expect(window.localStorage.getItem('minptt_draft_post_test')).toBeNull();
    viewA.unmount();

    // Same userA while offline_ready (username: null, savedUsername: 'UserA') resolves the SAME draft key
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: 'UserA',
      effectiveUsername: 'UserA',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
    };
    const viewAOffline = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    expect((viewAOffline.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
      'A 的秘密草稿',
    );
    viewAOffline.unmount();

    // Switching to userB does NOT load userA's draft
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'UserB',
      savedUsername: 'UserB',
      effectiveUsername: 'UserB',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
    };
    const viewB = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    expect((viewB.container.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('');
    expect((viewB.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    // userA's draft remains intact and untouched
    expect(window.localStorage.getItem('minptt_draft_usera_post_test')).toContain('A 的秘密草稿');
    expect(window.localStorage.getItem('minptt_draft_userb_post_test')).toBeNull();
    viewB.unmount();

    // In-place rerender from userA -> userB must NOT leak userA's unsaved text into userB's key
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      username: 'UserA',
      savedUsername: 'UserA',
      effectiveUsername: 'UserA',
    };
    const liveView = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    act(() => {
      setNativeInputValue(
        liveView.container.querySelector('textarea') as HTMLTextAreaElement,
        'A 剛打的未送出字',
      );
    });
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      username: 'UserB',
      savedUsername: 'UserB',
      effectiveUsername: 'UserB',
    };
    liveView.rerender(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    expect(window.localStorage.getItem('minptt_draft_userb_post_test')).toBeNull();
    expect((liveView.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    liveView.unmount();
  });

  it('PostComposerModal edit mode preserves saved edit draft body while !bodyReady across slow fetch, failure, close/unmount, and title edits', async () => {
    const draftKey = 'minptt_draft_myuser_edit_test_#1Kcjcttm';
    const editTarget = {
      kind: 'edit' as const,
      board: 'Test',
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
      originalTitle: '[測試] 原始標題',
    };

    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        category: '',
        title: '[測試] 原始標題',
        body: '珍貴的未儲存內文',
        quoteOriginal: false,
      }),
    );

    // 1. Slow fetch (> 300ms) & unmount before bodyReady must NOT wipe the stored edit draft
    mocks.fetchArticleDetail.mockImplementationOnce(() => new Promise<ArticleDetail>(() => {}));
    const slowView = renderWithStore(
      <PostComposerModal
        target={editTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(JSON.parse(window.localStorage.getItem(draftKey) || '{}').body).toBe('珍貴的未儲存內文');
    const closeBtn = slowView.container.querySelector('button[aria-label="關閉撰文視窗"]') as HTMLButtonElement;
    act(() => closeBtn.click());
    slowView.unmount();
    expect(JSON.parse(window.localStorage.getItem(draftKey) || '{}').body).toBe('珍貴的未儲存內文');

    // 2. Failed fetch & unmount must NOT wipe the stored edit draft
    mocks.fetchArticleDetail.mockRejectedValueOnce(new Error('網路逾時'));
    const failView = renderWithStore(
      <PostComposerModal
        target={editTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(500);
    });
    expect(JSON.parse(window.localStorage.getItem(draftKey) || '{}').body).toBe('珍貴的未儲存內文');
    failView.unmount();
    expect(JSON.parse(window.localStorage.getItem(draftKey) || '{}').body).toBe('珍貴的未儲存內文');

    // 3. Editing title while !bodyReady preserves the existing draft body, and resolving originalBody does not overwrite it
    let resolveDetail!: (d: ArticleDetail) => void;
    mocks.fetchArticleDetail.mockImplementationOnce(
      () =>
        new Promise<ArticleDetail>((resolve) => {
          resolveDetail = resolve;
        }),
    );
    const titleEditView = renderWithStore(
      <PostComposerModal
        target={editTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    const titleInput = titleEditView.container.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      setNativeInputValue(titleInput, '[測試] 載入中改的標題');
      vi.advanceTimersByTime(400);
    });
    const persisted = JSON.parse(window.localStorage.getItem(draftKey) || '{}') as {
      title?: string;
      body?: string;
    };
    expect(persisted.title).toBe('[測試] 載入中改的標題');
    expect(persisted.body).toBe('珍貴的未儲存內文');

    await act(async () => {
      resolveDetail(
        makeDetail({
          lines: [{ segments: [{ type: 'text', text: '伺服器原始內文' }] }],
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    const bodyTa = titleEditView.container.querySelector('textarea') as HTMLTextAreaElement;
    expect(bodyTa.value).toBe('珍貴的未儲存內文');
    expect(bodyTa.disabled).toBe(false);
    // Once bodyReady is true and both fields are reverted to original, draft clears normally
    act(() => {
      setNativeInputValue(titleInput, '[測試] 原始標題');
      setNativeInputValue(bodyTa, '伺服器原始內文');
      vi.advanceTimersByTime(400);
    });
    expect(window.localStorage.getItem(draftKey)).toBeNull();
    titleEditView.unmount();
  });

  it('PostComposerModal allows unchanged default Re: reply titles when original title is 42 Big5 bytes (46B with Re:), while blocking custom 46B titles', async () => {
    const originalTitle42 = '[討論] 一二三四五六七八九十一二三四五六七X';
    expect(getBig5ByteLength(originalTitle42)).toBe(42);
    expect(getBig5ByteLength(`Re: ${originalTitle42}`)).toBe(46);

    const view = renderWithStore(
      <PostComposerModal
        target={{
          kind: 'reply',
          board: 'Test',
          aid: '#1Kcjcttm',
          originalTitle: originalTitle42,
        }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );

    const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    const titleInput = dialog.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTa = dialog.querySelector('textarea') as HTMLTextAreaElement;
    const submitBtn = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    const form = dialog.querySelector('form') as HTMLFormElement;

    expect(titleInput.value).toBe(`Re: ${originalTitle42}`);
    act(() => setNativeInputValue(bodyTa, '這是一篇回覆內容'));

    // Unchanged default Re: title is allowed (no red error styling, helper explains default title)
    expect(submitBtn.disabled).toBe(false);
    expect(dialog.textContent).toContain('沿用原標題');
    expect(titleInput.parentElement?.className).not.toContain('border-rose-500/60');

    // Modifying to a custom 46-byte title immediately re-enables the 44B limit and blocks submit
    const customTitle46 = 'Re: [討論] 改寫三四五六七八九十一二三四五六七X';
    expect(getBig5ByteLength(customTitle46)).toBe(46);
    act(() => setNativeInputValue(titleInput, customTitle46));
    expect(submitBtn.disabled).toBe(true);
    expect(titleInput.parentElement?.className).toContain('border-rose-500/60');

    // Reverting to the exact default Re: title re-enables submit and submits with title: undefined
    act(() => setNativeInputValue(titleInput, `Re: ${originalTitle42}`));
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.replyArticle).toHaveBeenCalledTimes(1);
    expect(mocks.replyArticle.mock.calls[0]?.[0]).toMatchObject({
      board: 'Test',
      aid: '#1Kcjcttm',
      title: undefined,
    });
    view.unmount();
  });

  it('PostComposerModal syncs committed body on EditPartialError and retries title-only without re-sending body', async () => {
    const onEdited = vi.fn<(info: EditedArticleInfo) => void>();
    const onClose = vi.fn();
    mocks.editArticle
      .mockRejectedValueOnce(
        new EditPartialError('內文已更新，但標題修改失敗：權限不足', {
          bodyUpdated: true,
          titleUpdated: false,
        }),
      )
      .mockResolvedValueOnce(undefined);

    const target: PostComposerTarget = {
      kind: 'edit',
      board: 'Test',
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
      originalTitle: '[測試] 原標題',
      originalBody: '原本內文\n※ 發信站: 引用測試',
    };
    const view = renderWithStore(
      <PostComposerModal
        target={target}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={() => {}}
        onEdited={onEdited}
      />,
    );
    const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    const titleInput = dialog.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTa = dialog.querySelector('textarea') as HTMLTextAreaElement;
    const form = dialog.querySelector('form') as HTMLFormElement;

    act(() => {
      setNativeInputValue(titleInput, '[測試] 新標題');
      setNativeInputValue(bodyTa, '更新後內文');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // First call sends both body + originalBody + title
    expect(mocks.editArticle).toHaveBeenCalledTimes(1);
    expect(mocks.editArticle).toHaveBeenNthCalledWith(1, {
      board: 'Test',
      aid: '#1Kcjcttm',
      title: '[測試] 新標題',
      body: '更新後內文',
      originalBody: '原本內文\n※ 發信站: 引用測試',
    });
    // Modal stays open, surfaces error, and notifies parent of the committed body only
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('內文已更新，但標題修改失敗：權限不足');
    expect(onEdited).toHaveBeenCalledTimes(1);
    expect(onEdited).toHaveBeenNthCalledWith(1, {
      board: 'Test',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
      title: '[測試] 原標題',
      titleChanged: false,
      body: '更新後內文',
      bodyChanged: true,
    });

    // Retrying submits ONLY the pending title change (no body / originalBody)
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.editArticle).toHaveBeenCalledTimes(2);
    expect(mocks.editArticle).toHaveBeenNthCalledWith(2, {
      board: 'Test',
      aid: '#1Kcjcttm',
      title: '[測試] 新標題',
    });
    expect(onEdited).toHaveBeenCalledTimes(2);
    expect(onEdited).toHaveBeenNthCalledWith(2, {
      board: 'Test',
      articleId: 'M.1419434423.A.DF0',
      aid: '#1Kcjcttm',
      title: '[測試] 新標題',
      titleChanged: true,
      bodyChanged: false,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('PostComposerModal migrates guest draft on inline login (guest -> user) and flushes trailing edits to original owner on passive disconnect (user -> guest) (APP-4)', async () => {
    const postTarget: PostComposerTarget = { kind: 'post', board: 'Test' };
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

    const guestView = renderWithStore(
      <PostComposerModal
        target={postTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    const titleEl = guestView.container.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyEl = guestView.container.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      setNativeInputValue(titleEl, '訪客草稿標題');
      setNativeInputValue(bodyEl, '訪客草稿內文');
      vi.advanceTimersByTime(350);
    });
    expect(window.localStorage.getItem('minptt_draft_guest_post_test')).toContain('訪客草稿內文');

    // Inline login as alice keeps form state intact, moves draft to alice, and removes guest key
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'Alice',
      savedUsername: 'Alice',
      effectiveUsername: 'Alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
    };
    guestView.rerender(
      <PostComposerModal
        target={postTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    expect(titleEl.value).toBe('訪客草稿標題');
    expect(bodyEl.value).toBe('訪客草稿內文');
    expect(window.localStorage.getItem('minptt_draft_alice_post_test')).toContain('訪客草稿內文');
    expect(window.localStorage.getItem('minptt_draft_guest_post_test')).toBeNull();

    // Type more within trailing 300ms debounce window, then passively disconnect (alice -> guest) & unmount
    act(() => {
      setNativeInputValue(bodyEl, '訪客草稿內文＋斷線前最後一字');
    });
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
    guestView.rerender(
      <PostComposerModal
        target={postTarget}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    guestView.unmount();

    expect(window.localStorage.getItem('minptt_draft_alice_post_test')).toContain(
      '訪客草稿內文＋斷線前最後一字',
    );
    expect(window.localStorage.getItem('minptt_draft_guest_post_test')).toBeNull();
  });

  it('PostComposerModal keeps restored edit body draft on successful title-only submit while !bodyReady (UI-3)', async () => {
    const draftKey = 'minptt_draft_myuser_edit_test_#1Kcjcttm';
    const onClose = vi.fn();
    mocks.editArticle.mockResolvedValueOnce(undefined);
    mocks.fetchArticleDetail.mockRejectedValueOnce(new Error('網路逾時'));

    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        category: '',
        title: '[測試] 原始標題',
        body: '尚未送出的珍貴內文草稿',
        quoteOriginal: false,
      }),
    );

    const view = renderWithStore(
      <PostComposerModal
        target={{
          kind: 'edit',
          board: 'Test',
          aid: '#1Kcjcttm',
          articleId: 'M.1419434423.A.DF0',
          originalTitle: '[測試] 原始標題',
        }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const titleInput = view.container.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      setNativeInputValue(titleInput, '[測試] 只改標題');
    });
    await act(async () => {
      view.container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.editArticle).toHaveBeenCalledWith({
      board: 'Test',
      aid: '#1Kcjcttm',
      title: '[測試] 只改標題',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    const remaining = JSON.parse(window.localStorage.getItem(draftKey) || 'null') as {
      title?: string;
      body?: string;
    } | null;
    expect(remaining).not.toBeNull();
    expect(remaining?.body).toBe('尚未送出的珍貴內文草稿');
    expect(remaining?.title).toBeUndefined();
    view.unmount();

    // Still intact after unmount (not wiped)
    expect(JSON.parse(window.localStorage.getItem(draftKey) || '{}').body).toBe(
      '尚未送出的珍貴內文草稿',
    );
  });

  it('PostComposerModal omits unchanged body in edit drafts and immediately strips committed body after EditPartialError (UI-4)', async () => {
    const draftKey = 'minptt_draft_myuser_edit_test_#1Kcjcttm';
    const view = renderWithStore(
      <PostComposerModal
        target={{
          kind: 'edit',
          board: 'Test',
          aid: '#1Kcjcttm',
          articleId: 'M.1419434423.A.DF0',
          originalTitle: '[測試] 標題 v1',
          originalBody: 'Body v1',
        }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    const titleInput = view.container.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      setNativeInputValue(titleInput, '[測試] 標題 v2');
      vi.advanceTimersByTime(350);
    });
    const titleOnlyDraft = JSON.parse(window.localStorage.getItem(draftKey) || '{}') as {
      title?: string;
      body?: string;
    };
    expect(titleOnlyDraft.title).toBe('[測試] 標題 v2');
    expect('body' in titleOnlyDraft).toBe(false);
    view.unmount();

    // Reopening with newer Body v2 from PTT must keep Body v2 (never reverting to Body v1)
    mocks.fetchArticleDetail.mockResolvedValueOnce(
      makeDetail({ lines: [{ segments: [{ type: 'text', text: 'Body v2' }] }] }),
    );
    const reopened = renderWithStore(
      <PostComposerModal
        target={{
          kind: 'edit',
          board: 'Test',
          aid: '#1Kcjcttm',
          articleId: 'M.1419434423.A.DF0',
          originalTitle: '[測試] 標題 v1',
        }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((reopened.container.querySelector('input[type="text"]') as HTMLInputElement).value).toBe(
      '[測試] 標題 v2',
    );
    expect((reopened.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
      'Body v2',
    );

    // EditPartialError with bodyUpdated: true, titleUpdated: false immediately strips body from draft
    mocks.editArticle.mockRejectedValueOnce(
      new EditPartialError('內文已更新，標題失敗', { bodyUpdated: true, titleUpdated: false }),
    );
    const bodyTa = reopened.container.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      setNativeInputValue(bodyTa, 'Body v3');
      vi.advanceTimersByTime(350);
    });
    expect(JSON.parse(window.localStorage.getItem(draftKey) || '{}').body).toBe('Body v3');

    await act(async () => {
      reopened.container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    // Checked immediately without advancing the 300ms debounce timer
    const afterPartial = JSON.parse(window.localStorage.getItem(draftKey) || '{}') as {
      title?: string;
      body?: string;
    };
    expect(afterPartial.title).toBe('[測試] 標題 v2');
    expect('body' in afterPartial).toBe(false);
    reopened.unmount();
  });

  it('LoginModal ignores unrelated background bbs.isBusy, guards X, provides cancel buttons, auto-closes on same-account re-auth, ticks autoLoginBlockedUntil, hides stale add_account error, and uses plain Web logout copy (#28)', async () => {
    const onClose = vi.fn();
    mocks.login.mockReset();
    mocks.login.mockResolvedValue(undefined);

    // 1. Background queue op (status='busy', isBusy=true) does NOT lock LoginModal or X button, and Web logout copy is plain 「登出」
    mocks.isNativeApp = false;
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'busy',
      statusMessage: '正在同步最愛看板...',
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: false,
      isBusy: true,
      lastError: null,
      autoLoginBlockedUntil: null,
    };
    const view1 = renderWithStore(<LoginModal open onClose={onClose} />);
    const closeBtn1 = view1.container.querySelector('button[aria-label="關閉"]') as HTMLButtonElement;
    expect(closeBtn1.disabled).toBe(false);
    expect(view1.container.textContent).not.toContain('登出（保留登入資訊）');
    const webLogoutBtn = Array.from(view1.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '登出',
    ) as HTMLButtonElement;
    expect(webLogoutBtn).toBeTruthy();
    expect(webLogoutBtn.disabled).toBe(false);

    // Enter addAccountMode while background bbs.isBusy is true -> form inputs stay unlocked
    const addBtn = Array.from(view1.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('新增其他帳號'),
    ) as HTMLButtonElement;
    expect(addBtn.disabled).toBe(false);
    act(() => addBtn.click());
    const idInput1 = view1.container.querySelector(
      'input[placeholder="輸入你的 PTT 帳號"]',
    ) as HTMLInputElement;
    expect(idInput1.disabled).toBe(false);
    expect(view1.container.textContent).not.toContain('連線登入中...');
    view1.unmount();

    // 2. addAccountMode suppresses stale bbs.lastError before attempt and auto-closes when re-authenticating the SAME account
    onClose.mockReset();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      statusMessage: '已登入',
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
      isBusy: false,
      lastError: '舊帳號先前連線逾時',
      autoLoginBlockedUntil: null,
    };
    const view2 = renderWithStore(
      <LoginModal open initialMode="add_account" onClose={onClose} />,
    );
    expect(view2.container.textContent).not.toContain('舊帳號先前連線逾時');

    const idInput2 = view2.container.querySelector(
      'input[placeholder="輸入你的 PTT 帳號"]',
    ) as HTMLInputElement;
    const pwdInput2 = view2.container.querySelector(
      'input[placeholder="輸入密碼"]',
    ) as HTMLInputElement;
    act(() => {
      setNativeInputValue(idInput2, 'alice');
      setNativeInputValue(pwdInput2, 'secret');
      const termsCb = view2.container.querySelector(
        '[data-testid="login-accept-terms-checkbox"]',
      ) as HTMLInputElement | null;
      if (termsCb && !termsCb.checked) termsCb.click();
    });
    await act(async () => {
      view2.container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.login).toHaveBeenCalledWith('alice', 'secret', { remember: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    view2.unmount();

    // 2b. addAccountMode same-account re-auth through true -> false (needs_2fa) -> true auto-closes once authenticated
    onClose.mockReset();
    mocks.login.mockReset();
    mocks.login.mockImplementationOnce(async () => {
      mocks.bbsSnapshot = {
        ...mocks.bbsSnapshot,
        status: 'needs_2fa',
        username: null,
        isAuthenticated: false,
        accountState: 'offline_ready',
      };
    });
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
    };
    const view2b = renderWithStore(
      <LoginModal open initialMode="add_account" onClose={onClose} />,
    );
    act(() => {
      setNativeInputValue(
        view2b.container.querySelector('input[placeholder="輸入你的 PTT 帳號"]') as HTMLInputElement,
        'alice',
      );
      setNativeInputValue(
        view2b.container.querySelector('input[placeholder="輸入密碼"]') as HTMLInputElement,
        'secret',
      );
    });
    await act(async () => {
      view2b.container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    view2b.rerender(<LoginModal open initialMode="add_account" onClose={onClose} />);
    expect(onClose).not.toHaveBeenCalled();

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'alice',
      isAuthenticated: true,
      accountState: 'connected',
    };
    view2b.rerender(<LoginModal open initialMode="add_account" onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);
    view2b.unmount();

    // 3. Explicit cancel button works in needs_kick_confirm, needs_2fa, and logging_in (even when X is disabled)
    for (const [status, testId, expectXDisabled] of [
      ['needs_kick_confirm', 'login-cancel-kick', false],
      ['needs_2fa', 'login-cancel-2fa', false],
      ['logging_in', 'login-cancel-loading', true],
    ] as const) {
      onClose.mockReset();
      mocks.disconnect.mockReset();
    mocks.cancelPendingAuth.mockReset();
      mocks.bbsSnapshot = {
        ...mocks.bbsSnapshot,
        status,
        username: null,
        savedUsername: null,
        effectiveUsername: null,
        isAuthenticated: false,
        accountState: 'logged_out',
        hasSavedCredentials: false,
        savedAccounts: [],
        isBusy: false,
        lastError: null,
        autoLoginBlockedUntil: null,
      };
      const v = renderWithStore(<LoginModal open initialMode="add_account" onClose={onClose} />);
      const xBtn = v.container.querySelector('button[aria-label="關閉"]') as HTMLButtonElement;
      expect(xBtn.disabled).toBe(expectXDisabled);
      const cancelBtn = v.container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
      expect(cancelBtn).not.toBeNull();
      expect(cancelBtn.disabled).toBe(false);
      act(() => cancelBtn.click());
      expect(mocks.disconnect).toHaveBeenCalledWith(false);
      expect(onClose).toHaveBeenCalledTimes(1);
      v.unmount();
    }

    // 4. autoLoginBlockedUntil renders live ticking cooldown countdown and hides when expired
    onClose.mockReset();
    const now = Date.now();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: now + 62_000,
    };
    const view4 = renderWithStore(<LoginModal open onClose={onClose} />);
    const banner = view4.container.querySelector(
      '[data-testid="login-cooldown-banner"]',
    ) as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('1 分 02 秒');

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(banner.textContent).toContain('59 秒');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(view4.container.querySelector('[data-testid="login-cooldown-banner"]')).toBeNull();
    view4.unmount();

    // 5. Logging out from reconnecting while kick/2FA is submitting must reset isBusy (no deadlock)
    let resolveKick!: () => void;
    mocks.respondKickDuplicate.mockImplementationOnce(
      () => new Promise<void>((r) => (resolveKick = r)),
    );
    mocks.disconnect.mockReset();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'needs_kick_confirm',
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['alice'],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
    };
    const view5 = renderWithStore(<LoginModal open onClose={onClose} />);
    const kickBtn = Array.from(view5.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('刪除其他連線'),
    ) as HTMLButtonElement;
    act(() => kickBtn.click());

    // Transition to reconnecting while respondKickDuplicate is still in flight
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logging_in',
      accountState: 'reconnecting',
    };
    view5.rerender(<LoginModal open onClose={onClose} />);
    const switchOutBtn = Array.from(view5.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('登出並切換帳號'),
    ) as HTMLButtonElement;
    act(() => switchOutBtn.click());
    expect(mocks.disconnect).toHaveBeenCalledWith(false);

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      accountState: 'logged_out',
      hasSavedCredentials: false,
    };
    view5.rerender(<LoginModal open onClose={onClose} />);
    await act(async () => {
      resolveKick();
      await Promise.resolve();
    });
    expect(
      (view5.container.querySelector('button[aria-label="關閉"]') as HTMLButtonElement).disabled,
    ).toBe(false);
    view5.unmount();

    // 6. Cancel button in connected/offline_ready calls cancelPendingAuth (never disconnect(false))
    mocks.disconnect.mockReset();
    mocks.cancelPendingAuth.mockReset();
    let resolveReconnect!: (ok: boolean) => void;
    mocks.reconnectNow.mockImplementationOnce(
      () => new Promise<boolean>((r) => (resolveReconnect = r)),
    );
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['alice'],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
    };
    const view6 = renderWithStore(<LoginModal open onClose={onClose} />);
    const reconnectBtn = Array.from(view6.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即重連'),
    ) as HTMLButtonElement;
    act(() => reconnectBtn.click());
    const inPlaceCancel = view6.container.querySelector(
      '[data-testid="login-cancel-in-place"]',
    ) as HTMLButtonElement;
    expect(inPlaceCancel).not.toBeNull();
    act(() => inPlaceCancel.click());
    expect(mocks.cancelPendingAuth).toHaveBeenCalledTimes(1);
    expect(mocks.disconnect).not.toHaveBeenCalled();
    await act(async () => {
      resolveReconnect(false);
      await Promise.resolve();
    });
    view6.unmount();

    // 7. Logging out from reconnecting while removeSavedAccount is in flight must clear removingUser (no deadlock)
    let resolveRemove!: () => void;
    mocks.removeSavedAccount.mockImplementationOnce(
      () => new Promise<void>((r) => (resolveRemove = r)),
    );
    mocks.disconnect.mockReset();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      username: null,
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['alice', 'bob'],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
    };
    const view7 = renderWithStore(<LoginModal open onClose={onClose} />);
    const removeTrigger = view7.container.querySelector(
      'button[aria-label="移除帳號 bob"]',
    ) as HTMLButtonElement;
    expect(removeTrigger).not.toBeNull();
    act(() => removeTrigger.click());
    const confirmRemove = view7.container.querySelector(
      'button[aria-label="確認移除帳號 bob"]',
    ) as HTMLButtonElement;
    expect(confirmRemove).not.toBeNull();
    act(() => confirmRemove.click());
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logging_in',
      accountState: 'reconnecting',
    };
    view7.rerender(<LoginModal open onClose={onClose} />);
    const logoutSwitchBtn = Array.from(view7.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('登出並切換帳號'),
    ) as HTMLButtonElement;
    expect(logoutSwitchBtn).toBeTruthy();
    act(() => logoutSwitchBtn.click());
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      savedUsername: null,
      effectiveUsername: null,
      accountState: 'logged_out',
      hasSavedCredentials: false,
      savedAccounts: [],
    };
    view7.rerender(<LoginModal open onClose={onClose} />);
    await act(async () => {
      resolveRemove();
      await Promise.resolve();
    });
    expect(
      (view7.container.querySelector('button[aria-label="關閉"]') as HTMLButtonElement).disabled,
    ).toBe(false);
    view7.unmount();

    // 8. Active ddosBlockedUntil disables 立即重連 (冷卻保護中) and renders 335h as 天/小時;
    //    benign 3m autoLoginBlockedUntil (without ddosBlockedUntil) keeps 立即重連 enabled.
    const baseNow = Date.now();
    mocks.reconnectNow.mockReset();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'error',
      username: null,
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      isAuthenticated: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['alice'],
      isBusy: false,
      lastError: 'PTT 防護系統暫停連線（約 335 小時後恢復）',
      autoLoginBlockedUntil: baseNow + 335 * 3_600_000,
      ddosBlockedUntil: baseNow + 335 * 3_600_000,
    };
    const view8 = renderWithStore(<LoginModal open onClose={onClose} />);
    const ddosBanner = view8.container.querySelector(
      '[data-testid="login-cooldown-banner"]',
    ) as HTMLElement;
    expect(ddosBanner).not.toBeNull();
    expect(ddosBanner.textContent).toContain('13 天 23 小時');
    expect(ddosBanner.textContent).not.toContain('20100');
    const blockedReconnectBtn = Array.from(view8.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('冷卻保護中'),
    ) as HTMLButtonElement;
    expect(blockedReconnectBtn).toBeTruthy();
    expect(blockedReconnectBtn.disabled).toBe(true);
    act(() => blockedReconnectBtn.click());
    expect(mocks.reconnectNow).not.toHaveBeenCalled();

    // Benign 3m auto-login guard (ddosBlockedUntil = null) keeps 立即重連 enabled
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      lastError: null,
      autoLoginBlockedUntil: baseNow + 180_000,
      ddosBlockedUntil: null,
    };
    view8.rerender(<LoginModal open onClose={onClose} />);
    const enabledReconnectBtn = Array.from(view8.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即重連'),
    ) as HTMLButtonElement;
    expect(enabledReconnectBtn).toBeTruthy();
    expect(enabledReconnectBtn.disabled).toBe(false);
    view8.unmount();
  });

  it('PostComposerModal aligns mobile full-screen px-3 margins, edge-bleed category chips, p-3 textarea axis, and h-9 trash icon', () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      isAuthenticated: true,
      username: 'tester',
      lastError: null,
      ddosBlockedUntil: null,
      autoLoginBlockedUntil: null,
    };
    const view = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={() => {}}
        onOpenLogin={() => {}}
        onPublished={() => {}}
      />,
    );
    const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();

    const closeBtn = dialog.querySelector('button[aria-label="關閉撰文視窗"]') as HTMLButtonElement;
    const submitBtn = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    const topBar = closeBtn.parentElement?.parentElement as HTMLElement;
    expect(topBar.className).toContain('pl-2');
    expect(topBar.className).toContain('pr-3');
    expect(topBar.className).toContain('sm:pl-3');
    expect(topBar.className).toContain('sm:pr-4');
    expect(closeBtn.className).toContain('h-9');
    expect(closeBtn.className).toContain('w-9');
    expect(submitBtn.className).toContain('h-10');

    const titleInput = dialog.querySelector('input[type="text"]') as HTMLInputElement;
    const titleBox = titleInput.parentElement as HTMLElement;
    const bodyScroll = titleBox.parentElement as HTMLElement;
    expect(bodyScroll.className).toContain('px-3');
    expect(bodyScroll.className).toContain('sm:px-4');
    expect(bodyScroll.className).not.toContain(' px-4 ');

    const firstChip = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '[閒聊]',
    ) as HTMLButtonElement;
    const chipStrip = firstChip.parentElement as HTMLElement;
    expect(chipStrip.className).toContain('-mx-3');
    expect(chipStrip.className).toContain('px-3');
    expect(chipStrip.className).toContain('sm:-mx-4');
    expect(chipStrip.className).toContain('sm:px-4');
    expect(chipStrip.className).toContain('overscroll-x-contain');

    const textarea = dialog.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.classList.contains('p-3')).toBe(true);
    expect(textarea.classList.contains('p-3.5')).toBe(false);

    const uploadBtn = dialog.querySelector(
      '[data-testid="composer-upload-image-btn"]',
    ) as HTMLButtonElement;
    const footerBar = uploadBtn.parentElement?.parentElement as HTMLElement;
    expect(footerBar.className).toContain('px-3');
    expect(footerBar.className).toContain('sm:px-4');

    act(() => setNativeInputValue(textarea, '草稿測試'));
    const clearBtn = dialog.querySelector('button[aria-label="清除草稿"]') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    expect(clearBtn.className).toContain('h-9');
    expect(clearBtn.className).toContain('w-9');
    view.unmount();
  });
});

// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary } from '../../../shared/types';
import { dispatchBackButton } from '../../lib/backButton';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入 PTT（myuser）',
    username: 'myuser' as string | null,
    isAuthenticated: true,
    hasSavedCredentials: true,
    lastError: null as string | null,
  },
  deleteArticle: vi.fn<(board: string, aid: string) => Promise<void>>(async () => {}),
  postArticle: vi.fn<
    (params: { board: string; category?: string; title: string; body: string }) => Promise<{
      aid?: string;
      articleId?: string;
    }>
  >(async () => ({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' })),
  replyArticle: vi.fn<
    (params: {
      board: string;
      aid: string;
      title?: string;
      body: string;
      quoteOriginal?: boolean;
    }) => Promise<{ aid?: string; articleId?: string }>
  >(async () => ({ aid: '#1Kcjcttm', articleId: 'M.1419434423.A.DF0' })),
  editArticle: vi.fn<
    (params: { board: string; aid: string; title?: string; body?: string; originalBody?: string }) => Promise<void>
  >(async () => {}),
  shareArticleNative: vi.fn<
    (opts: { title: string; url: string; text?: string }) => Promise<'shared' | 'copied' | 'cancelled'>
  >(async () => 'copied'),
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
  isEditPartialError: () => false,
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    deleteArticle: (board: string, aid: string) => mocks.deleteArticle(board, aid),
    postArticle: (params: { board: string; category?: string; title: string; body: string }) =>
      mocks.postArticle(params),
    replyArticle: (params: {
      board: string;
      aid: string;
      title?: string;
      body: string;
      quoteOriginal?: boolean;
    }) => mocks.replyArticle(params),
    editArticle: (params: {
      board: string;
      aid: string;
      title?: string;
      body?: string;
      originalBody?: string;
    }) => mocks.editArticle(params),
    pushArticle: vi.fn(async () => 1),
    tryAutoLogin: vi.fn(async () => {}),
    handleAppResume: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: () => () => {},
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    shareArticleNative: (opts: { title: string; url: string; text?: string }) =>
      mocks.shareArticleNative(opts),
    openExternalUrl: vi.fn(async () => {}),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
import { setDemoModeOverrideForTests } from '../../lib/demoMode';
import {
  ArticleList,
  LONG_PRESS_DELAY_MS,
  resolveDeletableArticleAid,
} from './ArticleList';
import { ArticleReader } from '../Reader/ArticleReader';
import {
  PostComposerModal,
  type PublishedArticleInfo,
} from '../Composer/PostComposerModal';
import {
  applyRecentlyEditedArticle,
  applyRecentlyEditedSummaries,
  buildOptimisticPublishedDetail,
  createOptimisticArticle,
  formatOptimisticArticleDate,
  HOT_UPDATE_SCROLL_DEFER_THRESHOLD,
  RECENTLY_EDITED_TTL_MS,
  reconcileOptimisticArticles,
  shouldDeferHotFeedUpdate,
  type OptimisticPublishedArticle,
  type RecentlyEditedArticleEntry,
} from '../../App';
import { AutoImage } from '../Reader/MediaWidgets';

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

function makeSummary(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    id: 'M.1419434423.A.DF0',
    board: 'Test',
    title: '[測試] 範例文章標題',
    category: '測試',
    cleanTitle: '[測試] 範例文章標題',
    isReply: false,
    author: 'myuser',
    date: '12/27',
    pushRaw: '10',
    pushScore: 10,
    url: 'https://www.ptt.cc/bbs/Test/M.1419434423.A.DF0.html',
    aid: '#1Kcjcttm',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1419434423.A.DF0',
    board: 'Test',
    aid: '#1Kcjcttm',
    author: 'myuser (測試帳號)',
    authorId: 'myuser',
    title: '[測試] 範例文章標題',
    category: '測試',
    cleanTitle: '[測試] 範例文章標題',
    date: 'Sun Dec 27 09:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Test/M.1419434423.A.DF0.html',
    lines: [{ segments: [{ type: 'text', text: '內文測試' }] }],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    ...overrides,
  };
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
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function createTouchEvent(type: string, x: number, y: number): Event {
  const evt = new Event(type, { bubbles: true, cancelable: true });
  const touchList = [{ clientX: x, clientY: y }];
  Object.defineProperty(evt, 'touches', { value: type === 'touchend' ? [] : touchList });
  Object.defineProperty(evt, 'changedTouches', { value: touchList });
  return evt;
}

describe('resolveDeletableArticleAid', () => {
  it('resolves aid from article.aid or valid article.id only for authenticated author', () => {
    const ownWithAid = makeSummary({ author: 'MyUser', aid: '#1Kcjcttm' });
    expect(resolveDeletableArticleAid(ownWithAid, true, 'myuser')).toBe('#1Kcjcttm');

    const ownFromIdOnly = makeSummary({
      author: 'myuser',
      aid: null,
      id: 'M.1419434423.A.DF0',
    });
    expect(resolveDeletableArticleAid(ownFromIdOnly, true, 'myuser')).toBe('#1Kcjcttm');

    // Other author, unauthenticated, deleted, or temporary optimistic key without aid -> null
    expect(resolveDeletableArticleAid(makeSummary({ author: 'otherUser' }), true, 'myuser')).toBeNull();
    expect(resolveDeletableArticleAid(ownWithAid, false, 'myuser')).toBeNull();
    expect(resolveDeletableArticleAid(makeSummary({ isDeleted: true }), true, 'myuser')).toBeNull();
    expect(
      resolveDeletableArticleAid(
        makeSummary({ id: 'optimistic-12345', aid: null }),
        true,
        'myuser',
      ),
    ).toBeNull();
  });
});

describe('ArticleList long-press & right-click action sheet + delete', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已登入 PTT（myuser）',
      username: 'myuser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      lastError: null,
    };
    mocks.deleteArticle.mockReset();
    mocks.deleteArticle.mockResolvedValue(undefined);
    mocks.shareArticleNative.mockReset();
    mocks.shareArticleNative.mockResolvedValue('copied');
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('opens action sheet on 450ms touch hold, suppresses synthetic click, and cancels on >10px move', () => {
    const onSelect = vi.fn();
    const ownArt = makeSummary();
    const { container, unmount } = renderWithStore(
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
        onSelectArticle={onSelect}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSearch={() => {}}
        onConfirmOver18={() => {}}
      />,
    );

    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('範例文章標題'),
    )!;
    expect(row).toBeTruthy();

    // 1. Touch move > 10px cancels long-press so scrolling never opens the sheet
    act(() => {
      row.dispatchEvent(createTouchEvent('touchstart', 100, 100));
      row.dispatchEvent(createTouchEvent('touchmove', 100, 115));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS + 50);
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // 2. Holding still for 450ms opens bottom sheet and suppresses subsequent click
    act(() => {
      row.dispatchEvent(createTouchEvent('touchstart', 100, 100));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS);
    });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();

    act(() => {
      row.dispatchEvent(createTouchEvent('touchend', 100, 100));
      row.click();
    });
    expect(onSelect).not.toHaveBeenCalled();

    // Android Back dismisses the action sheet cleanly
    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    unmount();
  });

  it('swallows post-touchend ghost clicks landing on the newly mounted sheet backdrop or action buttons, while preserving deliberate taps', () => {
    const onNotify = vi.fn();
    const otherArt = makeSummary({
      id: 'M.1419434500.A.123',
      author: 'someoneElse',
      title: '[閒聊] 長按防誤觸測試',
    });

    const { container, unmount } = renderWithStore(
      <ArticleList
        board="Test"
        articles={[otherArt]}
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
        onNotify={onNotify}
      />,
    );

    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('長按防誤觸測試'),
    )!;

    // 1. Long-press opens bottom sheet -> touchend calls preventDefault() -> ghost click on backdrop does NOT close sheet
    act(() => {
      row.dispatchEvent(createTouchEvent('touchstart', 120, 140));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS + 40);
    });
    const dialogAfterHold = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialogAfterHold).not.toBeNull();

    const endEvt = createTouchEvent('touchend', 120, 140);
    act(() => {
      row.dispatchEvent(endEvt);
    });
    expect(endEvt.defaultPrevented).toBe(true);

    // Ghost click hitting the newly mounted backdrop right after touchend
    act(() => {
      dialogAfterHold.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();

    // 2. Deliberate subsequent tap (touchstart + click) on backdrop dismisses cleanly
    act(() => {
      dialogAfterHold.dispatchEvent(createTouchEvent('touchstart', 10, 10));
      dialogAfterHold.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // 3. Re-open via long-press on a lower row -> ghost click hitting a sheet action button does NOT fire that action
    act(() => {
      row.dispatchEvent(createTouchEvent('touchstart', 120, 620));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS + 40);
      row.dispatchEvent(createTouchEvent('touchend', 120, 620));
    });
    const reopenedDialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(reopenedDialog).not.toBeNull();
    const blockBtn = Array.from(reopenedDialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('封鎖作者'),
    )!;
    expect(blockBtn).toBeTruthy();

    act(() => {
      blockBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    // Action did NOT fire and sheet remains open
    expect(onNotify).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();

    // Deliberate tap on 收藏文章 immediately after (starts with touchstart) works on first tap!
    const bookmarkBtn = Array.from(reopenedDialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('收藏文章'),
    )!;
    act(() => {
      bookmarkBtn.dispatchEvent(createTouchEvent('touchstart', 120, 520));
      bookmarkBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onNotify).toHaveBeenCalledWith('ok', '已收藏文章');
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    unmount();
  });

  it('shows self delete with 2-step confirmation (and hides block self), and shows block (hides delete) for others', async () => {
    const onArticleDeleted = vi.fn();
    const onSearch = vi.fn();
    const onNotify = vi.fn();
    const ownArt = makeSummary({ id: 'M.1419434423.A.DF0', author: 'myuser', title: '[測試] 我的文章' });
    const otherArt = makeSummary({
      id: 'M.1419434500.A.123',
      aid: null,
      author: 'someoneElse',
      title: '[閒聊] 別人的文章',
      cleanTitle: '[閒聊] 別人的文章',
    });

    const { container, unmount } = renderWithStore(
      <ArticleList
        board="Test"
        articles={[ownArt, otherArt]}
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
        onSearch={onSearch}
        onConfirmOver18={() => {}}
        onArticleDeleted={onArticleDeleted}
        onNotify={onNotify}
      />,
    );

    const buttons = Array.from(container.querySelectorAll('button'));
    const otherRow = buttons.find((b) => b.textContent?.includes('別人的文章'))!;
    act(() => {
      otherRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const otherDialog = container.querySelector('[role="dialog"]')!;
    expect(otherDialog.textContent).toContain('封鎖作者 (someoneElse)');
    expect(otherDialog.textContent).not.toContain('刪除文章');

    // Close via Android back
    act(() => {
      dispatchBackButton();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // Open own article via right-click
    const ownRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('我的文章'),
    )!;
    act(() => {
      ownRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });

    const ownDialog = container.querySelector('[role="dialog"]')!;
    expect(ownDialog.textContent).not.toContain('封鎖作者');
    expect(ownDialog.textContent).toContain('刪除文章');

    // Step 1: click 刪除文章 -> shows inline 2-step confirmation
    const deleteBtn = Array.from(ownDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刪除文章',
    )!;
    act(() => {
      deleteBtn.click();
    });
    expect(ownDialog.textContent).toContain('確定要永久刪除這篇文章？');
    expect(mocks.deleteArticle).not.toHaveBeenCalled();

    // Step 2: click 確認刪除 -> calls pttBbsSession.deleteArticle & onArticleDeleted
    const confirmBtn = Array.from(ownDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '確認刪除',
    )!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(mocks.deleteArticle).toHaveBeenCalledWith('Test', '#1Kcjcttm');
    expect(onArticleDeleted).toHaveBeenCalledWith('Test', 'M.1419434423.A.DF0');
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    unmount();
  });

  it('supports bookmark, thread search, author search, share, and delete error feedback in action sheet', async () => {
    const onSearch = vi.fn();
    const onNotify = vi.fn();
    mocks.deleteArticle.mockRejectedValueOnce(new Error('這不是您的文章或無權刪除'));

    const ownArt = makeSummary({
      id: 'M.1419434423.A.DF0',
      author: 'myuser',
      title: '[測試] 我的文章',
      cleanTitle: '[測試] 我的文章',
    });

    const { container, unmount } = renderWithStore(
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
        onSearch={onSearch}
        onConfirmOver18={() => {}}
        onNotify={onNotify}
      />,
    );

    const openSheet = () => {
      const row = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('我的文章'),
      )!;
      act(() => {
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      return container.querySelector('[role="dialog"]')!;
    };

    // Bookmark toggle
    let dialog = openSheet();
    act(() => {
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('收藏文章'))!
        .click();
    });
    expect(onNotify).toHaveBeenCalledWith('ok', '已收藏文章');

    // Reopen -> shows 取消收藏 + search thread
    dialog = openSheet();
    expect(dialog.textContent).toContain('取消收藏');
    act(() => {
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('搜尋同標題討論串'))!
        .click();
    });
    expect(onSearch).toHaveBeenCalledWith('thread:[測試] 我的文章', undefined);

    // Search author
    dialog = openSheet();
    act(() => {
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('搜尋作者文章'))!
        .click();
    });
    expect(onSearch).toHaveBeenCalledWith('author:myuser', undefined);

    // Share article URL
    dialog = openSheet();
    await act(async () => {
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('分享／複製文章網址'))!
        .click();
    });
    expect(mocks.shareArticleNative).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://www.ptt.cc/bbs/Test/M.1419434423.A.DF0.html',
      }),
    );
    expect(onNotify).toHaveBeenCalledWith('ok', '已複製文章連結');

    // Delete failure shows inline error + error toast and keeps sheet open
    dialog = openSheet();
    act(() => {
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '刪除文章')!
        .click();
    });
    await act(async () => {
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '確認刪除')!
        .click();
    });
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      '這不是您的文章或無權刪除',
    );
    expect(onNotify).toHaveBeenCalledWith('err', '這不是您的文章或無權刪除');

    unmount();
  });

  it('applies no-touch-callout & select-none to ArticleRow, PinnedArticleRow, and ArticleActionSheet, and clears text selection on long-press open', () => {
    const removeAllRanges = vi.fn();
    const getSelectionSpy = vi
      .spyOn(window, 'getSelection')
      .mockReturnValue({ removeAllRanges } as unknown as Selection);

    const art = makeSummary({
      id: 'M.1419434423.A.DF0',
      author: 'myuser',
      title: '[測試] iOS 長按防選取測試',
    });
    const pinned = makeSummary({
      id: 'M.1419430000.A.AAA',
      author: 'mod',
      title: '[公告] 置底版規測試',
      isPinned: true,
    });

    const { container, unmount } = renderWithStore(
      <ArticleList
        board="Test"
        articles={[art]}
        pinnedArticles={[pinned]}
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

    // Regular ArticleRow carries both no-touch-callout and select-none
    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('iOS 長按防選取測試'),
    )!;
    expect(row).toBeTruthy();
    expect(row.className).toContain('no-touch-callout');
    expect(row.className).toContain('select-none');

    // Expand pinned announcements and verify PinnedArticleRow also carries no-touch-callout & select-none
    const pinnedToggle = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('置底公告'),
    )!;
    act(() => {
      pinnedToggle.click();
    });
    const pinnedRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('置底版規測試'),
    )!;
    expect(pinnedRow).toBeTruthy();
    expect(pinnedRow.className).toContain('no-touch-callout');
    expect(pinnedRow.className).toContain('select-none');

    // Long-press opens action sheet and clears any accidental browser/WKWebView text selection
    removeAllRanges.mockClear();
    act(() => {
      row.dispatchEvent(createTouchEvent('touchstart', 100, 100));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS);
    });
    expect(removeAllRanges).toHaveBeenCalled();

    const dialog = container.querySelector('[role="dialog"][aria-label="文章快捷選單"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.className).toContain('no-touch-callout');
    expect(dialog.className).toContain('select-none');

    // Title heading and every button inside ArticleActionSheet carry no-touch-callout & select-none
    const sheetHeading = dialog.querySelector('h2')!;
    expect(sheetHeading.className).toContain('no-touch-callout');
    expect(sheetHeading.className).toContain('select-none');
    const sheetButtons = Array.from(dialog.querySelectorAll('button'));
    expect(sheetButtons.length).toBeGreaterThan(0);
    for (const btn of sheetButtons) {
      expect(btn.className).toContain('no-touch-callout');
      expect(btn.className).toContain('select-none');
    }

    // Delayed touch contextmenu on row or sheet is prevented and does not break the open sheet
    const rowCtxEvt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const sheetCtxEvt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      row.dispatchEvent(rowCtxEvt);
      dialog.dispatchEvent(sheetCtxEvt);
    });
    expect(rowCtxEvt.defaultPrevented).toBe(true);
    expect(sheetCtxEvt.defaultPrevented).toBe(true);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();

    // touchend also clears any lingering selection
    const callsBeforeEnd = removeAllRanges.mock.calls.length;
    act(() => {
      row.dispatchEvent(createTouchEvent('touchend', 100, 100));
    });
    expect(removeAllRanges.mock.calls.length).toBeGreaterThan(callsBeforeEnd);

    getSelectionSpy.mockRestore();
    unmount();
  });
});

describe('ArticleReader More menu delete article', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已登入 PTT（myuser）',
      username: 'myuser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      lastError: null,
    };
    mocks.deleteArticle.mockReset();
    mocks.deleteArticle.mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows inline 2-step delete confirmation in More menu for own article and invokes onArticleDeleted', async () => {
    const onArticleDeleted = vi.fn();
    const { container, unmount } = renderWithStore(
      <ArticleReader
        article={makeDetail()}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onArticleDeleted={onArticleDeleted}
        onOpenLogin={() => {}}
      />,
    );

    const moreBtn = container.querySelector('button[aria-label="更多功能"]') as HTMLButtonElement;
    expect(moreBtn).toBeTruthy();

    act(() => {
      moreBtn.click();
    });

    const deleteBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刪除文章',
    )!;
    expect(deleteBtn).toBeTruthy();

    act(() => {
      deleteBtn.click();
    });
    expect(container.textContent).toContain('確定要永久刪除這篇文章？');

    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '確認刪除',
    )!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(mocks.deleteArticle).toHaveBeenCalledWith('Test', '#1Kcjcttm');
    expect(onArticleDeleted).toHaveBeenCalledWith('Test', 'M.1419434423.A.DF0');

    unmount();
  });

  it('shows inline error and error notification when deleteArticle fails in Reader More menu', async () => {
    const onArticleDeleted = vi.fn();
    const onNotify = vi.fn();
    mocks.deleteArticle.mockRejectedValueOnce(new Error('文章已被鎖定，無法刪除'));

    const { container, unmount } = renderWithStore(
      <ArticleReader
        article={makeDetail()}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onArticleDeleted={onArticleDeleted}
        onNotify={onNotify}
        onOpenLogin={() => {}}
      />,
    );

    const moreBtn = container.querySelector('button[aria-label="更多功能"]') as HTMLButtonElement;
    act(() => {
      moreBtn.click();
    });
    act(() => {
      Array.from(container.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '刪除文章')!
        .click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '確認刪除')!
        .click();
    });

    expect(onArticleDeleted).not.toHaveBeenCalled();
    expect(container.textContent).toContain('文章已被鎖定，無法刪除');
    expect(onNotify).toHaveBeenCalledWith('err', '文章已被鎖定，無法刪除');

    unmount();
  });

  it('hides delete button in More menu when article belongs to another author', () => {
    const { container, unmount } = renderWithStore(
      <ArticleReader
        article={makeDetail({ author: 'otherUser (別人)', authorId: 'otherUser' })}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onOpenLogin={() => {}}
      />,
    );

    const moreBtn = container.querySelector('button[aria-label="更多功能"]') as HTMLButtonElement;
    act(() => {
      moreBtn.click();
    });
    expect(container.textContent).not.toContain('刪除文章');
    expect(container.textContent).not.toContain('編輯文章');

    unmount();
  });

  it('shows 編輯文章 right above 刪除文章 ONLY for own articles (case-insensitive) and hides for others & demo mode in both ArticleReader and ArticleActionSheet', () => {
    const onEditReader = vi.fn();
    const onEditList = vi.fn();

    // Case-insensitive match via effectiveUsername (MyUser vs myuser)
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已登入 PTT（MyUser）',
      username: 'MyUser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      lastError: null,
    };

    const ownDetail = makeDetail({ author: 'myuser (我)', authorId: 'myuser' });
    const readerView = renderWithStore(
      <ArticleReader
        article={ownDetail}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onEditArticle={onEditReader}
        onOpenLogin={() => {}}
      />,
    );

    const openMore = () => {
      const moreBtn = readerView.container.querySelector(
        'button[aria-label="更多功能"]',
      ) as HTMLButtonElement;
      act(() => moreBtn.click());
      return readerView.container.querySelector('[role="dialog"][aria-label="文章更多功能"]')!;
    };

    const moreDialog = openMore();
    const menuButtons = Array.from(moreDialog.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    const editIdx = menuButtons.indexOf('編輯文章');
    const delIdx = menuButtons.indexOf('刪除文章');
    expect(editIdx).toBeGreaterThanOrEqual(0);
    expect(delIdx).toBeGreaterThan(editIdx);

    // Clicking 編輯文章 closes More menu and invokes onEditArticle(article)
    const editBtn = Array.from(moreDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '編輯文章',
    ) as HTMLButtonElement;
    act(() => editBtn.click());
    expect(onEditReader).toHaveBeenCalledWith(ownDetail);
    expect(readerView.container.querySelector('[role="dialog"][aria-label="文章更多功能"]')).toBeNull();
    readerView.unmount();

    // Demo mode hides 編輯文章 even for own article in ArticleReader
    setDemoModeOverrideForTests({ demoMode: true });
    const demoReader = renderWithStore(
      <ArticleReader
        article={ownDetail}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onSearchInBoard={() => {}}
        onEditArticle={onEditReader}
        onOpenLogin={() => {}}
      />,
    );
    act(() => {
      (demoReader.container.querySelector('button[aria-label="更多功能"]') as HTMLButtonElement).click();
    });
    expect(demoReader.container.textContent).not.toContain('編輯文章');
    expect(demoReader.container.textContent).not.toContain('刪除文章');
    demoReader.unmount();
    setDemoModeOverrideForTests(null);

    // ArticleActionSheet: own article (case-insensitive, aid derived from article.id) shows 編輯文章 above 刪除文章
    const ownSummary = makeSummary({
      id: 'M.1419434423.A.DF0',
      aid: null,
      author: 'myuser',
      title: '[測試] 列表編輯測試',
    });
    const otherSummary = makeSummary({
      id: 'M.1419434500.A.123',
      author: 'someoneElse',
      title: '[測試] 別人不可編輯',
    });
    const listView = renderWithStore(
      <ArticleList
        board="Test"
        articles={[ownSummary, otherSummary]}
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
        onEditArticle={onEditList}
      />,
    );

    // Other author -> hidden
    const otherRow = Array.from(listView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('別人不可編輯'),
    )!;
    act(() => {
      otherRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(listView.container.querySelector('[role="dialog"]')?.textContent).not.toContain('編輯文章');
    act(() => dispatchBackButton());

    // Own author -> shown right above 刪除文章, clicking closes sheet & invokes onEditArticle
    const ownRow = Array.from(listView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('列表編輯測試'),
    )!;
    act(() => {
      ownRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const sheet = listView.container.querySelector('[role="dialog"][aria-label="文章快捷選單"]')!;
    const sheetLabels = Array.from(sheet.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(sheetLabels.indexOf('編輯文章')).toBeGreaterThanOrEqual(0);
    expect(sheetLabels.indexOf('刪除文章')).toBeGreaterThan(sheetLabels.indexOf('編輯文章'));

    const sheetEditBtn = Array.from(sheet.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '編輯文章',
    ) as HTMLButtonElement;
    act(() => sheetEditBtn.click());
    expect(onEditList).toHaveBeenCalledWith(ownSummary);
    expect(listView.container.querySelector('[role="dialog"][aria-label="文章快捷選單"]')).toBeNull();
    listView.unmount();

    // Demo mode hides 編輯文章 in ArticleActionSheet
    setDemoModeOverrideForTests({ demoMode: true });
    const demoListView = renderWithStore(
      <ArticleList
        board="Test"
        articles={[ownSummary]}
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
        onEditArticle={onEditList}
      />,
    );
    const demoRow = Array.from(demoListView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('列表編輯測試'),
    )!;
    act(() => {
      demoRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(demoListView.container.querySelector('[role="dialog"]')?.textContent).not.toContain(
      '編輯文章',
    );
    demoListView.unmount();
    setDemoModeOverrideForTests(null);
  });
});

describe('PostComposerModal metadata callback & App optimistic post reconciliation', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已登入 PTT（myuser）',
      username: 'myuser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      lastError: null,
    };
    mocks.postArticle.mockReset();
    mocks.postArticle.mockResolvedValue({
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('passes published article metadata (board, title, author, aid, articleId) via onPublished', async () => {
    const onPublished = vi.fn<(info: PublishedArticleInfo) => void>();
    const onClose = vi.fn();

    const { container, unmount } = renderWithStore(
      <PostComposerModal
        target={{ kind: 'post', board: 'Test' }}
        onClose={onClose}
        onOpenLogin={() => {}}
        onPublished={onPublished}
      />,
    );

    const titleInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    const bodyTextarea = container.querySelector('textarea') as HTMLTextAreaElement;
    const form = container.querySelector('form') as HTMLFormElement;

    act(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setVal.call(titleInput, '即時顯示測試');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      const setTa = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setTa.call(bodyTextarea, '測試內文');
      bodyTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onPublished).toHaveBeenCalledWith({
      board: 'Test',
      title: '[閒聊] 即時顯示測試',
      author: 'myuser',
      body: expect.stringMatching(/^測試內文\n\n-----\nSent from MinPtt/),
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
    });
    expect(onClose).toHaveBeenCalled();

    unmount();
  });

  it('creates optimistic ArticleSummary with M/DD date and reconciles cleanly once www.ptt.cc catches up', () => {
    const fixedDate = new Date(2026, 3, 5, 10, 0, 0); // April 5
    expect(formatOptimisticArticleDate(fixedDate)).toBe('4/05');

    const optSummary = createOptimisticArticle(
      {
        board: 'Test',
        title: '[情報] 新文章即時出現',
        author: 'myuser',
        aid: '#1Kcjcttm',
        articleId: 'M.1419434423.A.DF0',
      },
      fixedDate,
    );

    expect(optSummary).toMatchObject({
      id: 'M.1419434423.A.DF0',
      board: 'Test',
      title: '[情報] 新文章即時出現',
      category: '情報',
      cleanTitle: '[情報] 新文章即時出現',
      isReply: false,
      author: 'myuser',
      date: '4/05',
      pushScore: 0,
      aid: '#1Kcjcttm',
      isDeleted: false,
    });

    const otherBoardOpt: OptimisticPublishedArticle = {
      summary: createOptimisticArticle(
        { board: 'NBA', title: '[討論] 另一板文章', author: 'myuser' },
        fixedDate,
      ),
      createdAt: 1000,
    };
    const pending: OptimisticPublishedArticle[] = [
      { summary: optSummary, createdAt: 1000 },
      otherBoardOpt,
    ];

    const existingReal = [
      makeSummary({
        id: 'M.1419430000.A.AAA',
        aid: '#1Kci_000',
        title: '[舊文] 舊文章',
        author: 'old',
      }),
    ];

    // Before www.ptt.cc refreshes: optimistic row stays prepended at index 0
    const beforeRefresh = reconcileOptimisticArticles(existingReal, pending, 'Test', 2000);
    expect(beforeRefresh.mergedArticles).toHaveLength(2);
    expect(beforeRefresh.mergedArticles[0].id).toBe('M.1419434423.A.DF0');
    expect(beforeRefresh.remainingOptimistic).toHaveLength(2);

    // Once www.ptt.cc returns the real row: deduplicated cleanly, other board's pending preserved
    const afterRefresh = reconcileOptimisticArticles(
      [
        makeSummary({
          id: 'M.1419434423.A.DF0',
          aid: '#1Kcjcttm',
          title: '[情報] 新文章即時出現',
          author: 'myuser',
          pushRaw: '1',
          pushScore: 1,
        }),
        ...existingReal,
      ],
      beforeRefresh.remainingOptimistic,
      'Test',
      3000,
    );
    expect(afterRefresh.mergedArticles).toHaveLength(2);
    expect(afterRefresh.mergedArticles[0].pushScore).toBe(1);
    expect(afterRefresh.remainingOptimistic).toHaveLength(1);
    expect(afterRefresh.remainingOptimistic[0].summary.board).toBe('NBA');

    // Fallback reconciliation by author + title when postArticle returned no aid/articleId
    const fallbackOpt = createOptimisticArticle(
      { board: 'Test', title: '[閒聊] 無AID發文', author: 'myuser' },
      fixedDate,
    );
    expect(fallbackOpt.id.startsWith('optimistic-')).toBe(true);
    expect(fallbackOpt.aid).toBeNull();

    const optDetail = buildOptimisticPublishedDetail({
      summary: optSummary,
      body: '第一行內文\n> 引用文字\n第三行',
      createdAt: 1000,
    });
    expect(optDetail.id).toBe('M.1419434423.A.DF0');
    expect(optDetail.aid).toBe('#1Kcjcttm');
    expect(optDetail.board).toBe('Test');
    expect(optDetail.authorId).toBe('myuser');
    expect(optDetail.url).toBe('https://www.ptt.cc/bbs/Test/M.1419434423.A.DF0.html');
    expect(
      optDetail.lines.map((l) => l.segments.map((s) => (s.type === 'text' ? s.text : '')).join('')),
    ).toEqual(['第一行內文', '> 引用文字', '第三行']);
    expect(optDetail.lines[1]?.isQuote).toBe(true);
    expect(optDetail.stats).toEqual({ total: 0, push: 0, boo: 0, arrow: 0, score: 0 });
    const matchedFallback = reconcileOptimisticArticles(
      [
        makeSummary({
          id: 'M.1419439999.A.BBB',
          aid: '#1Kck0000',
          title: '[閒聊] 無AID發文',
          author: 'myuser',
        }),
      ],
      [{ summary: fallbackOpt, createdAt: 1000 }],
      'Test',
      2000,
    );
    expect(matchedFallback.mergedArticles).toHaveLength(1);
    expect(matchedFallback.mergedArticles[0].id).toBe('M.1419439999.A.BBB');
    expect(matchedFallback.remainingOptimistic).toHaveLength(0);
  });

  it('applyRecentlyEditedArticle & applyRecentlyEditedSummaries protect against stale www.ptt.cc CDN cache within TTL and hydrate once CDN catches up', () => {
    const editedAt = 10_000;
    const staleDetail = makeDetail({
      board: 'Test',
      id: 'M.1419434423.A.DF0',
      title: '[舊分類] 舊標題',
      category: '舊分類',
      cleanTitle: '舊標題',
      lines: [
        { segments: [{ type: 'text', text: '舊內文' }] },
        { segments: [{ type: 'text', text: '--' }], isSignature: true },
        { segments: [{ type: 'text', text: '※ 發信站: 批踢踢實業坊(ptt.cc)' }], isMeta: true },
      ],
      pushes: [
        {
          floor: 1,
          tag: '推',
          userId: 'friend',
          content: '最新推文',
          segments: [{ type: 'text', text: '最新推文' }],
          ipDatetime: '1.2.3.4 12/27 10:00',
          isOp: false,
          media: [],
        },
      ],
    });

    const entry: RecentlyEditedArticleEntry = {
      title: '[新分類] 修改後標題',
      body: '修改後第一行\n修改後第二行',
      editedAt,
    };

    // 1. Within 15-min TTL with stale HTML: overrides stale title & body while preserving fresh pushes & origin footer
    const overlaid = applyRecentlyEditedArticle(staleDetail, entry, editedAt + 900);
    expect(overlaid.title).toBe('[新分類] 修改後標題');
    expect(overlaid.category).toBe('新分類');
    expect(overlaid.cleanTitle).toBe('[新分類] 修改後標題');
    expect(overlaid.pushes).toHaveLength(1);
    expect(overlaid.pushes[0].content).toBe('最新推文');
    expect(overlaid.lines[0].segments).toEqual([{ type: 'text', text: '修改後第一行' }]);
    expect(overlaid.lines[1].segments).toEqual([{ type: 'text', text: '修改後第二行' }]);
    expect(overlaid.lines[2].isSignature).toBe(true);
    expect(overlaid.lines[3].isMeta).toBe(true);

    // 2. Once www.ptt.cc CDN catches up with matching body: keeps rich parsed lines (links/images/※ 編輯:) while still keeping edited title
    const freshDetail = makeDetail({
      board: 'Test',
      id: 'M.1419434423.A.DF0',
      title: '[舊分類] 舊標題', // PTT T never updates M.*.html header
      lines: [
        { segments: [{ type: 'text', text: '修改後第一行' }] },
        { segments: [{ type: 'link', url: 'https://example.com', label: '修改後第二行' }] },
        { segments: [{ type: 'text', text: '--' }], isSignature: true },
        { segments: [{ type: 'text', text: '※ 發信站: 批踢踢實業坊(ptt.cc)' }], isMeta: true },
        { segments: [{ type: 'text', text: '※ 編輯: myuser (1.2.3.4)' }], isMeta: true },
      ],
    });
    const hydrated = applyRecentlyEditedArticle(freshDetail, entry, editedAt + 60_000);
    expect(hydrated.title).toBe('[新分類] 修改後標題');
    expect(hydrated.lines).toBe(freshDetail.lines); // exact rich parsed lines preserved!

    // 3. After TTL expires -> returns detail untouched
    const expired = applyRecentlyEditedArticle(
      staleDetail,
      entry,
      editedAt + RECENTLY_EDITED_TTL_MS + 1,
    );
    expect(expired).toBe(staleDetail);

    // 4. applyRecentlyEditedSummaries overlays stale board/hot list titles & prunes expired entries
    const map = new Map<string, RecentlyEditedArticleEntry>([
      ['test:M.1419434423.A.DF0', entry],
    ]);
    const staleSummary = makeSummary({
      board: 'Test',
      id: 'M.1419434423.A.DF0',
      title: '[舊分類] 舊標題',
      category: '舊分類',
    });
    const patchedList = applyRecentlyEditedSummaries([staleSummary], map, editedAt + 900);
    expect(patchedList[0].title).toBe('[新分類] 修改後標題');
    expect(patchedList[0].category).toBe('新分類');

    const expiredList = applyRecentlyEditedSummaries(
      [staleSummary],
      map,
      editedAt + RECENTLY_EDITED_TTL_MS + 1,
    );
    expect(expiredList[0].title).toBe('[舊分類] 舊標題');
    expect(map.size).toBe(0);
  });
});

describe('Mobile navigation chrome, hot feed stability, and zero-shift media', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('hides mobile left icon on Hot Feed, shows Back arrow on regular boards, and renders update pill & stable rows', () => {
    const onOpenBoardsDrawer = vi.fn();
    const onApplyPendingHotUpdate = vi.fn();
    const hotArt = makeSummary({ board: 'Gossiping', title: '[問卦] 穩定高度測試' });

    const hotRender = renderWithStore(
      <ArticleList
        board="__HOT__"
        isHotFeed={true}
        showBackButton={true}
        articles={[hotArt]}
        pinnedArticles={[]}
        selectedArticleKey={null}
        loading={true}
        loadingMore={false}
        error={null}
        requiresOver18={false}
        activeQuery=""
        hasMore={false}
        hasPendingHotUpdate={true}
        onApplyPendingHotUpdate={onApplyPendingHotUpdate}
        onOpenBoardsDrawer={onOpenBoardsDrawer}
        onSelectArticle={() => {}}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSearch={() => {}}
        onConfirmOver18={() => {}}
      />,
    );

    // Hot Feed never shows a back arrow even when showBackButton is true
    expect(hotRender.container.querySelector('button[aria-label="返回看板列表"]')).toBeNull();

    // Hot Feed defaults to 我的最愛 first, followed by 全站
    const filterStrip = hotRender.container.querySelector('[data-testid="hot-filter-strip"]');
    const stripBtns = Array.from(filterStrip?.querySelectorAll('button') ?? []);
    expect(stripBtns[0]?.textContent).toContain('我的最愛');
    expect(stripBtns[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(stripBtns[1]?.textContent?.trim()).toBe('全站');

    // Zero-shift hairline indeterminate bar inside header while refreshing existing items
    expect(hotRender.container.querySelector('.minptt-indeterminate')).not.toBeNull();

    // Grouped hot row keeps zero-shift min-h-[4rem] (matching h-12 thumb + py-2) and line-clamp-2
    const hotRowBtn = Array.from(hotRender.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('穩定高度測試'),
    )!;
    expect(hotRowBtn.className).toContain('min-h-[4rem]');
    expect(hotRowBtn.innerHTML).toContain('line-clamp-2');

    // Floating update pill invokes apply callback
    const updatePill = Array.from(hotRender.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('有最新熱門文章 · 點擊更新'),
    )!;
    expect(updatePill).toBeTruthy();
    act(() => {
      updatePill.click();
    });
    expect(onApplyPendingHotUpdate).toHaveBeenCalledTimes(1);
    hotRender.unmount();

    // Regular board shows Back arrow when showBackButton is true
    const boardRender = renderWithStore(
      <ArticleList
        board="Test"
        isHotFeed={false}
        showBackButton={true}
        articles={[makeSummary()]}
        pinnedArticles={[]}
        selectedArticleKey={null}
        loading={false}
        loadingMore={false}
        error={null}
        requiresOver18={false}
        activeQuery=""
        hasMore={false}
        onOpenBoardsDrawer={onOpenBoardsDrawer}
        onSelectArticle={() => {}}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSearch={() => {}}
        onConfirmOver18={() => {}}
      />,
    );

    const backBtn = boardRender.container.querySelector(
      'button[aria-label="返回看板列表"]',
    ) as HTMLButtonElement;
    expect(backBtn).toBeTruthy();
    act(() => {
      backBtn.click();
    });
    expect(onOpenBoardsDrawer).toHaveBeenCalledTimes(1);
    boardRender.unmount();
  });

  it('defers hot feed replacement only when existing articles are scrolled past threshold and list changed', () => {
    const a1 = makeSummary({ id: 'M.1419434423.A.DF0', pushRaw: '50' });
    const a2 = makeSummary({ id: 'M.1419439999.A.BBB', pushRaw: '爆' });

    expect(shouldDeferHotFeedUpdate(false, 300, [], [a1])).toBe(false);
    expect(shouldDeferHotFeedUpdate(true, HOT_UPDATE_SCROLL_DEFER_THRESHOLD - 1, [a1], [a2])).toBe(
      false,
    );
    expect(shouldDeferHotFeedUpdate(true, HOT_UPDATE_SCROLL_DEFER_THRESHOLD, [a1], [a1])).toBe(
      false,
    );
    expect(shouldDeferHotFeedUpdate(true, HOT_UPDATE_SCROLL_DEFER_THRESHOLD, [a1], [a2])).toBe(
      true,
    );
  });

  it('reserves min-h-[10rem] shimmer container in AutoImage and fades opacity in on load', () => {
    const { container, unmount } = renderWithStore(
      <AutoImage
        url="https://i.imgur.com/example.jpg"
        originalUrl="https://i.imgur.com/example.jpg"
        autoLoad={true}
        onOpenLightbox={() => {}}
      />,
    );

    const btn = container.querySelector('button')!;
    const img = container.querySelector('img')!;
    expect(btn.className).toContain('min-h-[10rem]');
    expect(img.className).toContain('opacity-0');

    act(() => {
      img.dispatchEvent(new Event('load'));
    });

    expect(img.className).toContain('opacity-100');
    expect(btn.className).not.toContain('min-h-[10rem]');
    unmount();
  });
});

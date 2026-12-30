// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
  demoMode: false,
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusText: '未登入',
    username: null as string | null,
    isAuthenticated: false,
    hasSavedCredentials: false,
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
    openExternalUrl: mocks.openExternalUrl,
    shareArticleNative: vi.fn(async () => 'copied' as const),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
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

function renderNode(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(ui);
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

function createArticleWithInlineReplies(overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    id: 'M.1798372886.A.FE7',
    aid: '#1eInline1',
    board: 'MobileComm',
    title: '[討論] 測試推文插行回覆',
    cleanTitle: '測試推文插行回覆',
    category: '討論',
    author: 'Gorilla1234 (大猩猩)',
    authorId: 'Gorilla1234',
    date: 'Sun Dec 27 21:00:00 2026',
    url: 'https://www.ptt.cc/bbs/MobileComm/M.1798372886.A.FE7.html',
    hasAnsiArt: false,
    lines: [{ segments: [{ type: 'text', text: '正文內容' }] }],
    pushes: [
      {
        floor: 1,
        tag: '推',
        userId: 'userOne',
        content: '一般推文一樓',
        segments: [{ type: 'text', text: '一般推文一樓' }],
        ipDatetime: '12/27 21:05',
        isOp: false,
        media: [],
      },
      {
        floor: 2,
        tag: '推',
        userId: 'abccbaandy',
        content: '被PTT當bot鎖的經驗分享',
        segments: [{ type: 'text', text: '被PTT當bot鎖的經驗分享' }],
        ipDatetime: '12/27 21:10',
        isOp: false,
        media: [],
        inlineReplies: [
          {
            segments: [{ type: 'text', text: '感謝分享跟提醒！' }],
          },
          {
            segments: [
              { type: 'text', text: '參考連結：' },
              {
                type: 'link',
                url: 'https://github.com/chiehmin/minptt',
                label: 'https://github.com/chiehmin/minptt',
              },
            ],
          },
        ],
      },
      {
        floor: 3,
        tag: '→',
        userId: 'abccbaandy',
        content: '補充一下細節',
        segments: [{ type: 'text', text: '補充一下細節' }],
        ipDatetime: '12/27 21:12',
        isOp: false,
        media: [],
      },
      {
        floor: 4,
        tag: '→',
        userId: 'Gorilla1234',
        content: '原PO自己推文',
        segments: [{ type: 'text', text: '原PO自己推文' }],
        ipDatetime: '12/27 21:15',
        isOp: true,
        media: [],
      },
    ],
    stats: { total: 4, push: 2, boo: 0, arrow: 2, score: 2 },
    media: [],
    ...overrides,
  };
}

describe('ArticleReader push.inlineReplies', () => {
  beforeEach(() => {
    mocks.openExternalUrl.mockReset();
    mocks.openExternalUrl.mockResolvedValue(undefined);
    mocks.demoMode = false;
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders inlineReplies as an independent peer block beneath the target floor without reply styling, leaking long-press, or leaking highlights', () => {
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createArticleWithInlineReplies()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const floor2 = view.container.querySelector('#minptt-floor-2');
    expect(floor2).not.toBeNull();
    const replyBlock = view.container.querySelector('[data-testid="inline-reply-2"]');
    expect(replyBlock).not.toBeNull();
    // Independent sibling immediately after #minptt-floor-2 (NOT nested inside floor2)
    expect(floor2?.contains(replyBlock)).toBe(false);
    expect(floor2?.nextElementSibling).toBe(replyBlock);
    expect(replyBlock?.className).toContain('bg-[var(--bg-app)]');
    expect(replyBlock?.className).toContain('border-l-[3px]');
    expect(replyBlock?.className).toContain('border-l-[var(--accent)]');
    expect(replyBlock?.className).not.toMatch(/\b(?:sm:)?ml-/);
    expect(replyBlock?.textContent).toContain('原PO');
    expect(replyBlock?.textContent).toContain('Gorilla1234');
    expect(replyBlock?.textContent).toContain('作者補充');
    expect(replyBlock?.textContent).not.toContain('原 PO 回覆');
    expect(replyBlock?.textContent).toContain('感謝分享跟提醒！');
    expect(replyBlock?.textContent).toContain('參考連結：');

    // Other floors without inlineReplies should not render an inline reply block
    expect(view.container.querySelector('[data-testid="inline-reply-1"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="inline-reply-3"]')).toBeNull();

    // Right-clicking the OP inserted block must NOT open the preceding commenter's user sheet
    act(() => {
      replyBlock?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(view.container.textContent).not.toContain('只看此 ID 在本篇的所有推文');

    // Highlighting the preceding commenter must NOT highlight the OP inserted block
    const floor2UserBtn = Array.from(floor2!.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'abccbaandy',
    )!;
    act(() => floor2UserBtn.click());
    const highlightBtn = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('凸顯此 ID 推文（保留上下文）'),
    )!;
    act(() => highlightBtn.click());
    expect(floor2?.getAttribute('data-highlighted')).toBe('true');
    expect(replyBlock?.getAttribute('data-highlighted')).toBeNull();

    // Link inside inline reply is clickable and routes through openExternalUrl
    const link = replyBlock?.querySelector<HTMLAnchorElement>('a');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('https://github.com/chiehmin/minptt');

    act(() => {
      link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(mocks.openExternalUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://github.com/chiehmin/minptt');

    // Floor 3 by the same user after an OP inline reply should NOT be grouped as sameAsPrev
    const floor3 = view.container.querySelector('#minptt-floor-3');
    expect(floor3?.className).not.toContain('border-t-0');

    view.unmount();
  });

  it('includes pushes with inlineReplies under the 原PO filter and count', () => {
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createArticleWithInlineReplies()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const tabs = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const opTab = tabs.find((t) => t.textContent?.includes('原PO'));
    expect(opTab).toBeDefined();
    // 1 OP push (4F) + 1 non-OP push with inline OP reply (2F) = 2
    expect(opTab?.textContent).toContain('2');

    act(() => {
      opTab?.click();
    });

    expect(view.container.querySelector('#minptt-floor-1')).toBeNull();
    expect(view.container.querySelector('#minptt-floor-2')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="inline-reply-2"]')).not.toBeNull();
    expect(view.container.querySelector('#minptt-floor-3')).toBeNull();
    expect(view.container.querySelector('#minptt-floor-4')).not.toBeNull();

    view.unmount();
  });

  it('renders inlineReplies cleanly below 80-col Board Mode articles as well', () => {
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createArticleWithInlineReplies({ hasAnsiArt: true })}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const replyBlock = view.container.querySelector('[data-testid="inline-reply-2"]');
    expect(replyBlock).not.toBeNull();
    expect(replyBlock?.textContent).toContain('作者補充');
    expect(replyBlock?.textContent).toContain('感謝分享跟提醒！');

    view.unmount();
  });

  it('opens other PTT article and board links in-app while keeping self-article and external links in openExternalUrl', () => {
    const onJumpToArticle = vi.fn();
    const onSelectBoard = vi.fn();
    const selfUrl = 'https://www.ptt.cc/bbs/Gossiping/M.1735000001.A.111.html';
    const otherArticleUrl = 'https://www.ptt.cc/bbs/NBA/M.1735000002.A.222.html';
    const over18ArticleUrl =
      'https://www.ptt.cc/ask/over18?from=%2Fbbs%2FC_Chat%2FM.1735000003.A.333.html';
    const boardUrl = 'https://ptt.cc/bbs/MobileComm/index.html';
    const externalUrl = 'https://github.com/chiehmin/minptt';

    const base = createArticleWithInlineReplies();
    const article = {
      ...base,
      board: 'Gossiping',
      id: 'M.1735000001.A.111',
      url: selfUrl,
      lines: [
        { segments: [{ type: 'link' as const, url: otherArticleUrl, label: otherArticleUrl }] },
        { segments: [{ type: 'link' as const, url: boardUrl, label: boardUrl }] },
        { isMeta: true, segments: [{ type: 'link' as const, url: selfUrl, label: selfUrl }] },
      ],
      pushes: [
        {
          ...base.pushes[0],
          segments: [{ type: 'link' as const, url: over18ArticleUrl, label: over18ArticleUrl }],
        },
        {
          ...base.pushes[1],
          inlineReplies: [
            { segments: [{ type: 'link' as const, url: externalUrl, label: externalUrl }] },
          ],
        },
      ],
    };

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onSelectBoard={onSelectBoard}
          onJumpToArticle={onJumpToArticle}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const clickHref = (href: string) => {
      const a = Array.from(view.container.querySelectorAll<HTMLAnchorElement>('a')).find(
        (el) => el.getAttribute('href') === href,
      );
      expect(a, href).toBeTruthy();
      act(() => {
        a!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
    };

    clickHref(otherArticleUrl);
    expect(onJumpToArticle).toHaveBeenNthCalledWith(1, 'NBA', 'M.1735000002.A.222');

    clickHref(over18ArticleUrl);
    expect(onJumpToArticle).toHaveBeenNthCalledWith(2, 'C_Chat', 'M.1735000003.A.333');

    clickHref(boardUrl);
    expect(onSelectBoard).toHaveBeenCalledTimes(1);
    expect(onSelectBoard).toHaveBeenCalledWith('MobileComm');
    expect(mocks.openExternalUrl).not.toHaveBeenCalled();

    // Tapping the current article's own URL or an external URL falls back to browser
    clickHref(selfUrl);
    expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(1, selfUrl);
    clickHref(externalUrl);
    expect(mocks.openExternalUrl).toHaveBeenNthCalledWith(2, externalUrl);
    view.unmount();

    // 80-col Board Mode also routes PTT article links in-app
    onJumpToArticle.mockClear();
    mocks.openExternalUrl.mockClear();
    const boardView = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={{ ...article, hasAnsiArt: true }}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onSelectBoard={onSelectBoard}
          onJumpToArticle={onJumpToArticle}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    const boardLink = Array.from(boardView.container.querySelectorAll<HTMLAnchorElement>('a')).find(
      (el) => el.getAttribute('href') === otherArticleUrl,
    );
    expect(boardLink).toBeTruthy();
    act(() => {
      boardLink!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onJumpToArticle).toHaveBeenCalledWith('NBA', 'M.1735000002.A.222');
    expect(mocks.openExternalUrl).not.toHaveBeenCalled();
    boardView.unmount();

    // In Demo Mode, PTT links bypass in-app routing and open externally instead of stranding on missing-snapshot errors
    mocks.demoMode = true;
    onJumpToArticle.mockClear();
    mocks.openExternalUrl.mockClear();
    const demoView = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={article}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onSelectBoard={onSelectBoard}
          onJumpToArticle={onJumpToArticle}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    const demoLink = Array.from(demoView.container.querySelectorAll<HTMLAnchorElement>('a')).find(
      (a) => a.getAttribute('href') === otherArticleUrl,
    );
    expect(demoLink).toBeTruthy();
    act(() => {
      demoLink!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onJumpToArticle).not.toHaveBeenCalled();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(otherArticleUrl);
    demoView.unmount();
  });
});

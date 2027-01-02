// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleRatingInfo, PushItem, VoteDetailItem } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
  pushArticle: vi.fn<
    (
      board: string,
      aid: string,
      type: 'push' | 'boo' | 'arrow',
      text: string,
      onProgress?: (cur: number, total: number) => void,
      options?: { signal?: AbortSignal; onResult?: (result: { mode: 'legacy' | 'nest'; sentLines: string[]; truncated: boolean }) => void },
    ) => Promise<number | { mode: 'legacy' | 'nest'; sentLines: string[]; truncated: boolean }>
  >(async () => 1),
  rateArticle: vi.fn<
    (
      board: string,
      aid: string,
      vote: 1 | -1 | 0,
    ) => Promise<{ message: string; vote: 1 | -1 | 0 }>
  >(async (_b, _a, vote) => ({ message: '', vote })),
  fetchArticleRatingDetails: vi.fn<
    (
      board: string,
      aid: string,
    ) => Promise<{ summary: ArticleRatingInfo | null; items: VoteDetailItem[] }>
  >(async () => ({
    summary: { enabled: true, upvotes: 12, downvotes: 2, score: 10, myVote: 1 },
    items: [
      { index: 1, timestamp: '12/27 21:01', score: 1, userId: 'alice', ip: '1.2.3.4' },
      { index: 2, timestamp: '12/27 21:05', score: -1, userId: 'bob', ip: '5.6.7.8' },
    ],
  })),
  editMyComment: vi.fn<
    (board: string, aid: string, floor: number, newText: string) => Promise<void>
  >(async () => {}),
  deleteMyComment: vi.fn<(board: string, aid: string, floor: number) => Promise<void>>(
    async () => {},
  ),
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
    pushArticle: mocks.pushArticle,
    deleteArticle: vi.fn(async () => {}),
    rateArticle: mocks.rateArticle,
    fetchArticleRatingDetails: mocks.fetchArticleRatingDetails,
    editMyComment: mocks.editMyComment,
    deleteMyComment: mocks.deleteMyComment,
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

import { AppStoreProvider, useAppReadPushScores } from '../../store/useAppStore';
import { ArticleReader, reconcileOptimisticPushes } from './ArticleReader';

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

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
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

function createLegacyArticle(overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    id: 'M.1798372886.A.AA1',
    aid: '#1eLegacy1',
    board: 'Gossiping',
    title: '[問卦] 傳統推文與樓層引用測試',
    cleanTitle: '傳統推文與樓層引用測試',
    category: '問卦',
    author: 'opAuthor (原PO)',
    authorId: 'opAuthor',
    date: 'Sun Dec 27 21:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798372886.A.AA1.html',
    hasAnsiArt: false,
    lines: [{ segments: [{ type: 'text', text: '傳統文章內文' }] }],
    pushes: [
      {
        floor: 1,
        tag: '推',
        userId: 'alice',
        content: '搶頭香',
        segments: [{ type: 'text', text: '搶頭香' }],
        ipDatetime: '12/27 21:01',
        isOp: false,
        media: [],
      },
      {
        floor: 2,
        tag: '→',
        userId: 'bob',
        content: '>>1 恭喜頭香',
        segments: [
          { type: 'floorRef', floor: 1, raw: '>>1' },
          { type: 'text', text: ' 恭喜頭香' },
        ],
        ipDatetime: '12/27 21:02',
        isOp: false,
        media: [],
      },
    ],
    stats: { total: 2, push: 1, boo: 0, arrow: 1, score: 1 },
    media: [],
    ...overrides,
  };
}

function createNestArticle(overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    id: 'M.1798372999.A.BB2',
    aid: '#1eNest001',
    board: 'TestNest',
    title: '[討論] PTT 新式留言與評分測試',
    cleanTitle: 'PTT 新式留言與評分測試',
    category: '討論',
    author: 'opAuthor (原PO)',
    authorId: 'opAuthor',
    date: 'Sun Dec 27 21:10:00 2026',
    url: 'https://www.ptt.cc/bbs/TestNest/M.1798372999.A.BB2.html',
    hasAnsiArt: false,
    commentMode: 'nest',
    rating: {
      enabled: true,
      upvotes: 10,
      downvotes: 2,
      score: 8,
      myVote: 0,
      commentCount: 4,
    },
    lines: [{ segments: [{ type: 'text', text: '新式留言看板測試內文' }] }],
    pushes: [
      {
        floor: 1,
        tag: '→',
        userId: 'alice',
        content: '第一行留言\n第二行附連結 https://example.com',
        segments: [{ type: 'text', text: '第一行留言' }],
        commentLines: [
          { segments: [{ type: 'text', text: '第一行留言' }] },
          {
            segments: [
              { type: 'text', text: '第二行附連結 ' },
              { type: 'link', url: 'https://example.com', label: 'https://example.com' },
            ],
          },
        ],
        ipDatetime: '12/27 21:11',
        isOp: false,
        isEdited: true,
        mode: 'nest',
        media: [],
      },
      {
        floor: 2,
        tag: '→',
        userId: 'myuser', // intentional lowercase to test case-insensitive match with MyUser
        content: '>>1 我的多行留言\n可以編輯或刪除',
        segments: [{ type: 'text', text: '>>1 我的多行留言' }],
        commentLines: [
          {
            segments: [
              { type: 'floorRef', floor: 1, raw: '>>1' },
              { type: 'text', text: ' 我的多行留言' },
            ],
          },
          { segments: [{ type: 'text', text: '可以編輯或刪除' }] },
        ],
        ipDatetime: '12/27 21:12',
        isOp: false,
        mode: 'nest',
        media: [],
      },
      {
        floor: 3,
        tag: '→',
        userId: 'charlie',
        content: '',
        segments: [],
        ipDatetime: '12/27 21:13',
        isOp: false,
        isDeleted: true,
        mode: 'nest',
        media: [],
      },
      {
        floor: 4,
        tag: '→',
        userId: 'dave',
        content: '',
        segments: [],
        ipDatetime: '12/27 21:14',
        isOp: false,
        isRemoved: true,
        removalReason: '違反板規三',
        mode: 'nest',
        media: [],
      },
    ],
    stats: { total: 4, push: 0, boo: 0, arrow: 4, score: 0 },
    media: [],
    ...overrides,
  };
}

describe('ArticleReader Nest Comments, Floor Refs & Decoupled Rating', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
    mocks.pushArticle.mockReset().mockResolvedValue(1);
    mocks.rateArticle
      .mockReset()
      .mockImplementation(async (_b, _a, vote) => ({ message: '', vote }));
    mocks.fetchArticleRatingDetails.mockReset().mockResolvedValue({
      summary: { enabled: true, upvotes: 12, downvotes: 2, score: 10, myVote: 1 },
      items: [
        { index: 1, timestamp: '12/27 21:01', score: 1, userId: 'alice', ip: '1.2.3.4' },
        { index: 2, timestamp: '12/27 21:05', score: -1, userId: 'bob', ip: '5.6.7.8' },
      ],
    });
    mocks.editMyComment.mockReset().mockResolvedValue(undefined);
    mocks.deleteMyComment.mockReset().mockResolvedValue(undefined);
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已登入',
      username: 'MyUser',
      effectiveUsername: 'MyUser',
      isAuthenticated: true,
      hasSavedCredentials: true,
      accountState: 'connected',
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

  it('renders interactive >>N floorRef pill, jumps & highlights target floor (even beyond initial batch), and tap floor badge inserts >>N in legacy mode', () => {
    const manyPushes: PushItem[] = Array.from({ length: 215 }, (_, idx) => {
      const floor = idx + 1;
      if (floor === 2) {
        return {
          floor: 2,
          tag: '→',
          userId: 'jumper',
          content: '>>1 >>210 跳遠一點',
          segments: [
            { type: 'floorRef', floor: 1, raw: '>>1' },
            { type: 'text', text: ' ' },
            { type: 'floorRef', floor: 210, raw: '>>210' },
            { type: 'text', text: ' 跳遠一點' },
          ],
          ipDatetime: '12/27 21:02',
          isOp: false,
          media: [],
        };
      }
      return {
        floor,
        tag: '推',
        userId: `user${floor}`,
        content: `第 ${floor} 樓推文`,
        segments: [{ type: 'text', text: `第 ${floor} 樓推文` }],
        ipDatetime: '12/27 21:01',
        isOp: false,
        media: [],
      };
    });

    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createLegacyArticle({
            pushes: manyPushes,
            stats: { total: 215, push: 214, boo: 0, arrow: 1, score: 214 },
          })}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    // Legacy mode keeps traditional 推/噓/→ bar and does NOT show Nest rating bar
    expect(view.container.querySelector('[data-testid="article-rating-bar"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="legacy-push-type-selector"]')).not.toBeNull();

    // Initially floor 210 is beyond INITIAL_PUSH_BATCH (180)
    expect(view.container.querySelector('#minptt-floor-210')).toBeNull();

    // Click >>1 pill -> opens inline preview card first, then clicking 跳至此樓 jumps, highlights & shows return pill
    const floor1El = view.container.querySelector('#minptt-floor-1') as HTMLElement;
    const scrollIntoView1 = vi.fn();
    floor1El.scrollIntoView = scrollIntoView1;
    const ref1 = view.container.querySelector<HTMLButtonElement>('[data-testid="floor-ref-1"]');
    expect(ref1?.textContent).toBe('>>1');

    act(() => {
      ref1?.click();
    });
    const preview1 = view.container.querySelector('[data-testid="floor-ref-preview"]');
    expect(preview1).not.toBeNull();
    expect(preview1?.textContent).toContain('1F');
    expect(scrollIntoView1).not.toHaveBeenCalled();

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="floor-preview-jump"]')?.click();
    });
    expect(scrollIntoView1).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(floor1El.className).toContain('ring-1');
    expect(floor1El.className).toContain('ring-[var(--accent)]');
    expect(view.container.querySelector('[data-testid="floor-return-btn"]')?.textContent).toContain(
      '返回 2F',
    );

    // Clicking return pill jumps back to 2F and dismisses itself
    const floor2El = view.container.querySelector('#minptt-floor-2') as HTMLElement;
    const scrollIntoView2 = vi.fn();
    floor2El.scrollIntoView = scrollIntoView2;
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="floor-return-btn"]')?.click();
    });
    expect(scrollIntoView2).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(view.container.querySelector('[data-testid="floor-return-pill"]')).toBeNull();

    // Click >>210 pill -> preview -> 跳至此樓 expands visiblePushLimit so #minptt-floor-210 renders and gets highlighted
    const ref210 = view.container.querySelector<HTMLButtonElement>('[data-testid="floor-ref-210"]');
    act(() => {
      ref210?.click();
    });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="floor-preview-jump"]')?.click();
    });
    const floor210El = view.container.querySelector('#minptt-floor-210') as HTMLElement | null;
    expect(floor210El).not.toBeNull();
    expect(floor210El?.className).toContain('ring-1');
    expect(floor210El?.className).toContain('bg-[var(--accent)]/10');

    // Tap floor badge (2F) -> inserts ">>2 " into legacy input and focuses it
    const badge2 = view.container.querySelector<HTMLButtonElement>('[data-testid="floor-badge-2"]');
    expect(badge2?.getAttribute('title')).toBe('點擊引用樓層');
    const legacyInput = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    const focusSpy = vi.spyOn(legacyInput, 'focus');

    act(() => {
      badge2?.click();
    });
    expect(legacyInput.value).toBe('>>2 ');
    expect(focusSpy).toHaveBeenCalled();

    view.unmount();
  });

  it('renders Nest multi-line comments, 已編輯 badge, deleted/removed tombstones, and wires own-comment Edit & Delete', async () => {
    const onRefresh = vi.fn();
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createNestArticle()}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    // 1F: multi-line comment + clickable link + 已編輯 pill; NOT own comment so no edit/delete buttons
    const floor1Lines = view.container.querySelector('[data-testid="nest-comment-lines-1"]');
    expect(floor1Lines?.textContent).toContain('第一行留言');
    expect(floor1Lines?.textContent).toContain('第二行附連結');
    const link1 = floor1Lines?.querySelector<HTMLAnchorElement>('a');
    expect(link1?.getAttribute('href')).toBe('https://example.com/');
    act(() => {
      link1?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://example.com/');
    expect(view.container.querySelector('[data-testid="comment-edited-1"]')?.textContent).toBe(
      '已編輯',
    );
    expect(view.container.querySelector('[data-testid="edit-comment-btn-1"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="delete-comment-btn-1"]')).toBeNull();

    // 3F: deleted tombstone
    expect(view.container.querySelector('[data-testid="comment-deleted-3"]')?.textContent).toContain(
      '此留言已由作者刪除',
    );

    // 4F: removed tombstone with reason
    const removed4 = view.container.querySelector('[data-testid="comment-removed-4"]');
    expect(removed4?.textContent).toContain('此留言已被板主移除');
    expect(removed4?.textContent).toContain('違反板規三');

    // 2F: own comment (myuser matches MyUser case-insensitively) -> shows Edit & Delete buttons
    const editBtn2 = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="edit-comment-btn-2"]',
    );
    expect(editBtn2).not.toBeNull();
    act(() => {
      editBtn2?.click();
    });

    const editTextarea = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="edit-comment-input-2"]',
    )!;
    expect(editTextarea).not.toBeNull();
    expect(editTextarea.value).toBe('>>1 我的多行留言\n可以編輯或刪除');
    expect(
      view.container.querySelector('[data-testid="edit-comment-counter-2"]')?.textContent,
    ).toContain('2/15 行');

    act(() => {
      setNativeControlValue(editTextarea, '修改後第一行\n修改後第二行\n修改後第三行');
    });
    expect(
      view.container.querySelector('[data-testid="edit-comment-counter-2"]')?.textContent,
    ).toContain('3/15 行');

    const saveBtn2 = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="save-comment-btn-2"]',
    )!;
    await act(async () => {
      saveBtn2.click();
      await Promise.resolve();
    });

    expect(mocks.editMyComment).toHaveBeenCalledWith(
      'TestNest',
      '#1eNest001',
      2,
      '修改後第一行\n修改後第二行\n修改後第三行',
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[data-testid="edit-comment-box-2"]')).toBeNull();

    // Delete own comment with confirmation
    const delBtn2 = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="delete-comment-btn-2"]',
    )!;
    act(() => {
      delBtn2.click();
    });
    expect(view.container.querySelector('[data-testid="confirm-delete-comment-2"]')).not.toBeNull();

    const confirmDelBtn2 = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-delete-comment-btn-2"]',
    )!;
    await act(async () => {
      confirmDelBtn2.click();
      await Promise.resolve();
    });

    expect(mocks.deleteMyComment).toHaveBeenCalledWith('TestNest', '#1eNest001', 2);
    expect(onRefresh).toHaveBeenCalledTimes(2);

    view.unmount();
  });

  it('supports decoupled Article Rating Bar (+1/-1/0 toggle, rejection banner, details modal) and Nest multiline composer', async () => {
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createNestArticle()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    // Rating Bar present; legacy 推/噓/→ selector hidden
    const ratingBar = view.container.querySelector('[data-testid="article-rating-bar"]');
    expect(ratingBar).not.toBeNull();
    expect(view.container.querySelector('[data-testid="legacy-push-type-selector"]')).toBeNull();

    const upBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-upvote-btn"]',
    )!;
    const downBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-downvote-btn"]',
    )!;

    // Click 推 -> rateArticle(+1)
    await act(async () => {
      upBtn.click();
      await Promise.resolve();
    });
    expect(mocks.rateArticle).toHaveBeenLastCalledWith('TestNest', '#1eNest001', 1);
    expect(upBtn.getAttribute('aria-pressed')).toBe('true');
    expect(upBtn.textContent).toContain('11');

    // Click 推 again -> rateArticle(0) cancel vote
    await act(async () => {
      upBtn.click();
      await Promise.resolve();
    });
    expect(mocks.rateArticle).toHaveBeenLastCalledWith('TestNest', '#1eNest001', 0);
    expect(upBtn.getAttribute('aria-pressed')).toBe('false');
    expect(upBtn.textContent).toContain('10');

    // Click 噓 -> rateArticle(-1)
    await act(async () => {
      downBtn.click();
      await Promise.resolve();
    });
    expect(mocks.rateArticle).toHaveBeenLastCalledWith('TestNest', '#1eNest001', -1);
    expect(downBtn.getAttribute('aria-pressed')).toBe('true');
    expect(downBtn.textContent).toContain('3');

    // Graceful rejection banner when board rejects downvote
    mocks.rateArticle.mockResolvedValueOnce({ message: '本板不開放噓文', vote: 0 });
    await act(async () => {
      upBtn.click();
      await Promise.resolve();
    });
    expect(view.container.querySelector('[data-testid="rating-feedback"]')?.textContent).toContain(
      '本板不開放噓文',
    );

    // Open 評分明細 modal -> fetches details and shows summary + voter list
    const detailsBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-details-btn"]',
    )!;
    await act(async () => {
      detailsBtn.click();
      await Promise.resolve();
    });
    expect(mocks.fetchArticleRatingDetails).toHaveBeenCalledWith('TestNest', '#1eNest001');
    const modal = view.container.querySelector('[data-testid="rating-details-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('alice');
    expect(modal?.textContent).toContain('bob');
    expect(modal?.querySelector('[data-testid="rating-details-summary"]')?.textContent).toContain(
      '+10',
    );

    // Close modal
    const closeDetailsBtn = modal?.querySelector<HTMLButtonElement>(
      'button[aria-label="關閉評分明細"]',
    );
    act(() => {
      closeDetailsBtn?.click();
    });
    expect(view.container.querySelector('[data-testid="rating-details-modal"]')).toBeNull();

    // Nest multiline composer: tap floor badge inserts >>1, Enter adds lines, counter updates, submit calls pushArticle(..., 'arrow', text)
    const nestInput = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="nest-comment-input"]',
    )!;
    expect(nestInput).not.toBeNull();
    expect(view.container.querySelector('[data-testid="nest-row-counter"]')?.textContent).toBe(
      '0/15 行',
    );

    const badge1 = view.container.querySelector<HTMLButtonElement>('[data-testid="floor-badge-1"]');
    act(() => {
      badge1?.click();
    });
    expect(nestInput.value).toBe('>>1 ');

    act(() => {
      setNativeControlValue(nestInput, '>>1 第一行回覆\n第二行補充');
    });
    expect(view.container.querySelector('[data-testid="nest-row-counter"]')?.textContent).toBe(
      '2/15 行',
    );

    const submitBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="nest-comment-submit"]',
    )!;
    await act(async () => {
      submitBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(mocks.pushArticle).toHaveBeenCalledWith(
      'TestNest',
      '#1eNest001',
      'arrow',
      '>>1 第一行回覆\n第二行補充',
      expect.any(Function),
      { signal: expect.any(AbortSignal), onResult: expect.any(Function) },
    );
    expect(nestInput.value).toBe('');

    // Cmd/Ctrl+Enter shortcut submits in Nest composer while plain Enter does NOT submit
    mocks.pushArticle.mockClear();
    act(() => {
      setNativeControlValue(nestInput, '快捷鍵送出測試');
    });
    await act(async () => {
      nestInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
    });
    expect(mocks.pushArticle).not.toHaveBeenCalled();

    await act(async () => {
      nestInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      );
      await Promise.resolve();
    });
    expect(mocks.pushArticle).toHaveBeenCalledWith(
      'TestNest',
      '#1eNest001',
      'arrow',
      '快捷鍵送出測試',
      expect.any(Function),
      { signal: expect.any(AbortSignal), onResult: expect.any(Function) },
    );

    // Thrown error from rateArticle (e.g. 本站尚不支援單獨評分) displays gracefully in rating-feedback
    mocks.rateArticle.mockRejectedValueOnce(new Error('本站尚不支援單獨評分'));
    await act(async () => {
      downBtn.click();
      await Promise.resolve();
    });
    expect(view.container.querySelector('[data-testid="rating-feedback"]')?.textContent).toContain(
      '本站尚不支援單獨評分',
    );

    view.unmount();
  });

  it('keeps counts unchanged on 已評分過/未重覆計分, prompts login for 評分明細 when logged out, and avoids non-contiguous Nest floor key collisions', async () => {
    // 1. 已評分過，未重覆計分 sets myVote without incrementing upvotes/downvotes
    const view = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createNestArticle()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    mocks.rateArticle.mockResolvedValueOnce({
      message: '已評分過，未重覆計分',
      vote: 1,
    });
    const upBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-upvote-btn"]',
    )!;
    await act(async () => {
      upBtn.click();
      await Promise.resolve();
    });
    expect(upBtn.getAttribute('aria-pressed')).toBe('true');
    expect(upBtn.textContent).toContain('10'); // unchanged from initial 10
    expect(view.container.querySelector('[data-testid="rating-score"]')?.textContent).toContain(
      '+8',
    );
    view.unmount();

    // 2. Signed out clicking 評分明細 calls onOpenLogin instead of opening sheet or calling BBS
    mocks.bbsSnapshot = {
      status: 'disconnected' as unknown as 'logged_in',
      statusText: '未登入',
      username: null,
      effectiveUsername: null,
      isAuthenticated: false,
      hasSavedCredentials: false,
      accountState: 'logged_out' as unknown as 'connected',
      lastError: null,
    };
    const onOpenLogin = vi.fn();
    const guestView = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={createNestArticle()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={onOpenLogin}
        />
      </AppStoreProvider>,
    );

    const detailsBtn = guestView.container.querySelector<HTMLButtonElement>(
      '[data-testid="rating-details-btn"]',
    )!;
    await act(async () => {
      detailsBtn.click();
      await Promise.resolve();
    });
    expect(onOpenLogin).toHaveBeenCalledTimes(1);
    expect(mocks.fetchArticleRatingDetails).not.toHaveBeenCalled();
    expect(guestView.container.querySelector('[data-testid="rating-details-modal"]')).toBeNull();
    guestView.unmount();

    // 3. Non-contiguous Nest floors [1, 3] produce optimistic floor 4 (no key collision on 3)
    const nonContiguous: PushItem[] = [
      {
        floor: 1,
        tag: '→',
        userId: 'alice',
        content: 'one',
        segments: [{ type: 'text', text: 'one' }],
        ipDatetime: '12/27 21:00',
        isOp: false,
        mode: 'nest',
        media: [],
      },
      {
        floor: 3,
        tag: '→',
        userId: 'bob',
        content: 'three',
        segments: [{ type: 'text', text: 'three' }],
        ipDatetime: '12/27 21:01',
        isOp: false,
        mode: 'nest',
        media: [],
      },
    ];
    const reconciled = reconcileOptimisticPushes(
      nonContiguous,
      [
        {
          id: 'opt-1',
          tag: '→',
          userId: 'myuser',
          content: 'brand new comment',
          ipDatetime: '12/27 21:02',
          baseCount: 2,
          mode: 'nest',
        },
      ],
      'opAuthor',
    );
    expect(reconciled.mergedPushes.map((p) => p.floor)).toEqual([1, 3, 4]);
  });

  it('updates readPushScores on Nest self-rating and rating details, and skips unreliable/over18/optimistic/hidden articles', async () => {
    let scores: Record<string, number> = {};
    function Probe() {
      scores = useAppReadPushScores();
      return null;
    }

    const base = createNestArticle();
    const skippedCases = [
      { label: 'hidden', article: { ...base, id: 'M.1798000901.A.001' }, isVisible: false },
      { label: 'over18', article: { ...base, id: 'M.1798000902.A.001', requiresOver18: true }, isVisible: true },
      { label: 'optimistic', article: { ...base, id: 'optimistic-123' }, isVisible: true },
      { label: 'truncated', article: { ...base, id: 'M.1798000903.A.001', truncatedWarning: '文章過長' }, isVisible: true },
      { label: 'ratingless-nest', article: { ...base, id: 'M.1798000904.A.001', rating: undefined }, isVisible: true },
    ];
    for (const c of skippedCases) {
      const v = renderNode(
        <AppStoreProvider>
          <Probe />
          <ArticleReader
            article={c.article}
            isVisible={c.isVisible}
            loading={false}
            error={null}
            onRefresh={() => {}}
            onSearchInBoard={() => {}}
            onOpenLogin={() => {}}
          />
        </AppStoreProvider>,
      );
      expect(scores[`testnest:${c.article.id}`], `should skip ${c.label}`).toBeUndefined();
      v.unmount();
    }

    // Reliable Nest article starts at 10 - 2 = 8; upvote bumps to 9; rating details bumps to 14.
    const live = { ...base, id: 'M.1798000910.A.001' };
    mocks.rateArticle.mockResolvedValueOnce({ message: '', vote: 1 });
    mocks.fetchArticleRatingDetails.mockResolvedValueOnce({
      summary: { upvotes: 16, downvotes: 2, score: 14, myVote: 1 },
      items: [],
    });
    const view = renderNode(
      <AppStoreProvider>
        <Probe />
        <ArticleReader
          article={live}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    expect(scores[`testnest:${live.id}`]).toBe(8);

    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!.click();
      await Promise.resolve();
    });
    expect(scores[`testnest:${live.id}`]).toBe(9);

    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="rating-details-btn"]')!.click();
      await Promise.resolve();
    });
    expect(scores[`testnest:${live.id}`]).toBe(14);
    view.unmount();

    // Rating-less Nest upvote must NOT poison readPushScores with synthetic 0 ± 1 (including after
    // rating details returns summary: null), while voting after a real summary updates normally.
    const unknownId = 'M.1798000911.A.001';
    const unknownNegId = 'M.1798000912.A.001';
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ readPushScores: { [`testnest:${unknownNegId}`]: -30 } }),
    );
    const unknownArticle = { ...base, id: unknownId, rating: undefined };
    mocks.fetchArticleRatingDetails.mockResolvedValueOnce({
      summary: null,
      items: [{ index: 1, userId: 'myuser', score: -1, ip: '1.2.3.4', timestamp: '01/02' }],
    });
    mocks.rateArticle.mockResolvedValueOnce({ message: '', vote: 1 });
    mocks.fetchArticleRatingDetails.mockResolvedValueOnce({
      summary: { upvotes: 20, downvotes: 0, score: 20, myVote: 0 },
      items: [],
    });
    mocks.rateArticle.mockResolvedValueOnce({ message: '', vote: 1 });
    const uv = renderNode(
      <AppStoreProvider>
        <Probe />
        <ArticleReader
          article={unknownArticle}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    expect(scores[`testnest:${unknownId}`]).toBeUndefined();
    await act(async () => {
      uv.container.querySelector<HTMLButtonElement>('[data-testid="rating-details-btn"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      uv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!.click();
      await Promise.resolve();
    });
    expect(scores[`testnest:${unknownId}`]).toBeUndefined();

    // Once real summary arrives (score 20), countsKnown becomes true and readPushScores updates.
    await act(async () => {
      uv.container.querySelector<HTMLButtonElement>('[data-testid="rating-details-btn"]')!.click();
      await Promise.resolve();
    });
    expect(scores[`testnest:${unknownId}`]).toBe(20);
    await act(async () => {
      uv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!.click();
      await Promise.resolve();
    });
    expect(scores[`testnest:${unknownId}`]).toBe(21); // upvote after known summary increments 20 -> 21
    uv.unmount();

    // Negative summaryHint baseline (-30) is preserved when voting on a rating-less Nest post.
    const negArticle = { ...base, id: unknownNegId, rating: undefined };
    mocks.rateArticle.mockResolvedValueOnce({ message: '', vote: 1 });
    const nv = renderNode(
      <AppStoreProvider>
        <Probe />
        <ArticleReader
          article={negArticle}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    await act(async () => {
      nv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!.click();
      await Promise.resolve();
    });
    expect(scores[`testnest:${unknownNegId}`]).toBe(-30);
    nv.unmount();

    // If article later refreshes with real rating -30 while prevSame still holds synthetic 1/0/1
    // (countsKnown: false), a summary: null details response must NOT promote countsKnown to true.
    let resolveInFlightRate!: (v: { message: string; vote: 1 | -1 | 0 }) => void;
    let setRaceArticle!: React.Dispatch<React.SetStateAction<ArticleDetail>>;
    const raceId = 'M.1798000913.A.001';
    const raceUnrated: ArticleDetail = { ...base, id: raceId, rating: undefined };
    const raceRated: ArticleDetail = {
      ...base,
      id: raceId,
      rating: { upvotes: 0, downvotes: 30, score: -30, myVote: 0 },
    };
    mocks.rateArticle.mockImplementationOnce(
      () => new Promise((resolve) => { resolveInFlightRate = resolve; }),
    );
    mocks.fetchArticleRatingDetails.mockResolvedValueOnce({
      summary: null,
      items: [{ index: 1, userId: 'myuser', score: 1, ip: '1.2.3.4', timestamp: '01/02' }],
    });
    mocks.rateArticle.mockResolvedValueOnce({ message: '', vote: 0 });
    function RaceHarness() {
      const [art, setArt] = React.useState<ArticleDetail>(raceUnrated);
      setRaceArticle = setArt;
      return (
        <ArticleReader
          article={art}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      );
    }
    const rv = renderNode(
      <AppStoreProvider>
        <Probe />
        <RaceHarness />
      </AppStoreProvider>,
    );
    act(() => {
      rv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!.click();
    });
    act(() => {
      setRaceArticle(raceRated);
    });
    expect(scores[`testnest:${raceId}`]).toBe(-30);
    await act(async () => {
      resolveInFlightRate({ message: '', vote: 1 });
      await Promise.resolve();
    });
    const upBtnAfterRate = rv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!;
    expect(upBtnAfterRate.getAttribute('aria-pressed')).toBe('true');
    expect(upBtnAfterRate.textContent).toContain('1');
    const detailsCallsBefore = mocks.fetchArticleRatingDetails.mock.calls.length;
    await act(async () => {
      rv.container.querySelector<HTMLButtonElement>('[data-testid="rating-details-btn"]')!.click();
      await Promise.resolve();
    });
    expect(mocks.fetchArticleRatingDetails.mock.calls.length).toBe(detailsCallsBefore + 1);
    await act(async () => {
      rv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')!.click();
      await Promise.resolve();
    });
    expect(rv.container.querySelector<HTMLButtonElement>('[data-testid="rating-upvote-btn"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(scores[`testnest:${raceId}`]).toBe(-30);
    rv.unmount();
  });
});

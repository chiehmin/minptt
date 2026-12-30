// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, PushItem } from '../../../shared/types';
import type { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import type { SameIpGroup } from '../../lib/pushSameIp';
import { trackedThreadsStore } from '../../lib/trackedThreadsStore';
import {
  ArticleMoreSheet,
  ArticleRatingDetailsSheet,
  AuthorActionSheet,
  ManualCopySheet,
  PushUserActionSheet,
} from './ReaderSheets';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stubSwipe = {
  sheetRef: { current: null },
  scrollRef: { current: null },
  sheetStyle: {},
  backdropStyle: {},
  isDragging: false,
  isClosing: false,
  handleProps: {},
  requestClose: vi.fn(),
} as unknown as ReturnType<typeof useSheetSwipeDismiss>;

function makeArticle(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1798500001.A.100',
    board: 'Test',
    aid: '#1bTest01',
    author: 'alice (Alice)',
    authorId: 'alice',
    title: '[測試] 標題',
    category: '測試',
    cleanTitle: '標題',
    date: 'Wed Dec 30 12:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Test/M.1798500001.A.100.html',
    lines: [],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    ...overrides,
  };
}

function makePush(floor: number, userId: string, content = 'hi'): PushItem {
  return {
    floor,
    tag: '推',
    userId,
    content,
    segments: [{ type: 'text', text: content }],
    ipDatetime: '1.2.3.4 12/30 12:00',
    isOp: false,
    media: [],
  };
}

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function mount(el: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  act(() => {
    root.render(el);
  });
  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
      activeRoot = null;
      activeContainer = null;
    },
  };
}

describe('ReaderSheets', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      value: {
        get length() {
          return map.size;
        },
        clear: () => map.clear(),
        getItem: (k: string) => map.get(k) ?? null,
        key: (i: number) => Array.from(map.keys())[i] ?? null,
        removeItem: (k: string) => map.delete(k),
        setItem: (k: string, v: string) => map.set(k, String(v)),
      },
      configurable: true,
      writable: true,
    });
    trackedThreadsStore.resetForTests();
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
  });

  it('records latestKnownPushCount on toggleManual for Nest articles with deleted floor gaps and renders delete confirmation', () => {
    const nestArticle = makeArticle({
      commentMode: 'nest',
      pushes: [
        makePush(1, 'u1'),
        makePush(2, 'u2'),
        makePush(4, 'u3'),
        makePush(5, 'u4'),
      ],
    });
    const onClose = vi.fn();
    const onNotify = vi.fn();
    const onConfirmDelete = vi.fn();

    const view = mount(
      <ArticleMoreSheet
        article={nestArticle}
        anchor="bottom"
        swipe={stubSwipe}
        deletingArticle={false}
        confirmDeleteArticle={true}
        deleteArticleError="刪除失敗"
        isAuthenticated={false}
        loading={false}
        bookmarked={false}
        boardMode={false}
        isTracked={false}
        trackedOwnerKey="alice"
        trackedUserLower="alice"
        articleOwnerId="alice"
        myLastFloor={null}
        canManageCurrentArticle={true}
        signedInUserLower="alice"
        isBlockedAuthor={() => false}
        onClose={onClose}
        onJumpToFloor={vi.fn()}
        onToggleBookmark={vi.fn()}
        onShareArticle={vi.fn()}
        onSearchInBoard={vi.fn()}
        onOpenLightbox={vi.fn()}
        onToggleBoardMode={vi.fn()}
        onRefresh={vi.fn()}
        onCopyAid={vi.fn()}
        onToggleBlockAuthor={vi.fn()}
        onReportArticle={vi.fn()}
        onStartDeleteArticle={vi.fn()}
        onCancelDeleteArticle={vi.fn()}
        onConfirmDeleteArticle={onConfirmDelete}
        onNotify={onNotify}
      />,
    );

    expect(view.container.querySelector('[role="dialog"]')?.getAttribute('data-anchor')).toBe('bottom');
    expect(view.container.textContent).toContain('刪除失敗');

    act(() => {
      (view.container.querySelector('[data-testid="reader-more-toggle-track"]') as HTMLButtonElement).click();
    });
    const tracked = trackedThreadsStore.getThread('alice', 'Test', nestArticle.id);
    expect(tracked?.latestKnownFloor).toBe(5);
    expect(tracked?.latestKnownPushCount).toBe(4);
    expect(onNotify).toHaveBeenCalledWith('ok', '已加入推文追蹤');
    expect(onClose).toHaveBeenCalled();

    const confirmBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('確認刪除'),
    )!;
    act(() => confirmBtn.click());
    expect(onConfirmDelete).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('hides block option on AuthorActionSheet for self and triggers callbacks for other authors', () => {
    const onToggleBlock = vi.fn();
    const selfView = mount(
      <AuthorActionSheet
        article={makeArticle({ authorId: 'alice' })}
        swipe={stubSwipe}
        signedInUserLower="alice"
        isBlockedAuthor={() => false}
        onClose={vi.fn()}
        onSearchInBoard={vi.fn()}
        onFilterAuthorPushes={vi.fn()}
        onToggleBlockAuthor={onToggleBlock}
      />,
    );
    expect(selfView.container.textContent).not.toContain('黑名單');
    selfView.unmount();

    const otherView = mount(
      <AuthorActionSheet
        article={makeArticle({ authorId: 'bob' })}
        swipe={stubSwipe}
        signedInUserLower="alice"
        isBlockedAuthor={() => false}
        onClose={vi.fn()}
        onSearchInBoard={vi.fn()}
        onFilterAuthorPushes={vi.fn()}
        onToggleBlockAuthor={onToggleBlock}
      />,
    );
    const blockBtn = Array.from(otherView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('加入黑名單'),
    )!;
    act(() => blockBtn.click());
    expect(onToggleBlock).toHaveBeenCalledWith('bob');
    otherView.unmount();
  });

  it('renders merged-group copy and same-IP peer controls in PushUserActionSheet', () => {
    const p1 = makePush(1, 'bob', 'line1');
    const p2 = makePush(2, 'bob', 'line2');
    const p3 = makePush(3, 'carol', 'line3');
    const sameIpGroups = new Map<string, SameIpGroup>([
      ['1.2.3.4', { ip: '1.2.3.4', index: 1, userIds: ['bob', 'carol'] }],
    ]);
    const onCopyPushGroup = vi.fn();
    const onToggleHighlightUser = vi.fn();
    const onToggleFilterIp = vi.fn();

    const view = mount(
      <PushUserActionSheet
        article={makeArticle()}
        articleKey="Test:M.1"
        target={{
          userId: 'bob',
          isOp: false,
          ip: '1.2.3.4',
          pushFloor: 1,
          pushContent: 'line1',
          pushTag: '推',
        }}
        swipe={stubSwipe}
        signedInUserLower="alice"
        stats={{ total: 2, push: 2, boo: 0, arrow: 0 }}
        highlightUserId={null}
        filterUserId={null}
        filterIp={null}
        sameIpGroups={sameIpGroups}
        mergedPushes={[p1, p2, p3]}
        mergedGroup={{ items: [p1, p2], startFloor: 1, endFloor: 2 }}
        isBlockedAuthor={() => false}
        onClose={vi.fn()}
        onToggleHighlightUser={onToggleHighlightUser}
        onToggleFilterUser={vi.fn()}
        onToggleFilterIp={onToggleFilterIp}
        onScrollToPushes={vi.fn()}
        onCopyPushGroup={onCopyPushGroup}
        onCopyPush={vi.fn()}
        onQuoteFloor={vi.fn()}
        onSearchInBoard={vi.fn()}
        onReportPush={vi.fn()}
        onToggleBlockAuthor={vi.fn()}
      />,
    );

    expect(view.container.querySelector('[data-testid="push-sheet-same-ip-peers"]')?.textContent).toContain('carol');
    act(() => {
      (view.container.querySelector('[data-testid="push-sheet-copy-group"]') as HTMLButtonElement).click();
    });
    expect(onCopyPushGroup).toHaveBeenCalledWith([p1, p2]);

    act(() => {
      (view.container.querySelector('[data-testid="push-sheet-filter-ip"]') as HTMLButtonElement).click();
    });
    expect(onToggleFilterIp).toHaveBeenCalledWith('1.2.3.4');

    const peerBtn = Array.from(
      view.container.querySelectorAll('[data-testid="push-sheet-same-ip-peers"] button'),
    ).find((b) => b.textContent === 'carol') as HTMLButtonElement;
    act(() => peerBtn.click());
    expect(onToggleHighlightUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'carol', pushFloor: 3 }),
    );
    view.unmount();
  });

  it('renders ArticleRatingDetailsSheet retry & computed summary and ManualCopySheet close', () => {
    const onRetry = vi.fn();
    const errView = mount(
      <ArticleRatingDetailsSheet
        board="Test"
        aid="#1bTest01"
        swipe={stubSwipe}
        loading={false}
        error="讀取失敗"
        data={null}
        onClose={vi.fn()}
        onRetry={onRetry}
      />,
    );
    const retryBtn = Array.from(errView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重試'),
    )!;
    act(() => retryBtn.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    errView.unmount();

    const dataView = mount(
      <ArticleRatingDetailsSheet
        board="Test"
        aid="#1bTest01"
        swipe={stubSwipe}
        loading={false}
        error={null}
        data={{
          summary: null,
          items: [
            { index: 1, userId: 'u1', score: 1, ip: '1.2.3.1', timestamp: '12/30 12:00' },
            { index: 2, userId: 'u2', score: 1, ip: '1.2.3.2', timestamp: '12/30 12:01' },
            { index: 3, userId: 'u3', score: -1, ip: '1.2.3.3', timestamp: '12/30 12:02' },
          ],
        }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    const summaryText = dataView.container.querySelector('[data-testid="rating-details-summary"]')?.textContent || '';
    expect(summaryText).toContain('+1');
    dataView.unmount();

    const onClose = vi.fn();
    const copyView = mount(<ManualCopySheet text={'line1\nline2'} onClose={onClose} />);
    const ta = copyView.container.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.readOnly).toBe(true);
    expect(ta.value).toBe('line1\nline2');
    expect(ta.getAttribute('rows')).toBe('3');
    const closeBtn = Array.from(copyView.container.querySelectorAll('button')).find(
      (b) => b.textContent === '關閉',
    )!;
    act(() => closeBtn.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    copyView.unmount();
  });
});

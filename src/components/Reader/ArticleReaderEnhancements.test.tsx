// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, BbsAuthStatus, MediaItem, PushItem } from '../../../shared/types';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';

const mocks = vi.hoisted(() => ({
  demoMode: false,
  settingsRev: 0,
  settingsListeners: new Set<() => void>(),
  pushColorStyle: 'modern' as 'modern' | 'classic',
  readerDockSide: 'right' as 'right' | 'left',
  mergeConsecutivePushes: true,
  highlightSameIpPushes: false,
  openExternalUrl: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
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
    openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
    shareArticleNative: vi.fn(async () => 'copied' as const),
  };
});

vi.mock('../../store/useAppStore', async () => {
  const { useSyncExternalStore } = await import('react');
  const actual = await vi.importActual<typeof import('../../store/useAppStore')>(
    '../../store/useAppStore',
  );
  const subscribe = (fn: () => void) => {
    mocks.settingsListeners.add(fn);
    return () => {
      mocks.settingsListeners.delete(fn);
    };
  };
  return {
    ...actual,
    useAppSettings: () => {
      useSyncExternalStore(subscribe, () => mocks.settingsRev);
      return {
        ...actual.useAppSettings(),
        pushColorStyle: mocks.pushColorStyle,
        readerDockSide: mocks.readerDockSide,
        mergeConsecutivePushes: mocks.mergeConsecutivePushes,
        highlightSameIpPushes: mocks.highlightSameIpPushes,
      };
    },
    useAppStore: () => {
      const store = actual.useAppStore();
      return {
        ...store,
        settings: {
          ...store.settings,
          pushColorStyle: mocks.pushColorStyle,
          readerDockSide: mocks.readerDockSide,
          mergeConsecutivePushes: mocks.mergeConsecutivePushes,
          highlightSameIpPushes: mocks.highlightSameIpPushes,
        },
      };
    },
  };
});

import { SHEET_DISMISS_OUT_MS } from '../../hooks/useSheetSwipeDismiss';
import { AppStoreProvider } from '../../store/useAppStore';
import { ArticleReader } from './ArticleReader';
import { clearAllSearchHistory, recordReaderSearch } from '../../lib/searchHistory';
import { ImageLightbox } from './MediaWidgets';
import {
  PUSH_LONG_PRESS_DELAY_MS,
  PUSH_LONG_PRESS_GHOST_CLICK_MS,
  usePushRowLongPress,
} from './usePushRowLongPress';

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

function createTouchEvent(type: string, x: number, y: number): Event {
  const evt = new Event(type, { bubbles: true, cancelable: true });
  const touchList = [{ clientX: x, clientY: y }];
  Object.defineProperty(evt, 'touches', { value: type === 'touchend' || type === 'touchcancel' ? [] : touchList });
  Object.defineProperty(evt, 'changedTouches', { value: touchList });
  return evt;
}

function makePush(floor: number, overrides?: Partial<PushItem>): PushItem {
  const content = overrides?.content ?? `推文內容 ${floor}`;
  return {
    floor,
    tag: '推',
    userId: `user${floor}`,
    content,
    segments: overrides?.segments ?? [{ type: 'text', text: content }],
    ipDatetime: '12/28 08:00',
    isOp: false,
    media: [],
    ...overrides,
  };
}

function makeArticle(pushes: PushItem[], overrides?: Partial<ArticleDetail>): ArticleDetail {
  return {
    id: 'M.1798372886.A.E01',
    aid: '#1eEnhTest',
    board: 'Gossiping',
    title: '[討論] 閱讀器增強測試',
    cleanTitle: '閱讀器增強測試',
    category: '討論',
    author: 'opAuthor (原PO)',
    authorId: 'opAuthor',
    date: 'Mon Dec 28 08:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798372886.A.E01.html',
    hasAnsiArt: false,
    lines: [
      { segments: [{ type: 'text', text: '內文第一段' }] },
      { segments: [{ type: 'text', text: '※ 引述原文' }], isQuote: true },
    ],
    pushes,
    stats: {
      total: pushes.length,
      push: pushes.filter((p) => p.tag === '推').length,
      boo: pushes.filter((p) => p.tag === '噓').length,
      arrow: pushes.filter((p) => p.tag === '→').length,
      score: pushes.filter((p) => p.tag === '推').length - pushes.filter((p) => p.tag === '噓').length,
    },
    media: [],
    ...overrides,
  };
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes(text),
  );
}

const mountedViews: Array<{ unmount: () => void }> = [];

function renderReader(props: Partial<React.ComponentProps<typeof ArticleReader>> & { article: ArticleDetail | null }) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const buildEl = (p: React.ComponentProps<typeof ArticleReader>) => (
    <AppStoreProvider>
      <ArticleReader {...p} />
    </AppStoreProvider>
  );
  const baseProps: React.ComponentProps<typeof ArticleReader> = {
    loading: false,
    error: null,
    onRefresh: () => {},
    onSearchInBoard: () => {},
    onOpenLogin: () => {},
    ...props,
  };
  act(() => {
    root.render(buildEl(baseProps));
  });
  let unmounted = false;
  const view = {
    container,
    rerender(next: Partial<React.ComponentProps<typeof ArticleReader>>) {
      Object.assign(baseProps, next);
      act(() => {
        mocks.settingsRev += 1;
        mocks.settingsListeners.forEach((fn) => fn());
        root.render(buildEl(baseProps));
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

let writeTextMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  clearAllBackHandlers();
  mocks.demoMode = false;
  mocks.pushColorStyle = 'modern';
  mocks.readerDockSide = 'right';
  mocks.mergeConsecutivePushes = true;
  mocks.highlightSameIpPushes = false;
  mocks.bbsSnapshot.username = 'tester';
  mocks.bbsSnapshot.effectiveUsername = 'tester';
  mocks.bbsSnapshot.isAuthenticated = true;
  mocks.bbsSnapshot.status = 'logged_in';
  mocks.bbsSnapshot.accountState = 'connected';
  mocks.openExternalUrl.mockReset();
  Object.defineProperty(window, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
  });
  writeTextMock = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: writeTextMock },
    configurable: true,
  });
  // Ensure scrollIntoView exists on HTMLElement in happy-dom
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }
});

afterEach(() => {
  while (mountedViews.length > 0) {
    mountedViews.pop()!.unmount();
  }
  clearAllBackHandlers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Issue #46: Highlight ID pushes (preserve context) & navigation', () => {
  it('highlights all matching pushes in place, anchors to tapped floor, wraps around prev/next, and supports back button', () => {
    const article = makeArticle([
      makePush(1, { userId: 'alice', tag: '推', content: '頭香' }),
      makePush(2, { userId: 'bob', tag: '推', content: '路過' }),
      makePush(3, { userId: 'alice', tag: '噓', content: '第二則' }),
      makePush(4, { userId: 'carol', tag: '→', content: '補充' }),
      makePush(5, { userId: 'alice', tag: '推', content: '第三則' }),
    ]);
    const view = renderReader({ article });

    const scroll1 = vi.fn();
    const scroll3 = vi.fn();
    const scroll5 = vi.fn();
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    const row2 = view.container.querySelector<HTMLElement>('#minptt-floor-2')!;
    const row3 = view.container.querySelector<HTMLElement>('#minptt-floor-3')!;
    const row4 = view.container.querySelector<HTMLElement>('#minptt-floor-4')!;
    const row5 = view.container.querySelector<HTMLElement>('#minptt-floor-5')!;
    row1.scrollIntoView = scroll1;
    row3.scrollIntoView = scroll3;
    row5.scrollIntoView = scroll5;

    // Click alice on floor 3 (her 2nd of 3 pushes)
    act(() => {
      findButtonByText(row3, 'alice')!.click();
    });
    const dialog = view.container.querySelector('[role="dialog"][aria-label="alice 操作選單"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('3F');
    expect(dialog.textContent).toContain('凸顯此 ID 推文（保留上下文）');
    expect(dialog.textContent).toContain('只看此 ID 在本篇的所有推文');
    expect(dialog.textContent).toContain('複製這則推文');
    expect(dialog.textContent).toContain('引用 >>3 回覆');

    act(() => {
      findButtonByText(dialog, '凸顯此 ID 推文（保留上下文）')!.click();
    });

    // Sheet closed, ALL 5 pushes remain visible in order
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(view.container.querySelectorAll('[data-floor]').length).toBe(5);

    // Highlight bar shows 2 / 3 anchored on floor 3
    const bar = view.container.querySelector('[data-testid="push-highlight-bar"]')!;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain('alice');
    expect(bar.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('2 / 3');

    // Highlight attributes & no rounded-r-md (#47)
    expect(row1.getAttribute('data-highlighted')).toBe('true');
    expect(row1.getAttribute('data-highlight-active')).toBeNull();
    expect(row1.className).toContain('border-l-2');
    expect(row1.className).toContain('border-l-[var(--accent)]');
    expect(row1.className).toContain('pl-[0.625rem]');
    expect(row1.className).toContain('@[30rem]/reader:pl-[0.75rem]');
    expect(row1.className).not.toContain('rounded-r-md');
    expect(row2.getAttribute('data-highlighted')).toBeNull();
    expect(row3.getAttribute('data-highlighted')).toBe('true');
    expect(row3.getAttribute('data-highlight-active')).toBe('true');
    expect(row3.className).toContain('ring-[var(--accent)]/45');
    expect(row4.getAttribute('data-highlighted')).toBeNull();
    expect(row5.getAttribute('data-highlighted')).toBe('true');

    const prevBtn = bar.querySelector<HTMLButtonElement>('[data-testid="push-highlight-prev"]')!;
    const nextBtn = bar.querySelector<HTMLButtonElement>('[data-testid="push-highlight-next"]')!;
    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(false);

    // Next: 2/3 -> 3/3 (floor 5)
    act(() => nextBtn.click());
    expect(bar.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('3 / 3');
    expect(row5.getAttribute('data-highlight-active')).toBe('true');
    expect(scroll5).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

    // Next wrap: 3/3 -> 1/3 (floor 1)
    act(() => nextBtn.click());
    expect(bar.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('1 / 3');
    expect(row1.getAttribute('data-highlight-active')).toBe('true');
    expect(scroll1).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

    // Prev wrap: 1/3 -> 3/3 (floor 5)
    act(() => prevBtn.click());
    expect(bar.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('3 / 3');
    expect(scroll5).toHaveBeenCalledTimes(2);

    // Re-open sheet while highlighted: shows cancel label; Android Back closes sheet first, then highlight
    act(() => {
      findButtonByText(row1, 'alice')!.click();
    });
    const reopened = view.container.querySelector('[role="dialog"][aria-label="alice 操作選單"]')!;
    expect(reopened.textContent).toContain('取消凸顯此 ID 推文');

    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).not.toBeNull();

    // Hidden reader does not swallow back press
    view.rerender({ isVisible: false });
    act(() => {
      expect(dispatchBackButton()).toBe(false);
    });
    view.rerender({ isVisible: true });

    // Second back press clears highlight
    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();
    expect(row1.getAttribute('data-highlighted')).toBeNull();
  });

  it('expands visiblePushLimit and scrolls via requestAnimationFrame when jumping to a match past INITIAL_PUSH_BATCH', () => {
    const pushes = Array.from({ length: 210 }, (_, i) => {
      const floor = i + 1;
      return makePush(floor, {
        userId: floor === 2 || floor === 205 ? 'alice' : `other${floor}`,
      });
    });
    const view = renderReader({ article: makeArticle(pushes) });
    expect(view.container.querySelector('#minptt-floor-205')).toBeNull();

    const row2 = view.container.querySelector<HTMLElement>('#minptt-floor-2')!;
    act(() => {
      findButtonByText(row2, 'alice')!.click();
    });
    act(() => {
      findButtonByText(view.container, '凸顯此 ID 推文（保留上下文）')!.click();
    });

    expect(view.container.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('1 / 2');

    const protoScroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-highlight-next"]')!.click();
    });

    const row205 = view.container.querySelector<HTMLElement>('#minptt-floor-205');
    expect(row205).not.toBeNull();
    expect(row205?.getAttribute('data-highlight-active')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(protoScroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  });

  it('handles single match / 0 matches, mutual exclusivity with filterUserId, OP inline reply matching, blocking, and article switching', () => {
    const articleA = makeArticle([
      makePush(1, { userId: 'solo', tag: '推', content: '只有一則推' }),
      makePush(2, {
        userId: 'bob',
        tag: '推',
        content: '發問',
        inlineReplies: [{ segments: [{ type: 'text', text: '原PO回覆你' }] }],
      }),
      makePush(3, { userId: 'opAuthor', isOp: true, tag: '→', content: '補充說明' }),
    ]);
    const view = renderReader({ article: articleA });

    // Single match disables prev/next
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-1')!, 'solo')!.click();
    });
    act(() => {
      findButtonByText(view.container, '凸顯此 ID 推文（保留上下文）')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('1 / 1');
    expect(view.container.querySelector<HTMLButtonElement>('[data-testid="push-highlight-prev"]')!.disabled).toBe(true);
    expect(view.container.querySelector<HTMLButtonElement>('[data-testid="push-highlight-next"]')!.disabled).toBe(true);

    // Switch to 噓 tab -> 0 matches
    const booTab = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) =>
      t.textContent?.startsWith('噓'),
    )!;
    act(() => booTab.click());
    expect(view.container.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('0 則');

    // Back to 全部 tab, switch to 只看 via highlight bar -> clears highlight and sets filterUserId
    const allTab = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) =>
      t.textContent?.startsWith('全部'),
    )!;
    act(() => allTab.click());
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-highlight-only-btn"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();
    expect(view.container.querySelectorAll('[data-floor]').length).toBe(1);

    // Re-open solo sheet and toggle highlight -> clears filterUserId and restores all 3 pushes
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-1')!, 'solo')!.click();
    });
    act(() => {
      findButtonByText(view.container, '凸顯此 ID 推文（保留上下文）')!.click();
    });
    expect(view.container.querySelectorAll('[data-floor]').length).toBe(3);

    // Blocking highlighted user clears highlight
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-1')!, 'solo')!.click();
    });
    act(() => {
      findButtonByText(view.container, '封鎖 solo')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();

    // OP highlight matches both OP push (3F) and push with OP inline reply (2F)
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-3')!, 'opAuthor')!.click();
    });
    act(() => {
      findButtonByText(view.container, '凸顯此 ID 推文（保留上下文）')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-count"]')?.textContent).toBe('2 / 2');
    expect(view.container.querySelector('#minptt-floor-2')?.getAttribute('data-highlighted')).toBe('true');
    expect(view.container.querySelector('#minptt-floor-3')?.getAttribute('data-highlight-active')).toBe('true');

    // Enabling 只看此 ID clears highlight
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-3')!, 'opAuthor')!.click();
    });
    act(() => {
      findButtonByText(view.container, '只看此 ID 在本篇的所有推文')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();

    // Switching article resets highlight
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-3')!, 'opAuthor')!.click();
    });
    act(() => {
      findButtonByText(view.container, '凸顯此 ID 推文（保留上下文）')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).not.toBeNull();

    const articleB = makeArticle([makePush(1, { userId: 'dave' })], { id: 'M.1798372999.A.E02' });
    view.rerender({ article: articleB });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();
  });
});

describe('Issue #46: Long-press, desktop contextmenu, copy push & quote floor', () => {
  it('supports 450ms long-press, cancels on >10px move, skips button targets, suppresses ghost clicks, and preserves desktop selection on right-click', async () => {
    const onNotify = vi.fn();
    const article = makeArticle([
      makePush(1, {
        userId: 'alice',
        tag: '推',
        content: '看這裡 https://example.com',
        segments: [
          { type: 'text', text: '看這裡 ' },
          { type: 'link', url: 'https://example.com', label: 'https://example.com' },
        ],
      }),
      makePush(2, {
        userId: 'bob',
        tag: '→',
        content: '',
        isDeleted: true,
      }),
    ]);
    const view = renderReader({ article, onNotify });
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    const link1 = row1.querySelector<HTMLAnchorElement>('a')!;

    expect(row1.className).toContain('no-touch-callout');
    expect(row1.className).toContain('pointer-fine:select-text!');

    // 1. Move > 10px cancels long-press
    act(() => {
      row1.dispatchEvent(createTouchEvent('touchstart', 50, 50));
      row1.dispatchEvent(createTouchEvent('touchmove', 50, 65));
      vi.advanceTimersByTime(PUSH_LONG_PRESS_DELAY_MS + 50);
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();

    // 2. Starting touch on a nested button does not trigger long-press
    const floorBtn = row1.querySelector<HTMLButtonElement>('[data-testid="floor-badge-1"]')!;
    act(() => {
      floorBtn.dispatchEvent(createTouchEvent('touchstart', 50, 50));
      vi.advanceTimersByTime(PUSH_LONG_PRESS_DELAY_MS + 50);
      floorBtn.dispatchEvent(createTouchEvent('touchend', 50, 50));
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();

    // 3. Holding still for 450ms opens sheet & swallows ghost click on link + backdrop
    act(() => {
      link1.dispatchEvent(createTouchEvent('touchstart', 80, 80));
      vi.advanceTimersByTime(PUSH_LONG_PRESS_DELAY_MS);
    });
    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"][aria-label="alice 操作選單"]')!;
    expect(dialog).not.toBeNull();

    const endEvt = createTouchEvent('touchend', 80, 80);
    act(() => {
      link1.dispatchEvent(endEvt);
    });
    expect(endEvt.defaultPrevented).toBe(true);

    // Ghost click on newly mounted backdrop must NOT dismiss sheet, and ghost click on link must NOT open URL
    act(() => {
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      link1.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(mocks.openExternalUrl).not.toHaveBeenCalled();

    // Deliberate tap on backdrop closes sheet
    act(() => {
      dialog.dispatchEvent(createTouchEvent('touchstart', 10, 10));
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();

    // Advance past post-long-press ghost-click guard before desktop right-click checks
    act(() => {
      vi.advanceTimersByTime(PUSH_LONG_PRESS_GHOST_CLICK_MS + 50);
    });

    // 4. Desktop right-click with active text selection lets native menu open
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '選取文字',
      removeAllRanges: vi.fn(),
    } as unknown as Selection);
    const nativeCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      row1.dispatchEvent(nativeCtx);
    });
    expect(nativeCtx.defaultPrevented).toBe(false);
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();

    // 5. Desktop right-click with empty selection opens sheet & prevents native menu
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '   ',
      removeAllRanges: vi.fn(),
    } as unknown as Selection);
    const openCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      row1.dispatchEvent(openCtx);
    });
    expect(openCtx.defaultPrevented).toBe(true);
    const ctxDialog = view.container.querySelector('[role="dialog"][aria-label="alice 操作選單"]')!;
    expect(ctxDialog).not.toBeNull();

    // 6. Copy push copies formatted string and notifies
    await act(async () => {
      findButtonByText(ctxDialog, '複製這則推文')!.click();
    });
    expect(writeTextMock).toHaveBeenCalledWith('推 alice: 看這裡 https://example.com');
    expect(onNotify).toHaveBeenCalledWith('ok', '已複製推文');
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();

    // 7. Quote floor prefills ">>1 " into QuickPushBar input
    act(() => {
      row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    act(() => {
      findButtonByText(view.container, '引用 >>1 回覆')!.click();
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    const input = view.container.querySelector<HTMLTextAreaElement>('[data-testid="quick-push-input"]')!;
    expect(input.value).toBe('>>1 ');

    // 8. Deleted tombstone omits copy action
    const row2 = view.container.querySelector<HTMLElement>('#minptt-floor-2')!;
    act(() => {
      row2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const tombDialog = view.container.querySelector('[role="dialog"][aria-label="bob 操作選單"]')!;
    expect(tombDialog.textContent).not.toContain('複製這則推文');
  });
});

describe('Issue #40: Classic PTT push colors', () => {
  const pushes = [
    makePush(1, {
      userId: 'alice',
      tag: '推',
      content: '好文 https://example.com',
      segments: [
        { type: 'text', text: '好文 ' },
        { type: 'link', url: 'https://example.com', label: 'https://example.com' },
      ],
    }),
    makePush(2, { userId: 'bob', tag: '噓', content: '反對' }),
    makePush(3, { userId: 'carol', tag: '→', content: '路過' }),
  ];

  it('uses distinct author ID color in modern mode while keeping push body in primary text', () => {
    mocks.pushColorStyle = 'modern';
  mocks.readerDockSide = 'right';
  mocks.mergeConsecutivePushes = true;
  mocks.highlightSameIpPushes = false;
  mocks.bbsSnapshot.username = 'tester';
  mocks.bbsSnapshot.effectiveUsername = 'tester';
  mocks.bbsSnapshot.isAuthenticated = true;
  mocks.bbsSnapshot.status = 'logged_in';
  mocks.bbsSnapshot.accountState = 'connected';
    const modernPushes = [
      ...pushes,
      makePush(4, { userId: 'opuser', tag: '→', content: '感謝補充', isOp: true }),
      makePush(5, { userId: 'gone', tag: '→', content: '', isDeleted: true }),
    ];
    const view = renderReader({ article: makeArticle(modernPushes) });

    expect(view.container.querySelector('[data-testid="push-tag-1"]')?.className).toContain('text-emerald-400');
    expect(view.container.querySelector('[data-testid="push-tag-2"]')?.className).toContain('text-rose-400');
    expect(view.container.querySelector('[data-testid="push-tag-3"]')?.className).toContain('text-[var(--text-secondary)]');
    const row1 = view.container.querySelector('#minptt-floor-1')!;
    expect(findButtonByText(row1, 'alice')?.className).toContain('text-[var(--text-push-author)]');
    expect(row1.innerHTML).toContain('text-[var(--text-primary)]');
    expect(
      findButtonByText(view.container.querySelector('#minptt-floor-4')!, 'opuser')?.className,
    ).toContain('text-[var(--accent-strong)]');
    expect(
      findButtonByText(view.container.querySelector('#minptt-floor-5')!, 'gone')?.className,
    ).toContain('text-[var(--text-muted)]');
    const selector = view.container.querySelector('[data-testid="legacy-push-type-selector"]')!;
    expect(findButtonByText(selector, '推')?.className).toContain('bg-emerald-500');
  });

  it('applies classic ANSI variables in PushRow and QuickPushBar while keeping links accented', () => {
    mocks.pushColorStyle = 'classic';
    const view = renderReader({ article: makeArticle(pushes) });

    expect(view.container.querySelector('[data-testid="push-tag-1"]')?.className).toContain('text-[var(--ansi-hl)]');
    expect(view.container.querySelector('[data-testid="push-tag-2"]')?.className).toContain('text-[var(--ansi-f1-hl)]');
    expect(view.container.querySelector('[data-testid="push-tag-3"]')?.className).toContain('text-[var(--ansi-f1-hl)]');

    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    expect(findButtonByText(row1, 'alice')?.className).toContain('text-[var(--ansi-f3-hl)]');

    const contentDiv = row1.querySelector<HTMLElement>('.text-\\[var\\(--ansi-f3\\)\\]');
    expect(contentDiv).not.toBeNull();
    expect(contentDiv?.textContent).toContain('好文');
    const link = contentDiv?.querySelector('a');
    expect(link?.className).toContain('text-sky-400');
    expect(link?.className).toContain('underline');

    const selector = view.container.querySelector('[data-testid="legacy-push-type-selector"]')!;
    const pushBtn = findButtonByText(selector, '推')!;
    const booBtn = findButtonByText(selector, '噓')!;
    const arrowBtn = findButtonByText(selector, '→')!;
    expect(pushBtn.className).toContain('text-[var(--ansi-hl)]');
    expect(pushBtn.className).toContain('bg-[var(--bg-segment-active)]');
    expect(booBtn.className).toContain('text-[var(--ansi-f1-hl)]');
    expect(arrowBtn.className).toContain('text-[var(--ansi-f1-hl)]');

    act(() => booBtn.click());
    expect(booBtn.className).toContain('bg-[var(--bg-segment-active)]');
    expect(pushBtn.className).not.toContain('bg-[var(--bg-segment-active)]');
  });
});

describe('Issue #42: Continuous font scale in Reader', () => {
  it('uses Tailwind v4 length:calc(--article-font-scale) anchored at md baseline without affecting boardMode or using px font sizes', () => {
    const article = makeArticle([
      makePush(1, {
        userId: 'alice',
        content: '推文文字',
        inlineReplies: [{ segments: [{ type: 'text', text: '原PO回覆文字' }] }],
      }),
    ]);
    const view = renderReader({ article });

    const body = view.container.querySelector<HTMLElement>('[data-testid="article-body"]')!;
    expect(body.className).toContain('text-[length:calc(0.96875rem*var(--article-font-scale,1))]');
    expect(body.className).toContain('leading-[1.72]');

    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    const reply1 = view.container.querySelector<HTMLElement>('[data-testid="inline-reply-1"]')!;
    expect(row1.nextElementSibling).toBe(reply1);
    const pushList = view.container.querySelector<HTMLElement>('[data-testid="push-list-container"]')!;
    const scaledPushNodes = Array.from(pushList.querySelectorAll<HTMLElement>('div')).filter((el) =>
      el.className.includes('text-[length:calc(0.875rem*var(--article-font-scale,1))]'),
    );
    // Push body + independent OP-insert block body (disjoint siblings -> no double scaling)
    expect(scaledPushNodes.length).toBe(2);
    expect(scaledPushNodes[0].contains(scaledPushNodes[1])).toBe(false);
    expect(scaledPushNodes[1].contains(scaledPushNodes[0])).toBe(false);

    // Zero hardcoded text-[Npx] classes
    const allClassNames = Array.from(view.container.querySelectorAll('[class]'))
      .map((el) => el.getAttribute('class') ?? '')
      .join(' ');
    expect(allClassNames).not.toMatch(/text-\[\d+(?:\.\d+)?px\]/);

    // 80-col board mode keeps fixed ptt-board-mode rendering
    const ansiArticle = makeArticle([], { id: 'M.1798372999.A.ANSI', hasAnsiArt: true });
    view.rerender({ article: ansiArticle });
    expect(view.container.querySelector('.ptt-board-mode-content')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="article-body"]')).toBeNull();
  });
});

describe('Issue #47: Mobile full-bleed push list & inline push tag header', () => {
  it('renders unified full-bleed mobile push surface (Plan A), underline tablist, footer, and highlight bar while preserving sm+ card framing', () => {
    const article = makeArticle([
      makePush(1, { userId: 'alice', tag: '推', content: '第一則' }),
      makePush(2, { userId: 'alice', tag: '→', content: '同作者第二則' }),
      makePush(3, {
        userId: 'bob',
        tag: '噓',
        content: '帶原PO回覆',
        inlineReplies: [{ segments: [{ type: 'text', text: '回覆內容' }] }],
      }),
    ]);
    const view = renderReader({ article });

    const articleEl = view.container.querySelector<HTMLElement>('article')!;
    expect(articleEl.className).toContain('px-3');
    expect(articleEl.className).toContain('@[30rem]/reader:px-6');
    expect(articleEl.className).not.toContain('px-4');

    const card = view.container.querySelector<HTMLElement>('[data-testid="push-section-card"]')!;
    const cardTokens = card.className.split(/\s+/);
    expect(cardTokens).toEqual(
      expect.arrayContaining([
        '-mx-3',
        'rounded-none',
        'border-x-0',
        'border-y',
        '@[30rem]/reader:mx-0',
        '@[30rem]/reader:rounded-2xl',
        '@[30rem]/reader:border',
        '@[30rem]/reader:overflow-clip',
      ]),
    );
    expect(cardTokens).not.toContain('-mx-4');
    expect(cardTokens).not.toContain('overflow-hidden');

    const list = view.container.querySelector<HTMLElement>('[data-testid="push-list-container"]')!;
    expect(card.contains(list)).toBe(true);
    expect(list.className).toContain('divide-y');
    expect(list.className).not.toContain('-mx-3');
    expect(list.className).not.toContain('-mx-4');
    expect(list.className).not.toContain('border-y');

    const tablist = view.container.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(card.contains(tablist)).toBe(true);
    expect(tablist.className).toContain('border-b');
    expect(tablist.className).toContain('px-3');
    expect(tablist.className).toContain('@[30rem]/reader:px-3.5');

    const footer = view.container.querySelector<HTMLElement>('[data-testid="live-bottom-footer"]')!;
    expect(footer.className).toContain('-mx-3');
    expect(footer.className).toContain('rounded-none');
    expect(footer.className).toContain('border-x-0');
    expect(footer.className).toContain('px-3');
    expect(footer.className).toContain('@[30rem]/reader:mx-0');
    expect(footer.className).toContain('@[30rem]/reader:rounded-xl');
    expect(footer.className).toContain('@[30rem]/reader:px-3.5');

    // PushRow uses px-3 @[30rem]/reader:px-3.5 and places tag inline with userId (no dedicated outer tag column)
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    expect(row1.className).toContain('px-3');
    expect(row1.className).toContain('@[30rem]/reader:px-3.5');
    expect(row1.firstElementChild?.className).not.toContain('items-start');

    const tag1 = row1.querySelector<HTMLElement>('[data-testid="push-tag-1"]')!;
    const userBtn1 = findButtonByText(row1, 'alice')!;
    expect(tag1.parentElement).toBe(userBtn1.parentElement);

    // Consecutive sameAsPrev merges by default (hides repeated ID & hairline) and restores
    // border-l-2 left connector when mergeConsecutivePushes is disabled
    const row2Merged = view.container.querySelector<HTMLElement>('#minptt-floor-2')!;
    expect(row1.className).toContain('border-b-0!');
    expect(row2Merged.getAttribute('data-merged-continuation')).toBe('true');
    expect(row2Merged.className).toContain('border-t-0');
    expect(findButtonByText(row2Merged, 'alice')).toBeUndefined();

    mocks.mergeConsecutivePushes = false;
    view.rerender({ article });
    const row2 = view.container.querySelector<HTMLElement>('#minptt-floor-2')!;
    expect(row2.getAttribute('data-merged-continuation')).toBeNull();
    expect(row2.className).toContain('border-t-0');
    expect(row2.firstElementChild?.className).toContain('border-l-2');
    expect(row2.firstElementChild?.className).toContain('border-l-[var(--border-strong)]');

    // OP-inserted text renders as an independent flush peer block (no ml-2 / sm:ml-2)
    const row3 = view.container.querySelector<HTMLElement>('#minptt-floor-3')!;
    const reply3 = view.container.querySelector<HTMLElement>('[data-testid="inline-reply-3"]')!;
    expect(row3.nextElementSibling).toBe(reply3);
    expect(row3.contains(reply3)).toBe(false);
    const replyTokens = reply3.className.split(/\s+/);
    expect(replyTokens).not.toContain('ml-2');
    expect(replyTokens).not.toContain('sm:ml-2');
    expect(replyTokens).toContain('bg-[var(--bg-app)]');
    expect(replyTokens).toContain('border-l-[3px]');

    // Highlight bar sits sticky and full-width inside the unified push card; highlighted sameAsPrev switches connector to accent tint
    act(() => userBtn1.click());
    act(() => {
      findButtonByText(view.container, '凸顯此 ID 推文（保留上下文）')!.click();
    });
    const highlightBar = view.container.querySelector<HTMLElement>('[data-testid="push-highlight-bar"]')!;
    expect(card.contains(highlightBar)).toBe(true);
    expect(highlightBar.className).toContain('sticky');
    expect(highlightBar.className).toContain('border-b');
    expect(highlightBar.className).toContain('px-3');
    expect(highlightBar.className).toContain('@[30rem]/reader:px-3.5');
    expect(row2.firstElementChild?.className).toContain('border-l-[var(--accent)]/45');
  });

  it('keeps Nest mode MessageSquare tag inline inside the header row', () => {
    const article = makeArticle(
      [makePush(1, { userId: 'nestUser', tag: '→', mode: 'nest', content: '巢狀留言' })],
      { commentMode: 'nest' },
    );
    const view = renderReader({ article });
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    const tag1 = row1.querySelector<HTMLElement>('[data-testid="push-tag-1"]')!;
    const userBtn1 = findButtonByText(row1, 'nestUser')!;
    expect(tag1.querySelector('svg')).not.toBeNull();
    expect(tag1.parentElement).toBe(userBtn1.parentElement);
  });

  it('applies px-3 @[30rem]/reader:px-3.5 on #minptt-new-pushes-divider', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ lastReadFloors: { 'gossiping:m.1798372886.a.div': 1 } }),
    );
    const article = makeArticle(
      [makePush(1, { userId: 'alice' }), makePush(2, { userId: 'bob' })],
      { id: 'm.1798372886.a.div' },
    );
    const view = renderReader({ article });
    const divider = view.container.querySelector<HTMLElement>('#minptt-new-pushes-divider');
    expect(divider).not.toBeNull();
    expect(divider?.className).toContain('px-3');
    expect(divider?.className).toContain('@[30rem]/reader:px-3.5');
  });
});

describe('RDR-2: Clipboard fallback dialog for handleCopyPush & handleCopyAid (no legacy command API)', () => {
  it('opens a selectable readOnly manual-copy dialog when navigator.clipboard is undefined', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });

    const onNotify = vi.fn();
    const view = renderReader({
      article: makeArticle([makePush(1, { userId: 'alice', tag: '推', content: '純 HTTP 測試' })]),
      onNotify,
    });
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    act(() => {
      row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      findButtonByText(view.container, '複製這則推文')!.click();
      await Promise.resolve();
    });

    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"][aria-label="手動複製文字"]')!;
    expect(dialog).not.toBeNull();
    const ta = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(ta.value).toBe('推 alice: 純 HTTP 測試');
    expect(ta.readOnly).toBe(true);
    expect(ta.className).toContain('select-text');

    act(() => {
      findButtonByText(dialog, '關閉')!.click();
    });
    expect(view.container.querySelector('[role="dialog"][aria-label="手動複製文字"]')).toBeNull();

    // handleCopyAid also opens manual-copy fallback when clipboard is unavailable
    const aidBtn = view.container.querySelector<HTMLButtonElement>('button[title="複製文章代碼 (#AID)"]')!;
    await act(async () => {
      aidBtn.click();
      await Promise.resolve();
    });
    const aidDialog = view.container.querySelector<HTMLElement>('[role="dialog"][aria-label="手動複製文字"]')!;
    expect(aidDialog.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('#1eEnhTest (Gossiping)');
  });

  it('opens the selectable manual-copy dialog when navigator.clipboard.writeText rejects', async () => {
    writeTextMock.mockRejectedValueOnce(new Error('Permission denied'));
    const onNotify = vi.fn();
    const view = renderReader({
      article: makeArticle([makePush(1, { userId: 'bob', tag: '→', content: '權限被拒' })]),
      onNotify,
    });
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    act(() => {
      row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      findButtonByText(view.container, '複製這則推文')!.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('→ bob: 權限被拒');
    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"][aria-label="手動複製文字"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('→ bob: 權限被拒');
  });
});

describe('RDR-3: usePushRowLongPress contextmenu skip targets & Android touch timing race', () => {
  function mountHookHarness(opts: { onOpen: (src: 'touch' | 'contextmenu') => void; onLongPressTouchEnd: () => void }) {
    function Harness() {
      const handlers = usePushRowLongPress(opts);
      return (
        <div data-testid="row" {...handlers}>
          <span data-testid="body-text">一般文字</span>
          <a data-testid="nested-link" href="https://example.com">
            連結
          </a>
          <img data-testid="nested-img" src="https://example.com/a.jpg" alt="" />
          <button data-testid="nested-btn" type="button">
            <img data-testid="btn-img" src="https://example.com/b.jpg" alt="" />
          </button>
        </div>
      );
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<Harness />);
    });
    const view = {
      container,
      unmount() {
        act(() => root.unmount());
        container.remove();
      },
    };
    mountedViews.push(view);
    return view;
  }

  it('preserves native desktop contextmenu on <a>, <img>, and <button> without calling preventDefault or onOpen', () => {
    const onOpen = vi.fn();
    const onLongPressTouchEnd = vi.fn();
    const view = mountHookHarness({ onOpen, onLongPressTouchEnd });

    for (const testId of ['nested-link', 'nested-img', 'nested-btn', 'btn-img']) {
      const el = view.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
      const evt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      act(() => {
        el.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented, `expected native menu on ${testId}`).toBe(false);
    }
    expect(onOpen).not.toHaveBeenCalled();

    // Right-clicking plain row body still opens with 'contextmenu'
    const body = view.container.querySelector<HTMLElement>('[data-testid="body-text"]')!;
    const bodyEvt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      body.dispatchEvent(bodyEvt);
    });
    expect(bodyEvt.defaultPrevented).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('contextmenu');
  });

  it('routes early touch contextmenu (beating 450ms timer) to onOpen("touch") with touchend & ghost-click suppression and ignores nested buttons', () => {
    const onOpen = vi.fn();
    const onLongPressTouchEnd = vi.fn();
    const removeAllRanges = vi.fn();
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '',
      removeAllRanges,
    } as unknown as Selection);
    const view = mountHookHarness({ onOpen, onLongPressTouchEnd });
    const body = view.container.querySelector<HTMLElement>('[data-testid="body-text"]')!;
    const btn = view.container.querySelector<HTMLElement>('[data-testid="nested-btn"]')!;
    const link = view.container.querySelector<HTMLElement>('[data-testid="nested-link"]')!;

    // 1. Touch contextmenu at 300ms (Samsung Short / Android 400ms beating 450ms timer)
    act(() => {
      body.dispatchEvent(createTouchEvent('touchstart', 40, 40));
      vi.advanceTimersByTime(300);
    });
    const earlyCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      body.dispatchEvent(earlyCtx);
    });
    expect(earlyCtx.defaultPrevented).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('touch');
    expect(removeAllRanges).toHaveBeenCalled();

    // Advancing past 450ms must NOT fire onOpen a second time
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onOpen).toHaveBeenCalledTimes(1);

    // touchend prevents default and calls onLongPressTouchEnd
    const endEvt = createTouchEvent('touchend', 40, 40);
    act(() => {
      body.dispatchEvent(endEvt);
    });
    expect(endEvt.defaultPrevented).toBe(true);
    expect(onLongPressTouchEnd).toHaveBeenCalledTimes(1);

    // Trailing ghost click is swallowed by onClickCapture
    const ghostClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => {
      body.dispatchEvent(ghostClick);
    });
    expect(ghostClick.defaultPrevented).toBe(true);

    // Wait past ghost-click guard
    act(() => {
      vi.advanceTimersByTime(PUSH_LONG_PRESS_GHOST_CLICK_MS + 50);
    });
    onOpen.mockClear();

    // 2. Touch contextmenu on nested <button> is ignored (cannot bypass TOUCH_SKIP_SELECTOR)
    act(() => {
      btn.dispatchEvent(createTouchEvent('touchstart', 40, 40));
      vi.advanceTimersByTime(300);
    });
    const btnCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      btn.dispatchEvent(btnCtx);
      btn.dispatchEvent(createTouchEvent('touchend', 40, 40));
    });
    expect(btnCtx.defaultPrevented).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();

    // 3. Touch contextmenu on <a> preserves native menu and cancels pending 450ms timer
    act(() => {
      link.dispatchEvent(createTouchEvent('touchstart', 40, 40));
      vi.advanceTimersByTime(300);
    });
    const linkCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      link.dispatchEvent(linkCtx);
      vi.advanceTimersByTime(200);
      link.dispatchEvent(createTouchEvent('touchend', 40, 40));
    });
    expect(linkCtx.defaultPrevented).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();

    // 4. Touch contextmenu after >10px scroll move does not open
    act(() => {
      body.dispatchEvent(createTouchEvent('touchstart', 40, 40));
      body.dispatchEvent(createTouchEvent('touchmove', 40, 70));
      vi.advanceTimersByTime(300);
    });
    const movedCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      body.dispatchEvent(movedCtx);
      body.dispatchEvent(createTouchEvent('touchend', 40, 70));
    });
    expect(movedCtx.defaultPrevented).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('arms ghost-click guard on ArticleReader backdrop for early touch contextmenu and skips nested floor-badge and AutoImage buttons', () => {
    const view = renderReader({
      article: makeArticle([
        makePush(1, {
          userId: 'alice',
          tag: '推',
          content: '附圖 https://example.com/pic.jpg',
          segments: [
            { type: 'text', text: '附圖 ' },
            {
              type: 'image',
              url: 'https://example.com/pic.jpg',
              originalUrl: 'https://example.com/pic.jpg',
            },
          ],
          media: [
            {
              id: 'm1',
              url: 'https://example.com/pic.jpg',
              originalUrl: 'https://example.com/pic.jpg',
              source: 'push',
              floor: 1,
              author: 'alice',
            },
          ],
        }),
      ]),
    });
    const row1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    const floorBtn = row1.querySelector<HTMLButtonElement>('[data-testid="floor-badge-1"]')!;
    const imgBtn = row1.querySelector<HTMLImageElement>('img')!;

    // Touch contextmenu on floor-badge and AutoImage <img> must not open pushUserSheet
    for (const target of [floorBtn, imgBtn]) {
      act(() => {
        target.dispatchEvent(createTouchEvent('touchstart', 50, 50));
        vi.advanceTimersByTime(350);
      });
      const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      act(() => {
        target.dispatchEvent(ctx);
        target.dispatchEvent(createTouchEvent('touchend', 50, 50));
      });
      expect(ctx.defaultPrevented).toBe(false);
      expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    }

    // Early touch contextmenu on row1 body opens pushUserSheet and arms backdrop ghost-click guard
    act(() => {
      row1.dispatchEvent(createTouchEvent('touchstart', 60, 60));
      vi.advanceTimersByTime(350);
    });
    act(() => {
      row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"][aria-label="alice 操作選單"]')!;
    expect(dialog).not.toBeNull();

    const endEvt = createTouchEvent('touchend', 60, 60);
    act(() => {
      row1.dispatchEvent(endEvt);
    });
    expect(endEvt.defaultPrevented).toBe(true);

    // Trailing ghost click on backdrop does NOT dismiss the sheet
    act(() => {
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[role="dialog"][aria-label="alice 操作選單"]')).not.toBeNull();
  });
});

describe('RDR-5: ImageLightbox dismiss timer survives media.length / zoom interaction during 160ms window', () => {
  const media2: MediaItem[] = [
    { id: 'm1', url: 'https://example.com/1.jpg', originalUrl: 'https://example.com/1.jpg', source: 'body' },
    { id: 'm2', url: 'https://example.com/2.jpg', originalUrl: 'https://example.com/2.jpg', source: 'push', floor: 2, author: 'u2' },
  ];
  const media3: MediaItem[] = [
    ...media2,
    { id: 'm3', url: 'https://example.com/3.jpg', originalUrl: 'https://example.com/3.jpg', source: 'push', floor: 3, author: 'u3' },
  ];

  function renderLightbox(media: MediaItem[], onClose: () => void) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<ImageLightbox media={media} initialIndex={0} onClose={onClose} />);
    });
    const view = {
      container,
      rerender(nextMedia: MediaItem[]) {
        act(() => {
          root.render(<ImageLightbox media={nextMedia} initialIndex={0} onClose={onClose} />);
        });
      },
      unmount() {
        act(() => root.unmount());
        container.remove();
      },
    };
    mountedViews.push(view);
    return view;
  }

  it('still invokes onClose when media.length changes during the 160ms dismiss animation and blocks zoom/chevrons while dismissing', () => {
    const onClose = vi.fn();
    const view = renderLightbox(media2, onClose);
    const stage = view.container.querySelector<HTMLElement>('[data-testid="lightbox-stage"]')!;

    // Commit downward flick dismiss (do NOT advance past SHEET_DISMISS_OUT_MS yet)
    act(() => {
      stage.dispatchEvent(createTouchEvent('touchstart', 180, 120));
      vi.advanceTimersByTime(50);
      stage.dispatchEvent(createTouchEvent('touchmove', 180, 260));
      stage.dispatchEvent(createTouchEvent('touchend', 180, 260));
    });
    expect(onClose).not.toHaveBeenCalled();

    // During dismiss: ZoomIn and desktop chevrons are disabled, chevrons fade with pointer-events: none
    const zoomBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="放大圖片"]')!;
    const prevBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="上一張圖片"]')!;
    const nextBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="下一張圖片"]')!;
    expect(zoomBtn.disabled).toBe(true);
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(true);
    expect(prevBtn.style.opacity).toBe('0');
    expect(prevBtn.style.pointerEvents).toBe('none');
    expect(nextBtn.style.opacity).toBe('0');
    expect(nextBtn.style.pointerEvents).toBe('none');

    // Halfway through 160ms: Live push appends a 3rd image (changing media.length) & user taps zoom/img/backdrop
    act(() => {
      vi.advanceTimersByTime(60);
    });
    view.rerender(media3);
    act(() => {
      zoomBtn.click();
      stage.querySelector('img')?.click();
      stage.click();
    });
    // Still not zoomed and onClose has not been prematurely double-called or cancelled
    expect(view.container.querySelector('button[aria-label="縮小圖片"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Complete the 160ms dismiss window -> onClose fires exactly once
    act(() => {
      vi.advanceTimersByTime(SHEET_DISMISS_OUT_MS - 60);
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // If caller keeps ImageLightbox mounted, dismissing state resets cleanly
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="放大圖片"]')?.disabled).toBe(false);
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="上一張圖片"]')?.disabled).toBe(false);

    // Second swipe interrupted by Escape invokes onClose once immediately (no duplicate timer callback)
    onClose.mockClear();
    act(() => {
      stage.dispatchEvent(createTouchEvent('touchstart', 180, 120));
      vi.advanceTimersByTime(50);
      stage.dispatchEvent(createTouchEvent('touchmove', 180, 260));
      stage.dispatchEvent(createTouchEvent('touchend', 180, 260));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(SHEET_DISMISS_OUT_MS + 50);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Inline Header Reading Mode <-> Board Mode Toggle', () => {
  it('renders the segmented toggle in article <header> for both categorized and uncategorized articles', () => {
    const categorized = makeArticle([], { category: '討論', title: '[討論] 有分類標題' });
    const view = renderReader({ article: categorized });

    const header = view.container.querySelector<HTMLElement>('article header')!;
    expect(header).not.toBeNull();
    expect(header.textContent).toContain('討論');

    const toggle = header.querySelector<HTMLElement>('[data-testid="reader-mode-toggle"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute('role')).toBe('group');
    expect(toggle.getAttribute('aria-label')).toBe('閱讀模式切換');

    const readingBtn = toggle.querySelector<HTMLButtonElement>('[data-testid="reader-mode-reading"]')!;
    const boardBtn = toggle.querySelector<HTMLButtonElement>('[data-testid="reader-mode-board"]')!;
    expect(readingBtn.textContent?.trim()).toBe('閱讀');
    expect(boardBtn.textContent).toContain('看板');
    expect(readingBtn.getAttribute('aria-pressed')).toBe('true');
    expect(boardBtn.getAttribute('aria-pressed')).toBe('false');
    expect(readingBtn.className).toContain('segment-active');
    expect(boardBtn.className).not.toContain('segment-active');
    expect(toggle.querySelector('[data-testid="reader-mode-ansi-dot"]')).toBeNull();

    // Uncategorized article still renders the right-aligned header toggle cleanly
    const uncategorized = makeArticle([], {
      id: 'M.1798372887.A.NOCAT',
      category: '',
      title: '無分類文章標題',
    });
    view.rerender({ article: uncategorized });

    const updatedHeader = view.container.querySelector<HTMLElement>('article header')!;
    const updatedToggle = updatedHeader.querySelector<HTMLElement>('[data-testid="reader-mode-toggle"]');
    expect(updatedToggle).not.toBeNull();
    expect(updatedHeader.querySelector('span[aria-hidden="true"]')).not.toBeNull();
  });

  it('switches between Reading Mode and Board Mode via header toggle, resets zoom on exit, and removes duplicate exit button', () => {
    const article = makeArticle([], { hasAnsiArt: false });
    const view = renderReader({ article });

    const readingBtn = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-mode-reading"]')!;
    const boardBtn = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-mode-board"]')!;

    // Initially Reading Mode; clicking already-active 閱讀 is a no-op
    expect(view.container.querySelector('[data-testid="article-body"]')).not.toBeNull();
    expect(view.container.querySelector('.ptt-board-mode-content')).toBeNull();
    act(() => {
      readingBtn().click();
    });
    expect(view.container.querySelector('[data-testid="article-body"]')).not.toBeNull();
    expect(readingBtn().getAttribute('aria-pressed')).toBe('true');

    // Click 看板 -> enters Board Mode
    act(() => {
      boardBtn().click();
    });
    expect(view.container.querySelector('.ptt-board-mode-content')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="article-body"]')).toBeNull();
    expect(readingBtn().getAttribute('aria-pressed')).toBe('false');
    expect(boardBtn().getAttribute('aria-pressed')).toBe('true');
    expect(boardBtn().className).toContain('segment-active');
    expect(readingBtn().className).not.toContain('segment-active');

    // No redundant 純淨閱讀 exit button inside dark frame toolbar, while zoom toggle remains
    expect(findButtonByText(view.container, '純淨閱讀')).toBeUndefined();
    const zoomBtn = findButtonByText(view.container, '1x 放大')!;
    expect(zoomBtn).toBeDefined();

    // Clicking already-active 看板 is a no-op
    act(() => {
      boardBtn().click();
    });
    expect(view.container.querySelector('.ptt-board-mode-content')).not.toBeNull();

    // Toggle 1x zoom on
    act(() => {
      zoomBtn.click();
    });
    expect(view.container.querySelector('.ptt-board-mode-zoomed')).not.toBeNull();
    expect(findButtonByText(view.container, '適應寬度')).toBeDefined();

    // Click 閱讀 -> returns to Reading Mode and resets zoom
    act(() => {
      readingBtn().click();
    });
    expect(view.container.querySelector('[data-testid="article-body"]')).not.toBeNull();
    expect(view.container.querySelector('.ptt-board-mode-content')).toBeNull();
    expect(readingBtn().getAttribute('aria-pressed')).toBe('true');
    expect(boardBtn().getAttribute('aria-pressed')).toBe('false');

    // Re-entering Board Mode starts unzoomed (reset confirmed)
    act(() => {
      boardBtn().click();
    });
    expect(view.container.querySelector('.ptt-board-mode-zoomed')).toBeNull();
    expect(findButtonByText(view.container, '1x 放大')).toBeDefined();

    // Verify strictly rem typography (zero text-[Npx] classes in Board Mode too)
    const allClassNames = Array.from(view.container.querySelectorAll('[class]'))
      .map((el) => el.getAttribute('class') ?? '')
      .join(' ');
    expect(allClassNames).not.toMatch(/text-\[\d+(?:\.\d+)?px\]/);
  });

  it('starts ANSI articles in Board Mode and shows subtle ANSI dot on 看板 without old bulky banner when switched to Reading Mode', () => {
    const ansiArticle = makeArticle([], {
      id: 'M.1798372998.A.ANSI',
      hasAnsiArt: true,
    });
    const view = renderReader({ article: ansiArticle });

    const readingBtn = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-mode-reading"]')!;
    const boardBtn = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-mode-board"]')!;

    // Auto-enabled in Board Mode: no indicator dot needed while already in Board Mode
    expect(boardBtn().getAttribute('aria-pressed')).toBe('true');
    expect(readingBtn().getAttribute('aria-pressed')).toBe('false');
    expect(view.container.querySelector('.ptt-board-mode-content')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="reader-mode-ansi-dot"]')).toBeNull();

    // Switch to Reading Mode: subtle ANSI dot appears inside 看板 button, old bulky banner does not render
    act(() => {
      readingBtn().click();
    });
    expect(readingBtn().getAttribute('aria-pressed')).toBe('true');
    expect(boardBtn().getAttribute('aria-pressed')).toBe('false');
    expect(view.container.querySelector('[data-testid="article-body"]')).not.toBeNull();

    const ansiDot = boardBtn().querySelector<HTMLElement>('[data-testid="reader-mode-ansi-dot"]')!;
    expect(ansiDot).not.toBeNull();
    expect(ansiDot.getAttribute('title')).toBe('偵測到 80 欄 ANSI 排版，建議切換看板模式');
    expect(view.container.textContent).not.toContain('偵測到 80 欄 ANSI 排版');
    expect(findButtonByText(view.container, '切換看板模式')).toBeUndefined();

    // Switching back to Board Mode hides the dot again
    act(() => {
      boardBtn().click();
    });
    expect(view.container.querySelector('[data-testid="reader-mode-ansi-dot"]')).toBeNull();
  });

  it('keeps the More Menu board-mode fallback item synced with header toggle', () => {
    const article = makeArticle([], { hasAnsiArt: false });
    const view = renderReader({ article });

    const openMoreMenu = () => {
      const moreBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="更多功能"]')!;
      expect(moreBtn).not.toBeNull();
      act(() => {
        moreBtn.click();
      });
    };

    // In Reading Mode, More Menu shows 切換看板模式（80 欄）
    openMoreMenu();
    const enterBoardMenuItem = findButtonByText(view.container, '切換看板模式（80 欄）')!;
    expect(enterBoardMenuItem).toBeDefined();

    // Clicking it switches to Board Mode and syncs header toggle
    act(() => {
      enterBoardMenuItem.click();
    });
    expect(view.container.querySelector('.ptt-board-mode-content')).not.toBeNull();
    expect(
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="reader-mode-board"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Re-opening More Menu in Board Mode shows 切換閱讀模式
    openMoreMenu();
    const enterReadingMenuItem = findButtonByText(view.container, '切換閱讀模式')!;
    expect(enterReadingMenuItem).toBeDefined();

    // Clicking it switches back to Reading Mode and syncs header toggle
    act(() => {
      enterReadingMenuItem.click();
    });
    expect(view.container.querySelector('[data-testid="article-body"]')).not.toBeNull();
    expect(
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="reader-mode-reading"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('renders Plan A mobile bottom dock (refresh/more/pill), keeps textarea mounted on expand, and collapses back (#52)', () => {
    const onRefresh = vi.fn();
    const article = makeArticle([], { hasAnsiArt: false });
    const view = renderReader({ article, onRefresh, loading: true });

    // Header keeps More button hidden below 30rem reader container width and omits reader-header-jump
    expect(view.container.querySelector('[data-testid="reader-header-jump"]')).toBeNull();
    const headerMore = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-header-more"]',
    )!;
    expect(headerMore).not.toBeNull();
    expect(headerMore.className.split(/\s+/)).toContain('hidden');
    expect(headerMore.className.split(/\s+/)).toContain('@[30rem]/reader:flex');

    // Desktop quick jump cluster uses the exact same 30rem container breakpoint so narrow 2-pane never loses both docks (#71)
    const desktopJump = view.container.querySelector<HTMLElement>(
      '[data-testid="reader-desktop-jump-actions"]',
    )!;
    expect(desktopJump).not.toBeNull();
    expect(desktopJump.className.split(/\s+/)).toContain('hidden');
    expect(desktopJump.className.split(/\s+/)).toContain('@[30rem]/reader:flex');

    // Bottom dock renders Refresh (spinning while loading) + More below 30rem reader container width
    const mobileDock = view.container.querySelector<HTMLElement>(
      '[data-testid="reader-mobile-bottom-actions"]',
    )!;
    expect(mobileDock).not.toBeNull();
    expect(mobileDock.className.split(/\s+/)).toContain('@[30rem]/reader:hidden');
    const refreshBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-bottom-refresh"]',
    )!;
    expect(refreshBtn.innerHTML).toContain('animate-spin');
    act(() => {
      refreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const bottomMore = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-bottom-more"]',
    )!;
    act(() => {
      bottomMore.click();
    });
    expect(findButtonByText(view.container, '切換看板模式（80 欄）')).toBeDefined();
    act(() => {
      bottomMore.click();
    });

    // Legacy [推|噓|→] stays mounted for state/desktop, hidden on narrow containers while idle
    const selector = view.container.querySelector('[data-testid="legacy-push-type-selector"]')!;
    expect(selector.parentElement?.className.split(/\s+/)).toContain('hidden');
    expect(selector.parentElement?.className.split(/\s+/)).toContain('@[30rem]/reader:flex');

    // Focusing textarea keeps the exact same DOM node mounted (iOS keyboard invariant) & hides 3-icon dock
    const textareaBefore = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    act(() => {
      textareaBefore.focus();
      textareaBefore.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    const textareaAfter = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    expect(textareaAfter).toBe(textareaBefore);
    expect(view.container.querySelector('[data-testid="reader-mobile-bottom-actions"]')).toBeNull();
    expect(selector.parentElement?.className.split(/\s+/)).not.toContain('hidden');

    // Clicking mobile collapse button returns to idle pill + 3-icon dock
    const collapseBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="quick-push-collapse-btn"]',
    )!;
    expect(collapseBtn).not.toBeNull();
    act(() => {
      collapseBtn.click();
    });
    expect(view.container.querySelector('[data-testid="reader-mobile-bottom-actions"]')).not.toBeNull();
  });

  it('exposes Bookmark and Share inside the More Menu sheet with toast feedback (#52)', async () => {
    const onNotify = vi.fn();
    const article = makeArticle([], { hasAnsiArt: false });
    const view = renderReader({ article, onNotify });
    const openMore = () => {
      const btn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="reader-bottom-more"]',
      )!;
      act(() => btn.click());
    };

    // Bookmark ON
    openMore();
    const bmBtn1 = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-more-bookmark"]',
    )!;
    expect(bmBtn1.textContent).toContain('收藏文章');
    act(() => bmBtn1.click());
    expect(onNotify).toHaveBeenCalledWith('ok', '已加入收藏');
    expect(view.container.querySelector('[data-testid="reader-more-bookmark"]')).toBeNull();

    // Bookmark OFF
    openMore();
    const bmBtn2 = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-more-bookmark"]',
    )!;
    expect(bmBtn2.textContent).toContain('取消收藏');
    act(() => bmBtn2.click());
    expect(onNotify).toHaveBeenCalledWith('ok', '已取消收藏');

    // Share (mock returns 'copied')
    openMore();
    const shareBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-more-share"]',
    )!;
    expect(shareBtn.textContent).toContain('分享文章');
    await act(async () => {
      shareBtn.click();
      await Promise.resolve();
    });
    expect(onNotify).toHaveBeenCalledWith('ok', '已複製文章連結');
    expect(view.container.querySelector('[data-testid="reader-more-share"]')).toBeNull();
  });

  it('mirrors mobile bottom dock action cluster according to readerDockSide setting', () => {
    const article = makeArticle([], { hasAnsiArt: false });
    mocks.readerDockSide = 'right';
    const view = renderReader({ article });
    const actionsRight = view.container.querySelector<HTMLElement>(
      '[data-testid="reader-mobile-bottom-actions"]',
    )!;
    expect(actionsRight.getAttribute('data-dock-side')).toBe('right');
    expect(actionsRight.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['order-last', 'flex-row']),
    );

    mocks.readerDockSide = 'left';
    view.rerender({ article });
    const actionsLeft = view.container.querySelector<HTMLElement>(
      '[data-testid="reader-mobile-bottom-actions"]',
    )!;
    expect(actionsLeft.getAttribute('data-dock-side')).toBe('left');
    expect(actionsLeft.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['order-first', 'flex-row-reverse']),
    );
  });

  it('locks compact bottom dock, hides header More, keeps back button un-hidden on md+, and anchors More menu by trigger (#71)', () => {
    const article = makeArticle([], { hasAnsiArt: false });
    const view = renderReader({
      article,
      showBackButton: true,
      preferCompactDock: true,
      onBack: vi.fn(),
    });

    const backBtn = view.container.querySelector<HTMLButtonElement>('[aria-label="返回列表"]')!;
    expect(backBtn).not.toBeNull();
    expect(backBtn.className.split(/\s+/)).not.toContain('md:hidden');

    const headerMore = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-header-more"]',
    )!;
    expect(headerMore.className.split(/\s+/)).toContain('hidden');
    expect(headerMore.className.split(/\s+/)).not.toContain('@[30rem]/reader:flex');

    const desktopJump = view.container.querySelector<HTMLElement>(
      '[data-testid="reader-desktop-jump-actions"]',
    )!;
    expect(desktopJump.className.split(/\s+/)).toContain('hidden');
    expect(desktopJump.className.split(/\s+/)).not.toContain('@[30rem]/reader:flex');

    const bottomDock = view.container.querySelector<HTMLElement>(
      '[data-testid="reader-mobile-bottom-actions"]',
    )!;
    expect(bottomDock.className.split(/\s+/)).not.toContain('@[30rem]/reader:hidden');
    expect(bottomDock.className.split(/\s+/)).not.toContain('sm:hidden');

    // Bottom trigger opens as a bottom sheet with grabber (even on >= sm viewports)
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-bottom-more"]')!.click();
    });
    const bottomDialog = view.container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(bottomDialog.getAttribute('data-anchor')).toBe('bottom');
    expect(bottomDialog.querySelector('[data-sheet-grabber="true"]')).not.toBeNull();
    act(() => {
      bottomDialog.click();
    });

    // Header trigger in responsive mode opens as top-right popover without grabber
    view.rerender({ article, preferCompactDock: false });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-header-more"]')!.click();
    });
    const headerDialog = view.container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(headerDialog.getAttribute('data-anchor')).toBe('header');
    expect(headerDialog.querySelector('[data-sheet-grabber="true"]')).toBeNull();
  });

  it('shows a one-click clear (×) button when push text is non-empty without overlapping collapse button', () => {
    const article = makeArticle([], { hasAnsiArt: false });
    const view = renderReader({ article });
    const textarea = view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="quick-push-input"]',
    )!;
    const setTextareaValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )!.set!;

    expect(view.container.querySelector('[data-testid="quick-push-clear-btn"]')).toBeNull();

    act(() => {
      textarea.focus();
      textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      setTextareaValue.call(textarea, '測試推文內容');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const clearBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="quick-push-clear-btn"]',
    )!;
    expect(clearBtn).not.toBeNull();
    expect(view.container.querySelector('[data-testid="quick-push-collapse-btn"]')).toBeNull();

    act(() => {
      clearBtn.click();
    });
    expect(textarea.value).toBe('');
    expect(view.container.querySelector('[data-testid="quick-push-clear-btn"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="quick-push-collapse-btn"]')).not.toBeNull();
  });

  it('merges consecutive same-author pushes seamlessly across minutes without sub-headers, shows vote count, splits on >15m gap / polarity flip / floor gap, and supports copying full merged group (#59)', async () => {
    mocks.mergeConsecutivePushes = true;
  mocks.highlightSameIpPushes = false;
  mocks.bbsSnapshot.username = 'tester';
  mocks.bbsSnapshot.effectiveUsername = 'tester';
  mocks.bbsSnapshot.isAuthenticated = true;
  mocks.bbsSnapshot.status = 'logged_in';
  mocks.bbsSnapshot.accountState = 'connected';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const article = makeArticle([
      makePush(1, { userId: 'l98', tag: '推', content: '第一條 web', ipDatetime: '12/28 20:14' }),
      makePush(2, { userId: 'l98', tag: '→', content: '化，跨分鐘續推', ipDatetime: '12/28 20:15' }),
      makePush(3, { userId: 'l98', tag: '→', content: '再隔分續推', ipDatetime: '12/28 20:16' }),
      makePush(4, { userId: 'l98', tag: '推', content: '同段再推', ipDatetime: '12/28 20:16' }),
      makePush(5, { userId: 'l98', tag: '噓', content: '轉噓拆段', ipDatetime: '12/28 20:17' }),
      makePush(6, { userId: 'l98', tag: '→', content: '超過十五分拆段', ipDatetime: '12/28 20:40' }),
      makePush(9, { userId: 'l98', tag: '→', content: '跨樓層拆段', ipDatetime: '12/28 20:41' }),
    ]);
    const view = renderReader({ article });
    const r = (floor: number) => view.container.querySelector<HTMLElement>(`#minptt-floor-${floor}`)!;

    // 1–4F: single seamless block with promoted/counted header badge 推 ×2 and 1–4F
    expect(r(1).getAttribute('data-merged-continuation')).toBeNull();
    expect(r(1).className).toContain('border-b-0!');
    expect(r(1).querySelector('[data-testid="push-tag-1"]')?.textContent).toBe('推');
    expect(r(1).querySelector('[data-testid="push-tag-count-1"]')?.textContent).toBe('×2');
    const floorBadge1 = r(1).querySelector<HTMLElement>('[data-testid="floor-badge-1"]')!;
    expect(floorBadge1.textContent).toBe('1–4F');
    // Floor badge precedes the fixed-width timestamp so timestamps stay vertically aligned
    expect(floorBadge1.nextElementSibling?.textContent).toBe('12/28 20:14');

    // 2F, 3F, 4F: zero sub-headers, zero repeated IDs/timestamps, continuous prose
    for (const f of [2, 3, 4]) {
      expect(r(f).getAttribute('data-merged-continuation')).toBe('true');
      expect(findButtonByText(r(f), 'l98')).toBeUndefined();
      expect(r(f).querySelector(`[data-testid="push-subheader-${f}"]`)).toBeNull();
      expect(r(f).querySelector(`[data-testid="floor-badge-${f}"]`)).toBeNull();
    }
    expect(r(2).textContent).toBe('化，跨分鐘續推');
    expect(r(4).className).not.toContain('border-b-0!');

    // 5F: opposite polarity (推 -> 噓) splits
    expect(r(5).getAttribute('data-merged-continuation')).toBeNull();
    expect(r(5).querySelector('[data-testid="push-tag-5"]')?.textContent).toBe('噓');

    // 6F: > 15 min gap splits
    expect(r(6).getAttribute('data-merged-continuation')).toBeNull();

    // 9F: non-adjacent floor splits
    expect(r(9).getAttribute('data-merged-continuation')).toBeNull();

    // Clicking 1–4F badge quotes start floor >>1
    act(() => {
      r(1).querySelector<HTMLButtonElement>('[data-testid="floor-badge-1"]')!.click();
    });
    expect(
      view.container.querySelector<HTMLTextAreaElement>('[data-testid="quick-push-input"]')!.value,
    ).toBe('>>1 ');

    // Right-click on middle row 2F -> offers both copy-group (1–4F · 4 則) and copy-single (2F)
    act(() => {
      r(2).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const copyGroupBtn = view.container.querySelector<HTMLButtonElement>('[data-testid="push-sheet-copy-group"]')!;
    const copySingleBtn = view.container.querySelector<HTMLButtonElement>('[data-testid="push-sheet-copy-single"]')!;
    expect(copyGroupBtn.textContent).toContain('複製整段推文');
    expect(copyGroupBtn.textContent).toContain('1–4F · 4 則');
    expect(copySingleBtn.textContent).toContain('僅複製此行（2F）');

    await act(async () => {
      copyGroupBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith(
      [
        '推 l98: 第一條 web',
        '→ l98: 化，跨分鐘續推',
        '→ l98: 再隔分續推',
        '推 l98: 同段再推',
      ].join('\n'),
    );

    // Copy single line copies only 2F
    act(() => {
      r(2).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-sheet-copy-single"]')!.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith('→ l98: 化，跨分鐘續推');
  });

  it('promotes → -> 推 header badge, merges across midnight within 15 min, and splits on → -> 推 -> 噓 (#59)', () => {
    mocks.mergeConsecutivePushes = true;
  mocks.highlightSameIpPushes = false;
  mocks.bbsSnapshot.username = 'tester';
  mocks.bbsSnapshot.effectiveUsername = 'tester';
  mocks.bbsSnapshot.isAuthenticated = true;
  mocks.bbsSnapshot.status = 'logged_in';
  mocks.bbsSnapshot.accountState = 'connected';
    const article = makeArticle([
      makePush(1, { userId: 'iku', tag: '→', content: '先箭頭', ipDatetime: '12/28 23:59' }),
      makePush(2, { userId: 'iku', tag: '推', content: '跨日補推', ipDatetime: '12/29 00:01' }),
      makePush(3, { userId: 'iku', tag: '→', content: '再補', ipDatetime: '12/29 00:02' }),
      makePush(4, { userId: 'iku', tag: '噓', content: '轉噓', ipDatetime: '12/29 00:03' }),
    ]);
    const view = renderReader({ article });

    // 1–3F merged across midnight (2 min gap); header badge promoted from → to 推
    expect(view.container.querySelector('[data-testid="push-tag-1"]')?.textContent).toBe('推');
    expect(view.container.querySelector('[data-testid="push-tag-count-1"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="floor-badge-1"]')?.textContent).toBe('1–3F');
    expect(view.container.querySelector('#minptt-floor-2')?.getAttribute('data-merged-continuation')).toBe('true');
    expect(view.container.querySelector('#minptt-floor-3')?.getAttribute('data-merged-continuation')).toBe('true');
    // 4F flips to 噓 -> new unmerged block
    expect(view.container.querySelector('#minptt-floor-4')?.getAttribute('data-merged-continuation')).toBeNull();
    view.unmount();

    // When disabled, every row stays standalone and shows only single-row copy
    mocks.mergeConsecutivePushes = false;
    const unmerged = renderReader({ article });
    expect(unmerged.container.querySelector('[data-testid="floor-badge-1"]')?.textContent).toBe('1F');
    expect(unmerged.container.querySelector('[data-testid="floor-badge-2"]')?.textContent).toBe('2F');
    act(() => {
      unmerged.container.querySelector('#minptt-floor-2')!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );
    });
    expect(unmerged.container.querySelector('[data-testid="push-sheet-copy-group"]')).toBeNull();
    expect(findButtonByText(unmerged.container, '複製這則推文')).toBeDefined();
  });

  it('marks signed-in user pushes with 我 badge, handles OP coexistence, merged blocks, account switch, logout & demo (#68)', () => {
    mocks.bbsSnapshot.username = 'tester';
    mocks.bbsSnapshot.effectiveUsername = 'tester';
    mocks.bbsSnapshot.accountState = 'connected';
    mocks.mergeConsecutivePushes = true;

    const article = makeArticle(
      [
        makePush(1, { userId: 'alice', content: '路人推' }),
        makePush(2, { userId: 'TESTER', content: '我自己第一行', isOp: true, ipDatetime: '12/29 10:00' }),
        makePush(3, { userId: 'TESTER', tag: '→', content: '我自己第二行', isOp: true, ipDatetime: '12/29 10:00' }),
        makePush(4, { userId: 'tester', content: '', isDeleted: true, ipDatetime: '12/29 10:02' }),
      ],
      { author: 'TESTER', authorId: 'TESTER' },
    );

    const view = renderReader({ article });
    // Non-self push has no self badge or data-self
    expect(view.container.querySelector('#minptt-floor-1')?.getAttribute('data-self')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-self-badge-1"]')).toBeNull();

    // First row of merged own+OP push shows both 原PO and 我 badges
    const row2 = view.container.querySelector('#minptt-floor-2')!;
    expect(row2.getAttribute('data-self')).toBe('true');
    expect(row2.className).toContain('border-l-sky-400/70');
    expect(view.container.querySelector('[data-testid="push-self-badge-2"]')?.textContent).toBe('我');
    expect(row2.textContent).toContain('原PO');

    // Merged continuation row retains subtle bar (data-self) without repeating the 我 badge
    const row3 = view.container.querySelector('#minptt-floor-3')!;
    expect(row3.getAttribute('data-merged-continuation')).toBe('true');
    expect(row3.getAttribute('data-self')).toBe('true');
    expect(view.container.querySelector('[data-testid="push-self-badge-3"]')).toBeNull();

    // Deleted tombstone is not marked as self
    expect(view.container.querySelector('#minptt-floor-4')?.getAttribute('data-self')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-self-badge-4"]')).toBeNull();

    // pushUserSheet displays 我 badge for self
    act(() => {
      findButtonByText(row2, 'TESTER')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-sheet-self-badge"]')?.textContent).toBe('我');
    view.unmount();

    // Switching account moves the badge to alice
    mocks.bbsSnapshot.username = 'alice';
    mocks.bbsSnapshot.effectiveUsername = 'alice';
    const switched = renderReader({ article });
    expect(switched.container.querySelector('[data-testid="push-self-badge-1"]')?.textContent).toBe('我');
    expect(switched.container.querySelector('[data-testid="push-self-badge-2"]')).toBeNull();
    switched.unmount();

    // Demo mode & logged_out never show the 我 badge (offline_ready keeps it for saved-credential reader)
    mocks.bbsSnapshot.isAuthenticated = false;
    mocks.bbsSnapshot.status = 'disconnected';
    mocks.bbsSnapshot.accountState = 'offline_ready';
    const offlineView = renderReader({ article });
    expect(offlineView.container.querySelector('[data-testid="push-self-badge-1"]')?.textContent).toBe('我');
    offlineView.unmount();

    mocks.demoMode = true;
    const demoView = renderReader({ article });
    expect(demoView.container.querySelector('[data-testid^="push-self-badge-"]')).toBeNull();
    demoView.unmount();

    mocks.demoMode = false;
    mocks.bbsSnapshot.accountState = 'logged_out';
    const loggedOutView = renderReader({ article });
    expect(loggedOutView.container.querySelector('[data-testid^="push-self-badge-"]')).toBeNull();
    loggedOutView.unmount();
  });

  it('opt-in highlights shared IPs (2+ distinct IDs), supports filtering via badge/sheet/back button, and lists peers neutrally (#66)', () => {
    const article = makeArticle([
      makePush(1, { userId: 'alice', content: 'A1', ipDatetime: '114.32.10.5 12/29 10:00' }),
      makePush(2, { userId: 'alice', tag: '→', content: 'A2', ipDatetime: '114.32.10.5 12/29 10:00' }),
      makePush(3, { userId: 'solo', content: 'S1', ipDatetime: '9.9.9.9 12/29 10:01' }),
      makePush(4, { userId: 'solo', tag: '→', content: 'S2', ipDatetime: '9.9.9.9 12/29 10:02' }),
      makePush(5, { userId: 'bob', content: 'B1', ipDatetime: '114.32.10.5 12/29 10:03' }),
      makePush(6, { userId: 'noip', content: 'N1', ipDatetime: '12/29 10:04' }),
    ]);

    // Default OFF: zero IP# badges
    mocks.highlightSameIpPushes = false;
    const offView = renderReader({ article });
    expect(offView.container.querySelector('[data-testid^="push-same-ip-badge-"]')).toBeNull();
    offView.unmount();

    // Enabled ON: only alice & bob get IP#1; solo (same ID twice) and noip are unmarked; merged 2F omits duplicate badge
    mocks.highlightSameIpPushes = true;
    const view = renderReader({ article });
    expect(view.container.querySelector('[data-testid="push-same-ip-badge-1"]')?.textContent).toBe('IP#1');
    expect(view.container.querySelector('[data-testid="push-same-ip-badge-2"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-same-ip-badge-3"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-same-ip-badge-5"]')?.textContent).toBe('IP#1');
    expect(view.container.querySelector('[data-testid="push-same-ip-badge-6"]')).toBeNull();

    // Clicking IP#1 filters to 114.32.10.5 only and shows removable chip
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-same-ip-badge-1"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-filter-ip-chip"]')?.textContent).toContain('114.32.10.5');
    expect(view.container.querySelector('#minptt-floor-3')).toBeNull();
    expect(view.container.querySelector('#minptt-floor-5')).not.toBeNull();

    // Android back button clears filterIp
    act(() => {
      dispatchBackButton();
    });
    expect(view.container.querySelector('[data-testid="push-filter-ip-chip"]')).toBeNull();
    expect(view.container.querySelector('#minptt-floor-3')).not.toBeNull();

    // Opening pushUserSheet shows neutral peers section + filter-by-IP action; clicking peer highlights bob
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-1')!, 'alice')!.click();
    });
    const peersBox = view.container.querySelector('[data-testid="push-sheet-same-ip-peers"]')!;
    expect(peersBox).not.toBeNull();
    expect(peersBox.textContent).toContain('共用網路亦可能相同');
    expect(peersBox.textContent).toContain('bob');
    expect(peersBox.textContent).not.toContain('alice');
    expect(view.container.querySelector('[data-testid="push-sheet-filter-ip"]')).not.toBeNull();

    act(() => {
      findButtonByText(peersBox, 'bob')!.click();
    });
    expect(view.container.querySelector('#minptt-floor-5')?.getAttribute('data-highlighted')).toBe('true');

    // Re-open sheet and filter by IP via button, then clear by clicking chip
    act(() => {
      findButtonByText(view.container.querySelector('#minptt-floor-1')!, 'alice')!.click();
    });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-sheet-filter-ip"]')!.click();
    });
    expect(view.container.querySelector('#minptt-floor-6')).toBeNull();
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-filter-ip-chip"]')!.click();
    });
    expect(view.container.querySelector('#minptt-floor-6')).not.toBeNull();

    view.unmount();
  });

  it('hides the new-push divider while filtering by same IP and restores it when cleared', () => {
    mocks.highlightSameIpPushes = true;
    const pushes: PushItem[] = [
      makePush(1, { userId: 'alice', ipDatetime: '1.2.3.4 12/28 08:01' }),
      makePush(2, { userId: 'bob', ipDatetime: '5.6.7.8 12/28 08:02' }),
      makePush(3, { userId: 'carol', ipDatetime: '1.2.3.4 12/28 08:03' }),
    ];
    const article = makeArticle(pushes);
    const view = renderReader({
      article,
      initialJump: {
        board: article.board,
        articleId: article.id,
        kind: 'unread',
        baselineFloor: 1,
        nonce: 7,
      },
    });
    expect(view.container.querySelector('#minptt-new-pushes-divider')).not.toBeNull();

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-same-ip-badge-1"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-filter-ip-chip"]')).not.toBeNull();
    expect(view.container.querySelector('#minptt-new-pushes-divider')).toBeNull();

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="push-filter-ip-chip"]')!.click();
    });
    expect(view.container.querySelector('#minptt-new-pushes-divider')).not.toBeNull();
    view.unmount();
  });

  it('waits to consume initialJump while loading a stale snapshot missing the target floor', () => {
    const stalePushes: PushItem[] = [
      makePush(1, { userId: 'alice' }),
      makePush(2, { userId: 'bob' }),
    ];
    const freshPushes: PushItem[] = [
      ...stalePushes,
      makePush(3, { userId: 'carol' }),
    ];
    const staleArticle = makeArticle(stalePushes, { id: 'M.1798372886.A.E99' });
    const freshArticle = makeArticle(freshPushes, { id: 'M.1798372886.A.E99' });
    const onConsume = vi.fn();
    const jump = {
      board: staleArticle.board,
      articleId: staleArticle.id,
      kind: 'unread' as const,
      baselineFloor: 2,
      nonce: 42,
    };

    const view = renderReader({
      article: staleArticle,
      loading: true,
      initialJump: jump,
      onConsumeInitialJump: onConsume,
    });
    expect(onConsume).not.toHaveBeenCalled();

    view.rerender({
      article: freshArticle,
      loading: false,
      initialJump: jump,
      onConsumeInitialJump: onConsume,
    });
    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(onConsume).toHaveBeenCalledWith(42);
    expect(view.container.querySelector('#minptt-new-pushes-divider')).not.toBeNull();
    view.unmount();
  });

  it('supports in-article content & push-ID search, shortcuts, marks, board-mode hint, LIFO back, and auto-clear (#95)', () => {
    clearAllSearchHistory();
    const setInput = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const pushes: PushItem[] = [
      makePush(1, { userId: 'Alice', content: '推一個 Pixel 好用' }),
      makePush(2, {
        userId: 'bob',
        segments: [
          { type: 'text', text: '參考 ' },
          { type: 'floorRef', floor: 1, raw: '>>1' },
          { type: 'text', text: ' 的 Pixel' },
        ],
        content: '參考 >>1 的 Pixel',
      }),
      makePush(3, { userId: 'ALICE', content: '再推一次' }),
    ];
    const article = makeArticle(pushes, {
      id: 'M.1798372886.A.S95',
      hasAnsiArt: true,
      lines: [
        {
          segments: [
            { type: 'text', text: '正文介紹 ' },
            { type: 'link', label: 'Pixel 官網', url: 'https://store.google.com' },
          ],
        },
      ],
    });

    const view = renderReader({ article });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();

    // `/` ignored when a dialog is open.
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.appendChild(dlg);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();
    dlg.remove();

    // `/` opens search bar & shows Board Mode hint because hasAnsiArt=true.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).not.toBeNull();
    const hint = view.container.querySelector('[data-testid="reader-search-boardmode-hint"]')!;
    expect(hint).not.toBeNull();
    act(() => {
      hint.querySelector('button')!.click();
    });
    expect(view.container.querySelector('[data-testid="reader-search-boardmode-hint"]')).toBeNull();

    // Shift+Enter on brand-new query BEFORE debounce jumps straight to last match (3 / 3).
    const input = view.container.querySelector<HTMLInputElement>('[data-testid="reader-search-input"]')!;
    act(() => setInput(input, 'pixel'));
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('3 / 3');
    // Preserves <a> and <button data-testid="floor-ref-1"> alongside <mark>.
    expect(
      view.container.querySelector('a[href^="https://store.google.com"] mark.reader-search-mark'),
    ).not.toBeNull();
    expect(view.container.querySelector('[data-testid="floor-ref-1"]')).not.toBeNull();
    expect(view.container.querySelectorAll('mark[data-reader-search-mark="active"]')).toHaveLength(1);

    // Next wraps 3 / 3 -> 1 / 3.
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-next"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('1 / 3');

    // Nonexistent query -> 0 / 0 after 150ms debounce.
    act(() => setInput(input, 'zzz_no_match'));
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('0 / 0');

    // Switch to push-ID mode, test suggestions, 凸顯, and 只看 (case-insensitive).
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-clear"]')!.click();
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-mode-user"]')!.click();
    });
    act(() => setInput(input, 'ali'));
    const suggestion = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="reader-search-user-suggestion"]',
    )!;
    expect(suggestion.textContent?.trim()).toBe('Alice');
    act(() => suggestion.click());
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('1 / 2');
    // Duplicate push-highlight-bar stays hidden while reader search user mode is active.
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();

    // Toggle to 只看 (filter mode) -> 2 則, only 2 pushes rendered.
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-user-filter"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('2 則');
    expect(view.container.querySelectorAll('#minptt-floor-1, #minptt-floor-2, #minptt-floor-3')).toHaveLength(2);

    // Clear input -> reader history chips visible; clicking `pixel` content chip from user filter clears filter & finds all 3 matches.
    act(() => {
      recordReaderSearch('pixel', 'content', 9000);
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-clear"]')!.click();
    });
    const historyChips = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>('[data-testid="reader-search-history-chip"]'),
    );
    const pixelChip = historyChips.find((b) => b.textContent?.includes('pixel'))!;
    act(() => pixelChip.click());
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('1 / 3');

    // Escape closes bar.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();

    // Re-open via More sheet button, then verify LIFO dispatchBackButton closes bar and auto-clears on isVisible=false.
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-header-more"]')!.click();
    });
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="reader-more-search-article"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).not.toBeNull();
    let backHandled = false;
    act(() => {
      backHandled = dispatchBackButton();
    });
    expect(backHandled).toBe(true);
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();

    // Auto-clear on article switch and on isVisible=false.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).not.toBeNull();
    view.rerender({ isVisible: false });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();

    view.rerender({ isVisible: true });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).not.toBeNull();
    view.rerender({ article: makeArticle([], { id: 'M.1798372886.A.S96', aid: '#1eEnhTst2' }) });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();

    view.unmount();
    clearAllSearchHistory();
  });

  it('preserves pre-existing manual highlightUserId when opening and closing content search (#95)', () => {
    clearAllSearchHistory();
    const article = makeArticle([
      makePush(1, { userId: 'bob', content: 'hello world' }),
      makePush(2, { userId: 'carol', content: 'hello again' }),
    ]);
    const view = renderReader({ article });

    // Open push user sheet on bob and enable 凸顯.
    const bobBtn = findButtonByText(view.container, 'bob')!;
    act(() => bobBtn.click());
    const highlightBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('凸顯'),
    )!;
    act(() => highlightBtn.click());
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).not.toBeNull();

    // Open content search, close via Escape -> bob's manual highlight bar stays intact.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
    });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-close"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');

    // Switching to 推文 ID with empty input keeps bob's manual bar visible (P1 #1d),
    // clicking an absent history user does not wipe bob (P1 #1b),
    // selecting alice overrides temporarily and single Back press closes bar + restores bob (P1 #1c & #4).
    const setInput = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    act(() => {
      recordReaderSearch('nobody', 'user', 5000);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-mode-user"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');
    const nobodyChip = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>('[data-testid="reader-search-history-chip"]'),
    ).find((b) => b.textContent?.includes('nobody'))!;
    act(() => nobodyChip.click());
    expect(view.container.querySelector('[data-testid="reader-search-count"]')?.textContent).toBe('0 / 0');
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');

    const input = view.container.querySelector<HTMLInputElement>('[data-testid="reader-search-input"]')!;
    act(() => setInput(input, 'carol'));
    act(() => {
      input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    // Single-match user disables ↑/↓ (P2 #6b) and hides duplicate push-highlight-bar.
    expect(
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-next"]')?.disabled,
    ).toBe(true);
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();

    // Escape inside search input yields to open [role="dialog"] (P1 #3).
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.appendChild(dlg);
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).not.toBeNull();
    dlg.remove();

    // Single Android Back closes bar and restores bob's manual highlight (P1 #4 + #1c).
    let handled = false;
    act(() => {
      handled = dispatchBackButton();
    });
    expect(handled).toBe(true);
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');

    // R2 P1 #1: Tapping a push filter tab (推) while 推文 ID 凸顯 is owned preserves ownership.
    // R2 P1 #2: Clearing input restores manual bob, and Back STILL closes search bar before clearing bob.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
    });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-mode-user"]')!.click();
    });
    const input2 = view.container.querySelector<HTMLInputElement>('[data-testid="reader-search-input"]')!;
    act(() => setInput(input2, 'carol'));
    act(() => {
      input2.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const pushTab = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.trim().startsWith('推'),
    )!;
    act(() => pushTab.click());
    expect(view.container.querySelector('[data-testid="reader-search-user-filter"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')).toBeNull();

    // Clear search -> bob restored, bar remains open; first Back closes bar, bob remains highlighted.
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-clear"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');

    // R3 P2 #1: Switch carol to 只看 while bob is stashed, tap 推 tab -> bob's manual highlight restored.
    act(() => setInput(input2, 'carol'));
    act(() => {
      input2.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-search-user-filter"]')!.click();
    });
    act(() => pushTab.click());
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');

    // R3 P2 #4: Escape while IME is composing does NOT close ArticleSearchBar.
    const imeEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    Object.defineProperty(imeEsc, 'isComposing', { value: true });
    act(() => {
      input2.dispatchEvent(imeEsc);
    });
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).not.toBeNull();

    // First Back closes bar, bob remains highlighted.
    handled = false;
    act(() => {
      handled = dispatchBackButton();
    });
    expect(handled).toBe(true);
    expect(view.container.querySelector('[data-testid="reader-search-bar"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="push-highlight-bar"]')?.textContent).toContain('bob');

    view.unmount();
    clearAllSearchHistory();
  });

  it('uses slightly tighter single PushRow spacing (#81), enlarges collapsed image cards with long-press expand-all (#80), and shows blocked-board banner (#79)', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        blockedBoards: ['C_Chat'],
        settings: { autoLoadImages: false },
      }),
    );
    const onRefresh = vi.fn();
    const article = makeArticle(
      [
        makePush(1, {
          userId: 'alice',
          segments: [
            { type: 'text', text: '支援 ' },
            {
              type: 'image',
              url: 'https://i.imgur.com/push1.jpg',
              originalUrl: 'https://i.imgur.com/push1.jpg',
            },
          ],
        }),
      ],
      {
        id: 'M.1798372886.A.B80',
        board: 'C_Chat',
        lines: [
          {
            segments: [
              {
                type: 'image',
                url: 'https://i.imgur.com/body1.jpg',
                originalUrl: 'https://i.imgur.com/body1.jpg',
              },
            ],
          },
          {
            segments: [
              {
                type: 'image',
                url: 'https://i.imgur.com/body2.jpg',
                originalUrl: 'https://i.imgur.com/body2.jpg',
              },
            ],
          },
        ],
      },
    );

    const view = renderReader({ article, onRefresh, refreshResetSeq: 0 });

    // Balanced unified push spacing (Option A: py-2, pt-1.5, mt-1; neither py-1.5 nor py-2.5).
    const floor1 = view.container.querySelector<HTMLElement>('#minptt-floor-1')!;
    expect(floor1.className).toContain('py-2');
    expect(floor1.className).not.toContain('py-1.5');
    expect(floor1.className).not.toContain('py-2.5');

    // #79: non-blocking blocked-board banner with unblock button.
    expect(view.container.querySelector('[data-testid="reader-blocked-board-banner"]')).not.toBeNull();
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-blocked-board-unblock"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="reader-blocked-board-banner"]')).toBeNull();

    // #80: NO extra header banner; collapsed image buttons are >= 44px with inline 長按全開 hint.
    expect(view.container.querySelector('[data-testid="reader-expand-all-images"]')).toBeNull();
    const imgBtns = view.container.querySelectorAll<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]');
    expect(imgBtns).toHaveLength(3);
    expect(imgBtns[0].className).toContain('min-h-[2.75rem]');
    expect(imgBtns[0].className).toContain('w-full');
    expect(imgBtns[0].className).toContain('@[30rem]/reader:w-auto');
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-all-hint"]')).toHaveLength(3);

    // Manually expanding 1 image keeps 長按全開 on remaining 2; expanding 2nd hides hint on final 1.
    act(() => imgBtns[0].click());
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(2);
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-all-hint"]')).toHaveLength(2);
    act(() => {
      view.container.querySelectorAll<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')[0].click();
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-all-hint"]')).toHaveLength(0);

    // Refresh resets all manually expanded images back to 3 collapsed with hints.
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-header-more"]')!.click();
    });
    const refreshItem = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('重新整理推文'),
    )!;
    act(() => refreshItem.click());
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(3);

    // Right-click (contextmenu) any collapsed button expands all temporarily + shows toast with 收合 without mutating autoLoadImages.
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!
        .click();
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(2);
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(0);
    const collapseToastBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="reader-collapse-images-toast-btn"]',
    )!;
    expect(collapseToastBtn).not.toBeNull();
    expect(JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}').settings.autoLoadImages).toBe(false);

    // ArticleMoreSheet also exposes 收合本次展開的圖片 while expanded.
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="reader-header-more"]')!.click();
    });
    const moreCollapse = document.querySelector<HTMLButtonElement>(
      '[data-testid="article-more-collapse-images"]',
    )!;
    expect(moreCollapse).not.toBeNull();
    // Clicking it collapses ALL images (including previously manually expanded body1.jpg).
    act(() => moreCollapse.click());
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(3);

    // Re-expand all -> toast 收合 also collapses all.
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(0);
    act(() => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="reader-collapse-images-toast-btn"]')!
        .click();
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(3);

    // External refreshResetSeq (e.g. desktop `r` shortcut) resets expansion.
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(0);
    view.rerender({ article, onRefresh, refreshResetSeq: 1 });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(3);

    // Inline error retry resets expansion.
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    view.rerender({ article, onRefresh, refreshResetSeq: 1, error: '暫時連線失敗' });
    const retryBtn = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '重試',
    )!;
    act(() => retryBtn.click());
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(3);

    // Switch article with identical URLs -> resets expansion cleanly.
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    view.rerender({ article: { ...article, id: 'M.1798372886.A.B81' }, onRefresh, refreshResetSeq: 1, error: null });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(3);

    // Unsafe/invalid image URLs do not count toward 長按全開 (1 valid + 1 unsafe -> no hint).
    view.rerender({
      article: {
        ...article,
        id: 'M.1798372886.A.B82',
        lines: [
          {
            segments: [
              { type: 'image', url: 'javascript:alert(1)', originalUrl: 'javascript:alert(1)' },
            ],
          },
        ],
      },
      onRefresh,
      refreshResetSeq: 1,
      error: null,
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-all-hint"]')).toHaveLength(0);

    // Inline-reply image under a deleted tombstone push IS counted (1 body + 1 tombstone inline reply = 2 -> hint shown).
    view.rerender({
      article: makeArticle(
        [
          makePush(1, {
            isDeleted: true,
            segments: [{ type: 'image', url: 'https://i.imgur.com/deleted.jpg', originalUrl: 'https://i.imgur.com/deleted.jpg' }],
            inlineReplies: [
              {
                userId: 'op',
                segments: [{ type: 'image', url: 'https://i.imgur.com/reply.jpg', originalUrl: 'https://i.imgur.com/reply.jpg' }],
              } as never,
            ],
          }),
        ],
        {
          id: 'M.1798372886.A.B83',
          board: 'C_Chat',
          lines: [
            {
              segments: [
                { type: 'image', url: 'https://i.imgur.com/body-valid.jpg', originalUrl: 'https://i.imgur.com/body-valid.jpg' },
              ],
            },
          ],
        },
      ),
      onRefresh,
      refreshResetSeq: 1,
      error: null,
    });
    expect(view.container.querySelectorAll('[data-testid="auto-image-expand-all-hint"]')).toHaveLength(2);

    view.unmount();
  });

  it('touch long-press on a collapsed image button expands all and suppresses trailing ghost click onto img (#80)', () => {
    vi.useFakeTimers();
    try {
      window.localStorage.setItem(
        'minptt_state_v1',
        JSON.stringify({ settings: { autoLoadImages: false } }),
      );
      const article = makeArticle([], {
        id: 'M.1798372886.A.B84',
        board: 'C_Chat',
        media: [
          { url: 'https://i.imgur.com/t1.jpg', originalUrl: 'https://i.imgur.com/t1.jpg', type: 'image' } as never,
          { url: 'https://i.imgur.com/t2.jpg', originalUrl: 'https://i.imgur.com/t2.jpg', type: 'image' } as never,
        ],
        lines: [
          { segments: [{ type: 'image', url: 'https://i.imgur.com/t1.jpg', originalUrl: 'https://i.imgur.com/t1.jpg' }] },
          { segments: [{ type: 'image', url: 'https://i.imgur.com/t2.jpg', originalUrl: 'https://i.imgur.com/t2.jpg' }] },
        ],
      });
      const view = renderReader({ article });
      const btn = view.container.querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!;
      const touchStart = new Event('touchstart', { bubbles: true, cancelable: true });
      Object.defineProperty(touchStart, 'touches', { value: [{ clientX: 50, clientY: 50 }] });
      act(() => {
        btn.dispatchEvent(touchStart);
        vi.advanceTimersByTime(500);
      });
      expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(0);
      expect(document.querySelector('[data-testid="reader-expand-all-images-toast"]')).not.toBeNull();

      // Confirm `touchstart` bubbled into `scrollEl`, then simulate a 2nd-finger touchstart (must NOT
      // drop the pending lift listener) and final finger lift on the detached `btn` after >2s.
      expect(btn.isConnected).toBe(false);
      const scrollEl = Array.from(view.container.querySelectorAll<HTMLElement>('div')).find(
        (d) => d.style.overflowAnchor === 'none',
      )!;
      expect(scrollEl).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(1_000);
        const secondFinger = new Event('touchstart', { bubbles: true, cancelable: true });
        Object.defineProperty(secondFinger, 'touches', {
          value: [{ clientX: 50, clientY: 50 }, { clientX: 120, clientY: 120 }],
        });
        window.dispatchEvent(secondFinger);
        vi.advanceTimersByTime(1_500);
        const touchEnd = new Event('touchend', { bubbles: true, cancelable: true });
        Object.defineProperty(touchEnd, 'touches', { value: [] });
        btn.dispatchEvent(touchEnd);
      });
      // Trailing synthetic click on expanded lightbox trigger must still be suppressed.
      const lightboxBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="檢視圖片"]')!;
      expect(lightboxBtn).not.toBeNull();
      act(() => lightboxBtn.click());
      expect(document.querySelector('[aria-label="關閉圖片預覽"]')).toBeNull();

      // Verify `touchActiveRef`/`userInteractingRef` was released on detached lift:
      // an above-viewport image finishing load must compensate `scrollEl.scrollTop` (400 -> 600).
      Object.defineProperty(scrollEl, 'scrollHeight', { value: 3000, configurable: true });
      Object.defineProperty(scrollEl, 'clientHeight', { value: 800, configurable: true });
      scrollEl.scrollTop = 400;
      const firstImg = view.container.querySelector<HTMLImageElement>('img')!;
      expect(firstImg).not.toBeNull();
      const wrapper = firstImg.closest<HTMLElement>('div.my-2')!;
      expect(wrapper).not.toBeNull();
      vi.spyOn(scrollEl, 'getBoundingClientRect').mockReturnValue({
        top: 0, bottom: 800, left: 0, right: 390, width: 390, height: 800, x: 0, y: 0, toJSON: () => {},
      });
      vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
        top: -400, bottom: -200, left: 0, right: 390, width: 390, height: 200, x: 0, y: -400, toJSON: () => {},
      });
      Object.defineProperty(firstImg, 'naturalWidth', { value: 400, configurable: true });
      Object.defineProperty(firstImg, 'naturalHeight', { value: 200, configurable: true });
      act(() => {
        firstImg.dispatchEvent(new Event('load'));
      });
      expect(scrollEl.scrollTop).toBe(600);

      // Advance past ghost-click window, collapse via More sheet, then verify `img1` (which
      // initiated the long-press) is NOT stuck with stale `longPressFiredRef` on subsequent taps/clicks.
      act(() => vi.advanceTimersByTime(600));
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="reader-header-more"]')!.click();
      });
      act(() => {
        document.querySelector<HTMLButtonElement>('[data-testid="article-more-collapse-images"]')!.click();
      });
      const remounted = view.container.querySelectorAll<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]');
      expect(remounted).toHaveLength(2);
      // Expand img2 first so img1 drops to disabled (`canExpandAll = false`), then pure-touch tap img1.
      act(() => remounted[1].click());
      expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(1);
      const img1Again = view.container.querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!;
      const tapStart = new Event('touchstart', { bubbles: true, cancelable: true });
      Object.defineProperty(tapStart, 'touches', { value: [{ clientX: 50, clientY: 50 }] });
      const tapEnd = new Event('touchend', { bubbles: true, cancelable: true });
      Object.defineProperty(tapEnd, 'touches', { value: [] });
      act(() => {
        img1Again.dispatchEvent(tapStart);
        img1Again.dispatchEvent(tapEnd);
        img1Again.click();
      });
      expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(0);

      // Refresh to collapse again, then right-click img1 directly (no touchstart) -> expands all immediately.
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="reader-header-more"]')!.click();
      });
      act(() => {
        Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
          .find((b) => b.textContent?.includes('重新整理推文'))!
          .click();
      });
      const img1Fresh = view.container.querySelector<HTMLButtonElement>('[data-testid="auto-image-expand-btn"]')!;
      act(() => {
        img1Fresh.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      expect(view.container.querySelectorAll('[data-testid="auto-image-expand-btn"]')).toHaveLength(0);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

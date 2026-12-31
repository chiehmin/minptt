// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllBackHandlers } from '../../lib/backButton';
import { getTrackedThreadKey } from '../../lib/trackedThreads';
import {
  TRACKED_AUTO_ACTIVE_WINDOW_MS,
  trackedThreadsStore,
} from '../../lib/trackedThreadsStore';
import { TrackedThreadsView } from './TrackedThreadsView';

vi.mock('../../native/pttNative', () => ({
  isNativeApp: () => true,
  openExternalUrl: vi.fn(),
}));

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => false,
  shouldUseDemoSnapshot: () => false,
}));

vi.mock('../../api/pttApi', () => ({
  fetchArticleDetail: vi.fn(async () => ({
    id: 'M.1.A.001',
    board: 'MobileComm',
    aid: '#1hC7IIek',
    author: 'op',
    authorId: 'op',
    title: '測試文',
    category: '討論',
    cleanTitle: '測試文',
    date: '12/29',
    url: 'https://www.ptt.cc/bbs/MobileComm/M.1.A.001.html',
    lines: [],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
  })),
  fetchTrackedArticleHtml: vi.fn(),
  getNativePollingHtmlStamp: () => null,
  pollArticlePushesOnce: vi.fn(async () => ({ status: 'idle' as const })),
  probeArticleLongPollOnce: vi.fn(async () => ({ status: 'idle' as const })),
  hasNativePollingSession: () => true,
}));

let container: HTMLDivElement;
let root: Root;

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

beforeEach(() => {
  const mem = createMemoryStorage();
  vi.stubGlobal('localStorage', mem);
  Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
  clearAllBackHandlers();
  trackedThreadsStore.resetForTests();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe('TrackedThreadsView', () => {
  it('renders empty state when no tracked threads exist', () => {
    act(() => {
      root.render(
        <TrackedThreadsView
          ownerKey="alice"
          over18Confirmed={true}
          onOpenArticle={vi.fn()}
        />,
      );
    });
    expect(container.querySelector('[data-testid="tracked-threads-empty"]')).not.toBeNull();
  });

  it('supports unread/reply/my-last-floor jump actions, filtering, and action sheet mutations', () => {
    const checkSpy = vi
      .spyOn(trackedThreadsStore, 'checkForUpdates')
      .mockResolvedValue({ checkedCount: 0, updatedCount: 0, skippedByCooldown: true });
    try {
    const now = Date.now();
    // Pre-populate recently checked so mount auto-check skips
    trackedThreadsStore.upsert('alice', {
      board: 'MobileComm',
      articleId: 'M.1.A.001',
      title: '討論串 A',
      author: 'opA',
      source: 'auto_push',
      lastSeenFloor: 10,
      latestKnownFloor: 15,
      myFloors: [8, 10],
      now,
    });
    // Seed mention + recent lastCheckedAt
    const raw = JSON.parse(window.localStorage.getItem('minptt_tracked_threads_v1') || '{}');
    raw.byOwner.alice.threads[0].hasReplyToMe = true;
    raw.byOwner.alice.threads[0].firstReplyFloor = 13;
    raw.byOwner.alice.threads[0].hasOpReply = true;
    raw.byOwner.alice.threads[0].firstOpReplyFloor = 14;
    raw.byOwner.alice.threads[0].lastCheckedAt = now;
    window.localStorage.setItem('minptt_tracked_threads_v1', JSON.stringify(raw));
    trackedThreadsStore.resetForTests();

    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.2.A.002',
      title: '討論串 B（已發）',
      author: 'alice',
      source: 'auto_post',
      lastSeenFloor: 3,
      latestKnownFloor: 3,
      now: now - 5000,
    });

    const onOpen = vi.fn();
    act(() => {
      root.render(
        <TrackedThreadsView
          ownerKey="alice"
          over18Confirmed={true}
          onOpenArticle={onOpen}
        />,
      );
    });

    const keyA = getTrackedThreadKey('MobileComm', 'M.1.A.001');
    const keyB = getTrackedThreadKey('Test', 'M.2.A.002');
    const pillA = container.querySelector<HTMLSpanElement>(`[data-testid="tracked-unread-pill-${keyA}"]`)!;
    expect(pillA.textContent).toBe('+5');
    // Soft tinted rose pill (no glaring solid bg-rose-500)
    const pillATokens = pillA.className.split(/\s+/);
    expect(pillATokens).toContain('bg-rose-500/18');
    expect(pillATokens).toContain('text-rose-300');
    expect(pillATokens).not.toContain('bg-rose-500');

    // Click reply badge -> jumps directly to firstReplyFloor (13F)
    act(() => {
      container.querySelector<HTMLButtonElement>(`[data-testid="tracked-reply-badge-${keyA}"]`)!.click();
    });
    expect(onOpen).toHaveBeenLastCalledWith(
      'MobileComm',
      'M.1.A.001',
      { title: '討論串 A', author: 'opA', date: '' },
      { kind: 'floor', floor: 13 },
    );

    // Click my-last badge -> jumps directly to 10F
    act(() => {
      container.querySelector<HTMLButtonElement>(`[data-testid="tracked-my-last-${keyA}"]`)!.click();
    });
    expect(onOpen).toHaveBeenLastCalledWith(
      'MobileComm',
      'M.1.A.001',
      { title: '討論串 A', author: 'opA', date: '' },
      { kind: 'floor', floor: 10 },
    );

    // Keyboard Enter/Space on an inner button must NOT trigger row onOpen
    onOpen.mockClear();
    const myLastBtn = container.querySelector<HTMLButtonElement>(`[data-testid="tracked-my-last-${keyA}"]`)!;
    act(() => {
      myLastBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(onOpen).not.toHaveBeenCalled();

    // Click row body -> jumps to unread baselineFloor (10)
    act(() => {
      container.querySelector<HTMLDivElement>(`[data-testid="tracked-row-${keyA}"]`)!.click();
    });
    expect(onOpen).toHaveBeenLastCalledWith(
      'MobileComm',
      'M.1.A.001',
      { title: '討論串 A', author: 'opA', date: '' },
      { kind: 'unread', baselineFloor: 10 },
    );

    // Filter to unread hides B
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="tracked-filter-unread"]')!.click();
    });
    expect(container.querySelector(`[data-testid="tracked-row-${keyB}"]`)).toBeNull();

    // Open action sheet; already-prevented Escape leaves it open; unprevented Escape closes it
    act(() => {
      container.querySelector<HTMLButtonElement>(`[data-testid="tracked-actions-btn-${keyA}"]`)!.click();
    });
    expect(container.querySelector('[data-testid="tracked-thread-action-sheet"]')).not.toBeNull();
    const preventedEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    preventedEsc.preventDefault();
    act(() => {
      window.dispatchEvent(preventedEsc);
    });
    expect(container.querySelector('[data-testid="tracked-thread-action-sheet"]')).not.toBeNull();
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="tracked-action-remove"]')!.click();
    });
    expect(trackedThreadsStore.isTracked('alice', 'MobileComm', 'M.1.A.001')).toBe(false);
    } finally {
      checkSpy.mockRestore();
    }
  });

  it('displays progressive check status, shows inactive/muted footer button on all filter, and surfaces rate-limit toast', async () => {
    const now = Date.now();
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.901.A.001',
      title: '活躍串',
      author: 'op',
      source: 'manual',
      now,
    });
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.902.A.001',
      title: '已靜音串',
      author: 'op',
      source: 'manual',
      now,
    });
    trackedThreadsStore.toggleMuted('alice', 'Test', 'M.902.A.001', now);
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.903.A.001',
      title: '十天前冷文',
      author: 'op',
      source: 'manual',
      now: now - TRACKED_AUTO_ACTIVE_WINDOW_MS - 3 * 24 * 3600_000,
    });

    const onNotify = vi.fn();
    let resolveInactive!: (v: { checkedCount: number; updatedCount: number; skippedByCooldown: boolean; rateLimited?: boolean }) => void;
    const checkSpy = vi
      .spyOn(trackedThreadsStore, 'checkForUpdates')
      .mockImplementationOnce(async () => ({ checkedCount: 0, updatedCount: 0, skippedByCooldown: true }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInactive = resolve;
          }),
      );
    const origGetSnapshot = trackedThreadsStore.getSnapshot.bind(trackedThreadsStore);
    const snapSpy = vi.spyOn(trackedThreadsStore, 'getSnapshot');
    let overrideProgress: { done: number; total: number; phase: 'checking' | 'tail' } | null = null;
    let overrideChecking = false;
    let cachedBase: ReturnType<typeof origGetSnapshot> | null = null;
    let cachedOverride: ReturnType<typeof origGetSnapshot> | null = null;
    snapSpy.mockImplementation((owner) => {
      const base = origGetSnapshot(owner);
      if (!overrideChecking) return base;
      if (cachedBase === base && cachedOverride && cachedOverride.progress === overrideProgress) {
        return cachedOverride;
      }
      cachedBase = base;
      cachedOverride = { ...base, checking: true, checkingManual: true, progress: overrideProgress };
      return cachedOverride;
    });

    try {
      act(() => {
        root.render(
          <TrackedThreadsView
            ownerKey="alice"
            over18Confirmed={true}
            onOpenArticle={vi.fn()}
            onNotify={onNotify}
          />,
        );
      });

      const inactiveBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="tracked-check-inactive-btn"]',
      );
      expect(inactiveBtn?.textContent).toContain('檢查較舊／已靜音（2 篇）');

      // Hidden when switching away from `all` filter
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="tracked-filter-auto_post"]')!.click();
      });
      expect(container.querySelector('[data-testid="tracked-check-inactive-btn"]')).toBeNull();
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="tracked-filter-all"]')!.click();
      });

      // Stage A & Stage B progress labels + disabled button while checkingManual
      overrideChecking = true;
      overrideProgress = { done: 3, total: 10, phase: 'checking' };
      act(() => {
        root.render(
          <TrackedThreadsView
            ownerKey="alice"
            over18Confirmed={true}
            onOpenArticle={vi.fn()}
            onNotify={onNotify}
          />,
        );
      });
      expect(container.querySelector('[data-testid="tracked-check-status"]')?.textContent).toBe(
        '檢查中 3/10…',
      );
      expect(
        container.querySelector<HTMLButtonElement>('[data-testid="tracked-check-inactive-btn"]')?.disabled,
      ).toBe(true);

      overrideProgress = { done: 10, total: 10, phase: 'tail' };
      act(() => {
        root.render(
          <TrackedThreadsView
            ownerKey="alice"
            over18Confirmed={true}
            onOpenArticle={vi.fn()}
            onNotify={onNotify}
          />,
        );
      });
      expect(container.querySelector('[data-testid="tracked-check-status"]')?.textContent).toBe(
        '同步即時推文…',
      );

      // Re-enable, click inactive check button, and verify rateLimited toast
      overrideChecking = false;
      overrideProgress = null;
      act(() => {
        root.render(
          <TrackedThreadsView
            ownerKey="alice"
            over18Confirmed={true}
            onOpenArticle={vi.fn()}
            onNotify={onNotify}
          />,
        );
      });
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="tracked-check-inactive-btn"]')!
          .click();
      });
      expect(checkSpy).toHaveBeenLastCalledWith(
        'alice',
        expect.objectContaining({ force: true, scope: 'inactive' }),
      );
      await act(async () => {
        resolveInactive({
          checkedCount: 0,
          updatedCount: 0,
          skippedByCooldown: false,
          rateLimited: true,
        });
        await Promise.resolve();
      });
      expect(onNotify).toHaveBeenCalledWith('err', expect.stringContaining('限流'));
    } finally {
      snapSpy.mockRestore();
      checkSpy.mockRestore();
    }
  });
});

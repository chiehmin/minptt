// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail } from '../../shared/types';
import { pttHttpCircuit } from '../../shared/pttHttpCircuit';
import { useLiveArticlePolling } from './useLiveArticlePolling';
import { useLongPress } from '../hooks/useLongPress';

const pollMock = vi.fn();

vi.mock('../api/pttApi', () => ({
  pollArticlePushesOnce: (...args: unknown[]) => pollMock(...args),
}));

vi.mock('../lib/demoMode', () => ({
  isDemoMode: () => false,
}));

function makeDetail(): ArticleDetail {
  return {
    board: 'Gossiping',
    id: 'M.1798600000.A.001',
    aid: '#1dX00001',
    title: '[問卦] 測試',
    category: '問卦',
    cleanTitle: '測試',
    author: 'op',
    authorId: 'op',
    date: 'Wed Dec 30 12:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1798600000.A.001.html',
    lines: [],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    hasAnsiArt: false,
    requiresOver18: false,
  };
}

describe('v0.5.3 live polling and long-press stability regressions', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    pollMock.mockReset();
    pttHttpCircuit.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('backs off instead of spinning every 1s when refetch loadArticle fails (returns false) or rejects with external AbortError (A-1, A-10)', async () => {
    pollMock.mockResolvedValue({ status: 'refetch' });
    const loadArticle = vi.fn(async () => false);
    const detailRef = { current: makeDetail() };
    const bgAbortRef = { current: null };

    function Harness() {
      useLiveArticlePolling({
        liveModeActive: true,
        selectedArticle: { board: 'Gossiping', id: 'M.1798600000.A.001' },
        isSelectedArticleLoaded: true,
        showArticleReader: true,
        settings: { over18Confirmed: true },
        articleBgPollAbortRef: bgAbortRef,
        articleDetailRef: detailRef,
        applyPolledPushDelta: () => ({ needsRefetch: false }),
        loadArticle,
      });
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<Harness />));

    // Flush initial poll + loadArticle(false)
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadArticle).toHaveBeenCalledTimes(1);

    // At +1s (old buggy interval), must NOT have refetched again because error backoff is 2.5s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(loadArticle).toHaveBeenCalledTimes(1);

    // After 2.5s total, 2nd attempt fires and next backoff grows to 5s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(loadArticle).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(loadArticle).toHaveBeenCalledTimes(2);

    // External AbortError (while ctrl.signal is NOT aborted) must also back off (no 0ms spin)
    const abortErr = new DOMException('Proxy aborted', 'AbortError');
    pollMock.mockRejectedValue(abortErr);
    const callsBeforeAbort = pollMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    expect(pollMock.mock.calls.length).toBe(callsBeforeAbort + 1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(pollMock.mock.calls.length).toBe(callsBeforeAbort + 1);

    act(() => root.unmount());
  });

  it('escalates backoff when updated + needsRefetch loadArticle repeatedly returns false', async () => {
    pollMock.mockResolvedValue({ status: 'updated', pushes: [] });
    const loadArticle = vi.fn(async () => false);
    const detailRef = { current: makeDetail() };
    const bgAbortRef = { current: null };

    function Harness() {
      useLiveArticlePolling({
        liveModeActive: true,
        selectedArticle: { board: 'Gossiping', id: 'M.1798600000.A.001' },
        isSelectedArticleLoaded: true,
        showArticleReader: true,
        settings: { over18Confirmed: true },
        articleBgPollAbortRef: bgAbortRef,
        articleDetailRef: detailRef,
        applyPolledPushDelta: () => ({ needsRefetch: true }),
        loadArticle,
      });
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<Harness />));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadArticle).toHaveBeenCalledTimes(1);

    // 1st backoff: 2.5s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_600);
    });
    expect(loadArticle).toHaveBeenCalledTimes(2);

    // 2nd backoff must escalate to 5s (not stay pinned at 2.5s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(loadArticle).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_200);
    });
    expect(loadArticle).toHaveBeenCalledTimes(3);

    act(() => root.unmount());
  });

  it('ignores touch contextmenu when handleTouchContextMenu is false while keeping touch timer intact (A-6)', async () => {
    const onOpen = vi.fn();
    function Harness() {
      const lp = useLongPress({
        delayMs: 450,
        moveThresholdPx: 10,
        handleTouchContextMenu: false,
        onOpen,
      });
      return (
        <button
          type="button"
          data-testid="row"
          onTouchStart={lp.onTouchStart}
          onTouchMove={lp.onTouchMove}
          onTouchEnd={lp.onTouchEnd}
          onTouchCancel={lp.onTouchCancel}
          onContextMenu={lp.onContextMenu}
        >
          row
        </button>
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<Harness />));
    const btn = container.querySelector('[data-testid="row"]') as HTMLButtonElement;

    act(() => {
      btn.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [{ clientX: 10, clientY: 10 } as Touch] }));
    });
    act(() => {
      vi.advanceTimersByTime(400);
      btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    // Must NOT fall through to 'contextmenu' (which bypasses ghost-click guard)
    expect(onOpen).not.toHaveBeenCalled();

    // 50ms later, the guarded touch timer fires with source 'touch'
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('touch');

    act(() => root.unmount());
  });

  it('handles timeout x2 refetch, idle x3 refetch, 429 circuit trip, updated without refetch, and visibilitychange pause/resume', async () => {
    const loadArticle = vi.fn(async () => true);
    const applyDelta = vi.fn(() => ({ needsRefetch: false }));
    const detailRef = { current: makeDetail() };
    const bgAbortRef = { current: new AbortController() };

    pollMock
      .mockResolvedValueOnce({ status: 'updated', pushes: [] })
      .mockResolvedValueOnce({ status: 'timeout' })
      .mockResolvedValueOnce({ status: 'timeout' })
      .mockResolvedValueOnce({ status: 'idle' })
      .mockResolvedValueOnce({ status: 'idle' })
      .mockResolvedValueOnce({ status: 'idle' })
      .mockResolvedValueOnce({ status: 'error', httpStatus: 429 })
      .mockResolvedValue({ status: 'updated', pushes: [] });

    function Harness() {
      useLiveArticlePolling({
        liveModeActive: true,
        selectedArticle: { board: 'Gossiping', id: 'M.1798600000.A.001' },
        isSelectedArticleLoaded: true,
        showArticleReader: true,
        settings: { over18Confirmed: true },
        articleBgPollAbortRef: bgAbortRef,
        articleDetailRef: detailRef,
        applyPolledPushDelta: applyDelta,
        loadArticle,
      });
      return null;
    }

    const origHiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
    const initialBgCtrl = bgAbortRef.current;
    act(() => root.render(<Harness />));
    expect(initialBgCtrl.signal.aborted).toBe(true);

    // 1. updated (no refetch) -> waits 1000ms
    await act(async () => {
      await Promise.resolve();
    });
    expect(applyDelta).toHaveBeenCalledTimes(1);
    expect(loadArticle).not.toHaveBeenCalled();

    // 2. timeout #1 (300ms) + timeout #2 -> triggers loadArticle refresh
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_400);
    });
    expect(loadArticle).toHaveBeenCalledTimes(1);

    // 3. idle #1 (1200ms) + idle #2 (1200ms) + idle #3 -> triggers loadArticle refresh (then 10s wait)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_900);
    });
    expect(loadArticle).toHaveBeenCalledTimes(2);

    // 4. after 10s -> error 429 trips pttHttpCircuit
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_200);
    });
    expect(pttHttpCircuit.isOpen()).toBe(true);

    // 5. visibilitychange hidden -> aborts/pauses, visible -> resumes
    pttHttpCircuit.reset();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    const callsWhileHidden = pollMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(pollMock.mock.calls.length).toBe(callsWhileHidden);

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await Promise.resolve();
    });
    expect(pollMock.mock.calls.length).toBeGreaterThan(callsWhileHidden);
    } finally {
      act(() => root.unmount());
      container.remove();
      if (origHiddenDesc) {
        Object.defineProperty(document, 'hidden', origHiddenDesc);
      } else {
        delete (document as unknown as { hidden?: boolean }).hidden;
      }
    }
  });
});

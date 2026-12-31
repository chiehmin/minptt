// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailDetail, MailSummary } from '../../../shared/types';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';

const mocks = vi.hoisted(() => ({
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
    username: 'cmturtle' as string | null,
    savedUsername: 'cmturtle' as string | null,
    effectiveUsername: 'cmturtle' as string | null,
    isAuthenticated: true,
    isReconnecting: false,
    accountState: 'connected' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    hasSavedCredentials: true,
    savedAccounts: ['cmturtle'] as string[],
    isBusy: false,
    lastError: null as string | null,
    ddosBlockedUntil: null as number | null | undefined,
  } as {
    status:
      | 'disconnected'
      | 'connecting'
      | 'logging_in'
      | 'logged_in'
      | 'busy'
      | 'error'
      | 'needs_2fa'
      | 'needs_kick_confirm';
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
  },
  cachedMails: [] as MailSummary[],
  cachedUpdatedAt: Date.now(),
  getCachedMailDetail: vi.fn<(index: number) => MailDetail | null>(() => null),
  markCachedMailRead: vi.fn<(index: number) => void>(),
  fetchMailList: vi.fn<(pages?: number) => Promise<MailSummary[]>>(async () => []),
  fetchOlderMails: vi.fn<(minIndex: number) => Promise<MailSummary[]>>(async () => []),
  fetchMailDetail: vi.fn<
    (index: number, fallback?: unknown, refresh?: boolean, expected?: unknown) => Promise<MailDetail>
  >(
    async (index) => ({
      index,
      author: 'friend1',
      authorId: 'friend1',
      title: '測試信件',
      date: '12/27',
      lines: ['信件內文'],
    }),
  ),
  sendMail: vi.fn<(opts: unknown) => Promise<void>>(async () => {}),
  deleteMail: vi.fn<(index: number, expected?: unknown) => Promise<void>>(async () => {}),
  reconnectNow: vi.fn<() => Promise<boolean>>(async () => true),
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

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    getCachedMailList: () => ({ mails: mocks.cachedMails, updatedAt: mocks.cachedUpdatedAt }),
    getCachedMailDetail: (index: number) => mocks.getCachedMailDetail(index),
    markCachedMailRead: (index: number) => mocks.markCachedMailRead(index),
    fetchMailList: (pages?: number) => mocks.fetchMailList(pages),
    fetchOlderMails: (minIndex: number) => mocks.fetchOlderMails(minIndex),
    fetchMailDetail: (index: number, fallback?: unknown, refresh?: boolean, expected?: unknown) =>
      mocks.fetchMailDetail(index, fallback, refresh, expected),
    sendMail: (opts: unknown) => mocks.sendMail(opts),
    deleteMail: (index: number, expected?: unknown) => mocks.deleteMail(index, expected),
    reconnectNow: () => mocks.reconnectNow(),
    tryAutoLogin: vi.fn(async () => false),
    handleAppResume: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => false,
  shouldUseDemoSnapshot: () => false,
  DEMO_APP_DOWNLOAD_URL: 'https://github.com/chiehmin/minptt/releases/latest',
  DEMO_READONLY_NOTICE: '線上試用版僅供瀏覽',
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => true,
    openExternalUrl: vi.fn(async () => {}),
  };
});

import { trackedThreadsStore } from '../../lib/trackedThreadsStore';
import { AppStoreProvider } from '../../store/useAppStore';
import { MAIL_LONG_PRESS_DELAY_MS, MailPanel } from './MailPanel';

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

function makeMail(index: number, title: string, isUnread = false): MailSummary {
  return {
    index,
    date: '12/27',
    author: 'friend1',
    title,
    isUnread,
    isReplied: false,
    isMarked: false,
    isReply: false,
  };
}

function renderMailPanel(ui: React.ReactElement) {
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
        root.render(<AppStoreProvider>{nextUi}</AppStoreProvider>);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('MailPanel strict on-demand connection (no implicit background auto-reconnect)', () => {
  beforeEach(() => {
    const mem = createMemoryStorage();
    vi.stubGlobal('localStorage', mem);
    Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
    clearAllBackHandlers();
    mocks.cachedMails = [];
    mocks.cachedUpdatedAt = Date.now();
    mocks.getCachedMailDetail.mockReset();
    mocks.getCachedMailDetail.mockReturnValue(null);
    mocks.markCachedMailRead.mockReset();
    mocks.fetchMailList.mockReset();
    mocks.fetchMailList.mockResolvedValue([]);
    mocks.fetchOlderMails.mockReset();
    mocks.fetchOlderMails.mockResolvedValue([]);
    mocks.fetchMailDetail.mockReset();
    mocks.fetchMailDetail.mockImplementation(async (index) => ({
      index,
      author: 'friend1',
      authorId: 'friend1',
      title: `信件 #${index}`,
      date: '12/27',
      lines: ['測試內文'],
    }));
    mocks.sendMail.mockReset();
    mocks.sendMail.mockResolvedValue(undefined);
    mocks.deleteMail.mockReset();
    mocks.deleteMail.mockResolvedValue(undefined);
    mocks.reconnectNow.mockReset();
    mocks.reconnectNow.mockResolvedValue(true);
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
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
    };
  });

  afterEach(() => {
    clearAllBackHandlers();
    vi.unstubAllGlobals();
  });

  it('calls reconnectNow() 0 times when connected -> offline_ready happens in background while parked on Mail tab, and keeps loaded mails visible', async () => {
    const loadedMails = [makeMail(10, '第一封站內信', true), makeMail(9, '第二封站內信', false)];
    mocks.fetchMailList.mockResolvedValueOnce(loadedMails);

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.fetchMailList).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('第一封站內信');
    expect(view.container.textContent).toContain('第二封站內信');
    expect(mocks.reconnectNow).not.toHaveBeenCalled();

    // Simulate OS killing WebSocket in background: connected -> offline_ready (no error)
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      statusMessage: '待命中 · 操作時自動連線',
      username: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      lastError: null,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT implicitly reconnect on background disconnect!
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(0);
    // Loaded mails remain cleanly visible along with the standby banner
    expect(view.container.textContent).toContain('第一封站內信');
    expect(view.container.textContent).toContain('第二封站內信');
    expect(view.container.querySelector('[data-testid="mail-offline-ready-banner"]')).not.toBeNull();

    view.unmount();
  });

  it('calls reconnectNow() 0 times on connected -> offline_ready even when inbox is empty', async () => {
    mocks.fetchMailList.mockResolvedValueOnce([]);

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.reconnectNow).toHaveBeenCalledTimes(0);

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      statusMessage: '待命中 · 操作時自動連線',
      username: null,
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      lastError: null,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.reconnectNow).toHaveBeenCalledTimes(0);
    view.unmount();
  });

  it('mounting MailPanel in offline_ready WITH cached mails calls reconnectNow() 0 times and renders cached mails immediately', async () => {
    mocks.cachedMails = [makeMail(5, '快取裡的信件', true), makeMail(4, '更早的快取信件', false)];
    mocks.cachedUpdatedAt = Date.now() - 120_000;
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
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
    };

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.reconnectNow).toHaveBeenCalledTimes(0);
    expect(view.container.textContent).toContain('快取裡的信件');
    expect(view.container.textContent).toContain('更早的快取信件');
    expect(view.container.querySelector('[data-testid="mail-offline-ready-banner"]')).not.toBeNull();

    view.unmount();
  });

  it('mounting MailPanel in offline_ready with an empty inbox triggers reconnectNow() once on demand, and never re-triggers after a later background drop', async () => {
    mocks.cachedMails = [];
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
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
    };

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);

    // Transition offline_ready -> connected -> offline_ready (OS background kill)
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(20, '最新站內信', false)]);
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      statusMessage: '已登入',
      username: 'cmturtle',
      isAuthenticated: true,
      accountState: 'connected',
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain('最新站內信');

    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      statusMessage: '待命中 · 操作時自動連線',
      username: null,
      isAuthenticated: false,
      accountState: 'offline_ready',
      lastError: null,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Still only the initial mount-time on-demand connect; ZERO background reconnects!
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('最新站內信');

    view.unmount();
  });

  it('explicit user refresh, standby reconnect button, opening uncached mail, and loading older mails while offline_ready trigger on-demand operations', async () => {
    mocks.cachedMails = [makeMail(8, '快取信件 A', false), makeMail(7, '快取信件 B', false)];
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
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
    };
    mocks.fetchMailList.mockResolvedValueOnce([
      makeMail(9, '重新整理後的新信', true),
      makeMail(8, '快取信件 A', false),
    ]);
    mocks.fetchOlderMails.mockResolvedValueOnce([
      makeMail(9, '重新整理後的新信', true),
      makeMail(8, '快取信件 A', false),
      makeMail(6, '更早的信件', false),
    ]);

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(0);

    // 1. Explicit Refresh button click triggers reconnectNow() + fetchMailList(1)
    const refreshBtn = view.container.querySelector(
      'button[aria-label="重新整理信箱"]',
    ) as HTMLButtonElement;
    expect(refreshBtn).not.toBeNull();
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);
    expect(mocks.fetchMailList).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('重新整理後的新信');

    // 2. Explicit standby banner 立即重連 button triggers reconnectNow()
    const bannerReconnectBtn = Array.from(
      view.container.querySelectorAll('[data-testid="mail-offline-ready-banner"] button'),
    ).find((b) => b.textContent?.includes('立即重連')) as HTMLButtonElement;
    expect(bannerReconnectBtn).toBeTruthy();
    await act(async () => {
      bannerReconnectBtn.click();
      await Promise.resolve();
    });
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(2);

    // 2b. When ddosBlockedUntil is active, banner 立即重連 button is disabled and shows 冷卻保護中
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      ddosBlockedUntil: Date.now() + 335 * 3_600_000,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);
    const disabledBannerBtn = Array.from(
      view.container.querySelectorAll('[data-testid="mail-offline-ready-banner"] button'),
    ).find((b) => b.textContent?.includes('冷卻保護中')) as HTMLButtonElement;
    expect(disabledBannerBtn).toBeTruthy();
    expect(disabledBannerBtn.disabled).toBe(true);
    mocks.bbsSnapshot = { ...mocks.bbsSnapshot, ddosBlockedUntil: null };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    // 3. Explicit 載入更早信件 calls fetchOlderMails (which invokes ensureAuthenticated internally)
    const loadOlderBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('載入更早信件'),
    ) as HTMLButtonElement;
    expect(loadOlderBtn).toBeTruthy();
    await act(async () => {
      loadOlderBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchOlderMails).toHaveBeenCalledWith(8);
    expect(view.container.textContent).toContain('更早的信件');

    // 4. Explicit click on an uncached mail triggers fetchMailDetail (on-demand ensureAuthenticated)
    const mailRow = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重新整理後的新信'),
    ) as HTMLButtonElement;
    expect(mailRow).toBeTruthy();
    await act(async () => {
      mailRow.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchMailDetail).toHaveBeenCalledWith(
      9,
      {
        author: 'friend1',
        title: '重新整理後的新信',
        date: '12/27',
      },
      false,
      {
        author: 'friend1',
        title: '重新整理後的新信',
      },
    );

    view.unmount();
  });
});

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('MailPanel reply, composePrefill handoff, iOS keyboard inset, and error handling', () => {
  beforeEach(() => {
    const mem = createMemoryStorage();
    vi.stubGlobal('localStorage', mem);
    Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
    clearAllBackHandlers();
    mocks.cachedMails = [];
    mocks.cachedUpdatedAt = Date.now();
    mocks.getCachedMailDetail.mockReset();
    mocks.getCachedMailDetail.mockReturnValue(null);
    mocks.markCachedMailRead.mockReset();
    mocks.fetchMailList.mockReset();
    mocks.fetchMailList.mockResolvedValue([]);
    mocks.fetchOlderMails.mockReset();
    mocks.fetchOlderMails.mockResolvedValue([]);
    mocks.fetchMailDetail.mockReset();
    mocks.sendMail.mockReset();
    mocks.sendMail.mockResolvedValue(undefined);
    mocks.deleteMail.mockReset();
    mocks.deleteMail.mockResolvedValue(undefined);
    mocks.reconnectNow.mockReset();
    mocks.reconnectNow.mockResolvedValue(true);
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
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
    };
  });

  afterEach(() => {
    clearAllBackHandlers();
    vi.unstubAllGlobals();
  });

  it('adds no-touch-callout select-none on inbox rows and uses keyboard-inset-overlay on compose modal', async () => {
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(10, '問候信件', true)]);
    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const mailRow = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('問候信件'),
    ) as HTMLButtonElement;
    expect(mailRow).toBeTruthy();
    expect(mailRow.className).toContain('no-touch-callout');
    expect(mailRow.className).toContain('select-none');

    // Open compose sheet -> uses fixed inset-x-0 top-0 keyboard-inset-overlay (never fixed inset-0)
    const composeBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    act(() => composeBtn.click());

    const dialog = view.container.querySelector(
      '[role="dialog"][aria-label="撰寫站內信"]',
    ) as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.className).toContain('fixed');
    expect(dialog.className).toContain('inset-x-0');
    expect(dialog.className).toContain('top-0');
    expect(dialog.className).toContain('keyboard-inset-overlay');
    expect(dialog.className).toContain('pt-safe');
    expect(dialog.className).not.toContain('inset-0');
    const sheet = dialog.querySelector('[class*="max-h-"]') as HTMLElement;
    expect(sheet).not.toBeNull();
    expect(sheet.className).toContain('max-h-[min(90dvh,100%)]');
    expect(sheet.className).not.toContain('max-h-[90dvh]');

    view.unmount();
  });

  it('handleReplyCurrent prefills authorId and Re: subject without doubling Re:, and sends reply', async () => {
    mocks.fetchMailList.mockResolvedValueOnce([
      makeMail(12, '週末聚餐邀約', false),
      makeMail(11, 'Re: 已經回覆過的主旨', false),
    ]);
    mocks.fetchMailDetail
      .mockResolvedValueOnce({
        index: 12,
        author: 'alice (愛麗絲)',
        authorId: 'alice',
        title: '週末聚餐邀約',
        date: '12/27',
        lines: ['週六晚上七點見！'],
      })
      .mockResolvedValueOnce({
        index: 11,
        author: 'bob (鮑伯)',
        authorId: 'bob',
        title: 'Re: 已經回覆過的主旨',
        date: '12/27',
        lines: ['收到，沒問題'],
      });

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. Open mail #12 -> click 回覆 -> prefills to='alice' and subject='Re: 週末聚餐邀約'
    const row12 = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('週末聚餐邀約'),
    ) as HTMLButtonElement;
    await act(async () => {
      row12.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const replyBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '回覆',
    ) as HTMLButtonElement;
    act(() => replyBtn.click());

    const dialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    const toInput = dialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement;
    const subjectInput = dialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement;
    const bodyInput = dialog.querySelector('textarea') as HTMLTextAreaElement;
    expect(toInput.value).toBe('alice');
    expect(subjectInput.value).toBe('Re: 週末聚餐邀約');

    act(() => setNativeControlValue(bodyInput, '好喔，準時到！'));
    await act(async () => {
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.sendMail).toHaveBeenCalledWith({
      to: 'alice',
      subject: 'Re: 週末聚餐邀約',
      body: '好喔，準時到！',
      saveCopy: false,
    });
    // Compose sheet closes cleanly after successful send
    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    // 2. Back to inbox -> open mail #11 (already Re:) -> click 回覆 -> does NOT double Re:
    const backBtn = view.container.querySelector('button[aria-label="返回收件匣"]') as HTMLButtonElement;
    act(() => backBtn.click());

    const row11 = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('已經回覆過的主旨'),
    ) as HTMLButtonElement;
    await act(async () => {
      row11.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const replyBtn2 = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '回覆',
    ) as HTMLButtonElement;
    act(() => replyBtn2.click());

    const dialog2 = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    const toInput2 = dialog2.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement;
    const subjectInput2 = dialog2.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement;
    expect(toInput2.value).toBe('bob');
    expect(subjectInput2.value).toBe('Re: 已經回覆過的主旨');

    view.unmount();
  });

  it('handles composePrefill handoff when signed in and redirects to login when logged out', async () => {
    const onOpenLogin = vi.fn();
    const onConsumePrefill = vi.fn();

    // 1. Signed-in handoff opens compose dialog prefilled & consumes prefill
    const view = renderMailPanel(
      <MailPanel
        onOpenLogin={onOpenLogin}
        composePrefill={{ to: 'pushUser', subject: '關於推文', nonce: 1 }}
        onConsumePrefill={onConsumePrefill}
      />,
    );

    const dialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    expect(dialog).not.toBeNull();
    expect((dialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement).value).toBe('pushUser');
    expect((dialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement).value).toBe('關於推文');
    expect(onConsumePrefill).toHaveBeenCalledTimes(1);
    expect(onOpenLogin).not.toHaveBeenCalled();
    view.unmount();

    // 2. Logged-out handoff consumes prefill and opens login modal instead of compose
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
    const onOpenLogin2 = vi.fn();
    const onConsumePrefill2 = vi.fn();
    const view2 = renderMailPanel(
      <MailPanel
        onOpenLogin={onOpenLogin2}
        composePrefill={{ to: 'pushUser', subject: '測試', nonce: 2 }}
        onConsumePrefill={onConsumePrefill2}
      />,
    );

    expect(view2.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();
    expect(onConsumePrefill2).toHaveBeenCalledTimes(1);
    expect(onOpenLogin2).toHaveBeenCalledTimes(1);
    view2.unmount();
  });

  it('displays sendMail and deleteMail errors cleanly without losing draft or inbox state', async () => {
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(20, '重要站內信', false)]);
    mocks.fetchMailDetail.mockResolvedValueOnce({
      index: 20,
      author: 'sender1',
      authorId: 'sender1',
      title: '重要站內信',
      date: '12/27',
      lines: ['重要內容'],
    });
    mocks.sendMail.mockRejectedValueOnce(new Error('查無此收件人'));
    mocks.deleteMail.mockRejectedValueOnce(new Error('刪除逾時，請重試'));

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. sendMail failure keeps compose dialog open with error banner & preserves body
    const composeBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    act(() => composeBtn.click());

    const dialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    act(() => {
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement, 'ghostUser');
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement, '測試主旨');
      setNativeControlValue(dialog.querySelector('textarea') as HTMLTextAreaElement, '保留的草稿內文');
    });

    await act(async () => {
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).not.toBeNull();
    expect(dialog.textContent).toContain('查無此收件人');
    expect((dialog.querySelector('textarea') as HTMLTextAreaElement).value).toBe('保留的草稿內文');

    // Discard draft to close compose
    const closeComposeBtn = dialog.querySelector('button[aria-label="關閉撰寫站內信"]') as HTMLButtonElement;
    act(() => closeComposeBtn.click());
    const discardBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('放棄草稿'),
    ) as HTMLButtonElement;
    act(() => discardBtn.click());
    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    // 2. deleteMail failure displays error inside mail reader and keeps mail in inbox
    const mailRow = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重要站內信'),
    ) as HTMLButtonElement;
    await act(async () => {
      mailRow.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const delBtn = view.container.querySelector('button[aria-label="刪除信件"]') as HTMLButtonElement;
    act(() => delBtn.click());
    const confirmDelBtn = view.container.querySelector('button[aria-label="確認刪除此封信件"]') as HTMLButtonElement;
    await act(async () => {
      confirmDelBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.textContent).toContain('刪除逾時，請重試');

    // Returning to inbox still shows the mail (was NOT optimistically dropped on failure)
    const backBtn = view.container.querySelector('button[aria-label="返回收件匣"]') as HTMLButtonElement;
    act(() => backBtn.click());
    expect(view.container.textContent).toContain('重要站內信');

    view.unmount();
  });

  it('clears mails, selectedMail, mailDetail, confirmDelete, and compose fields on direct userA -> userB switch without passing through logged_out', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      username: 'userA',
      savedUsername: 'userA',
      effectiveUsername: 'userA',
      accountState: 'connected',
      isAuthenticated: true,
      hasSavedCredentials: true,
      savedAccounts: ['userA', 'userB'],
    };
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(42, 'userA 機密站內信', true)]);
    mocks.fetchMailDetail.mockResolvedValueOnce({
      index: 42,
      author: 'secretSender',
      authorId: 'secretSender',
      title: 'userA 機密站內信',
      date: '12/27',
      lines: ['userA 專屬私密內容'],
    });

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Open userA's mail, arm delete confirmation, and open compose sheet with draft text
    const mailRow = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('userA 機密站內信'),
    ) as HTMLButtonElement;
    await act(async () => {
      mailRow.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain('userA 專屬私密內容');

    const delBtn = view.container.querySelector('button[aria-label="刪除信件"]') as HTMLButtonElement;
    act(() => delBtn.click());
    expect(view.container.querySelector('button[aria-label="確認刪除此封信件"]')).not.toBeNull();

    const replyBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '回覆',
    ) as HTMLButtonElement;
    act(() => replyBtn.click());
    const dialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    act(() => {
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement, 'secretRecipient');
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement, 'userA 草稿主旨');
      setNativeControlValue(dialog.querySelector('textarea') as HTMLTextAreaElement, 'userA 草稿內文');
    });

    // Switch directly userA -> userB via reconnecting (never hits logged_out!)
    mocks.cachedMails = [];
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'connecting',
      username: null,
      savedUsername: 'userB',
      effectiveUsername: 'userB',
      isAuthenticated: false,
      isReconnecting: true,
      accountState: 'reconnecting',
      hasSavedCredentials: true,
      savedAccounts: ['userB', 'userA'],
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();
    expect(view.container.querySelector('button[aria-label="確認刪除此封信件"]')).toBeNull();
    expect(view.container.textContent).not.toContain('userA 機密站內信');
    expect(view.container.textContent).not.toContain('userA 專屬私密內容');

    // userB finishes connecting -> sees only userB's inbox and opening compose is completely blank
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(1, 'userB 的歡迎信', false)]);
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'userB',
      savedUsername: 'userB',
      effectiveUsername: 'userB',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.textContent).toContain('userB 的歡迎信');
    expect(view.container.textContent).not.toContain('userA 機密站內信');

    const composeBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    act(() => composeBtn.click());
    const userBDialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    expect((userBDialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement).value).toBe('');
    expect((userBDialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement).value).toBe('');
    expect((userBDialog.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    expect(userBDialog.textContent).not.toContain('userA 草稿');

    view.unmount();
  });

  it('resets compose state, listError, detailError, confirmDelete, loadingList, and loadingOlder on logged_out', async () => {
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(5, '舊帳號信件', false)]);
    mocks.fetchMailDetail.mockRejectedValueOnce(new Error('讀取詳細失敗'));

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Trigger listError via refresh failure
    mocks.fetchMailList.mockRejectedValueOnce(new Error('列表載入失敗'));
    const refreshBtn = view.container.querySelector('button[aria-label="重新整理信箱"]') as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain('列表載入失敗');

    // Start in-flight fetchOlderMails (sets loadingOlder=true)
    mocks.fetchOlderMails.mockImplementationOnce(() => new Promise<MailSummary[]>(() => {}));
    const loadOlderBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('載入更早信件'),
    ) as HTMLButtonElement;
    act(() => loadOlderBtn.click());
    expect(view.container.textContent).toContain('載入中…');

    // Start in-flight refresh (sets loadingList=true) while keeping compose open and dirty
    mocks.fetchMailList.mockImplementationOnce(() => new Promise<MailSummary[]>(() => {}));
    act(() => refreshBtn.click());

    // Open mail (triggers detailError) and arm confirmDelete
    const mailRow = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('舊帳號信件'),
    ) as HTMLButtonElement;
    await act(async () => {
      mailRow.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain('讀取詳細失敗');
    const delBtn = view.container.querySelector('button[aria-label="刪除信件"]') as HTMLButtonElement;
    act(() => delBtn.click());
    expect(view.container.querySelector('button[aria-label="確認刪除此封信件"]')).not.toBeNull();

    // Open compose with draft content
    const replyBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '回覆',
    ) as HTMLButtonElement;
    act(() => replyBtn.click());
    const dialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    act(() => {
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement, 'someone');
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement, '殘留主旨');
      setNativeControlValue(dialog.querySelector('textarea') as HTMLTextAreaElement, '殘留草稿');
    });

    // Log out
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
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();
    expect(view.container.textContent).toContain('登入 PTT 帳號');
    expect(view.container.textContent).not.toContain('列表載入失敗');
    expect(view.container.textContent).not.toContain('讀取詳細失敗');
    expect(view.container.textContent).not.toContain('舊帳號信件');

    // Re-login with fresh empty inbox and cached mail (no loadingList/loadingOlder/listError/detailError/compose leakage)
    mocks.cachedMails = [makeMail(3, '新帳號信件', false)];
    mocks.cachedUpdatedAt = Date.now();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'newuser',
      savedUsername: 'newuser',
      effectiveUsername: 'newuser',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);

    expect(view.container.textContent).toContain('新帳號信件');
    expect(view.container.textContent).not.toContain('列表載入失敗');
    expect(view.container.textContent).not.toContain('讀取詳細失敗');
    expect(view.container.textContent).not.toContain('載入中…');
    expect(
      (view.container.querySelector('button[aria-label="重新整理信箱"]') as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(view.container.querySelector('button[aria-label="確認刪除此封信件"]')).toBeNull();
    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    const composeBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    act(() => composeBtn.click());
    const freshDialog = view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')!;
    expect((freshDialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement).value).toBe('');
    expect((freshDialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement).value).toBe('');
    expect((freshDialog.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');

    view.unmount();
  });

  it('calls pttBbsSession.markCachedMailRead when opening a cached unread mail', async () => {
    mocks.cachedMails = [makeMail(7, '已快取未讀信', true)];
    mocks.cachedUpdatedAt = Date.now();
    mocks.getCachedMailDetail.mockReturnValue({
      index: 7,
      author: 'friend1',
      authorId: 'friend1',
      title: '已快取未讀信',
      date: '12/27',
      lines: ['秒開快取內文'],
    });
    const onUnread = vi.fn();

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} onUnreadCountChange={onUnread} />);
    expect(onUnread).toHaveBeenLastCalledWith(1);

    const row = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('已快取未讀信'),
    ) as HTMLButtonElement;
    await act(async () => {
      row.click();
      await Promise.resolve();
    });

    expect(mocks.fetchMailDetail).not.toHaveBeenCalled();
    expect(mocks.markCachedMailRead).toHaveBeenCalledTimes(1);
    expect(mocks.markCachedMailRead).toHaveBeenCalledWith(7);
    expect(view.container.textContent).toContain('秒開快取內文');
    expect(onUnread).toHaveBeenLastCalledWith(0);

    view.unmount();
  });

  it('does not auto-reconnect when offline_ready is awaiting 2FA or duplicate-login confirmation, and keeps owner anchored during unauthenticated switch (APP-1)', async () => {
    for (const promptStatus of ['needs_2fa', 'needs_kick_confirm'] as const) {
      mocks.reconnectNow.mockClear();
      mocks.cachedMails = [];
      mocks.bbsSnapshot = {
        ...mocks.bbsSnapshot,
        status: promptStatus,
        username: 'bob',
        savedUsername: 'alice',
        effectiveUsername: 'bob',
        isAuthenticated: false,
        isReconnecting: false,
        accountState: 'offline_ready',
        hasSavedCredentials: true,
        savedAccounts: ['alice', 'bob'],
        lastError: null,
      };
      const mounted = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(mocks.reconnectNow).not.toHaveBeenCalled();
      mounted.unmount();
    }

    // While alice is viewing her inbox, initiating switchAccount('bob') that hits needs_2fa
    // keeps alice's inbox intact and never calls reconnectNow()
    mocks.reconnectNow.mockClear();
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(1, 'alice 信件', false)]);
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
      lastError: null,
    };
    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain('alice 信件');

    mocks.cachedMails = [];
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'needs_2fa',
      username: 'bob',
      savedUsername: 'alice',
      effectiveUsername: 'bob',
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      lastError: null,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.reconnectNow).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain('alice 信件');

    view.unmount();
  });

  it('supports long-press multi-select, descending-order batch delete, marked warning, back dismissal, and stops on error or cancel', async () => {
    vi.useFakeTimers();
    const initialMails: MailSummary[] = [
      makeMail(5, '最新信 5', true),
      makeMail(4, '信件 4', false),
      { ...makeMail(3, '標記保護信 3', false), isMarked: true },
      makeMail(2, '信件 2', false),
      makeMail(1, '最舊信 1', false),
    ];
    mocks.cachedMails = initialMails;
    mocks.cachedUpdatedAt = Date.now();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'cmturtle',
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      lastError: null,
    };
    const deleteOrder: number[] = [];
    mocks.deleteMail.mockImplementation(async (index: number) => {
      deleteOrder.push(index);
    });
    mocks.fetchMailList.mockResolvedValue([makeMail(2, '信件 4', false), makeMail(1, '信件 2', false)]);

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    // Long-pressing row 1 for 450ms enters selection mode with #1 selected and does NOT open it
    const row1 = view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-1"]')!;
    const createTouchEvent = (type: string, clientX: number, clientY: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(ev, 'touches', { value: [{ clientX, clientY }] });
      return ev;
    };

    // Moving >10px cancels long-press
    act(() => {
      row1.dispatchEvent(createTouchEvent('touchstart', 50, 50));
      row1.dispatchEvent(createTouchEvent('touchmove', 80, 50));
      vi.advanceTimersByTime(MAIL_LONG_PRESS_DELAY_MS + 50);
    });
    expect(view.container.querySelector('[data-testid="mail-select-count"]')).toBeNull();

    // Stationary long-press enters selection mode
    act(() => {
      row1.dispatchEvent(createTouchEvent('touchstart', 50, 50));
      vi.advanceTimersByTime(MAIL_LONG_PRESS_DELAY_MS);
    });
    expect(view.container.querySelector('[data-testid="mail-select-count"]')?.textContent).toBe('已選 1 封');
    expect(row1.getAttribute('data-selected')).toBe('true');
    expect(mocks.fetchMailDetail).not.toHaveBeenCalled();

    // Tap row 5 and marked row 3 in non-sorted order -> confirm bar warns about marked mail
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-5"]')!.click();
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-3"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="mail-select-count"]')?.textContent).toBe('已選 3 封');

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-btn"]')!.click();
    });
    const confirmBar = view.container.querySelector('[data-testid="mail-batch-delete-confirm-bar"]')!;
    expect(confirmBar.textContent).toContain('3 封信件');
    expect(confirmBar.textContent).toContain('含 1 封已標記 m');

    // Back button closes confirm bar first while staying in selection mode
    act(() => {
      expect(dispatchBackButton()).toBe(true);
    });
    expect(view.container.querySelector('[data-testid="mail-batch-delete-confirm-bar"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="mail-select-count"]')?.textContent).toBe('已選 3 封');

    // Re-open confirm bar and confirm -> calls deleteMail in strictly descending order [5, 3, 1]
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-btn"]')!.click();
    });
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-confirm"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteOrder).toEqual([5, 3, 1]);
    expect(view.container.querySelector('[data-testid="mail-select-count"]')).toBeNull();
    expect(view.container.textContent).toContain('已刪除 3 封信件');

    // Partial failure stops immediately and keeps error banner visible after inbox refresh
    deleteOrder.length = 0;
    mocks.deleteMail
      .mockImplementationOnce(async (index: number) => {
        deleteOrder.push(index);
      })
      .mockImplementationOnce(async (index: number) => {
        deleteOrder.push(index);
        throw new Error('信件受保護');
      });
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(1, '信件 2', false)]);

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-select-mode-btn"]')!.click();
    });
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-select-all-btn"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="mail-select-count"]')?.textContent).toBe('已選 2 封');

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-btn"]')!.click();
    });
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-confirm"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteOrder).toEqual([2, 1]);
    expect(view.container.textContent).toContain('已刪除 1 封信件；刪除 #1 失敗：信件受保護');

    // Stopping mid-batch completes the in-flight delete and skips remaining mails
    deleteOrder.length = 0;
    let resolveFirst!: () => void;
    mocks.deleteMail
      .mockImplementationOnce(
        (index: number) =>
          new Promise<void>((res) => {
            deleteOrder.push(index);
            resolveFirst = res;
          }),
      )
      .mockImplementationOnce(async (index: number) => {
        deleteOrder.push(index);
      });
    mocks.cachedMails = [makeMail(3, '信件 C', false), makeMail(2, '信件 B', false), makeMail(1, '信件 A', false)];
    mocks.cachedUpdatedAt = Date.now();
    mocks.fetchMailList.mockResolvedValueOnce([makeMail(2, '信件 B', false), makeMail(1, '信件 A', false)]);
    const view2 = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      view2.container.querySelector<HTMLButtonElement>('[data-testid="mail-select-mode-btn"]')!.click();
    });
    act(() => {
      view2.container.querySelector<HTMLButtonElement>('[data-testid="mail-select-all-btn"]')!.click();
    });
    act(() => {
      view2.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-btn"]')!.click();
    });
    act(() => {
      view2.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-confirm"]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(deleteOrder).toEqual([3]);
    act(() => {
      view2.container.querySelector<HTMLButtonElement>('[data-testid="mail-batch-delete-stop"]')!.click();
    });
    await act(async () => {
      resolveFirst();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteOrder).toEqual([3]);
    expect(view2.container.textContent).toContain('已刪除 1 封信件，已取消其餘 2 封');

    vi.useRealTimers();
    view2.unmount();
    view.unmount();
  });

  it('clears loadingOlder when loadInbox supersedes an in-flight handleLoadOlder (no deadlock) and surfaces olderError with retry (#28)', async () => {
    mocks.fetchMailList.mockResolvedValueOnce([
      makeMail(25, '第 25 封', false),
      makeMail(21, '第 21 封', false),
    ]);
    let resolveStaleOlder!: (items: MailSummary[]) => void;
    mocks.fetchOlderMails.mockImplementationOnce(
      () =>
        new Promise<MailSummary[]>((resolve) => {
          resolveStaleOlder = resolve;
        }),
    );

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const getLoadOlderBtn = () =>
      Array.from(view.container.querySelectorAll('button')).find(
        (b) => b.textContent?.includes('載入更早信件') || b.textContent?.includes('載入中…'),
      ) as HTMLButtonElement;

    act(() => getLoadOlderBtn().click());
    expect(getLoadOlderBtn().textContent).toContain('載入中…');
    expect(getLoadOlderBtn().disabled).toBe(true);

    // Refresh inbox while fetchOlderMails is still pending -> loadingOlder resets immediately
    mocks.fetchMailList.mockResolvedValueOnce([
      makeMail(26, '最新第 26 封', true),
      makeMail(21, '第 21 封', false),
    ]);
    const refreshBtn = view.container.querySelector(
      'button[aria-label="重新整理信箱"]',
    ) as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getLoadOlderBtn().textContent).toContain('載入更早信件');
    expect(getLoadOlderBtn().disabled).toBe(false);

    // Resolving the stale older request later must neither overwrite the list nor flip loadingOlder
    await act(async () => {
      resolveStaleOlder([makeMail(25, '第 25 封', false), makeMail(10, '過期舊信', false)]);
      await Promise.resolve();
    });
    expect(view.container.textContent).not.toContain('過期舊信');
    expect(view.container.textContent).toContain('最新第 26 封');
    expect(getLoadOlderBtn().disabled).toBe(false);

    // Failure in handleLoadOlder shows inline olderError with working retry button
    mocks.fetchOlderMails.mockRejectedValueOnce(new Error('讀取舊信逾時'));
    await act(async () => {
      getLoadOlderBtn().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const errBox = view.container.querySelector('[data-testid="mail-older-error"]') as HTMLElement;
    expect(errBox).not.toBeNull();
    expect(errBox.textContent).toContain('讀取舊信逾時');

    // Logging out clears olderError cleanly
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
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);
    expect(view.container.querySelector('[data-testid="mail-older-error"]')).toBeNull();

    // Re-login and test retry clearing olderError and loading older mails
    mocks.cachedMails = [makeMail(26, '最新第 26 封', false), makeMail(21, '第 21 封', false)];
    mocks.cachedUpdatedAt = Date.now();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'cmturtle',
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: true,
      accountState: 'connected',
      hasSavedCredentials: true,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} />);
    expect(view.container.querySelector('[data-testid="mail-older-error"]')).toBeNull();

    mocks.fetchOlderMails
      .mockRejectedValueOnce(new Error('暫時連線失敗'))
      .mockResolvedValueOnce([
        makeMail(26, '最新第 26 封', false),
        makeMail(21, '第 21 封', false),
        makeMail(15, '成功載入的舊信', false),
      ]);
    await act(async () => {
      getLoadOlderBtn().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const retryBtn = view.container.querySelector(
      '[data-testid="mail-older-error"] button',
    ) as HTMLButtonElement;
    expect(retryBtn.textContent).toContain('重試');
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.querySelector('[data-testid="mail-older-error"]')).toBeNull();
    expect(view.container.textContent).toContain('成功載入的舊信');

    view.unmount();
  });

  it('persists compose draft per account, prompts before overwriting on composePrefill, and clears on send or explicit discard (#28)', async () => {
    mocks.cachedMails = [makeMail(1, '第一封', false)];
    mocks.cachedUpdatedAt = Date.now();
    const onConsumePrefill = vi.fn();

    const view = renderMailPanel(
      <MailPanel onOpenLogin={vi.fn()} onConsumePrefill={onConsumePrefill} />,
    );
    const openCompose = () => {
      const btn = Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('寫信'),
      ) as HTMLButtonElement;
      act(() => btn.click());
      return view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]') as HTMLElement;
    };

    const dialog = openCompose();
    act(() => {
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement, 'bob');
      setNativeControlValue(dialog.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement, '草稿主旨');
      setNativeControlValue(dialog.querySelector('textarea') as HTMLTextAreaElement, '尚未寄出的草稿內文');
    });

    // Save & leave via close confirmation preserves draft in localStorage
    act(() => {
      (dialog.querySelector('button[aria-label="關閉撰寫站內信"]') as HTMLButtonElement).click();
    });
    const keepLeaveBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '保留並離開',
    ) as HTMLButtonElement;
    expect(keepLeaveBtn).toBeTruthy();
    act(() => keepLeaveBtn.click());
    expect(view.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]')).toBeNull();

    // Unmount (simulate tab switch) & remount as same user -> draft is restored
    view.unmount();
    const view2 = renderMailPanel(
      <MailPanel onOpenLogin={vi.fn()} onConsumePrefill={onConsumePrefill} />,
    );
    const composeBtn2 = Array.from(view2.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    act(() => composeBtn2.click());
    const restored = view2.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]') as HTMLElement;
    expect((restored.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement).value).toBe('bob');
    expect((restored.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement).value).toBe('草稿主旨');
    expect((restored.querySelector('textarea') as HTMLTextAreaElement).value).toBe('尚未寄出的草稿內文');

    // New composePrefill arrives while draft exists -> shows inline overwrite confirmation instead of clobbering
    view2.rerender(
      <MailPanel
        onOpenLogin={vi.fn()}
        composePrefill={{ to: 'charlie', subject: '新信主旨', nonce: 10 }}
        onConsumePrefill={onConsumePrefill}
      />,
    );
    expect(onConsumePrefill).toHaveBeenCalledTimes(1);
    const promptBar = view2.container.querySelector('[data-testid="mail-prefill-confirm-bar"]') as HTMLElement;
    expect(promptBar).not.toBeNull();
    expect(promptBar.textContent).toContain('charlie');
    expect((restored.querySelector('textarea') as HTMLTextAreaElement).value).toBe('尚未寄出的草稿內文');

    // Choosing 保留草稿 keeps existing draft intact
    act(() => {
      (view2.container.querySelector('[data-testid="mail-prefill-keep"]') as HTMLButtonElement).click();
    });
    expect(view2.container.querySelector('[data-testid="mail-prefill-confirm-bar"]')).toBeNull();
    expect((restored.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement).value).toBe('bob');

    // Another composePrefill -> choosing 覆蓋草稿 replaces draft & clears old saved draft
    view2.rerender(
      <MailPanel
        onOpenLogin={vi.fn()}
        composePrefill={{ to: 'dana', subject: '覆蓋主旨', nonce: 11 }}
        onConsumePrefill={onConsumePrefill}
      />,
    );
    act(() => {
      (view2.container.querySelector('[data-testid="mail-prefill-overwrite"]') as HTMLButtonElement).click();
    });
    expect((restored.querySelector('input[placeholder="輸入對方 ID"]') as HTMLInputElement).value).toBe('dana');
    expect((restored.querySelector('input[placeholder="輸入信件標題"]') as HTMLInputElement).value).toBe('覆蓋主旨');
    expect((restored.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    expect(window.localStorage.getItem('minptt_mail_draft_cmturtle')).toBeNull();

    // Typing a new draft then sending clears stored draft
    act(() => {
      setNativeControlValue(restored.querySelector('textarea') as HTMLTextAreaElement, '要送出的內容');
    });
    expect(window.localStorage.getItem('minptt_mail_draft_cmturtle')).toContain('要送出的內容');
    await act(async () => {
      restored.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(window.localStorage.getItem('minptt_mail_draft_cmturtle')).toBeNull();

    // Explicit discard also clears stored draft
    act(() => composeBtn2.click());
    const dialog3 = view2.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]') as HTMLElement;
    expect((dialog3.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    act(() => {
      setNativeControlValue(dialog3.querySelector('textarea') as HTMLTextAreaElement, '準備放棄');
    });
    expect(window.localStorage.getItem('minptt_mail_draft_cmturtle')).toContain('準備放棄');
    act(() => {
      (dialog3.querySelector('button[aria-label="關閉撰寫站內信"]') as HTMLButtonElement).click();
    });
    act(() => {
      (Array.from(dialog3.querySelectorAll('button')).find((b) =>
        b.textContent?.trim() === '放棄草稿',
      ) as HTMLButtonElement).click();
    });
    expect(window.localStorage.getItem('minptt_mail_draft_cmturtle')).toBeNull();

    // Different account does not read cmturtle's draft
    window.localStorage.setItem(
      'minptt_mail_draft_cmturtle',
      JSON.stringify({ to: 'secret', subject: 's', body: 'only-cmturtle' }),
    );
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      username: 'otheruser',
      savedUsername: 'otheruser',
      effectiveUsername: 'otheruser',
    };
    view2.rerender(<MailPanel onOpenLogin={vi.fn()} />);
    const otherComposeBtn = Array.from(view2.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('寫信'),
    ) as HTMLButtonElement;
    act(() => otherComposeBtn.click());
    const otherDialog = view2.container.querySelector('[role="dialog"][aria-label="撰寫站內信"]') as HTMLElement;
    expect((otherDialog.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    expect(window.localStorage.getItem('minptt_mail_draft_cmturtle')).toContain('only-cmturtle');

    view2.unmount();
  });

  it('preserves previously loaded older mail pages when deleting a mail (#28)', async () => {
    const twoPages: MailSummary[] = Array.from({ length: 30 }, (_, i) =>
      makeMail(30 - i, `信件 #${30 - i}`, false),
    );
    mocks.cachedMails = twoPages;
    mocks.cachedUpdatedAt = Date.now();
    mocks.fetchMailDetail.mockResolvedValueOnce({
      index: 25,
      author: 'friend1',
      authorId: 'friend1',
      title: '信件 #25',
      date: '12/27',
      lines: ['待刪除內文'],
    });
    // Simulate session returning only page 1 (20 newest mails: #29..#10) after deleting #25
    const page1AfterDelete: MailSummary[] = Array.from({ length: 20 }, (_, i) => {
      const newIdx = 29 - i;
      const origNum = newIdx >= 25 ? newIdx + 1 : newIdx;
      return makeMail(newIdx, `信件 #${origNum}`, false);
    });
    mocks.fetchMailList.mockResolvedValueOnce(page1AfterDelete);

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    const row25 = view.container.querySelector('[data-testid="mail-row-25"]') as HTMLButtonElement;
    await act(async () => {
      row25.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      (view.container.querySelector('button[aria-label="刪除信件"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (view.container.querySelector('button[aria-label="確認刪除此封信件"]') as HTMLButtonElement).click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.deleteMail).toHaveBeenCalledWith(25, {
      author: 'friend1',
      title: '信件 #25',
    });
    expect(mocks.fetchMailList).toHaveBeenCalledWith(2);
    // Deleted #25 is gone, #30 re-indexed to #29, and older mails #9..#1 remain visible!
    expect(view.container.textContent).not.toContain('信件 #25');
    expect(view.container.querySelector('[data-testid="mail-row-29"]')?.textContent).toContain('信件 #30');
    expect(view.container.querySelector('[data-testid="mail-row-9"]')?.textContent).toContain('信件 #9');
    expect(view.container.querySelector('[data-testid="mail-row-1"]')?.textContent).toContain('信件 #1');

    view.unmount();
  });

  it('keeps 追蹤 sub-tab strictly HTTPS-only (never calls reconnectNow while on 追蹤 and stays accessible when logged out) (#61)', async () => {
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      accountState: 'offline_ready',
      isAuthenticated: false,
      username: 'alice',
      savedUsername: 'alice',
      effectiveUsername: 'alice',
      lastError: null,
    };
    mocks.cachedMails = [];
    mocks.reconnectNow.mockClear();

    const view = renderMailPanel(
      <MailPanel onOpenLogin={vi.fn()} initialTab="tracked" over18Confirmed={false} />,
    );
    expect(view.container.querySelector('[data-testid="tracked-threads-empty"]')).not.toBeNull();
    expect(mocks.reconnectNow).not.toHaveBeenCalled();

    // Switching back to 站內信 wakes BBS on demand once (empty inbox)
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-subtab-inbox"]')!.click();
    });
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);

    // Logged out: 追蹤 tab still renders without login wall
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      accountState: 'logged_out',
      username: null,
      savedUsername: null,
      effectiveUsername: null,
    };
    view.rerender(<MailPanel onOpenLogin={vi.fn()} over18Confirmed={false} />);
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-subtab-tracked"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="tracked-threads-empty"]')).not.toBeNull();
    expect(view.container.textContent).toContain('本機公開網頁追蹤');

    // Horizontal swipe works even while logged out (or offline_ready/reconnecting with empty inbox)
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-subtab-inbox"]')!.click();
    });
    const contentEl = view.container.querySelector<HTMLDivElement>('[data-testid="mail-panel-content"]')!;
    const dragEl = view.container.querySelector<HTMLDivElement>('[data-testid="mail-swipe-drag-container"]')!;
    expect(contentEl).not.toBeNull();
    expect(dragEl).not.toBeNull();
    await act(async () => {
      const start = new Event('touchstart', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(start, 'touches', { value: [{ clientX: 280, clientY: 200 }] });
      contentEl.dispatchEvent(start);
      const move = new Event('touchmove', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(move, 'touches', { value: [{ clientX: 140, clientY: 204 }] });
      contentEl.dispatchEvent(move);
    });
    // Live finger-follow drag offset is applied while dragging (matches BoardsPanel / ArticleList)
    expect(dragEl.style.transform).toContain('translate3d(-');
    await act(async () => {
      const end = new Event('touchend', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(end, 'touches', { value: [] });
      Object.defineProperty(end, 'changedTouches', { value: [{ clientX: 140, clientY: 204 }] });
      contentEl.dispatchEvent(end);
    });
    expect(
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="mail-subtab-tracked"]')
        ?.getAttribute('aria-selected'),
    ).toBe('true');

    // Swiping left on 追蹤 (right boundary) applies damped rubber-band feedback instead of staying frozen
    await act(async () => {
      const start = new Event('touchstart', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(start, 'touches', { value: [{ clientX: 280, clientY: 200 }] });
      contentEl.dispatchEvent(start);
      const move = new Event('touchmove', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(move, 'touches', { value: [{ clientX: 200, clientY: 202 }] });
      contentEl.dispatchEvent(move);
    });
    expect(dragEl.style.transform).toBe('translate3d(-20px, 0, 0)');
    await act(async () => {
      const end = new Event('touchend', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(end, 'touches', { value: [] });
      Object.defineProperty(end, 'changedTouches', { value: [{ clientX: 200, clientY: 202 }] });
      contentEl.dispatchEvent(end);
    });
    expect(
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="mail-subtab-tracked"]')
        ?.getAttribute('aria-selected'),
    ).toBe('true');

    // Swiping right on 追蹤 follows finger right and switches back to 站內信
    await act(async () => {
      const start = new Event('touchstart', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(start, 'touches', { value: [{ clientX: 100, clientY: 200 }] });
      contentEl.dispatchEvent(start);
      const move = new Event('touchmove', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(move, 'touches', { value: [{ clientX: 240, clientY: 202 }] });
      contentEl.dispatchEvent(move);
    });
    expect(dragEl.style.transform).toContain('translate3d(');
    expect(dragEl.style.transform).not.toContain('-');
    await act(async () => {
      const end = new Event('touchend', { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(end, 'touches', { value: [] });
      Object.defineProperty(end, 'changedTouches', { value: [{ clientX: 240, clientY: 202 }] });
      contentEl.dispatchEvent(end);
    });
    expect(
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="mail-subtab-inbox"]')
        ?.getAttribute('aria-selected'),
    ).toBe('true');
    view.unmount();
  });

  it('does not resurrect stale shifted mail rows and triggers inbox refresh when fetchOlderMails marks cachedUpdatedAt as 0', async () => {
    mocks.fetchMailList
      .mockResolvedValueOnce([
        makeMail(22, '位移前舊列 A', false),
        makeMail(21, '位移前舊列 B', false),
      ])
      .mockResolvedValueOnce([
        makeMail(21, '重整後最新 A', false),
        makeMail(20, '位移後舊列 C', false),
      ]);
    const shiftedOlder = [makeMail(21, '位移後新列 A', false), makeMail(20, '位移後舊列 C', false)];
    mocks.fetchOlderMails.mockImplementationOnce(async () => {
      mocks.cachedMails = shiftedOlder;
      mocks.cachedUpdatedAt = 0;
      return shiftedOlder;
    });

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const loadOlderBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('載入更早信件'),
    ) as HTMLButtonElement;
    await act(async () => {
      loadOlderBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchMailList).toHaveBeenCalledTimes(2);
    expect(view.container.textContent).not.toContain('位移前舊列 A');
    expect(view.container.textContent).not.toContain('位移前舊列 B');
    expect(view.container.textContent).toContain('重整後最新 A');
    expect(view.container.textContent).toContain('位移後舊列 C');
    view.unmount();
  });

  it('keeps newest mails visible and shows error when shifted load-older inbox refresh fails, and skips passive mount reconnect during autoLoginBlockedUntil', async () => {
    mocks.cachedUpdatedAt = Date.now();
    mocks.fetchMailList
      .mockResolvedValueOnce([
        makeMail(22, '最新信件 A', false),
        makeMail(21, '最新信件 B', false),
      ])
      .mockRejectedValueOnce(new Error('網路暫時中斷'));
    const shiftedOlder = [makeMail(10, '較舊信件 X', false)];
    mocks.fetchOlderMails.mockImplementationOnce(async () => {
      mocks.cachedMails = shiftedOlder;
      mocks.cachedUpdatedAt = 0;
      return shiftedOlder;
    });

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const loadOlderBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('載入更早信件'),
    ) as HTMLButtonElement;
    await act(async () => {
      loadOlderBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchMailList).toHaveBeenCalledTimes(2);
    expect(view.container.textContent).toContain('最新信件 A');
    expect(view.container.textContent).not.toContain('較舊信件 X');
    expect(view.container.textContent).toContain('網路暫時中斷');
    view.unmount();

    // Empty-inbox passive mount reconnect must respect autoLoginBlockedUntil
    mocks.reconnectNow.mockReset();
    mocks.cachedMails = [];
    mocks.bbsSnapshot = {
      status: 'disconnected',
      statusMessage: '待命中',
      username: null,
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: false,
      isReconnecting: false,
      accountState: 'offline_ready',
      hasSavedCredentials: true,
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: Date.now() + 180_000,
      ddosBlockedUntil: null,
    };
    const view2 = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.reconnectNow).not.toHaveBeenCalled();
    view2.unmount();
  });

  it('clears loadingList when batch delete supersedes an in-flight refresh and exits with zero deletions', async () => {
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusMessage: '已連線',
      username: 'cmturtle',
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
      ddosBlockedUntil: null,
    };
    mocks.fetchMailList
      .mockResolvedValueOnce([makeMail(2, '信件二', false), makeMail(1, '信件一', false)])
      .mockImplementationOnce(() => new Promise<MailSummary[]>(() => {}));
    mocks.deleteMail.mockRejectedValueOnce(new Error('刪除失敗'));

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const row = view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-2"]')!;
    expect(row).toBeTruthy();

    // Start an in-flight inbox refresh that will never resolve
    const refreshBtn = view.container.querySelector(
      'button[aria-label="重新整理信箱"]',
    ) as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
    });
    expect(refreshBtn.disabled).toBe(true);

    // Enter selection mode via contextmenu and run batch delete whose first delete fails (deletedCount === 0)
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const deleteTrigger = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="mail-batch-delete-btn"]',
    )!;
    expect(deleteTrigger).toBeTruthy();
    await act(async () => {
      deleteTrigger.click();
      await Promise.resolve();
    });
    const confirmBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="mail-batch-delete-confirm"]',
    )!;
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Refresh button must no longer be permanently stuck disabled
    const refreshBtnAfter = view.container.querySelector(
      'button[aria-label="重新整理信箱"]',
    ) as HTMLButtonElement;
    expect(refreshBtnAfter.disabled).toBe(false);
    view.unmount();
  });

  it('retries page-1 refresh on a second load-older tap after a failed shifted refresh and detects shift when cachedUpdatedAt was already 0', async () => {
    mocks.cachedUpdatedAt = Date.now();
    mocks.fetchMailList
      .mockResolvedValueOnce([
        makeMail(22, '最新信件 A', false),
        makeMail(21, '最新信件 B', false),
      ])
      .mockRejectedValueOnce(new Error('網路暫時中斷'))
      .mockResolvedValueOnce([
        makeMail(21, '重整後 A', false),
        makeMail(20, '重整後 B', false),
      ]);
    const shiftedOlder = [makeMail(10, '較舊信件 X', false)];
    mocks.fetchOlderMails.mockImplementation(async () => {
      mocks.cachedMails = shiftedOlder;
      mocks.cachedUpdatedAt = 0;
      return shiftedOlder;
    });

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const getLoadOlderBtn = () =>
      Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('載入更早信件'),
      ) as HTMLButtonElement;

    // First tap detects shift; refresh fails, leaving cachedUpdatedAt === 0
    await act(async () => {
      getLoadOlderBtn().click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchMailList).toHaveBeenCalledTimes(2);
    expect(mocks.fetchOlderMails).toHaveBeenCalledTimes(1);

    // Second tap must retry page-1 refresh instead of calling fetchOlderMails & merging stale rows
    await act(async () => {
      getLoadOlderBtn().click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchMailList).toHaveBeenCalledTimes(3);
    expect(mocks.fetchOlderMails).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('重整後 A');
    expect(view.container.textContent).not.toContain('較舊信件 X');
    view.unmount();

    // Also when cachedUpdatedAt was already 0 (e.g. post-delete) and fetchOlderMails drops cached head
    mocks.fetchMailList.mockReset();
    mocks.fetchOlderMails.mockReset();
    const initial = [makeMail(22, '舊頭 A', false), makeMail(21, '舊頭 B', false)];
    mocks.cachedMails = initial;
    mocks.cachedUpdatedAt = 0;
    mocks.fetchMailList
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce([makeMail(20, '新頭 C', false)]);
    mocks.fetchOlderMails.mockImplementationOnce(async () => {
      mocks.cachedUpdatedAt = 0;
      return [makeMail(19, '舊頁 D', false)];
    });
    const view2 = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const btn2 = Array.from(view2.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('載入更早信件'),
    ) as HTMLButtonElement;
    await act(async () => {
      btn2.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchMailList).toHaveBeenCalledTimes(2);
    expect(view2.container.textContent).toContain('新頭 C');
    expect(view2.container.textContent).not.toContain('舊頭 A');
    view2.unmount();

    // Load-older button is disabled during DDoS cooldown in offline_ready state
    mocks.cachedMails = [makeMail(5, '快取信', false)];
    mocks.cachedUpdatedAt = Date.now();
    mocks.fetchOlderMails.mockReset();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'disconnected',
      isAuthenticated: false,
      accountState: 'offline_ready',
      ddosBlockedUntil: Date.now() + 600_000,
    };
    const view3 = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    const blockedBtn = Array.from(view3.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('冷卻保護中'),
    ) as HTMLButtonElement;
    expect(blockedBtn).toBeTruthy();
    expect(blockedBtn.disabled).toBe(true);
    await act(async () => {
      blockedBtn.click();
      await Promise.resolve();
    });
    expect(mocks.fetchOlderMails).not.toHaveBeenCalled();
    view3.unmount();
  });

  it('renders mail ANSI colors (ptt-ansi-*), quote/signature/meta styling, clickable links, and plain-lines fallback', async () => {
    mocks.cachedMails = [];
    mocks.cachedUpdatedAt = 0;
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusMessage: '已連線',
      username: 'cmturtle',
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      hasSavedCredentials: true,
      savedAccounts: ['cmturtle'],
      isBusy: false,
      lastError: null,
      autoLoginBlockedUntil: null,
      ddosBlockedUntil: null,
    };
    mocks.fetchMailList.mockResolvedValueOnce([
      makeMail(10, 'Test ANSI Mail', false),
      makeMail(9, 'Plain Fallback Mail', false),
    ]);
    mocks.fetchMailDetail
      .mockResolvedValueOnce({
        index: 10,
        author: 'craft (我是宇宙人)',
        authorId: 'craft',
        title: 'Test ANSI Mail',
        date: 'Wed Dec 30 23:30:00 2026',
        lines: [
          'Test 高亮 連結 https://example.com/a',
          ': 引用一段話',
          '',
          '--',
          '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
        ],
        richLines: [
          {
            segments: [
              { type: 'text', text: 'Test ' },
              { type: 'text', text: '高亮', colorClass: 'f3 hl' },
              { type: 'text', text: ' ' },
              { type: 'text', text: '藍底', colorClass: 'b4' },
              { type: 'text', text: ' ' },
              { type: 'link', url: 'https://example.com/a', label: 'https://example.com/a' },
            ],
          },
          {
            segments: [{ type: 'text', text: ': 引用一段話', colorClass: 'f6' }],
            isQuote: true,
          },
          { segments: [] },
          { segments: [{ type: 'text', text: '--' }], isSignature: true },
          {
            segments: [
              {
                type: 'text',
                text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
                colorClass: 'f2',
              },
            ],
            isMeta: true,
          },
        ],
      })
      .mockResolvedValueOnce({
        index: 9,
        author: 'alice',
        authorId: 'alice',
        title: 'Plain Fallback Mail',
        date: 'Wed Dec 30 23:31:00 2026',
        lines: [': 舊快取引文', '--', '※ 發信站: 批踢踢實業坊(ptt.cc)'],
      });

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Open rich ANSI mail
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-10"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const body = view.container.querySelector('[data-testid="mail-body"]')!;
    expect(body).toBeTruthy();
    const mailTitle = view.container.querySelector('article h1')!;
    expect(mailTitle.className).toContain('--article-font-scale');
    expect(body.querySelector('.ptt-ansi-f3.ptt-ansi-hl')?.textContent).toBe('高亮');
    expect(body.querySelector('.ptt-ansi-b4')?.textContent).toBe('藍底');
    expect(body.querySelector('.ptt-ansi-f6')?.textContent).toBe(': 引用一段話');
    expect(body.querySelector('.ptt-ansi-f2')?.textContent).toContain('※ 發信站: 批踢踢實業坊(ptt.cc)');
    // Quote bar & signature/meta typography match ArticleBody
    expect(body.querySelector('.border-l-2')?.textContent).toContain(': 引用一段話');
    const mutedSmallLines = Array.from(body.querySelectorAll('.text-xs')).map((el) => el.textContent);
    expect(mutedSmallLines).toContain('--');
    expect(mutedSmallLines.some((t) => t?.includes('※ 發信站:'))).toBe(true);
    const link = body.querySelector('a[href="https://example.com/a"]') as HTMLAnchorElement;
    expect(link).toBeTruthy();

    // Go back and open plain-lines fallback mail (no richLines provided)
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('button[aria-label="返回收件匣"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-9"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const body2 = view.container.querySelector('[data-testid="mail-body"]')!;
    expect(body2.querySelector('.border-l-2')?.textContent).toContain(': 舊快取引文');
    const mutedSmall2 = Array.from(body2.querySelectorAll('.text-xs')).map((el) => el.textContent);
    expect(mutedSmall2).toContain('--');
    expect(mutedSmall2).toContain('※ 發信站: 批踢踢實業坊(ptt.cc)');
    view.unmount();
  });

  it('aligns MailListRow flush at px-3 sm:px-4 without a permanent unread gutter and renders inline unread dot only on unread rows', async () => {
    const mails = [
      {
        index: 2,
        date: '12/31',
        author: 'alice',
        title: '未讀通知信',
        isUnread: true,
        isReplied: false,
        isMarked: false,
        isReply: false,
      },
      {
        index: 1,
        date: '12/30',
        author: 'bob',
        title: '已讀舊信件',
        isUnread: false,
        isReplied: true,
        isMarked: false,
        isReply: false,
      },
    ];
    mocks.cachedMails = mails;
    mocks.cachedUpdatedAt = Date.now();
    mocks.bbsSnapshot = {
      ...mocks.bbsSnapshot,
      status: 'logged_in',
      username: 'cmturtle',
      savedUsername: 'cmturtle',
      effectiveUsername: 'cmturtle',
      isAuthenticated: true,
      isReconnecting: false,
      accountState: 'connected',
      lastError: null,
    };
    mocks.fetchMailList.mockResolvedValue(mails);

    const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    const unreadRow = view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-2"]')!;
    const readRow = view.container.querySelector<HTMLButtonElement>('[data-testid="mail-row-1"]')!;
    const selectModeBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="mail-select-mode-btn"]',
    )!;
    expect(selectModeBtn.textContent?.trim()).toBe('選取');
    for (const row of [unreadRow, readRow]) {
      const tokens = row.className.split(/\s+/);
      expect(tokens).toContain('px-3');
      expect(tokens).toContain('sm:px-4');
      expect(tokens).not.toContain('px-4');
      expect(tokens).not.toContain('gap-3');
      expect(row.querySelector('.w-2\\.5')).toBeNull();
      // Collapsed leading SelectionCheckbox occupies zero horizontal width outside selection mode
      expect(row.firstElementChild?.className).toContain('w-0');
    }

    expect(unreadRow.querySelector('[data-testid="mail-unread-dot-2"]')).not.toBeNull();
    expect(unreadRow.className).toContain('bg-[var(--accent)]/[0.035]');
    expect(readRow.querySelector('[data-testid="mail-unread-dot-1"]')).toBeNull();
    expect(readRow.className).not.toContain('bg-[var(--accent)]/[0.035]');

    // Entering selection mode via right-click expands SelectionCheckbox, keeps segmented tabs visible,
    // and docks MultiSelectActionBar at the bottom below mail-panel-content
    act(() => {
      readRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(readRow.firstElementChild?.className).toContain('w-5');
    expect(readRow.getAttribute('data-selected')).toBe('true');
    expect(view.container.querySelector('[data-testid="mail-subtab-tracked"]')).not.toBeNull();
    const contentEl = view.container.querySelector('[data-testid="mail-panel-content"]')!;
    const barEl = view.container.querySelector('[data-testid="mail-multiselect-bar"]')!;
    expect(barEl).not.toBeNull();
    expect(barEl.className).toContain('absolute');
    expect(barEl.className).toContain('minptt-dock-up');
    expect(Boolean(contentEl.compareDocumentPosition(barEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(
      view.container.querySelector('[data-testid="mail-batch-delete-btn"]')?.textContent,
    ).toContain('刪除 (1)');

    // Switching to 追蹤 exits selection mode cleanly
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="mail-subtab-tracked"]')!.click();
    });
    expect(view.container.querySelector('[data-testid="mail-multiselect-bar"]')).toBeNull();

    view.unmount();
  });

  it('uses unified dot indicators on both 站內信 and 追蹤 subtabs without harsh solid red pills', async () => {
    const checkSpy = vi
      .spyOn(trackedThreadsStore, 'checkForUpdates')
      .mockResolvedValue({ checkedCount: 0, updatedCount: 0, skippedByCooldown: true });
    try {
      const now = Date.now();
      window.localStorage.removeItem('minptt_tracked_threads_v1');
      trackedThreadsStore.resetForTests();
      trackedThreadsStore.upsert('cmturtle', {
        board: 'Test',
        articleId: 'M.9.A.001',
        title: '有回覆的追蹤文',
        author: 'op',
        source: 'auto_push',
        lastSeenFloor: 1,
        latestKnownFloor: 4,
        myFloors: [1],
        now,
      });
      const raw = JSON.parse(window.localStorage.getItem('minptt_tracked_threads_v1') || '{}');
      raw.byOwner.cmturtle.threads[0].hasReplyToMe = true;
      raw.byOwner.cmturtle.threads[0].firstReplyFloor = 3;
      raw.byOwner.cmturtle.threads[0].lastCheckedAt = now;
      window.localStorage.setItem('minptt_tracked_threads_v1', JSON.stringify(raw));
      trackedThreadsStore.resetForTests();

      const mails = [makeMail(2, '未讀信件', true), makeMail(1, '已讀信件', false)];
      mocks.cachedMails = mails;
      mocks.cachedUpdatedAt = now;
      mocks.fetchMailList.mockResolvedValue(mails);

      const view = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
      await act(async () => {
        await Promise.resolve();
      });

      const inboxBadge = view.container.querySelector<HTMLSpanElement>(
        '[data-testid="mail-subtab-inbox-badge"]',
      );
      const trackedBadge = view.container.querySelector<HTMLSpanElement>(
        '[data-testid="mail-subtab-tracked-badge"]',
      );
      expect(inboxBadge).not.toBeNull();
      expect(trackedBadge).not.toBeNull();
      for (const badge of [inboxBadge!, trackedBadge!]) {
        const tokens = badge.className.split(/\s+/);
        expect(badge.textContent).toBe('');
        expect(badge.getAttribute('aria-hidden')).toBe('true');
        expect(tokens).toContain('h-1.5');
        expect(tokens).toContain('w-1.5');
        expect(tokens).toContain('rounded-full');
        expect(tokens).toContain('bg-rose-400');
        expect(tokens).not.toContain('bg-rose-500');
      }

      // Regular tracked updates (without reply-to-me) also stay unified on the same soft rose dot
      const rawNoReply = JSON.parse(window.localStorage.getItem('minptt_tracked_threads_v1') || '{}');
      rawNoReply.byOwner.cmturtle.threads[0].hasReplyToMe = false;
      rawNoReply.byOwner.cmturtle.threads[0].firstReplyFloor = null;
      window.localStorage.setItem('minptt_tracked_threads_v1', JSON.stringify(rawNoReply));
      trackedThreadsStore.resetForTests();
      const view2 = renderMailPanel(<MailPanel onOpenLogin={vi.fn()} />);
      await act(async () => {
        await Promise.resolve();
      });
      const regularDotTokens = view2.container
        .querySelector('[data-testid="mail-subtab-tracked-badge"]')!
        .className.split(/\s+/);
      expect(regularDotTokens).toContain('bg-rose-400');
      expect(regularDotTokens).not.toContain('bg-[var(--accent-strong)]');
      expect(regularDotTokens).not.toContain('bg-rose-500');

      view.unmount();
      view2.unmount();
    } finally {
      checkSpy.mockRestore();
      window.localStorage.removeItem('minptt_tracked_threads_v1');
      trackedThreadsStore.resetForTests();
    }
  });
});

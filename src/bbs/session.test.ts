import { afterEach, describe, expect, it, vi } from 'vitest';

const nativeBridge = vi.hoisted(() => ({
  isNative: false,
  storedCreds: { username: null as string | null, password: null as string | null },
  vaultAccounts: [] as Array<{ username: string; password: string }>,
  activeUsername: null as string | null,
  loadCredentials: vi.fn<
    (opts?: { username?: string }) => Promise<{ username: string | null; password: string | null }>
  >(),
  saveCredentials: vi.fn<(opts: { username: string; password: string }) => Promise<void>>(),
  clearCredentials: vi.fn<
    (opts?: { username?: string; deactivateOnly?: boolean }) => Promise<void>
  >(),
  listSavedAccounts: vi.fn<() => Promise<{ accounts: string[]; activeUsername: string | null }>>(),
  wsConnect: vi.fn<(opts: { url: string; origin: string }) => Promise<{ token: number }>>(),
  wsSend: vi.fn<(opts: { dataBase64: string }) => Promise<void>>(),
  wsClose: vi.fn<() => Promise<void>>(),
  listeners: new Map<string, Set<(ev?: unknown) => void>>(),
}));

vi.mock('../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../native/pttNative')>('../native/pttNative');
  return {
    ...actual,
    isNativeApp: () => nativeBridge.isNative,
    PttNative: {
      ...actual.PttNative,
      loadCredentials: (opts?: { username?: string }) => nativeBridge.loadCredentials(opts),
      saveCredentials: (opts: { username: string; password: string }) =>
        nativeBridge.saveCredentials(opts),
      clearCredentials: (opts?: { username?: string; deactivateOnly?: boolean }) =>
        nativeBridge.clearCredentials(opts),
      listSavedAccounts: () => nativeBridge.listSavedAccounts(),
      wsConnect: (opts: { url: string; origin: string }) => nativeBridge.wsConnect(opts),
      wsSend: (opts: { dataBase64: string }) => nativeBridge.wsSend(opts),
      wsClose: () => nativeBridge.wsClose(),
      addListener: async (eventName: string, fn: (ev?: unknown) => void) => {
        let set = nativeBridge.listeners.get(eventName);
        if (!set) {
          set = new Set();
          nativeBridge.listeners.set(eventName, set);
        }
        set.add(fn);
        return {
          remove: async () => {
            set?.delete(fn);
          },
        };
      },
    },
  };
});

import { mergeBbsTailPushes } from '../../shared/bbsTailPushes';
import {
  AUTO_LOGIN_FAILURE_BACKOFF_MS,
  AUTO_LOGIN_GUARD_STORAGE_KEY,
  AUTO_LOGIN_MAX_PER_WINDOW,
  AUTO_LOGIN_MIN_INTERVAL_MS,
  AUTO_LOGIN_WINDOW_MS,
  EditPartialError,
  evaluateAutoLoginGuard,
  isEditPartialError,
  PttBbsSession,
  PushPartialError,
  sanitizeBbsLine,
  sanitizeBbsSingleLine,
  type PushArticleResult,
  type PushProgressInfo,
} from './session';
import { base64ToBytes, bytesToBase64 } from '../native/pttNative';
import { resolveBbsAccountState } from '../hooks/useBbsSession';

class FakePttWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakePttWebSocket.CONNECTING;
  binaryType = 'arraybuffer';
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer | string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  sent: string[] = [];

  private readonly onSend: (text: string, ws: FakePttWebSocket) => void;

  constructor(onSend: (text: string, ws: FakePttWebSocket) => void) {
    this.onSend = onSend;
    queueMicrotask(() => {
      this.readyState = FakePttWebSocket.OPEN;
      this.onopen?.({});
    });
  }

  emitScreen(lines: Record<number, string>): void {
    const chunks = ['\x1b[2J'];
    for (const [rowStr, text] of Object.entries(lines)) {
      const r = Number(rowStr) + 1;
      chunks.push(`\x1b[${r};1H${text}`);
    }
    const bytes = new TextEncoder().encode(chunks.join(''));
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this.onmessage?.({ data: ab });
  }

  /** Emits cursor-addressed updates WITHOUT clearing the terminal (\x1b[2J), matching real PTT keystroke echoes. */
  emitPatch(lines: Record<number, string>): void {
    const chunks: string[] = [];
    for (const [rowStr, text] of Object.entries(lines)) {
      const r = Number(rowStr) + 1;
      chunks.push(`\x1b[${r};1H${text}`);
    }
    const bytes = new TextEncoder().encode(chunks.join(''));
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this.onmessage?.({ data: ab });
  }

  send(data: ArrayBuffer | Uint8Array | string): void {
    const text =
      typeof data === 'string'
        ? data
        : new TextDecoder('utf-8').decode(
            data instanceof ArrayBuffer ? new Uint8Array(data) : data,
          );
    this.sent.push(text);
    queueMicrotask(() => this.onSend(text, this));
  }

  close(): void {
    this.readyState = FakePttWebSocket.CLOSED;
    this.onclose?.({});
  }
}

const MAIN_MENU_SCREEN: Record<number, string> = {
  0: '【主功能表】                     批踢踢實業坊',
  14: '                      (F)avorite     【 我 的 最愛 】',
  16: '                      (M)ail         【 私人信件區 】',
  22: '                      (G)oodbye         離開，再見…',
  23: ' 主選單  | demo | 線上100人 (h)說明',
};

const MAIL_MENU_SCREEN: Record<number, string> = {
  0: '【電子郵件】',
  5: '  (R)ead   讀取信件',
  23: ' 郵件選單',
};

const BOARD_LIST_SCREEN: Record<number, string> = {
  0: '【板主:SYSOP】 測試板                                     看板《Test》',
  1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
  2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
  18: '●  707    12/27 demo         □ [測試] Hello',
  20: '    ★  !   1/19 mod          □ [公告] 水桶一年+退文起跳',
  23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
};

function installMockWs(handler: (text: string, ws: FakePttWebSocket) => void) {
  const OriginalWs = globalThis.WebSocket;
  const OriginalWindow = globalThis.window;
  let lastWs: FakePttWebSocket | null = null;

  class MockWs extends FakePttWebSocket {
    constructor() {
      super(handler);
      lastWs = this;
    }
  }

  (globalThis as unknown as Record<string, unknown>).WebSocket = MockWs;
  (globalThis as unknown as Record<string, unknown>).window = {
    location: { protocol: 'https:', host: 'localhost' },
    localStorage: {
      getItem: (k: string) => (k === 'minptt_analytics_opt_out' ? '1' : null),
      setItem: () => {},
      removeItem: () => {},
    },
  };

  return {
    getWs: () => lastWs!,
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).WebSocket = OriginalWs;
      (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
    },
  };
}

describe('PttBbsSession protocol state machine', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    nativeBridge.isNative = false;
    nativeBridge.storedCreds = { username: null, password: null };
    nativeBridge.vaultAccounts = [];
    nativeBridge.activeUsername = null;
    nativeBridge.listeners.clear();
    vi.restoreAllMocks();
  });

  it('re-indexes cachedMailList and clears cachedMailDetails after deleteMail without resurrecting stale indices', async () => {
    let stage: 'login_user' | 'login_pass' | 'main' | 'mail_menu' | 'inbox' | 'confirm_del' =
      'login_user';
    let mails = [
      { index: 1, date: '12/25', author: 'alice', title: 'First mail' },
      { index: 2, date: '12/26', author: 'bob', title: 'Second mail' },
      { index: 3, date: '12/27', author: 'carol', title: 'Third mail' },
    ];

    const renderInbox = (): Record<number, string> => {
      const s: Record<number, string> = {
        0: '【私人信件區】',
        2: '  編號    日 期  作 者       信 件 標 題',
        23: ' 閱讀信件',
      };
      mails.forEach((m, i) => {
        s[3 + i] = `   ${String(m.index).padStart(3, ' ')}    ${m.date} ${m.author.padEnd(12, ' ')} □ ${m.title}`;
      });
      return s;
    };

    const env = installMockWs((text, ws) => {
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 'm\r') {
        stage = 'mail_menu';
        ws.emitScreen(MAIL_MENU_SCREEN);
        return;
      }
      if (stage === 'mail_menu' && text === 'r\r') {
        stage = 'inbox';
        ws.emitScreen(renderInbox());
        return;
      }
      if (stage === 'inbox') {
        if (text === '$') {
          ws.emitScreen(renderInbox());
        } else if (text === '2\r') {
          ws.emitScreen({ ...renderInbox(), 4: '●   2    12/26 bob          □ Second mail' });
        } else if (text === 'd') {
          stage = 'confirm_del';
          ws.emitScreen({ ...renderInbox(), 23: '確定要刪除嗎 [y/N]?' });
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
        return;
      }
      if (stage === 'confirm_del' && text === 'y\r') {
        // Simulate pttbbs .DIR compaction: remove #2, shift #3 -> #2
        mails = [
          { index: 1, date: '12/25', author: 'alice', title: 'First mail' },
          { index: 2, date: '12/27', author: 'carol', title: 'Third mail' },
        ];
        stage = 'inbox';
        ws.emitScreen(renderInbox());
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    // Concurrent fetchMailList calls must deduplicate via inFlightMailList and keep isAuthenticated=true
    const seenBusyAuth: boolean[] = [];
    const unsub = session.subscribe((snap) => {
      if (snap.isBusy) seenBusyAuth.push(snap.isAuthenticated);
    });
    const [listA, listB] = await Promise.all([session.fetchMailList(1), session.fetchMailList(1)]);
    unsub();

    expect(listA).toBe(listB);
    expect(listA.map((m) => [m.index, m.title])).toEqual([
      [3, 'Third mail'],
      [2, 'Second mail'],
      [1, 'First mail'],
    ]);
    expect(seenBusyAuth.length).toBeGreaterThan(0);
    expect(seenBusyAuth.every(Boolean)).toBe(true);

    // Seed a cached mail detail for #3 before deleting #2
    (session as unknown as { cachedMailDetails: Map<number, unknown> }).cachedMailDetails.set(3, {
      index: 3,
      author: 'carol',
      authorId: 'carol',
      title: 'Third mail',
      date: '12/27',
      lines: ['body'],
    });

    await session.deleteMail(2);

    // Cache must clear detail map & decrement index 3 -> 2 immediately
    expect(session.getCachedMailDetail(3)).toBeNull();
    expect(session.getCachedMailDetail(2)).toBeNull();
    expect(session.getCachedMailList().mails.map((m) => [m.index, m.title])).toEqual([
      [2, 'Third mail'],
      [1, 'First mail'],
    ]);

    // Subsequent fetchMailList must NOT resurrect old #3
    const refreshed = await session.fetchMailList(1);
    expect(refreshed.map((m) => [m.index, m.title])).toEqual([
      [2, 'Third mail'],
      [1, 'First mail'],
    ]);

    session.disconnect(false);
  });

  it('handles replyArticle with 採用原標題 on row 21, custom title, and 檔案處理 one-shot save', async () => {
    let stage = 'login_user';
    const seenCommands: string[] = [];

    const env = installMockWs((text, ws) => {
      seenCommands.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 's') {
        stage = 'select_board';
        ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
        return;
      }
      if (stage === 'select_board' && text === 'Test\r') {
        stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
        return;
      }
      if (stage === 'board') {
        if (text.startsWith('#')) {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1hB--asE' });
          setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 15);
        } else if (text === 'y') {
          stage = 'reply_dest';
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            22: '▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F]',
          });
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
        return;
      }
      if (stage === 'reply_dest' && text === 'f\r') {
        stage = 'reply_adopt';
        ws.emitScreen({
          19: '發表文章於【 Test 】 看板',
          20: '原標題: Re: [測試] Hello',
          21: '採用原標題[Y/n]?',
        });
        return;
      }
      if (stage === 'reply_adopt' && text === 'n\r') {
        stage = 'reply_custom_title';
        ws.emitScreen({
          19: '發表文章於【 Test 】 看板',
          20: '原標題: Re: [測試] Hello',
          21: '採用原標題[Y/n]? n',
          22: '標題：',
        });
        return;
      }
      if (stage === 'reply_custom_title' && text.endsWith('\r')) {
        stage = 'reply_quote';
        ws.emitScreen({
          19: '發表文章於【 Test 】 看板',
          22: '請問要引用原文嗎(Y/N/All/Repost)?[Y]',
        });
        return;
      }
      if (stage === 'reply_quote' && text === 'n\r') {
        stage = 'editor';
        ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
        return;
      }
      if (stage === 'editor' && text === '\x18') {
        stage = 'save_menu';
        ws.emitScreen({ 0: '檔案處理', 23: '確定要儲存檔案嗎 [S]儲存' });
        return;
      }
      if (stage === 'save_menu' && text === 's\r') {
        stage = 'sign_menu';
        ws.emitScreen({
          0: '檔案處理',
          1: '確定要儲存檔案嗎 s',
          22: '選擇簽名檔 (0=不加 x=隨機)',
        });
        return;
      }
      if (stage === 'sign_menu' && text === '0\r') {
        stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    await session.replyArticle({
      board: 'Test',
      aid: '#1hB--asE',
      title: 'Re: [測試] Custom Title',
      body: 'Reply body line',
      quoteOriginal: false,
    });

    expect(seenCommands).toContain('f\r');
    expect(seenCommands).toContain('n\r');
    expect(seenCommands).toContain('Re: [測試] Custom Title\r');
    expect(seenCommands).toContain('Reply body line\r');
    expect(seenCommands).toContain('s\r');
    expect(seenCommands).toContain('0\r');
    expect(session.getSnapshot().status).toBe('logged_in');

    session.disconnect(false);
  });

  it('returns newly published { aid, articleId } past pinned ★ notices via $ -> k -> Q', async () => {
    let stage = 'login_user';
    const seenCommands: string[] = [];

    const boardAfterPostPinnedCursor: Record<number, string> = {
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      18: '   708    12/27 demo         □ [測試] New Published Post',
      19: '    ★  !   1/19 mtdas        □ [公告] 每週六清除',
      20: '●   ★  !   9/10 hank2579     □ [公告] 板規',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    };
    const boardCursorOnPost: Record<number, string> = {
      ...boardAfterPostPinnedCursor,
      18: '●  708    12/27 demo         □ [測試] New Published Post',
      20: '    ★  !   9/10 hank2579     □ [公告] 板規',
    };

    const env = installMockWs((text, ws) => {
      seenCommands.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 's') {
        stage = 'select_board';
        ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
        return;
      }
      if (stage === 'select_board' && text === 'Test\r') {
        stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
        return;
      }
      if (stage === 'board') {
        if (text === '\x10') {
          stage = 'post_cat';
          ws.emitScreen({
            19: '發表文章於【 Test 】 看板',
            21: '種類：1.閒聊 2.測試 (1-2或不選)',
          });
        } else if (text === '$') {
          ws.emitScreen(boardAfterPostPinnedCursor);
        } else if (text === 'kk') {
          ws.emitScreen(boardCursorOnPost);
        } else if (text === 'Q') {
          stage = 'q_info';
          ws.emitScreen({
            ...boardCursorOnPost,
            13: '┌─────────────────────────────────────┐',
            14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] New Published Post   │',
            15: '│ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html        │',
            16: '└─────────────────────────────────────┘',
          });
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
        return;
      }
      if (stage === 'q_info' && text === ' ') {
        stage = 'board';
        ws.emitScreen(boardCursorOnPost);
        return;
      }
      if (stage === 'post_cat' && text === '\r') {
        stage = 'post_title';
        ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
        return;
      }
      if (stage === 'post_title' && text.endsWith('\r')) {
        stage = 'editor';
        ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
        return;
      }
      if (stage === 'editor' && text === '\x18') {
        stage = 'save_menu';
        ws.emitScreen({ 0: '檔案處理', 23: '確定要儲存檔案嗎 [S]儲存' });
        return;
      }
      if (stage === 'save_menu' && text === 's\r') {
        stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    const result = await session.postArticle({
      board: 'Test',
      category: '測試',
      title: 'New Published Post',
      body: 'Body text',
    });

    expect(result).toEqual({
      aid: '#1Kd-77xF',
      articleId: 'M.1419764167.A.ECF',
    });
    expect(seenCommands).toContain('$');
    expect(seenCommands).toContain('kk');
    expect(seenCommands).toContain('Q');
    expect(session.getSnapshot().status).toBe('logged_in');

    session.disconnect(false);
  });

  it('deletes own article via 2026 full-screen form + pressanykey and handles m-marked rejection cleanly', async () => {
    let stage = 'login_user';
    let mode: 'ok_2026' | 'marked_reject' = 'ok_2026';
    const seenCommands: string[] = [];

    const env = installMockWs((text, ws) => {
      seenCommands.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 's') {
        stage = 'select_board';
        ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
        return;
      }
      if (stage === 'select_board' && text === 'Test\r') {
        stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
        return;
      }
      if (stage === 'board') {
        if (text.startsWith('#')) {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
          setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 15);
        } else if (text === 'Q') {
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
            23: ' 文章資訊',
          });
        } else if (text === 'd') {
          if (mode === 'marked_reject') {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '文章被標記，無法刪除，請洽板主' });
          } else {
            stage = 'del_confirm';
            ws.emitScreen({
              0: '【刪除文章】 看板《Test》',
              2: '   707   12/27 demo         □ [測試] Hello',
              4: '請確定刪除(Y/N)?[N] ',
            });
          }
        } else if (text === ' ') {
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
        return;
      }
      if (stage === 'del_confirm' && text === 'y\r') {
        stage = 'del_done_notice';
        ws.emitScreen({
          0: '【刪除文章】 看板《Test》',
          4: '已刪除文章。',
          23: '請按任意鍵繼續',
        });
        return;
      }
      if (stage === 'del_done_notice' && text === ' ') {
        stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    // 1. Successful deletion on 2026 full-screen form
    await session.deleteArticle('Test', '#1Kd-77xF');
    expect(seenCommands).toContain('#1Kd-77xF\r');
    expect(seenCommands).toContain('d');
    expect(seenCommands).toContain('y\r');
    expect(session.getSnapshot().status).toBe('logged_in');

    // 2. Rejection when article is m-marked
    mode = 'marked_reject';
    await expect(session.deleteArticle('Test', '#1Kd-77xF')).rejects.toThrow('標記保留');
    expect(session.getSnapshot().status).toBe('logged_in');

    session.disconnect(false);
  });

  it('fetches multi-page favorites (>4 pages, folders/separators, remembered cursor, split frame) with cache & deduplication', async () => {
    type FavEntry = { kind: 'board' | 'folder' | 'separator'; name: string };
    // Build 85 items across 5 pages:
    // - Page 1 (1..20): boards including tight 7X hidden board
    // - Page 2 (21..40): ONLY folders & separators (must NOT stop pagination early!)
    // - Pages 3..5 (41..85): remaining boards
    const favItems: FavEntry[] = [];
    for (let i = 1; i <= 85; i++) {
      if (i >= 21 && i <= 40) {
        favItems.push(i % 2 === 0 ? { kind: 'folder', name: 'MyFavFolder' } : { kind: 'separator', name: '------------' });
      } else if (i === 7) {
        favItems.push({ kind: 'board', name: 'forsale' });
      } else {
        favItems.push({ kind: 'board', name: `Board_${String(i).padStart(2, '0')}` });
      }
    }
    const expectedBoards = favItems.filter((x) => x.kind === 'board').map((x) => x.name);

    let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'subfav' = 'login_user';
    // Simulate PTT remembering cursor on page 2 (#21) upon entry!
    let cursorIdx = 20; // 0-based -> item #21
    let favEntriesCount = 0;

    const renderEmptySubfav = (): Record<number, string> => ({
      0: '【看板列表】                     批踢踢實業坊',
      1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });

    const renderFavPage = (withFavoritesFooter = true): Record<number, string> => {
      const pageStart = Math.floor(cursorIdx / 20) * 20;
      const pageSlice = favItems.slice(pageStart, pageStart + 20);
      const s: Record<number, string> = {
        0: '【看板列表】                     批踢踢實業坊',
        1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
        2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        23: withFavoritesFooter
          ? ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明'
          : ' 主選單  [ 處女時 ]    12/27 週日 10:09 | demo | 線上17998人       (h)說明',
      };
      pageSlice.forEach((item, offset) => {
        const absNum = pageStart + offset + 1;
        const cur = pageStart + offset === cursorIdx ? '●' : ' ';
        if (item.kind === 'folder') {
          s[3 + offset] = `${cur}  ${String(absNum).padStart(3, ' ')}   MyFavFolder  目錄 ◇ 子目錄`;
        } else if (item.kind === 'separator') {
          s[3 + offset] = `${cur}  ${String(absNum).padStart(3, ' ')}   ------------ ---- ------------------------`;
        } else if (absNum === 7) {
          s[3 + offset] = `${cur}  ${String(absNum).padStart(3, ' ')}X  ${item.name.padEnd(12, ' ')} [隱板]  [唯讀]`;
        } else {
          s[3 + offset] = `${cur}  ${String(absNum).padStart(3, ' ')} ˇ ${item.name.padEnd(12, ' ')} 綜合 ◎說明`;
        }
      });
      return s;
    };

    const env = installMockWs((text, ws) => {
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 'f\r') {
        favEntriesCount++;
        stage = 'fav';
        // Simulate real PTT 2-chunk frame: chunk 1 has 【看板列表】 with stale 主選單 footer,
        // chunk 2 arrives shortly after with the real 我的最愛 footer!
        ws.emitScreen(renderFavPage(false));
        setTimeout(() => ws.emitScreen(renderFavPage(true)), 20);
        return;
      }
      if (stage === 'fav') {
        if (text === '\x1b[1~' || text === '1\r') {
          cursorIdx = 0;
          ws.emitScreen(renderFavPage(true));
        } else if (/^\d+\r$/.test(text)) {
          const target = parseInt(text, 10) - 1;
          cursorIdx = Math.max(0, Math.min(favItems.length - 1, target));
          ws.emitScreen(renderFavPage(true));
        } else if (text === '\r' && favItems[cursorIdx]?.kind === 'folder') {
          stage = 'subfav';
          ws.emitScreen(renderEmptySubfav());
        } else if (text === '\x1b[6~') {
          const curPageStart = Math.floor(cursorIdx / 20) * 20;
          const nextPageStart = curPageStart + 20;
          if (nextPageStart < favItems.length) {
            cursorIdx = nextPageStart;
          } else if (cursorIdx < favItems.length - 1) {
            cursorIdx = favItems.length - 1;
          } else {
            cursorIdx = 0; // wrap around like real PTT
          }
          ws.emitScreen(renderFavPage(true));
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      } else if (stage === 'subfav') {
        if (text.includes('\x1b[D')) {
          stage = 'fav';
          ws.emitScreen(renderFavPage(true));
        }
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    expect(session.getCachedFavorites()).toBeNull();

    // Concurrent non-forced calls deduplicate into a SINGLE BBS traversal
    const [resA, resB] = await Promise.all([
      session.fetchFavorites(),
      session.fetchFavorites(),
    ]);

    expect(favEntriesCount).toBe(1);
    expect(resA).toEqual(expectedBoards);
    expect(resB).toEqual(expectedBoards);
    expect(resA).toContain('forsale');
    expect(resA).toHaveLength(65); // 85 total - 20 folders/separators on page 2
    expect(session.getCachedFavorites()).toEqual(expectedBoards);

    // Non-forced call serves instant cache without touching BBS
    const cachedCall = await session.fetchFavorites();
    expect(cachedCall).toEqual(expectedBoards);
    expect(favEntriesCount).toBe(1);

    // Forced call bypasses cache and re-fetches from PTT
    const forcedCall = await session.fetchFavorites({ force: true });
    expect(forcedCall).toEqual(expectedBoards);
    expect(favEntriesCount).toBe(2);

    // Disconnect clears favorites cache
    session.disconnect(false);
    expect(session.getCachedFavorites()).toBeNull();
  });

  it('distinguishes genuine empty favorites from navigation failure without wiping cached favorites', async () => {
    let stage: 'login_user' | 'login_pass' | 'main' | 'fav' = 'login_user';
    let mode: 'empty' | 'fail_nav' = 'empty';

    const emptyFavScreen: Record<number, string> = {
      0: '【看板列表】                     批踢踢實業坊',
      1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    };

    const env = installMockWs((text, ws) => {
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 'f\r') {
        if (mode === 'empty') {
          stage = 'fav';
          ws.emitScreen(emptyFavScreen);
        }
        // In fail_nav mode, PTT never enters Favorites
        return;
      }
      if (stage === 'fav' && text.includes('\x1b[D')) {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    // 1. Genuine empty favorites returns [] and caches []
    const emptyRes = await session.fetchFavorites({ force: true });
    expect(emptyRes).toEqual([]);
    expect(session.getCachedFavorites()).toEqual([]);

    // Seed cache to verify a failed refresh does NOT wipe existing favorites
    (session as unknown as { cachedFavorites: string[] }).cachedFavorites = ['Gossiping', 'NBA'];

    // 2. Navigation failure throws (with shorter timer check via fake timeout or direct disconnect)
    mode = 'fail_nav';
    vi.useFakeTimers();
    const failPromise = session.fetchFavorites({ force: true });
    const caught = failPromise.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(7_500);
    vi.useRealTimers();

    const err = await caught;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('無法進入 PTT 我的最愛');
    expect(session.getCachedFavorites()).toEqual(['Gossiping', 'NBA']);

    session.disconnect(false);
  });

  it('supports safe two-way addFavoriteBoard / removeFavoriteBoard with CompleteBoard echo guard & rollback', async () => {
    const knownBoards = ['Gossiping', 'NBA', 'Notebook', 'Test'];
    type Item = { kind: 'board' | 'folder'; name: string };
    const favs: Item[] = [
      { kind: 'folder', name: 'MyFavFolder' },
      { kind: 'board', name: 'Gossiping' },
      { kind: 'board', name: 'NBA' },
    ];
    let stage:
      | 'login_user'
      | 'login_pass'
      | 'main'
      | 'fav'
      | 'subfav'
      | 'add_prompt'
      | 'del_confirm' = 'login_user';
    let cursorIdx = 0;
    let addBuffer = '';
    const sentLog: string[] = [];

    const renderFav = (opts: { add?: boolean; del?: boolean } = {}): Record<number, string> => {
      const s: Record<number, string> = {
        0: opts.add ? '【 增加我的最愛 】' : '【看板列表】                     批踢踢實業坊',
        1: opts.add
          ? `請輸入欲加入的看板名稱(按空白鍵自動搜尋)：${addBuffer}`
          : '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
        2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        23: opts.del
          ? '你確定刪除嗎? [N/y]'
          : ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
      };
      favs.forEach((item, idx) => {
        const cur = idx === cursorIdx ? '●' : ' ';
        const num = String(idx + 1).padStart(3, ' ');
        s[3 + idx] =
          item.kind === 'folder'
            ? `${cur}  ${num}   MyFavFolder  目錄 ◇ 我的資料夾`
            : `${cur}  ${num} ˇ ${item.name.padEnd(12, ' ')} 綜合 ◎說明`;
      });
      return s;
    };

    const env = installMockWs((text, ws) => {
      sentLog.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 'f\r') {
        stage = 'fav';
        ws.emitScreen(renderFav());
        return;
      }
      if (stage === 'fav') {
        if (text === '$') {
          cursorIdx = Math.max(0, favs.length - 1);
          ws.emitScreen(renderFav());
        } else if (text === '\x1b[1~') {
          cursorIdx = 0;
          ws.emitScreen(renderFav());
        } else if (/^\d+\r$/.test(text)) {
          const target = parseInt(text, 10) - 1;
          cursorIdx = Math.max(0, Math.min(favs.length - 1, target));
          ws.emitScreen(renderFav());
        } else if (text === '\r' && favs[cursorIdx]?.kind === 'folder') {
          stage = 'subfav';
          ws.emitScreen({
            0: '【看板列表】                     批踢踢實業坊',
            2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
            23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
          });
        } else if (text === 'a') {
          stage = 'add_prompt';
          addBuffer = '';
          ws.emitScreen(renderFav({ add: true }));
        } else if (text === 'd') {
          stage = 'del_confirm';
          ws.emitScreen(renderFav({ del: true }));
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
        return;
      }
      if (stage === 'subfav') {
        if (text.includes('\x1b[D')) {
          stage = 'fav';
          ws.emitScreen(renderFav());
        }
        return;
      }
      if (stage === 'add_prompt') {
        for (const ch of text) {
          if (ch === '\x08') {
            addBuffer = addBuffer.slice(0, -1);
          } else if (ch === '\r') {
            if (!addBuffer) {
              stage = 'fav';
              ws.emitScreen(renderFav());
              return;
            }
            const exact = knownBoards.find((b) => b.toLowerCase() === addBuffer.toLowerCase());
            const prefixMatches = knownBoards.filter((b) =>
              b.toLowerCase().startsWith(addBuffer.toLowerCase()),
            );
            const resolved = exact ?? (prefixMatches.length === 1 ? prefixMatches[0] : null);
            if (resolved) {
              const existingIdx = favs.findIndex(
                (f) => f.kind === 'board' && f.name.toLowerCase() === resolved.toLowerCase(),
              );
              if (existingIdx >= 0) {
                cursorIdx = existingIdx;
              } else {
                favs.push({ kind: 'board', name: resolved });
                cursorIdx = favs.length - 1;
              }
            }
            addBuffer = '';
            stage = 'fav';
            ws.emitScreen(renderFav());
            return;
          } else {
            // Simulate real pttbbs CompleteBoard filtering characters that have no board prefix match
            const candidate = addBuffer + ch;
            const hasPrefix = knownBoards.some((b) =>
              b.toLowerCase().startsWith(candidate.toLowerCase()),
            );
            if (hasPrefix) {
              addBuffer = candidate;
            }
          }
        }
        ws.emitScreen(renderFav({ add: true }));
        return;
      }
      if (stage === 'del_confirm') {
        if (text === 'y\r') {
          favs.splice(cursorIdx, 1);
          cursorIdx = Math.max(0, Math.min(favs.length - 1, cursorIdx));
        }
        stage = 'fav';
        ws.emitScreen(renderFav());
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    // Initial fetch populates cache
    expect(await session.fetchFavorites({ force: true })).toEqual(['Gossiping', 'NBA']);

    // 1. Add 'Test' (case-insensitive input -> canonical 'Test')
    await session.addFavoriteBoard('test');
    expect(favs.map((f) => f.name)).toEqual(['MyFavFolder', 'Gossiping', 'NBA', 'Test']);
    expect(session.getCachedFavorites()).toEqual(['Gossiping', 'NBA', 'Test']);
    expect(session.getCachedFavoriteTree()).toEqual([
      { kind: 'folder', title: '我的資料夾', pttIndex: 1, items: [] },
      { kind: 'board', board: 'Gossiping', pttIndex: 2 },
      { kind: 'board', board: 'NBA', pttIndex: 3 },
      { kind: 'board', board: 'Test', pttIndex: 4 },
    ]);

    // 2. Reject nonexistent board BEFORE pressing Enter (CompleteBoard only echoed 'NoteBo')
    await expect(session.addFavoriteBoard('NotARealBoard999')).rejects.toThrow('找不到看板');
    expect(favs.map((f) => f.name)).toEqual(['MyFavFolder', 'Gossiping', 'NBA', 'Test']);
    expect(session.getCachedFavorites()).toEqual(['Gossiping', 'NBA', 'Test']);

    // 3. Reject prefix-only input ('NoteBo') that CompleteBoard auto-completes to 'Notebook',
    // rolling back the unintended brand-new row cleanly!
    await expect(session.addFavoriteBoard('NoteBo')).rejects.toThrow('找不到看板');
    expect(favs.map((f) => f.name)).toEqual(['MyFavFolder', 'Gossiping', 'NBA', 'Test']);
    expect(session.getCachedFavorites()).toEqual(['Gossiping', 'NBA', 'Test']);

    // 4. Remove 'Test' safely without touching folder 'MyFavFolder' or other boards
    await session.removeFavoriteBoard('Test');
    expect(favs.map((f) => f.name)).toEqual(['MyFavFolder', 'Gossiping', 'NBA']);
    expect(session.getCachedFavorites()).toEqual(['Gossiping', 'NBA']);
    expect(session.getCachedFavoriteTree()).toEqual([
      { kind: 'folder', title: '我的資料夾', pttIndex: 1, items: [] },
      { kind: 'board', board: 'Gossiping', pttIndex: 2 },
      { kind: 'board', board: 'NBA', pttIndex: 3 },
    ]);

    // 5. Removing an absent board is a safe idempotent no-op (must NOT press 'd')
    const dCountBefore = sentLog.filter((s) => s === 'd').length;
    await session.removeFavoriteBoard('NotInFavs');
    expect(sentLog.filter((s) => s === 'd').length).toBe(dCountBefore);
    expect(favs.map((f) => f.name)).toEqual(['MyFavFolder', 'Gossiping', 'NBA']);

    session.disconnect(false);
  });

  it('moves favorites UP/DOWN across pages with interleaved folders & separators, clamping, and no-op handling', async () => {
    type Item = { kind: 'board' | 'folder' | 'separator'; name: string };
    // 25 entries across 2 pages (page 1: #1..#20, page 2: #21..#25), interleaving folders & separators:
    // #1 MyFavFolder, #2 Gossiping (board 0), #3 ---, #4 NBA (board 1), #5 C_Chat (board 2),
    // #6..#22 Board_06..Board_22, #23 MyFavFolder, #24 Stock (board 20), #25 Test (board 21)
    const favs: Item[] = [
      { kind: 'folder', name: 'MyFavFolder' },
      { kind: 'board', name: 'Gossiping' },
      { kind: 'separator', name: '------------' },
      { kind: 'board', name: 'NBA' },
      { kind: 'board', name: 'C_Chat' },
    ];
    for (let i = 6; i <= 22; i++) {
      favs.push({ kind: 'board', name: `Board_${String(i).padStart(2, '0')}` });
    }
    favs.push({ kind: 'folder', name: 'MyFavFolder' });
    favs.push({ kind: 'board', name: 'Stock' });
    favs.push({ kind: 'board', name: 'Test' });

    const getBoardsOnly = () => favs.filter((f) => f.kind === 'board').map((f) => f.name);

    let stage:
      | 'login_user'
      | 'login_pass'
      | 'main'
      | 'fav'
      | 'subfav'
      | 'move_prompt'
      | 'move_err' = 'login_user';
    let cursorIdx = 0; // 0-based into favs
    const sentLog: string[] = [];

    const renderFav = (opts: { movePrompt?: boolean; moveErr?: boolean } = {}): Record<number, string> => {
      const pageStart = Math.floor(cursorIdx / 20) * 20;
      const pageSlice = favs.slice(pageStart, pageStart + 20);
      const s: Record<number, string> = {
        0: '【看板列表】                     批踢踢實業坊',
        1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
        2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        23: opts.moveErr
          ? ' ◆ 輸入範圍有誤!                                               [按任意鍵繼續]'
          : ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
      };
      pageSlice.forEach((item, offset) => {
        const absNum = pageStart + offset + 1;
        const cur = pageStart + offset === cursorIdx ? '●' : ' ';
        const num = String(absNum).padStart(3, ' ');
        if (item.kind === 'folder') {
          s[3 + offset] = `${cur}  ${num}   MyFavFolder  目錄 ◇ 子目錄`;
        } else if (item.kind === 'separator') {
          s[3 + offset] = `${cur}  ${num}   ------------ ---- ------------------------`;
        } else {
          s[3 + offset] = `${cur}  ${num} ˇ ${item.name.padEnd(12, ' ')} 綜合 ◎說明`;
        }
      });
      if (opts.movePrompt || opts.moveErr) {
        s[22] = '請輸入新次序:';
      }
      return s;
    };

    const env = installMockWs((text, ws) => {
      sentLog.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 'f\r') {
        stage = 'fav';
        ws.emitScreen(renderFav());
        return;
      }
      if (stage === 'fav') {
        if (text === '\x1b[1~') {
          cursorIdx = 0;
          ws.emitScreen(renderFav());
        } else if (text === '\x1b[6~') {
          const curPageStart = Math.floor(cursorIdx / 20) * 20;
          const nextPageStart = curPageStart + 20;
          cursorIdx =
            nextPageStart < favs.length
              ? nextPageStart
              : cursorIdx < favs.length - 1
                ? favs.length - 1
                : 0;
          ws.emitScreen(renderFav());
        } else if (/^\d+\r$/.test(text)) {
          const target = parseInt(text, 10) - 1;
          cursorIdx = Math.max(0, Math.min(favs.length - 1, target));
          ws.emitScreen(renderFav());
        } else if (text === '\r' && favs[cursorIdx]?.kind === 'folder') {
          stage = 'subfav';
          ws.emitScreen({
            0: '【看板列表】                     批踢踢實業坊',
            2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
            23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
          });
        } else if (text === 'M') {
          stage = 'move_prompt';
          ws.emitScreen(renderFav({ movePrompt: true }));
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
        return;
      }
      if (stage === 'subfav') {
        if (text.includes('\x1b[D')) {
          stage = 'fav';
          ws.emitScreen(renderFav());
        }
        return;
      }
      if (stage === 'move_prompt') {
        const cleaned = text.replace(/\x08/g, '').trim();
        const destNum = /^\d+$/.test(cleaned) ? parseInt(cleaned, 10) : NaN;
        if (!Number.isFinite(destNum) || destNum < 1 || destNum > favs.length) {
          stage = 'move_err';
          ws.emitScreen(renderFav({ moveErr: true }));
          return;
        }
        // Mirror exact pttbbs fav_move: remove at cursorIdx, insert at destNum-1, keep cursorIdx unchanged!
        const [moved] = favs.splice(cursorIdx, 1);
        favs.splice(destNum - 1, 0, moved);
        stage = 'fav';
        ws.emitScreen(renderFav());
        return;
      }
      if (stage === 'move_err' && text === ' ') {
        stage = 'fav';
        ws.emitScreen(renderFav());
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    const initialBoards = await session.fetchFavorites({ force: true });
    expect(initialBoards).toHaveLength(22);
    expect(initialBoards[0]).toBe('Gossiping');
    expect(initialBoards[21]).toBe('Test');

    // 1. Move UP cross-page: 'test' (case-insensitive, board 21, PTT #25) -> board 0 (PTT #2, keeping #1 MyFavFolder!)
    const afterUp = await session.moveFavoriteBoard('test', 0);
    expect(afterUp[0]).toBe('Test');
    expect(afterUp[1]).toBe('Gossiping');
    expect(afterUp[2]).toBe('NBA');
    expect(favs[0]).toEqual({ kind: 'folder', name: 'MyFavFolder' }); // folder at #1 untouched!
    expect(favs[1]).toEqual({ kind: 'board', name: 'Test' }); // landed at PTT #2!
    expect(session.getCachedFavorites()).toEqual(afterUp);
    expect(await session.fetchFavorites({ force: true })).toEqual(afterUp);

    // 2. Move DOWN across separator: 'Test' (board 0, PTT #2) -> board 2 (currently NBA at PTT #5 after #1 Folder, #2 Test, #3 Gossiping, #4 Sep, #5 NBA)
    const afterDown = await session.moveFavoriteBoard('Test', 2);
    expect(afterDown.slice(0, 4)).toEqual(['Gossiping', 'NBA', 'Test', 'C_Chat']);
    expect(getBoardsOnly()).toEqual(afterDown);
    expect(favs[0]).toEqual({ kind: 'folder', name: 'MyFavFolder' });
    expect(favs[1]).toEqual({ kind: 'board', name: 'Gossiping' });
    expect(favs[2]).toEqual({ kind: 'separator', name: '------------' });
    expect(favs[3]).toEqual({ kind: 'board', name: 'NBA' });
    expect(favs[4]).toEqual({ kind: 'board', name: 'Test' });
    expect(session.getCachedFavorites()).toEqual(afterDown);

    // 3. Out-of-range clamping: -10 clamps to 0; 999 clamps to last board index (21)
    const clampedTop = await session.moveFavoriteBoard('Test', -10);
    expect(clampedTop[0]).toBe('Test');
    expect(getBoardsOnly()).toEqual(clampedTop);

    const clampedBottom = await session.moveFavoriteBoard('Test', 999);
    expect(clampedBottom[clampedBottom.length - 1]).toBe('Test');
    expect(getBoardsOnly()).toEqual(clampedBottom);

    // 4. No-op move (already at last index) must NOT send 'M'
    const mCountBeforeNoop = sentLog.filter((s) => s === 'M').length;
    const afterNoop = await session.moveFavoriteBoard('Test', clampedBottom.length - 1);
    expect(sentLog.filter((s) => s === 'M').length).toBe(mCountBeforeNoop);
    expect(afterNoop).toEqual(clampedBottom);

    // 5. Absent board & non-finite index reject cleanly without sending 'M'
    const mCountBeforeErr = sentLog.filter((s) => s === 'M').length;
    await expect(session.moveFavoriteBoard('NoSuchBoard', 0)).rejects.toThrow('找不到看板');
    await expect(session.moveFavoriteBoard('Test', Number.NaN)).rejects.toThrow('無效的目標位置');
    expect(sentLog.filter((s) => s === 'M').length).toBe(mCountBeforeErr);
    expect(session.getSnapshot().status).toBe('logged_in');

    session.disconnect(false);
  });

  it('aborts moveFavoriteBoard safely on cursor mismatch, sort mode, range error, and article-count mode', async () => {
    type Mode = 'cursor_mismatch' | 'sort_mode' | 'range_error' | 'count_mode';
    let mode: Mode = 'cursor_mismatch';
    let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'move_prompt' | 'anykey' = 'login_user';
    const sentLog: string[] = [];

    const renderFav = (opts: { movePrompt?: boolean; anykeyMsg?: string } = {}): Record<number, string> => {
      const s: Record<number, string> = {
        0: '【看板列表】                     批踢踢實業坊',
        1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
        2:
          mode === 'count_mode'
            ? '   總數   看  板       類別   中   文   敘   述                 … 板   主'
            : '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        3:
          mode === 'count_mode'
            ? '●   HOT ˇ Gossiping    綜合 ◎說明'
            : '●    1   MyFavFolder  目錄 ◇ 資料夾',
        4:
          mode === 'count_mode'
            ? '    120 ˇ NBA          綜合 ◎說明'
            : '      2 ˇ Gossiping    綜合 ◎說明',
        5:
          mode === 'count_mode'
            ? '     50 ˇ C_Chat       綜合 ◎說明'
            : `${mode === 'cursor_mismatch' ? ' ' : '●'}    3 ˇ NBA          綜合 ◎說明`,
        23: opts.anykeyMsg
          ? opts.anykeyMsg
          : ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
      };
      if (mode !== 'cursor_mismatch' && mode !== 'count_mode') {
        s[3] = '      1   MyFavFolder  目錄 ◇ 資料夾';
      }
      if (opts.movePrompt) {
        s[22] = '請輸入新次序:';
      }
      return s;
    };

    const env = installMockWs((text, ws) => {
      sentLog.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
        return;
      }
      if (stage === 'main' && text === 'f\r') {
        stage = 'fav';
        ws.emitScreen(renderFav());
        return;
      }
      if (stage === 'fav') {
        if (text === 'M') {
          if (mode === 'sort_mode') {
            stage = 'anykey';
            ws.emitScreen(
              renderFav({
                anykeyMsg: ' ◆ 排序模式中無法移動位置!                                      [按任意鍵繼續]',
              }),
            );
          } else {
            stage = 'move_prompt';
            ws.emitScreen(renderFav({ movePrompt: true }));
          }
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else {
          // In cursor_mismatch mode, ignore jump & j/k so cursor stays stuck on #1 MyFavFolder!
          ws.emitScreen(renderFav());
        }
        return;
      }
      if (stage === 'move_prompt') {
        stage = 'anykey';
        ws.emitScreen(
          renderFav({
            movePrompt: true,
            anykeyMsg: ' ◆ 輸入範圍有誤!                                               [按任意鍵繼續]',
          }),
        );
        return;
      }
      if (stage === 'anykey' && text === ' ') {
        stage = 'fav';
        ws.emitScreen(renderFav());
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    // 1. Cursor mismatch (stuck on folder #1): MUST abort BEFORE sending 'M'!
    mode = 'cursor_mismatch';
    vi.useFakeTimers();
    const mismatchPromise = session.moveFavoriteBoard('NBA', 0);
    const mismatchErr = mismatchPromise.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    const err = await mismatchErr;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('無法安全定位');
    expect(sentLog.filter((s) => s === 'M')).toHaveLength(0);
    expect(session.getSnapshot().status).toBe('logged_in');

    // 2. PTT sort mode: dismisses [按任意鍵繼續], throws clear zh-TW error, returns to Main Menu
    mode = 'sort_mode';
    await expect(session.moveFavoriteBoard('NBA', 0)).rejects.toThrow('排序模式');
    expect(session.getSnapshot().status).toBe('logged_in');

    // 3. PTT range error on destination: dismisses [按任意鍵繼續], throws clear zh-TW error
    mode = 'range_error';
    await expect(session.moveFavoriteBoard('NBA', 0)).rejects.toThrow('輸入範圍有誤');
    expect(session.getSnapshot().status).toBe('logged_in');

    // 4. Article-count (c) mode: attempts toggling 'c', and rejects cleanly without sending 'M' if stuck in count mode
    const mCountBeforeCountMode = sentLog.filter((s) => s === 'M').length;
    const cCountBeforeCountMode = sentLog.filter((s) => s === 'c').length;
    mode = 'count_mode';
    vi.useFakeTimers();
    const countModeErrP = session.moveFavoriteBoard('NBA', 0).catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(6_000);
    vi.useRealTimers();
    const countModeErr = await countModeErrP;
    expect(countModeErr).toBeInstanceOf(Error);
    expect((countModeErr as Error).message).toContain('文章數模式');
    expect(sentLog.filter((s) => s === 'c').length).toBeGreaterThan(cCountBeforeCountMode);
    expect(sentLog.filter((s) => s === 'M').length).toBe(mCountBeforeCountMode);
    expect(session.getSnapshot().status).toBe('logged_in');

    session.disconnect(false);
  });

  it('keeps logging_in through stale screen + echo on respondKickDuplicate(true/false) and logs in on first call', async () => {
    for (const kick of [true, false]) {
      let stage: 'login_user' | 'login_pass' | 'kick_prompt' | 'anykey' | 'main' = 'login_user';
      const sentLog: string[] = [];

      const env = installMockWs((text, ws) => {
        sentLog.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'kick_prompt';
          ws.emitScreen({ 20: '您想刪除其他重複登入的連線嗎？[Y/n] ' });
          return;
        }
        if (stage === 'kick_prompt' && text === (kick ? 'y\r' : 'n\r')) {
          // Simulate real PTT: first 60ms unchanged, at 60ms only echoes keystroke on the SAME prompt,
          // then 150ms+ later sends the actual next screen (請按任意鍵繼續).
          setTimeout(() => {
            ws.emitScreen({ 20: `您想刪除其他重複登入的連線嗎？[Y/n] ${kick ? 'y' : 'n'}` });
          }, 60);
          setTimeout(() => {
            stage = 'anykey';
            ws.emitScreen({ 23: '請按任意鍵繼續' });
          }, 160);
          return;
        }
        if (stage === 'anykey' && text === ' ') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', {
        remember: false,
        autoKeepDuplicate: false,
      });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      expect(session.getSnapshot().status).toBe('needs_kick_confirm');
      expect(session.getSnapshot().isAuthenticated).toBe(false);

      const seenStatuses: string[] = [];
      const unsub = session.subscribe((snap) => {
        seenStatuses.push(snap.status);
      });

      const firstCall = session.respondKickDuplicate(kick);
      // Re-entrant tap while already logging_in must be a no-op
      const duplicateTap = session.respondKickDuplicate(kick);

      // Immediately after tap, status must be logging_in (never bouncing back at 0ms!)
      expect(session.getSnapshot().status).toBe('logging_in');

      await Promise.all([firstCall, duplicateTap]);
      unsub();

      expect(seenStatuses[0]).toBe('logging_in');
      expect(seenStatuses).not.toContain('needs_kick_confirm');
      expect(session.getSnapshot().status).toBe('logged_in');
      expect(session.getSnapshot().isAuthenticated).toBe(true);
      expect(sentLog.filter((s) => s === (kick ? 'y\r' : 'n\r'))).toHaveLength(1);

      session.disconnect(false);
      cleanup();
      cleanup = null;
    }
  });

  it('handles stale screen on submit2faCode, distinguishes actual 2FA error, and completes login on valid code', async () => {
    let stage: 'login_user' | 'login_pass' | 'twofa' | 'anykey' | 'main' = 'login_user';
    const sentLog: string[] = [];

    const env = installMockWs((text, ws) => {
      sentLog.push(text);
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        stage = 'twofa';
        ws.emitScreen({ 20: '請輸入兩步驟驗證碼：' });
        return;
      }
      if (stage === 'twofa' && text === '000000\r') {
        // Echo digits first, then report 2FA error after 160ms
        setTimeout(() => {
          ws.emitScreen({ 20: '請輸入兩步驟驗證碼：000000' });
        }, 50);
        setTimeout(() => {
          ws.emitScreen({
            19: '兩步驟驗證碼錯誤，請重新輸入',
            20: '請輸入兩步驟驗證碼：',
          });
        }, 160);
        return;
      }
      if (stage === 'twofa' && text === '123456\r') {
        setTimeout(() => {
          ws.emitScreen({ 20: '請輸入兩步驟驗證碼：123456' });
        }, 50);
        setTimeout(() => {
          stage = 'anykey';
          ws.emitScreen({ 23: '請按任意鍵繼續' });
        }, 160);
        return;
      }
      if (stage === 'anykey' && text === ' ') {
        stage = 'main';
        ws.emitScreen(MAIN_MENU_SCREEN);
      }
    });
    cleanup = env.restore;

    const session = new PttBbsSession();
    const loginPromise = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await loginPromise;

    expect(session.getSnapshot().status).toBe('needs_2fa');

    // 1. Invalid 2FA code: stays logging_in during stale/echo window, then returns to needs_2fa WITH error message
    const wrongStatuses: string[] = [];
    const unsub1 = session.subscribe((s) => wrongStatuses.push(s.status));
    const wrongPromise = session.submit2faCode('000000');
    expect(session.getSnapshot().status).toBe('logging_in');
    await wrongPromise;
    unsub1();

    expect(wrongStatuses).toEqual(['logging_in', 'needs_2fa']);
    expect(session.getSnapshot().status).toBe('needs_2fa');
    expect(session.getSnapshot().lastError).toContain('兩步驟驗證碼錯誤');

    // 2. Valid 2FA code: stays logging_in during stale/echo window, never bounces back to needs_2fa, finishes logged_in
    const okStatuses: string[] = [];
    const unsub2 = session.subscribe((s) => okStatuses.push(s.status));
    const okPromise = session.submit2faCode('123456');
    expect(session.getSnapshot().status).toBe('logging_in');
    await okPromise;
    unsub2();

    expect(okStatuses).not.toContain('needs_2fa');
    expect(session.getSnapshot().status).toBe('logged_in');
    expect(session.getSnapshot().isAuthenticated).toBe(true);
    expect(sentLog).toContain('000000\r');
    expect(sentLog).toContain('123456\r');

    session.disconnect(false);
  });

  it('handles 已超過最大重複登入 explicitly with a clear zh-TW error instead of spinning into timeout', async () => {
    let stage: 'login_user' | 'login_pass' | 'kick_prompt' = 'login_user';
    let mode: 'direct_reject' | 'prompt_then_reject' = 'direct_reject';

    const env = installMockWs((text, ws) => {
      if (stage === 'login_user' && text.includes(',')) {
        stage = 'login_pass';
        ws.emitScreen({ 20: '請輸入您的密碼：' });
        return;
      }
      if (stage === 'login_pass') {
        if (mode === 'direct_reject') {
          ws.emitScreen({ 20: '注意：您已超過最大重複登入連線數！' });
        } else {
          stage = 'kick_prompt';
          ws.emitScreen({
            19: '注意：您已超過最大重複登入連線數',
            20: '您想刪除其他重複登入的連線嗎？[Y/n]',
          });
        }
        return;
      }
      if (stage === 'kick_prompt' && text === 'n\r') {
        setTimeout(() => {
          ws.emitScreen({ 20: '注意：您已超過最大重複登入連線數，無法登入。' });
        }, 40);
      }
    });
    cleanup = env.restore;

    // 1. Direct max-duplicate rejection fails fast with explicit zh-TW message
    const session1 = new PttBbsSession();
    const p1 = session1.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await expect(p1).rejects.toThrow('已超過 PTT 最大重複登入連線數上限');
    expect(session1.getSnapshot().status).toBe('error');
    expect(session1.getSnapshot().lastError).toContain('已超過 PTT 最大重複登入');
    session1.disconnect(false);

    // 2. Max-duplicate warning WITH kick prompt pauses at needs_kick_confirm; choosing N fails clearly
    stage = 'login_user';
    mode = 'prompt_then_reject';
    const session2 = new PttBbsSession();
    const p2 = session2.login('demo', 'secret', { remember: false, autoKeepDuplicate: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
    await p2;

    expect(session2.getSnapshot().status).toBe('needs_kick_confirm');
    expect(session2.getSnapshot().lastError).toContain('已超過 PTT 最大重複登入');
    await expect(session2.respondKickDuplicate(false)).rejects.toThrow(
      '已超過 PTT 最大重複登入連線數上限',
    );
    expect(session2.getSnapshot().status).toBe('error');
    session2.disconnect(false);
  });

  it('handles non-clearing echo on 已超過最大重複登入 + kick(Y), 2FA retry non-clearing echo, timeout error status, and mid-wait disconnect abort', async () => {
    // 1. 已超過最大重複登入 (row 19) + kick prompt (row 20), user clicks Y -> PTT echoes 'y' WITHOUT \x1b[2J
    {
      let stage: 'login_user' | 'login_pass' | 'kick_prompt' | 'anykey' | 'main' = 'login_user';
      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'kick_prompt';
          ws.emitScreen({
            19: '注意：您已超過最大重複登入連線數',
            20: '您想刪除其他重複登入的連線嗎？[Y/n] ',
          });
          return;
        }
        if (stage === 'kick_prompt' && text === 'y\r') {
          // Non-clearing echo leaves row 19 ('已超過最大重複登入') intact!
          setTimeout(() => {
            ws.emitPatch({ 20: '您想刪除其他重複登入的連線嗎？[Y/n] y' });
          }, 30);
          setTimeout(() => {
            stage = 'anykey';
            ws.emitScreen({ 23: '請按任意鍵繼續' });
          }, 160);
          return;
        }
        if (stage === 'anykey' && text === ' ') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginP = session.login('demo', 'secret', { remember: false, autoKeepDuplicate: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      expect(session.getSnapshot().status).toBe('needs_kick_confirm');
      await session.respondKickDuplicate(true);
      expect(session.getSnapshot().status).toBe('logged_in');
      expect(session.getSnapshot().isAuthenticated).toBe(true);
      session.disconnect(false);
      cleanup();
      cleanup = null;
    }

    // 2. 2FA retry after 1st wrong code: row 19 keeps prior error while row 20 echoes new code WITHOUT \x1b[2J
    {
      let stage: 'login_user' | 'login_pass' | 'twofa' | 'anykey' | 'main' = 'login_user';
      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'twofa';
          ws.emitScreen({ 20: '請輸入兩步驟驗證碼：' });
          return;
        }
        if (stage === 'twofa' && text === '000000\r') {
          setTimeout(() => ws.emitPatch({ 20: '請輸入兩步驟驗證碼：000000' }), 30);
          setTimeout(() => {
            ws.emitScreen({
              19: '兩步驟驗證碼錯誤，請重新輸入',
              20: '請輸入兩步驟驗證碼：',
            });
          }, 150);
          return;
        }
        if (stage === 'twofa' && text === '111111\r') {
          // 2nd wrong code: non-clearing echo leaves row 19 error intact, then PTT appends new error on row 21
          setTimeout(() => ws.emitPatch({ 20: '請輸入兩步驟驗證碼：111111' }), 30);
          setTimeout(() => {
            ws.emitPatch({
              20: '請輸入兩步驟驗證碼：      ',
              21: '驗證碼錯誤，請重試',
            });
          }, 150);
          return;
        }
        if (stage === 'twofa' && text === '123456\r') {
          // Valid code after prior errors: non-clearing echo leaves rows 19 & 21 intact, then PTT accepts!
          setTimeout(() => ws.emitPatch({ 20: '請輸入兩步驟驗證碼：123456' }), 30);
          setTimeout(() => {
            stage = 'anykey';
            ws.emitScreen({ 23: '請按任意鍵繼續' });
          }, 160);
          return;
        }
        if (stage === 'anykey' && text === ' ') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginP = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      await session.submit2faCode('000000');
      expect(session.getSnapshot().status).toBe('needs_2fa');
      expect(session.getSnapshot().lastError).toContain('兩步驟驗證碼錯誤');

      // 2nd wrong code with non-clearing echo must wait for PTT's verdict and return to needs_2fa
      await session.submit2faCode('111111');
      expect(session.getSnapshot().status).toBe('needs_2fa');

      // Valid retry with non-clearing echo must NOT falsely bounce on stale row 19/21 errors
      const retryStatuses: string[] = [];
      const unsub = session.subscribe((s) => retryStatuses.push(s.status));
      await session.submit2faCode('123456');
      unsub();

      expect(retryStatuses).not.toContain('needs_2fa');
      expect(session.getSnapshot().status).toBe('logged_in');
      expect(session.getSnapshot().isAuthenticated).toBe(true);
      session.disconnect(false);
      cleanup();
      cleanup = null;
    }

    // 3. Timeout during respondKickDuplicate transitions out of logging_in -> error & removes timed-out waiter
    {
      let stage: 'login_user' | 'login_pass' | 'kick_prompt' = 'login_user';
      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'kick_prompt';
          ws.emitScreen({ 20: '您想刪除其他重複登入的連線嗎？[Y/n] ' });
        }
        // Intentionally never reply to y\r -> force timeout
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginP = session.login('demo', 'secret', { remember: false, autoKeepDuplicate: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      vi.useFakeTimers();
      const kickPromise = session.respondKickDuplicate(true).catch((e) => e as Error);
      await vi.advanceTimersByTimeAsync(25_000);
      vi.useRealTimers();

      const err = await kickPromise;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('逾時');
      expect((err as Error).message).toContain('PTT 畫面：');
      expect(session.getSnapshot().status).toBe('error');
      expect(session.getSnapshot().lastError).toContain('逾時');
      // Waiter list must be completely drained (no leaked closure)
      expect((session as unknown as { screenWaiters: unknown[] }).screenWaiters).toHaveLength(0);
      session.disconnect(false);
      cleanup();
      cleanup = null;
    }

    // 4. Mid-wait disconnect aborts immediately without hanging & does not leak waiters into reconnect
    {
      let stage: 'login_user' | 'login_pass' | 'kick_prompt' | 'main' = 'login_user';
      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'kick_prompt';
          ws.emitScreen({ 20: '您想刪除其他重複登入的連線嗎？[Y/n] ' });
          return;
        }
        if (stage === 'kick_prompt' && text === 'y\r') {
          // Server drops socket 40ms after y\r
          setTimeout(() => ws.close(), 40);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginP = session.login('demo', 'secret', { remember: false, autoKeepDuplicate: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      const t0 = Date.now();
      await expect(session.respondKickDuplicate(true)).rejects.toThrow('連線已中斷');
      const elapsed = Date.now() - t0;

      // Must abort immediately on socket close (far below the 4s + 9s wait timeouts!)
      expect(elapsed).toBeLessThan(1_000);
      expect(session.getSnapshot().status).toBe('disconnected');
      expect((session as unknown as { screenWaiters: unknown[] }).screenWaiters).toHaveLength(0);
      session.disconnect(false);
    }
  });

  describe('4-state accountState model, savedUsername persistence & auto-reconnect queue', () => {
    function installNativeEnv(opts: {
      initialStorage?: Record<string, string>;
      onSend?: (text: string, emitScreen: (lines: Record<number, string>) => void) => void;
      onConnect?: (controls: {
        emitOpen: () => void;
        emitScreen: (lines: Record<number, string>) => void;
        emitError: (message: string) => void;
        emitClose: () => void;
      }) => void;
    }) {
      const OriginalWindow = globalThis.window;
      const storageMap = new Map<string, string>(Object.entries(opts.initialStorage ?? {}));
      storageMap.set('minptt_analytics_opt_out', '1');

      (globalThis as unknown as Record<string, unknown>).window = {
        location: { protocol: 'https:', host: 'localhost' },
        localStorage: {
          getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
          setItem: (k: string, v: string) => {
            storageMap.set(k, String(v));
          },
          removeItem: (k: string) => {
            storageMap.delete(k);
          },
        },
      };

      let currentToken = 0;
      const fire = (eventName: string, ev?: unknown) => {
        const set = nativeBridge.listeners.get(eventName);
        if (!set) return;
        for (const fn of Array.from(set)) {
          fn(ev);
        }
      };

      const emitScreen = (lines: Record<number, string>) => {
        const chunks = ['\x1b[2J'];
        for (const [rowStr, text] of Object.entries(lines)) {
          chunks.push(`\x1b[${Number(rowStr) + 1};1H${text}`);
        }
        const bytes = new TextEncoder().encode(chunks.join(''));
        fire('wsMessage', { dataBase64: bytesToBase64(bytes), token: currentToken });
      };

      const controls = {
        getToken: () => currentToken,
        fireRaw: fire,
        emitOpen: () => fire('wsOpen', { token: currentToken }),
        emitScreen,
        emitError: (message: string) => fire('wsError', { message, token: currentToken }),
        emitClose: () => fire('wsClose', { code: 1006, reason: 'network drop', token: currentToken }),
      };

      nativeBridge.isNative = true;
      nativeBridge.listeners.clear();
      nativeBridge.vaultAccounts = [];
      nativeBridge.activeUsername = null;
      const getEffectiveVault = () => {
        if (
          nativeBridge.vaultAccounts.length === 0 &&
          nativeBridge.storedCreds.username &&
          nativeBridge.storedCreds.password
        ) {
          return {
            accounts: [
              {
                username: nativeBridge.storedCreds.username,
                password: nativeBridge.storedCreds.password,
              },
            ],
            activeUsername: nativeBridge.storedCreds.username,
          };
        }
        return {
          accounts: nativeBridge.vaultAccounts,
          activeUsername: nativeBridge.activeUsername,
        };
      };
      nativeBridge.loadCredentials.mockImplementation(async (loadOpts?: { username?: string }) => {
        const vault = getEffectiveVault();
        const target = loadOpts?.username?.trim() || vault.activeUsername;
        if (!target) return { username: null, password: null };
        const lower = target.toLowerCase();
        const hit = vault.accounts.find((a) => a.username.toLowerCase() === lower);
        return hit ? { username: hit.username, password: hit.password } : { username: null, password: null };
      });
      nativeBridge.saveCredentials.mockImplementation(async ({ username, password }) => {
        const trimmed = username.trim();
        const lower = trimmed.toLowerCase();
        const current = getEffectiveVault().accounts.filter(
          (a) => a.username.toLowerCase() !== lower,
        );
        nativeBridge.vaultAccounts = [{ username: trimmed, password }, ...current].slice(0, 20);
        nativeBridge.activeUsername = trimmed;
        nativeBridge.storedCreds = { username: trimmed, password };
      });
      nativeBridge.clearCredentials.mockImplementation(
        async (clearOpts?: { username?: string; deactivateOnly?: boolean }) => {
          if (clearOpts?.deactivateOnly) {
            const current = getEffectiveVault().accounts;
            nativeBridge.vaultAccounts = [...current];
            nativeBridge.activeUsername = null;
            nativeBridge.storedCreds = { username: null, password: null };
            return;
          }
          if (clearOpts?.username?.trim()) {
            const lower = clearOpts.username.trim().toLowerCase();
            const current = getEffectiveVault();
            nativeBridge.vaultAccounts = current.accounts.filter(
              (a) => a.username.toLowerCase() !== lower,
            );
            if (current.activeUsername && current.activeUsername.toLowerCase() === lower) {
              nativeBridge.activeUsername = null;
              nativeBridge.storedCreds = { username: null, password: null };
            } else {
              nativeBridge.activeUsername = current.activeUsername;
              const activeEntry = nativeBridge.vaultAccounts.find(
                (a) => a.username.toLowerCase() === (current.activeUsername?.toLowerCase() ?? ''),
              );
              nativeBridge.storedCreds = activeEntry
                ? { username: activeEntry.username, password: activeEntry.password }
                : { username: null, password: null };
            }
            return;
          }
          nativeBridge.vaultAccounts = [];
          nativeBridge.activeUsername = null;
          nativeBridge.storedCreds = { username: null, password: null };
        },
      );
      nativeBridge.listSavedAccounts.mockImplementation(async () => {
        const vault = getEffectiveVault();
        return {
          accounts: vault.accounts.map((a) => a.username),
          activeUsername: vault.activeUsername,
        };
      });
      nativeBridge.wsClose.mockImplementation(async () => {});
      nativeBridge.wsConnect.mockImplementation(async () => {
        const token = ++currentToken;
        queueMicrotask(() => {
          if (opts.onConnect) {
            opts.onConnect(controls);
          } else {
            controls.emitOpen();
            controls.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          }
        });
        return { token };
      });
      nativeBridge.wsSend.mockImplementation(async ({ dataBase64 }) => {
        const text = new TextDecoder('utf-8').decode(base64ToBytes(dataBase64));
        queueMicrotask(() => opts.onSend?.(text, emitScreen));
      });

      return {
        storageMap,
        controls,
        restore: () => {
          (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
        },
      };
    }

    it('transitions cleanly across all 4 accountStates, hydrates savedUsername safely, and wipes on wrong password or explicit logout', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' = 'login_user';
      let failNextConnect = false;
      let wrongPasswordMode = false;

      const env = installNativeEnv({
        onConnect: (c) => {
          if (failNextConnect) {
            c.emitError('網路暫時中斷');
            return;
          }
          stage = 'login_user';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (stage === 'login_pass') {
            if (wrongPasswordMode) {
              emitScreen({ 20: '密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。' });
              return;
            }
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;

      // 1. Fresh logged-out state
      const session = new PttBbsSession();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        savedUsername: null,
        effectiveUsername: null,
        isReconnecting: false,
        hasSavedCredentials: false,
      });

      // 2. Login with remember=true -> connected + persists ONLY username in localStorage
      await session.login('cmturtle', 'super-secret-pw', { remember: true });
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        isAuthenticated: true,
        username: 'cmturtle',
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
        isReconnecting: false,
        hasSavedCredentials: true,
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBe('cmturtle');
      // Never leak password into localStorage
      for (const value of env.storageMap.values()) {
        expect(value).not.toContain('super-secret-pw');
      }

      // 3. Passive socket drop (elevator / network switch) -> offline_ready (never logged_out!)
      env.controls.emitClose();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        isAuthenticated: false,
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
        isReconnecting: false,
        hasSavedCredentials: true,
      });

      // 4. Explicit reconnectNow() fails on network error -> enters reconnecting, surfaces lastError, returns to offline_ready WITHOUT wiping saved credentials
      failNextConnect = true;
      const seenDuringFailedReconnect: Array<{ state: string; reconnecting: boolean; msg: string }> =
        [];
      const unsub1 = session.subscribe((s) => {
        seenDuringFailedReconnect.push({
          state: s.accountState,
          reconnecting: s.isReconnecting,
          msg: s.statusMessage,
        });
      });
      const failedOk = await session.reconnectNow();
      unsub1();

      expect(failedOk).toBe(false);
      expect(seenDuringFailedReconnect.some((e) => e.state === 'reconnecting' && e.reconnecting)).toBe(
        true,
      );
      expect(seenDuringFailedReconnect.some((e) => e.msg === '正在自動重連 PTT…')).toBe(true);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        isAuthenticated: false,
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
        isReconnecting: false,
        hasSavedCredentials: true,
        lastError: '網路暫時中斷',
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBe('cmturtle');

      // 5. Explicit reconnectNow() succeeds -> offline_ready -> reconnecting -> connected
      failNextConnect = false;
      const statesToConnected: string[] = [];
      const unsub2 = session.subscribe((s) => statesToConnected.push(s.accountState));
      const ok = await session.reconnectNow();
      unsub2();

      expect(ok).toBe(true);
      expect(statesToConnected).toContain('reconnecting');
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        isAuthenticated: true,
        effectiveUsername: 'cmturtle',
        isReconnecting: false,
      });

      // 6. Cold launch hydration: brand-new PttBbsSession immediately knows savedUsername BEFORE Keychain resolves
      // (simulate OS app termination after an idle period without explicit user logout)
      (session as unknown as { teardownTransportOnly: () => void }).teardownTransportOnly();
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      let resolveCreds!: (v: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCreds = resolve;
          }),
      );
      const coldSession = new PttBbsSession();
      expect(coldSession.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
        hasSavedCredentials: true,
        isReconnecting: false,
      });

      // Calling tryAutoLogin immediately enters 'reconnecting' even while Keychain read is pending
      const coldAutoPromise = coldSession.tryAutoLogin(true);
      expect(coldSession.getSnapshot()).toMatchObject({
        accountState: 'reconnecting',
        isReconnecting: true,
        effectiveUsername: 'cmturtle',
        statusMessage: '正在自動重連 PTT…',
      });
      resolveCreds({ username: 'cmturtle', password: 'super-secret-pw' });
      expect(await coldAutoPromise).toBe(true);
      expect(coldSession.getSnapshot().accountState).toBe('connected');
      (coldSession as unknown as { teardownTransportOnly: () => void }).teardownTransportOnly();

      // 7. Keychain fallback when localStorage missed minptt_bbs_saved_user
      env.storageMap.delete('minptt_bbs_saved_user');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      const upgradeSession = new PttBbsSession();
      expect(upgradeSession.getSnapshot().accountState).toBe('logged_out');
      expect(await upgradeSession.tryAutoLogin(true)).toBe(true);
      expect(upgradeSession.getSnapshot()).toMatchObject({
        accountState: 'connected',
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBe('cmturtle');

      // 8. Wrong password wipes saved credentials & savedUsername -> logged_out
      env.controls.emitClose();
      expect(upgradeSession.getSnapshot().accountState).toBe('offline_ready');
      wrongPasswordMode = true;
      expect(await upgradeSession.reconnectNow()).toBe(false);
      expect(upgradeSession.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        hasSavedCredentials: false,
        savedUsername: null,
        effectiveUsername: null,
        lastError: '密碼不對或帳號無法登入',
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBeUndefined();
      upgradeSession.disconnect(false);

      // 9. Explicit disconnect(true) clears savedUsername & transitions to logged_out immediately
      wrongPasswordMode = false;
      const logoutSession = new PttBbsSession();
      await logoutSession.login('cmturtle', 'super-secret-pw', { remember: true });
      env.controls.emitClose();
      expect(logoutSession.getSnapshot().accountState).toBe('offline_ready');
      logoutSession.disconnect(true);
      expect(logoutSession.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        hasSavedCredentials: false,
        savedUsername: null,
        effectiveUsername: null,
        isReconnecting: false,
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBeUndefined();
    });

    it('auto-waits for reconnect on favorite mutations and BBS actions (moveFavoriteBoard & fetchMailList) with clear statusMessage phases', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'move_prompt' | 'mail_menu' | 'inbox' =
        'login_user';
      const favBoards = ['Gossiping', 'C_Chat', 'Stock'];
      let cursorIdx = 0;

      const renderFav = (movePrompt = false): Record<number, string> => {
        const s: Record<number, string> = {
          0: '【看板列表】                     批踢踢實業坊',
          1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
          2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
          23: movePrompt
            ? '請輸入新次序: '
            : ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
        };
        favBoards.forEach((b, i) => {
          s[3 + i] = `${i === cursorIdx ? '●' : ' '}  ${String(i + 1).padStart(3, ' ')} ˇ ${b.padEnd(12, ' ')} 綜合 ◎說明`;
        });
        return s;
      };

      const env = installNativeEnv({
        initialStorage: { minptt_bbs_saved_user: 'cmturtle' },
        onConnect: (c) => {
          stage = 'login_user';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (stage === 'login_pass') {
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
            return;
          }
          if (stage === 'main' && text === 'f\r') {
            stage = 'fav';
            cursorIdx = 0;
            emitScreen(renderFav());
            return;
          }
          if (stage === 'fav') {
            if (text === 'M') {
              stage = 'move_prompt';
              emitScreen(renderFav(true));
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              emitScreen(MAIN_MENU_SCREEN);
            }
            return;
          }
          if (stage === 'move_prompt' && text === '3\r') {
            const [moved] = favBoards.splice(0, 1);
            favBoards.splice(2, 0, moved);
            cursorIdx = 2;
            stage = 'fav';
            emitScreen(renderFav());
            return;
          }
          if (stage === 'main' && text === 'm\r') {
            stage = 'mail_menu';
            emitScreen(MAIL_MENU_SCREEN);
            return;
          }
          if (stage === 'mail_menu' && text === 'r\r') {
            stage = 'inbox';
            emitScreen({
              0: '【私人信件區】',
              2: '  編號    日 期  作 者       信 件 標 題',
              3: '●   1    12/27 alice        □ Hello after reconnect',
              23: ' 閱讀信件',
            });
            return;
          }
          if (stage === 'inbox') {
            if (text === '$') {
              emitScreen({
                0: '【私人信件區】',
                2: '  編號    日 期  作 者       信 件 標 題',
                3: '●   1    12/27 alice        □ Hello after reconnect',
                23: ' 閱讀信件',
              });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              emitScreen(MAIN_MENU_SCREEN);
            }
          }
        },
      });
      cleanup = env.restore;
      nativeBridge.storedCreds = { username: 'cmturtle', password: 'secret' };

      const session = new PttBbsSession();
      expect(session.getSnapshot().accountState).toBe('offline_ready');

      // Trigger moveFavoriteBoard directly from offline_ready -> auto-reconnects then executes move!
      const phases: Array<{ state: string; msg: string }> = [];
      const unsub = session.subscribe((s) =>
        phases.push({ state: s.accountState, msg: s.statusMessage }),
      );

      const moved = await session.moveFavoriteBoard('Gossiping', 2);
      unsub();

      expect(moved).toEqual(['C_Chat', 'Stock', 'Gossiping']);
      expect(phases.some((p) => p.state === 'reconnecting' && p.msg === '正在自動重連 PTT…')).toBe(
        true,
      );
      expect(phases.some((p) => p.msg.includes('正在調整最愛看板「Gossiping」順序'))).toBe(true);
      expect(session.getSnapshot().accountState).toBe('connected');

      // Drop socket again -> fetchMailList from offline_ready auto-reconnects & fetches inbox cleanly!
      env.controls.emitClose();
      expect(session.getSnapshot().accountState).toBe('offline_ready');

      const mails = await session.fetchMailList(1);
      expect(mails).toHaveLength(1);
      expect(mails[0]?.title).toBe('Hello after reconnect');
      expect(session.getSnapshot().accountState).toBe('connected');

      session.disconnect(false);
    });

    it('prevents finalizeSavedCredentials() from resurrecting credentials after concurrent disconnect(true) and preserves savedUsername on transient Keystore read error', async () => {
      let resolveSave!: () => void;
      let markSaveStarted!: () => void;
      const saveStarted = new Promise<void>((resolve) => {
        markSaveStarted = resolve;
      });
      const env = installNativeEnv({
        onConnect: (c) => {
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (text.includes(',')) {
            emitScreen({ 20: '請輸入您的密碼：' });
          } else {
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;

      nativeBridge.saveCredentials.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSave = resolve;
            markSaveStarted();
          }),
      );

      const session = new PttBbsSession();
      const loginPromise = session.login('cmturtle', 'secret', { remember: true });

      // Wait deterministically until saveCredentials is in flight
      await saveStarted;
      expect(nativeBridge.saveCredentials).toHaveBeenCalledTimes(1);

      // User logs out while saveCredentials is still pending
      session.disconnect(true);
      resolveSave();
      await loginPromise;

      expect(session.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        hasSavedCredentials: false,
        savedUsername: null,
      });

      // Transient Keystore/Keychain error during tryAutoLogin must preserve savedUsername
      env.storageMap.set('minptt_bbs_saved_user', 'cmturtle');
      const retrySession = new PttBbsSession();
      expect(retrySession.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        savedUsername: 'cmturtle',
        hasSavedCredentials: true,
      });

      nativeBridge.loadCredentials.mockRejectedValueOnce(new Error('Keystore temporarily unavailable'));
      const ok = await retrySession.tryAutoLogin(true);
      expect(ok).toBe(false);
      expect(retrySession.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        savedUsername: 'cmturtle',
        hasSavedCredentials: true,
        statusMessage: '待命中 · 操作時自動連線',
      });
      retrySession.disconnect(false);
    });

    it('cleans up native listeners when disconnect() runs while connectNative() awaits addListener', async () => {
      const env = installNativeEnv({
        onConnect: () => {},
        onSend: () => {},
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('cmturtle', 'secret', { remember: false });
      session.disconnect(false);

      await expect(loginPromise).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 20));
      let remaining = 0;
      for (const set of nativeBridge.listeners.values()) {
        remaining += set.size;
      }
      expect(remaining).toBe(0);
    });

    it('runs full native offline_ready -> auto-reconnect (duplicate + wrong attempt + unfinished draft + anykey) -> post -> editTitle -> push -> delete E2E', async () => {
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'dup_prompt'
        | 'wrong_attempt'
        | 'recover_draft'
        | 'anykey'
        | 'main'
        | 'select_board'
        | 'board'
        | 'post_cat'
        | 'post_title'
        | 'editor'
        | 'save_menu'
        | 'sign_menu'
        | 'q_overlay'
        | 'edit_title'
        | 'edit_title_confirm'
        | 'push_choice'
        | 'push_text'
        | 'push_confirm'
        | 'delete_confirm' = 'login_user';
      let currentTitle = '[閒聊] Test';
      const sentCommands: string[] = [];

      const renderBoard = (): Record<number, string> => ({
        ...BOARD_LIST_SCREEN,
        18: `●  708    12/27 cmturtle     □ ${currentTitle}`,
      });

      const env = installNativeEnv({
        initialStorage: { minptt_bbs_saved_user: 'cmturtle' },
        onConnect: (c) => {
          stage = 'login_user';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          sentCommands.push(text);
          if (stage === 'login_user' && text === 'cmturtle,\r') {
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (stage === 'login_pass' && text === 'secret\r') {
            stage = 'dup_prompt';
            emitScreen({ 22: '注意: 您有其他連線已登入此帳號，您想刪除其他重複登入的連線嗎？[Y/n]' });
            return;
          }
          if (stage === 'dup_prompt' && text === 'n\r') {
            stage = 'wrong_attempt';
            emitScreen({ 22: '您要刪除以上錯誤嘗試的記錄嗎? [y/N]' });
            return;
          }
          if (stage === 'wrong_attempt' && text === 'n\r') {
            stage = 'recover_draft';
            emitScreen({ 22: '您有一篇文章尚未完成，要繼續編輯嗎? [Y/n]' });
            return;
          }
          if (stage === 'recover_draft' && text === 'n\r') {
            stage = 'anykey';
            emitScreen({ 23: '請按任意鍵繼續' });
            return;
          }
          if (stage === 'anykey' && text === ' ') {
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
            return;
          }
          if (stage === 'main' && text === 's') {
            stage = 'select_board';
            emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
            return;
          }
          if (stage === 'select_board' && text === 'Test\r') {
            stage = 'board';
            emitScreen(renderBoard());
            return;
          }
          if (stage === 'board') {
            if (text === '\x10') {
              stage = 'post_cat';
              emitScreen({
                19: '發表文章於【 Test 】 看板',
                21: '種類：1.測試 2.閒聊 (按 Enter 或不選)',
              });
            } else if (text === '$') {
              emitScreen(renderBoard());
            } else if (text === 'Q') {
              stage = 'q_overlay';
              emitScreen({
                ...renderBoard(),
                13: '┌─────────────────────────────────────┐',
                14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [閒聊] Test                 │',
                15: '│ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html        │',
                16: '│ 價值:0 Ptt幣  留言:0  推:0  噓:0                                     │',
                17: '└─────────────────────────────────────┘',
              });
            } else if (text.startsWith('#')) {
              emitScreen({ ...renderBoard(), 23: '搜尋文章代碼(AID): #1Kd-77xF' });
              setTimeout(() => emitScreen(renderBoard()), 10);
            } else if (text === 'T') {
              stage = 'edit_title';
              emitScreen({ ...renderBoard(), 22: `標題：${currentTitle}` });
            } else if (text === 'X') {
              stage = 'push_choice';
              emitScreen({
                ...renderBoard(),
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解? [1]',
              });
            } else if (text === 'd') {
              stage = 'delete_confirm';
              emitScreen({ ...renderBoard(), 23: '請確定刪除(Y/N)?[N]' });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              emitScreen(MAIN_MENU_SCREEN);
            }
            return;
          }
          if (stage === 'post_cat' && text === '\r') {
            stage = 'post_title';
            emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
            return;
          }
          if (stage === 'post_title' && text.endsWith('\r')) {
            currentTitle = text.trim();
            stage = 'editor';
            emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
            return;
          }
          if (stage === 'editor' && text === '\x18') {
            stage = 'save_menu';
            emitScreen({ 0: '檔案處理', 23: '確定要儲存檔案嗎 [S]儲存' });
            return;
          }
          if (stage === 'save_menu' && text === 's\r') {
            stage = 'sign_menu';
            emitScreen({ 0: '檔案處理', 22: '選擇簽名檔 (0=不加 x=隨機)' });
            return;
          }
          if (stage === 'sign_menu' && text === '0\r') {
            stage = 'board';
            emitScreen(renderBoard());
            return;
          }
          if (stage === 'q_overlay' && text === ' ') {
            stage = 'board';
            emitScreen(renderBoard());
            return;
          }
          if (stage === 'edit_title') {
            if (text === '\x19') {
              emitScreen({ ...renderBoard(), 22: '標題：' });
            } else if (text.endsWith('\r')) {
              currentTitle = text.trim();
              stage = 'edit_title_confirm';
              emitScreen({ ...renderBoard(), 22: '確定(Y/N)?[n]' });
            }
            return;
          }
          if (stage === 'edit_title_confirm' && text === 'y\r') {
            stage = 'board';
            emitScreen(renderBoard());
            return;
          }
          if (stage === 'push_choice' && text === '3') {
            stage = 'push_text';
            emitScreen({ ...renderBoard(), 23: '→ cmturtle: ' });
            return;
          }
          if (stage === 'push_text' && text.endsWith('\r')) {
            stage = 'push_confirm';
            emitScreen({ ...renderBoard(), 23: '確定[y/N]?' });
            return;
          }
          if (stage === 'push_confirm' && text === 'y\r') {
            stage = 'board';
            emitScreen(renderBoard());
            return;
          }
          if (stage === 'delete_confirm' && text === 'y\r') {
            stage = 'board';
            emitScreen(BOARD_LIST_SCREEN);
          }
        },
      });
      cleanup = env.restore;
      nativeBridge.storedCreds = { username: 'cmturtle', password: 'secret' };

      const session = new PttBbsSession();
      expect(session.getSnapshot().accountState).toBe('offline_ready');

      const postPayload = {
        board: 'Test',
        category: '閒聊',
        title: 'Test',
        body: 'Test\n\n--\nSent from MinPtt on iPhone 17 Pro',
      };
      // On-demand reconnect (tryAutoLogin(false)) MUST keep autoKeepDuplicate=true so users logged
      // in on desktop are never interrupted by a kick-confirmation prompt when posting or pushing.
      const published = await session.postArticle(postPayload);
      expect(published).toEqual({ aid: '#1Kd-77xF', articleId: 'M.1419764167.A.ECF' });
      expect(session.getSnapshot().accountState).toBe('connected');
      expect(session.getSnapshot().status).toBe('logged_in');
      expect(sentCommands).toContain('cmturtle,\r');
      expect(sentCommands).toContain('[閒聊] Test\r');

      await session.editArticleTitle({ board: 'Test', aid: '#1Kd-77xF', title: '[閒聊] Test Edited' });
      expect(currentTitle).toBe('[閒聊] Test Edited');

      const pushedLines = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', 'Native E2E push');
      expect(pushedLines).toBe(1);

      await session.deleteArticle('Test', '#1Kd-77xF');
      expect(session.getSnapshot().accountState).toBe('connected');
      session.disconnect(false);
    });

    it('detects PTT DDoS/BOT lockout fast without 9s timeout, preserves credentials, enforces 60s hard guard on manual/1-tap login, and allows retry after 60s (Option A)', async () => {
      let nowMs = new Date('2026-12-28T00:00:00.000Z').getTime();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let ddosActive = true;
      let connectCount = 0;

      const env = installNativeEnv({
        initialStorage: { minptt_bbs_saved_user: 'cmturtle' },
        onConnect: (c) => {
          connectCount++;
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (text.includes(',')) {
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (ddosActive) {
            emitScreen({
              1: '[PTT DDoS/BOT 偵測系統] 帳號 cmturtle 有疑似不當連續登入行為所以暫停連線，約 144',
              2: '0 小時後恢復。',
              4: '過度頻繁的自動登入或重新連線會影響系統資源，本系統會自動偵測並暫停這類連線。',
            });
            return;
          }
          emitScreen(MAIN_MENU_SCREEN);
        },
      });
      cleanup = env.restore;
      nativeBridge.storedCreds = { username: 'cmturtle', password: 'secret' };

      const session = new PttBbsSession();
      expect(session.getSnapshot().accountState).toBe('offline_ready');

      // 1. User taps Post -> auto-reconnect hits DDoS/BOT screen -> fails FAST with clear message (NOT timeout!)
      await expect(
        session.postArticle({ board: 'Test', category: '閒聊', title: 'Test', body: 'Test' }),
      ).rejects.toThrow('PTT 防護系統暫停連線（約 1440 小時後恢復）');
      expect(connectCount).toBe(1);

      // Credentials MUST be preserved (offline_ready, NOT logged_out!)
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        hasSavedCredentials: true,
        savedUsername: 'cmturtle',
        statusMessage: 'PTT 暫時限制連線',
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBe('cmturtle');
      const persistedCooldown = env.storageMap.get('minptt_bbs_login_cooldown_v2');
      expect(persistedCooldown).toBeTruthy();
      expect(JSON.parse(persistedCooldown!).cmturtle?.kind).toBe('ddos_bot');

      // 2. Background resume / silent tryAutoLogin / rapid reconnectNow MUST NOT hammer PTT again!
      await session.handleAppResume();
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(await session.reconnectNow()).toBe(false);
      expect(connectCount).toBe(1);

      // 3. Fresh cold session after app restart STILL respects persisted DDoS cooldown on silent startup
      const coldSession = new PttBbsSession();
      expect(await coldSession.tryAutoLogin(true)).toBe(false);
      expect(connectCount).toBe(1);
      expect(coldSession.getSnapshot().lastError).toContain('約 1440 小時後恢復');

      // 4. Within 60s hard guard (Option A): BOTH 1-tap loginSavedAccount() AND manual login() are blocked!
      ddosActive = false;
      nowMs += 15_000; // 45s remaining
      await expect(coldSession.loginSavedAccount('cmturtle')).rejects.toThrow(
        '請等待 45 秒後再手動重試',
      );
      await expect(coldSession.login('cmturtle', 'secret', { remember: true })).rejects.toThrow(
        '請等待 45 秒後再手動重試',
      );
      expect(connectCount).toBe(1);
      expect(env.storageMap.get('minptt_bbs_login_cooldown_v2')).toBeTruthy();

      // 5. Once the 60s hard guard expires (still inside 60m soft cooldown), manual login() clears cooldown and succeeds!
      nowMs += 46_000; // 61s elapsed total
      await coldSession.login('cmturtle', 'secret', { remember: true });
      expect(coldSession.getSnapshot().accountState).toBe('connected');
      expect(connectCount).toBe(2);
      expect(env.storageMap.get('minptt_bbs_login_cooldown_v2')).toBeUndefined();
      coldSession.disconnect(false);
      session.disconnect(false);
    });

    it('aborts active waiters immediately when native wsSend rejects instead of hanging 10s', async () => {
      const env = installNativeEnv({
        onConnect: (c) => {
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: () => {},
      });
      cleanup = env.restore;

      nativeBridge.wsSend.mockRejectedValueOnce(new Error('WebSocket is not connected'));
      const session = new PttBbsSession();

      const start = Date.now();
      await expect(session.login('cmturtle', 'secret', { remember: false })).rejects.toThrow(
        '與 PTT 的連線中斷（WebSocket is not connected）',
      );
      expect(Date.now() - start).toBeLessThan(1_000);
      session.disconnect(false);
    });

    it('awaits previous native listener cleanup and ignores late stale socket events across repeated reconnects', async () => {
      const staleErrorCallbacks: Array<(ev?: unknown) => void> = [];
      let attempt = 0;

      const env = installNativeEnv({
        onConnect: (c) => {
          attempt++;
          if (attempt === 1) {
            // Capture the first connection's wsError callback to fire late after reconnect
            const errSet = nativeBridge.listeners.get('wsError');
            if (errSet) {
              for (const fn of errSet) staleErrorCallbacks.push(fn);
            }
            c.emitError('第一次連線中斷');
            return;
          }
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (text.includes(',')) {
            emitScreen({ 20: '請輸入您的密碼：' });
          } else {
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;
      nativeBridge.storedCreds = { username: 'cmturtle', password: 'secret' };

      const session = new PttBbsSession();
      await expect(session.login('cmturtle', 'secret', { remember: true })).rejects.toThrow(
        '第一次連線中斷',
      );

      // Reconnect succeeds
      await session.login('cmturtle', 'secret', { remember: true });
      expect(session.getSnapshot().accountState).toBe('connected');

      // Firing a stale wsError callback from attempt #1 MUST NOT drop attempt #2!
      for (const staleFn of staleErrorCallbacks) {
        staleFn({ message: 'stale socket error' });
      }
      expect(session.getSnapshot().accountState).toBe('connected');
      expect(session.getSnapshot().isAuthenticated).toBe(true);
      session.disconnect(false);
    });

    it('strictly filters native ws* events by connection token and buffers early matching events before wsConnect resolves (C1)', async () => {
      const env = installNativeEnv({
        onSend: () => {},
      });
      cleanup = env.restore;

      let resolveConnect!: (res: { token: number }) => void;
      nativeBridge.wsConnect.mockImplementationOnce(
        () =>
          new Promise<{ token: number }>((resolve) => {
            resolveConnect = resolve;
          }),
      );

      const session = new PttBbsSession();
      const connectP = session.connect({ forceReconnect: true });
      // Wait for addListener + wsConnect invocation
      for (let i = 0; i < 10 && !resolveConnect; i++) {
        await Promise.resolve();
      }
      expect(resolveConnect).toBeTypeOf('function');

      // Before wsConnect resolves: emit a stale wsError (token 1), an untagged wsError,
      // and early matching wsOpen + wsMessage (token 2) in order.
      env.controls.fireRaw('wsError', { message: 'stale pre-resolve error', token: 1 });
      env.controls.fireRaw('wsError', { message: 'untagged pre-resolve error' });
      env.controls.fireRaw('wsOpen', { token: 2 });
      const promptBytes = new TextEncoder().encode('\x1b[2J\x1b[21;1HEARLY_TOKEN2_PROMPT guest');
      env.controls.fireRaw('wsMessage', {
        dataBase64: bytesToBase64(promptBytes),
        token: 2,
      });

      // Resolving wsConnect with token 2 replays only token 2 events in FIFO order and drops token 1 / untagged.
      resolveConnect({ token: 2 });
      await connectP;
      expect(session.getSnapshot().status).toBe('connected_guest');
      const screen = (session as unknown as { screen: { getLineText: (r: number) => string } }).screen;
      expect(screen.getLineText(20)).toContain('EARLY_TOKEN2_PROMPT');

      // After wsConnect resolves: stale token and untagged events on the ACTIVE listeners are ignored.
      env.controls.fireRaw('wsMessage', {
        dataBase64: bytesToBase64(new TextEncoder().encode('\x1b[2J\x1b[1;1HPOLLUTED_FRAME')),
        token: 1,
      });
      env.controls.fireRaw('wsError', { message: 'stale post-open error', token: 1 });
      env.controls.fireRaw('wsError', { message: 'untagged post-open error' });
      env.controls.fireRaw('wsClose', { code: 1006, reason: 'stale close', token: 99 });
      expect(session.getSnapshot().status).toBe('connected_guest');
      expect(screen.getLineText(0)).not.toContain('POLLUTED_FRAME');

      // Matching token terminal wsError closes the connection and drops any trailing wsClose with same token.
      env.controls.fireRaw('wsError', { message: 'real reset', token: 2 });
      env.controls.fireRaw('wsClose', { code: 1000, reason: 'trailing', token: 2 });
      expect(session.getSnapshot().status).toBe('disconnected');
      expect(session.getSnapshot().statusMessage).toContain('連線中斷');

      // Invalid/missing token from wsConnect rejects cleanly and closes the native socket.
      nativeBridge.wsClose.mockClear();
      nativeBridge.wsConnect.mockResolvedValueOnce({} as { token: number });
      await expect(session.connect({ forceReconnect: true })).rejects.toThrow(
        '原生連線未回傳有效識別碼',
      );
      expect(nativeBridge.wsClose.mock.calls.length).toBeGreaterThanOrEqual(2);
      session.disconnect(false);
    });

    it('includes stage-specific Chinese labels in waitForCondition / waitForLines timeout errors', async () => {
      const env = installNativeEnv({
        onConnect: (c) => {
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: () => {
          // Intentionally never respond after username submission
        },
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      const session = new PttBbsSession();
      const loginP = session.login('cmturtle', 'secret', { remember: false });
      const caught = loginP.catch((e) => e as Error);
      await vi.advanceTimersByTimeAsync(9_000);
      vi.useRealTimers();

      const err = await caught;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe('等待 PTT 回應逾時（驗證帳號），請稍後重試');
      session.disconnect(false);
    });

    it('completes login cleanly when login banner or MOTD announces upcoming 系統維護 / 停機維護 and clamps skewed persisted cooldowns', async () => {
      let stage: 'login_user' | 'login_pass' | 'motd' | 'main' = 'login_user';

      const env = installNativeEnv({
        initialStorage: {
          minptt_bbs_saved_user: 'cmturtle',
          // Corrupted / clock-skewed cooldown 30 days in the future under v2 per-account map
          minptt_bbs_login_cooldown_v2: JSON.stringify({
            cmturtle: {
              until: Date.now() + 30 * 86_400_000,
              hardGuardUntil: Date.now() + 30 * 86_400_000,
              reason: 'PTT 防護系統暫停連線',
              kind: 'ddos_bot',
            },
          }),
        },
        onConnect: (c) => {
          stage = 'login_user';
          c.emitOpen();
          c.emitScreen({
            2: '【站方預告】下週日凌晨將進行系統維護與停機維護，偵測系統例行更新',
            20: '請輸入代號，或以 guest 參觀：',
          });
        },
        onSend: (text, emitScreen) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            // Keep top banner visible while prompting for password (just like real PTT!)
            emitScreen({
              2: '【站方預告】下週日凌晨將進行系統維護與停機維護',
              20: '請輸入代號，或以 guest 參觀：cmturtle,',
              21: '請輸入您的密碼：',
            });
            return;
          }
          if (stage === 'login_pass') {
            stage = 'motd';
            emitScreen({
              5: '【進站畫面】本週將進行系統維護與停機維護公告',
              23: '請按任意鍵繼續',
            });
            return;
          }
          if (stage === 'motd' && text === ' ') {
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;
      nativeBridge.storedCreds = { username: 'cmturtle', password: 'secret' };

      const session = new PttBbsSession();
      // Hydrated skewed timestamps (30d) must be clamped to <= 14 days (336h) / 60s
      const internal = session as unknown as {
        loginBlocks: Map<string, { until: number; hardGuardUntil: number }>;
      };
      const block = internal.loginBlocks.get('cmturtle');
      expect(block).toBeTruthy();
      expect(block!.until - Date.now()).toBeLessThanOrEqual(14 * 24 * 60 * 60_000 + 1_000);
      expect(block!.until - Date.now()).toBeGreaterThan(13 * 24 * 60 * 60_000);
      expect(block!.hardGuardUntil - Date.now()).toBeLessThanOrEqual(60_000 + 1_000);
      expect(session.getSnapshot().ddosBlockedUntil).toBe(block!.until);

      // Option A: within clamped 60s hard guard, manual login is rejected with remaining seconds
      await expect(session.login('cmturtle', 'secret', { remember: true })).rejects.toThrow(
        /請等待 \d+ 秒後再手動重試/,
      );

      // Once the clamped 60s hard guard expires (still inside 60m soft cooldown), manual login clears cooldown and succeeds!
      const futureNow = block!.hardGuardUntil + 1_000;
      vi.spyOn(Date, 'now').mockReturnValue(futureNow);
      await session.login('cmturtle', 'secret', { remember: true });
      expect(session.getSnapshot().accountState).toBe('connected');
      session.disconnect(false);
    });

    it('settles split-packet DDoS/BOT duration after username and enforces rate_limit + in-flight login dedup in tryAutoLogin', async () => {
      let wsCount = 0;
      const env = installNativeEnv({
        onConnect: (c) => {
          wsCount += 1;
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (text.includes('splituser,')) {
            emitScreen({
              5: '[PTT DDoS/BOT 偵測系統] 帳號 splituser 有疑似不當連續登入行為所以暫停連線，約 33',
            });
            setTimeout(() => {
              emitScreen({
                5: '[PTT DDoS/BOT 偵測系統] 帳號 splituser 有疑似不當連續登入行為所以暫停連線，約 33',
                6: '5 小時後恢復。',
              });
            }, 30);
          } else if (text.includes('rateuser,')) {
            emitScreen({ 10: '登入太頻繁，請稍候再試' });
          } else if (text.includes('bob,')) {
            emitScreen({ 20: '請輸入代號，或以 guest 參觀：bob,', 21: '請輸入您的密碼：' });
          } else if (text.includes('bobpw')) {
            setTimeout(() => {
              emitScreen(MAIN_MENU_SCREEN);
            }, 40);
          }
        },
      });
      const session = new PttBbsSession();
      try {
        // 1. Split-packet 335h duration after username must NOT fall back to 15m
        await expect(session.login('splituser', 'pw', { remember: false })).rejects.toThrow(
          /335 小時後恢復/,
        );
        const until = session.getDdosBlockedUntil('splituser');
        expect(until).not.toBeNull();
        expect(until! - Date.now()).toBeGreaterThan(330 * 3_600_000);

        // 2. Active rate_limit (登入太頻繁) blocks tryAutoLogin(false) / reconnectNow()
        window.localStorage.setItem('minptt_bbs_saved_user', 'rateuser');
        nativeBridge.storedCreds = { username: 'rateuser', password: 'pw' };
        await expect(session.login('rateuser', 'pw', { remember: true })).rejects.toThrow(
          /登入太頻繁/,
        );
        const wsBeforeReconnect = wsCount;
        await expect(session.reconnectNow()).resolves.toBe(false);
        expect(wsCount).toBe(wsBeforeReconnect);

        // 3. tryAutoLogin(false) while an explicit login() is in flight does NOT abort it or open a 2nd WS
        window.localStorage.setItem('minptt_bbs_saved_user', 'alice');
        (session as unknown as { savedUsername: string | null; hasSavedCredentials: boolean }).savedUsername = 'alice';
        (session as unknown as { savedUsername: string | null; hasSavedCredentials: boolean }).hasSavedCredentials = true;
        const wsBeforeBob = wsCount;
        const bobLogin = session.login('bob', 'bobpw', { remember: true });
        await new Promise((r) => setTimeout(r, 15));
        const differentUserAuto = await session.tryAutoLogin(false);
        expect(differentUserAuto).toBe(false);
        await bobLogin;
        expect(wsCount).toBe(wsBeforeBob + 1);
        expect(session.getSnapshot().username).toBe('bob');
      } finally {
        session.disconnect(false);
        env.restore();
      }
    });

    it('preserves savedAccounts on logout (disconnect / disconnect(false)), supports 1-tap loginSavedAccount re-login, and suppresses auto-login until re-selected', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' = 'login_user';
      let connectCount = 0;

      const env = installNativeEnv({
        onConnect: (c) => {
          connectCount++;
          stage = 'login_user';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (stage === 'login_pass') {
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      await session.login('alphaUser', 'pw-alpha', { remember: true });
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'alphaUser',
        savedUsername: 'alphaUser',
        savedAccounts: ['alphaUser'],
        hasSavedCredentials: true,
      });
      expect(env.storageMap.get('minptt_bbs_saved_accounts')).toBe(JSON.stringify(['alphaUser']));

      // 1. Default disconnect() (logout) deactivates active login while preserving savedAccounts
      session.disconnect();
      expect(nativeBridge.clearCredentials).toHaveBeenCalledWith({ deactivateOnly: true });
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        isAuthenticated: false,
        username: null,
        savedUsername: null,
        effectiveUsername: null,
        hasSavedCredentials: false,
        savedAccounts: ['alphaUser'],
      });
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBeUndefined();
      expect(env.storageMap.get('minptt_bbs_saved_accounts')).toBe(JSON.stringify(['alphaUser']));

      // Suppressed auto-login must NOT reconnect while logged out
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(connectCount).toBe(1);

      // 2. Cold launch after logout: loadCredentials() returns nulls -> stays logged_out,
      // while listSavedAccounts() still hydrates savedAccounts even if localStorage was empty!
      env.storageMap.delete('minptt_bbs_saved_accounts');
      const coldSession = new PttBbsSession();
      expect(coldSession.getSnapshot().savedAccounts).toEqual([]);
      expect(await coldSession.tryAutoLogin(true)).toBe(false);
      expect(connectCount).toBe(1);
      expect(coldSession.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        hasSavedCredentials: false,
        savedUsername: null,
        savedAccounts: ['alphaUser'],
      });

      // 3. 1-tap re-login via loginSavedAccount without typing password
      await coldSession.loginSavedAccount('alphaUser');
      expect(connectCount).toBe(2);
      expect(coldSession.getSnapshot()).toMatchObject({
        accountState: 'connected',
        isAuthenticated: true,
        username: 'alphaUser',
        savedUsername: 'alphaUser',
        hasSavedCredentials: true,
        savedAccounts: ['alphaUser'],
      });

      // Missing account throws clear Chinese error
      await expect(coldSession.loginSavedAccount('ghostUser')).rejects.toThrow(
        '找不到該帳號的已儲存密碼，請重新輸入密碼登入',
      );

      // 4. disconnect(true) wipes entire vault & savedAccounts
      coldSession.disconnect(true);
      expect(coldSession.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        savedAccounts: [],
        hasSavedCredentials: false,
      });
      expect(env.storageMap.get('minptt_bbs_saved_accounts')).toBeUndefined();
    });

    it('supports multi-account MRU ordering, switchAccount with cache clearing, removeSavedAccount, targeted wrong-password removal, and per-account DDoS cooldown isolation', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'mail_menu' | 'inbox' = 'login_user';
      let currentLoginUser = '';
      let connectCount = 0;
      const ddosUsers = new Set<string>();
      const wrongPassUsers = new Set<string>();

      const env = installNativeEnv({
        onConnect: (c) => {
          connectCount++;
          stage = 'login_user';
          currentLoginUser = '';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (stage === 'login_user' && text.includes(',')) {
            currentLoginUser = text.replace(/,\r$/, '').trim().toLowerCase();
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (stage === 'login_pass') {
            if (wrongPassUsers.has(currentLoginUser)) {
              emitScreen({ 20: '密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。' });
              return;
            }
            if (ddosUsers.has(currentLoginUser)) {
              emitScreen({
                1: `[PTT DDoS/BOT 偵測系統] 帳號 ${currentLoginUser} 有疑似不當連續登入行為所以暫停連線，約 144`,
                2: '0 小時後恢復。',
                4: '過度頻繁的自動登入或重新連線會影響系統資源，本系統會自動偵測並暫停這類連線。',
              });
              return;
            }
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
            return;
          }
          if (stage === 'main' && text === 'f\r') {
            stage = 'fav';
            emitScreen({
              0: '【看板列表】                     批踢踢實業坊',
              1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
              2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
              3: `●    1 ˇ ${currentLoginUser === 'usera' ? 'Gossiping   ' : 'Stock       '} 綜合 ◎說明`,
              23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
            });
            return;
          }
          if (stage === 'fav' && text.includes('\x1b[D')) {
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
            return;
          }
          if (stage === 'main' && text === 'm\r') {
            stage = 'mail_menu';
            emitScreen(MAIL_MENU_SCREEN);
            return;
          }
          if (stage === 'mail_menu' && text === 'r\r') {
            stage = 'inbox';
            emitScreen({
              0: '【私人信件區】',
              2: '  編號    日 期  作 者       信 件 標 題',
              3: `●   1    12/27 sender       □ Mail for ${currentLoginUser}`,
              23: ' 閱讀信件',
            });
            return;
          }
          if (stage === 'inbox') {
            if (text === '$') {
              emitScreen({
                0: '【私人信件區】',
                2: '  編號    日 期  作 者       信 件 標 題',
                3: `●   1    12/27 sender       □ Mail for ${currentLoginUser}`,
                23: ' 閱讀信件',
              });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              emitScreen(MAIN_MENU_SCREEN);
            }
          }
        },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();

      // 1. Save userA then userB -> MRU order ['userB', 'userA']
      await session.login('userA', 'passA', { remember: true });
      await session.login('userB', 'passB', { remember: true });
      expect(session.getSnapshot().savedAccounts).toEqual(['userB', 'userA']);
      expect(session.getSnapshot().username).toBe('userB');
      expect(connectCount).toBe(2);

      // Verify passwords are NEVER mirrored into localStorage
      for (const val of env.storageMap.values()) {
        expect(val).not.toContain('passA');
        expect(val).not.toContain('passB');
      }

      // Populate mail & favorites caches for userB
      expect(await session.fetchFavorites()).toEqual(['Stock']);
      const mailsB = await session.fetchMailList(1);
      expect(mailsB[0]?.title).toBe('Mail for userb');
      expect(session.getCachedFavorites()).toEqual(['Stock']);
      expect(session.getCachedMailList().mails).toHaveLength(1);

      // 2. switchAccount('USERB') (case-insensitive same active connected user) is a pure no-op
      await session.switchAccount('USERB');
      expect(connectCount).toBe(2);

      // 3. switchAccount('userA') switches session, clears userB caches, and moves userA to MRU index 0
      await session.switchAccount('userA');
      expect(connectCount).toBe(3);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userA',
        savedUsername: 'userA',
        savedAccounts: ['userA', 'userB'],
      });
      expect(session.getCachedFavorites()).toBeNull();
      expect(session.getCachedMailList().mails).toEqual([]);
      expect(await session.fetchFavorites()).toEqual(['Gossiping']);

      // 4. Per-account PTT DDoS/BOT cooldown isolation:
      //    userA hits DDoS block -> persisted cooldown stores under 'usera' in v2 map.
      //    Auto-login for userA is blocked, but switchAccount('userB') succeeds immediately!
      ddosUsers.add('usera');
      env.controls.emitClose();
      expect(await session.reconnectNow()).toBe(false);
      expect(session.getSnapshot().statusMessage).toBe('PTT 暫時限制連線');
      const rawCooldown = env.storageMap.get('minptt_bbs_login_cooldown_v2');
      expect(rawCooldown).toBeTruthy();
      expect(JSON.parse(rawCooldown!).usera?.kind).toBe('ddos_bot');

      // userA auto-login blocked
      const countBeforeBlocked = connectCount;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(connectCount).toBe(countBeforeBlocked);

      // Switching to DIFFERENT account userB is NEVER blocked by userA's cooldown!
      await session.switchAccount('userB');
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userB',
        savedUsername: 'userB',
        savedAccounts: ['userB', 'userA'],
      });
      // userA's cooldown stays intact in v2 map when userB connects!
      expect(JSON.parse(env.storageMap.get('minptt_bbs_login_cooldown_v2')!).usera).toBeTruthy();

      // Cold session with userB active must ALSO ignore userA's persisted cooldown
      env.storageMap.set(
        'minptt_bbs_login_cooldown_v2',
        JSON.stringify({
          usera: {
            until: Date.now() + 30 * 60_000,
            hardGuardUntil: Date.now() + 60_000,
            reason: 'PTT 防護系統暫停連線',
            kind: 'ddos_bot',
          },
        }),
      );
      (session as unknown as { teardownTransportOnly: () => void }).teardownTransportOnly();
      const coldSessionB = new PttBbsSession();
      expect(await coldSessionB.tryAutoLogin(true)).toBe(true);
      expect(coldSessionB.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userB',
      });

      // 5. Wrong password removes ONLY the failing account (userA), preserving userB!
      // First confirm 1-tap loginSavedAccount('userA') is blocked during userA's 60s hard guard without disconnecting userB.
      ddosUsers.delete('usera');
      wrongPassUsers.add('usera');
      await expect(coldSessionB.loginSavedAccount('userA')).rejects.toThrow(
        /請等待 \d+ 秒後再手動重試/,
      );
      expect(coldSessionB.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userB',
      });
      // Even after the 60s hard guard expires, 1-tap loginSavedAccount('userA') MUST remain
      // blocked during userA's full 30m ddos_bot cooldown without disconnecting userB.
      const nowSpy61s = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
      await expect(coldSessionB.loginSavedAccount('userA')).rejects.toThrow(
        /PTT 防護系統暫停連線/,
      );
      expect(coldSessionB.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userB',
      });
      nowSpy61s.mockRestore();

      // Once userA's full 30m ddos_bot cooldown expires, loginSavedAccount('userA') proceeds and fails on wrong password (fromSavedAccount -> removes userA only)
      const nowAfterUserACooldown = Date.now() + 31 * 60_000;
      const nowSpyMulti = vi.spyOn(Date, 'now').mockReturnValue(nowAfterUserACooldown);
      await expect(coldSessionB.loginSavedAccount('userA')).rejects.toThrow('密碼不對');
      nowSpyMulti.mockRestore();
      expect(coldSessionB.getSnapshot().savedAccounts).toEqual(['userB']);
      expect(nativeBridge.clearCredentials).toHaveBeenCalledWith({ username: 'userA' });

      // Add userC so we have ['userC', 'userB'] and test removeSavedAccount
      await coldSessionB.login('userC', 'passC', { remember: true });
      expect(coldSessionB.getSnapshot().savedAccounts).toEqual(['userC', 'userB']);

      // Removing inactive account userB keeps userC connected
      await coldSessionB.removeSavedAccount('userB');
      expect(coldSessionB.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userC',
        savedAccounts: ['userC'],
      });

      // Re-save userB, then remove active account userB -> disconnects to logged_out while keeping userC!
      await coldSessionB.login('userB', 'passB', { remember: true });
      expect(coldSessionB.getSnapshot().savedAccounts).toEqual(['userB', 'userC']);
      await coldSessionB.removeSavedAccount('userB');
      expect(coldSessionB.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        isAuthenticated: false,
        username: null,
        savedUsername: null,
        hasSavedCredentials: false,
        savedAccounts: ['userC'],
      });

      // refreshSavedAccounts syncs accurately from native vault
      const refreshed = await coldSessionB.refreshSavedAccounts();
      expect(refreshed).toEqual(['userC']);
      coldSessionB.disconnect(true);
    });

    it('isolates failed switchAccount / manual login errors and per-account cooldowns so cmturtle DDoS never bleeds onto gorilla1234', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' = 'login_user';
      let currentLoginUser = '';
      let connectCount = 0;
      const ddosHoursByUser = new Map<string, number>([['cmturtle', 1439]]);

      const env = installNativeEnv({
        onConnect: (c) => {
          connectCount++;
          stage = 'login_user';
          currentLoginUser = '';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (stage === 'login_user' && text.includes(',')) {
            currentLoginUser = text.replace(/,\r$/, '').trim().toLowerCase();
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
            return;
          }
          if (stage === 'login_pass') {
            const hours = ddosHoursByUser.get(currentLoginUser);
            if (hours !== undefined) {
              emitScreen({
                1: `[PTT DDoS/BOT 偵測系統] 帳號 ${currentLoginUser} 有疑似不當連續登入行為所以暫停連線，約 ${hours} 小時後恢復。`,
                3: '過度頻繁的自動登入或重新連線會影響系統資源，本系統會自動偵測並暫停這類連線。',
              });
              return;
            }
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;

      // Seed both saved accounts in native vault with gorilla1234 active
      nativeBridge.vaultAccounts = [
        { username: 'gorilla1234', password: 'pw-gorilla' },
        { username: 'cmturtle', password: 'pw-cmturtle' },
      ];
      nativeBridge.activeUsername = 'gorilla1234';
      nativeBridge.storedCreds = { username: 'gorilla1234', password: 'pw-gorilla' };

      const session = new PttBbsSession();
      await session.login('gorilla1234', 'pw-gorilla', { remember: true });
      await session.refreshSavedAccounts();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'gorilla1234',
        savedUsername: 'gorilla1234',
        effectiveUsername: 'gorilla1234',
        lastError: null,
      });

      // Track every snapshot emitted during failed switchAccount('cmturtle') to ensure zero transient leaks!
      const leakedErrors: Array<string | null> = [];
      const unsub = session.subscribe((snap) => {
        if (snap.effectiveUsername === 'gorilla1234' && snap.lastError !== null) {
          leakedErrors.push(snap.lastError);
        }
      });

      // 1. switchAccount('cmturtle') hits PTT DDoS/BOT (約 1439 小時後恢復)
      await expect(session.switchAccount('cmturtle')).rejects.toThrow(
        'PTT 防護系統暫停連線（約 1439 小時後恢復）',
      );
      unsub();

      // NEVER leaked cmturtle's error onto gorilla1234 even transiently!
      expect(leakedErrors).toEqual([]);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        username: null,
        savedUsername: 'gorilla1234',
        effectiveUsername: 'gorilla1234',
        statusMessage: '待命中 · 操作時自動連線',
        lastError: null,
      });

      // cmturtle's cooldown is stored strictly under 'cmturtle' in v2 map
      const v2MapAfterSwitch = JSON.parse(
        env.storageMap.get('minptt_bbs_login_cooldown_v2') || '{}',
      );
      expect(v2MapAfterSwitch.cmturtle?.reason).toContain('約 1439 小時後恢復');
      expect(v2MapAfterSwitch.gorilla1234).toBeUndefined();

      // 2. reconnectNow() immediately reconnects gorilla1234 cleanly while cmturtle remains on cooldown!
      expect(await session.reconnectNow()).toBe(true);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'gorilla1234',
        savedUsername: 'gorilla1234',
        effectiveUsername: 'gorilla1234',
        lastError: null,
      });
      const v2MapAfterReconnect = JSON.parse(
        env.storageMap.get('minptt_bbs_login_cooldown_v2') || '{}',
      );
      expect(v2MapAfterReconnect.cmturtle?.reason).toContain('約 1439 小時後恢復');
      expect(v2MapAfterReconnect.gorilla1234).toBeUndefined();

      // 3. Manual login('cmturtle', pass) within 60s hard guard is rejected without disconnecting or polluting gorilla1234
      await expect(
        session.login('cmturtle', 'pw-cmturtle', { remember: true }),
      ).rejects.toThrow(/請等待 \d+ 秒後再手動重試/);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'gorilla1234',
        savedUsername: 'gorilla1234',
        lastError: null,
      });

      // After cmturtle's 60s hard guard expires, manual login('cmturtle', pass) hits PTT DDoS again without polluting gorilla1234's snapshot
      const nowAfterCmturtleGuard = Date.now() + 61_000;
      const nowSpyIso = vi.spyOn(Date, 'now').mockReturnValue(nowAfterCmturtleGuard);
      await expect(
        session.login('cmturtle', 'pw-cmturtle', { remember: true }),
      ).rejects.toThrow('PTT 防護系統暫停連線（約 1439 小時後恢復）');
      nowSpyIso.mockRestore();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        savedUsername: 'gorilla1234',
        effectiveUsername: 'gorilla1234',
        statusMessage: '待命中 · 操作時自動連線',
        lastError: null,
      });

      // 4. Two accounts' cooldowns in minptt_bbs_login_cooldown_v2 are completely independent
      ddosHoursByUser.set('otheruser', 24);
      await expect(
        session.login('otheruser', 'pw-other', { remember: false }),
      ).rejects.toThrow('約 24 小時後恢復');
      const v2MapDual = JSON.parse(env.storageMap.get('minptt_bbs_login_cooldown_v2') || '{}');
      expect(v2MapDual.cmturtle?.reason).toContain('約 1439 小時後恢復');
      expect(v2MapDual.otheruser?.reason).toContain('約 24 小時後恢復');
      expect(v2MapDual.gorilla1234).toBeUndefined();

      // Reconnecting gorilla1234 succeeds & leaves BOTH cmturtle and otheruser cooldowns untouched!
      expect(await session.reconnectNow()).toBe(true);
      const v2MapStillDual = JSON.parse(env.storageMap.get('minptt_bbs_login_cooldown_v2') || '{}');
      expect(v2MapStillDual.cmturtle).toBeTruthy();
      expect(v2MapStillDual.otheruser).toBeTruthy();

      // Removing cmturtle clears ONLY cmturtle's cooldown while preserving otheruser's cooldown
      await session.removeSavedAccount('cmturtle');
      const v2MapAfterRemove = JSON.parse(
        env.storageMap.get('minptt_bbs_login_cooldown_v2') || '{}',
      );
      expect(v2MapAfterRemove.cmturtle).toBeUndefined();
      expect(v2MapAfterRemove.otheruser).toBeTruthy();

      // 5. Legacy v0.3.13 un-scoped minptt_bbs_login_cooldown is cleaned up on startup and NEVER blocks gorilla1234
      (session as unknown as { teardownTransportOnly: () => void }).teardownTransportOnly();
      env.storageMap.delete('minptt_bbs_login_cooldown_v2');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      env.storageMap.set(
        'minptt_bbs_login_cooldown',
        JSON.stringify({
          until: Date.now() + 30 * 60_000,
          hardGuardUntil: Date.now() + 60_000,
          reason: 'PTT 防護系統暫停連線（約 1439 小時後恢復）',
          kind: 'ddos_bot',
        }),
      );
      env.storageMap.set('minptt_bbs_saved_user', 'gorilla1234');
      nativeBridge.activeUsername = 'gorilla1234';
      nativeBridge.storedCreds = { username: 'gorilla1234', password: 'pw-gorilla' };

      const countBeforeLegacy = connectCount;
      const upgradedSession = new PttBbsSession();
      expect(env.storageMap.get('minptt_bbs_login_cooldown')).toBeUndefined();
      expect(await upgradedSession.tryAutoLogin(true)).toBe(true);
      expect(connectCount).toBe(countBeforeLegacy + 1);
      expect(upgradedSession.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'gorilla1234',
        effectiveUsername: 'gorilla1234',
        lastError: null,
      });

      upgradedSession.disconnect(true);
    });

    it('aborts loginSavedAccount cleanly when disconnect() bumps authEpoch while loadCredentials is pending', async () => {
      let connectCount = 0;
      const env = installNativeEnv({
        onConnect: (c) => {
          connectCount++;
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
      });
      cleanup = env.restore;

      let resolveCreds!: (creds: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCreds = resolve;
          }),
      );

      const session = new PttBbsSession();
      const loginPromise = session.loginSavedAccount('alphaUser');

      // User disconnects while Keychain read is still pending; activeLogin must clear synchronously.
      session.disconnect(false);
      expect((session as unknown as { activeLoginPromise: unknown }).activeLoginPromise).toBeNull();
      expect((session as unknown as { activeLoginUser: unknown }).activeLoginUser).toBeNull();
      resolveCreds({ username: 'alphaUser', password: 'secret' });

      await expect(loginPromise).rejects.toThrow('登入已取消');
      expect(connectCount).toBe(0);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        status: 'disconnected',
        isAuthenticated: false,
        username: null,
        hasSavedCredentials: false,
      });
    });

    it('guards loginSavedAccount during loadCredentials so concurrent tryAutoLogin does not cancel it', async () => {
      const env = installNativeEnv({
        initialStorage: { minptt_bbs_saved_user: 'alphaUser' },
      });
      cleanup = env.restore;

      let resolveCreds!: (creds: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCreds = resolve;
          }),
      );

      const session = new PttBbsSession();
      const loginSpy = vi.spyOn(session, 'login').mockResolvedValueOnce(undefined);
      const savedPromise = session.loginSavedAccount('betaUser');

      // Concurrent non-silent tryAutoLogin for alphaUser must yield instead of bumping authEpoch
      await expect(session.tryAutoLogin(false)).resolves.toBe(false);

      resolveCreds({ username: 'betaUser', password: 'secret' });
      await expect(savedPromise).resolves.toBeUndefined();
      expect(loginSpy).toHaveBeenCalledWith('betaUser', 'secret', {
        remember: true,
        autoKeepDuplicate: false,
        fromSavedAccount: true,
      });
      expect((session as unknown as { activeLoginPromise: unknown }).activeLoginPromise).toBeNull();
      expect((session as unknown as { activeLoginUser: unknown }).activeLoginUser).toBeNull();
    });

    it('preserves a longer existing ddos_bot kind and reason when a shorter overload block arrives', () => {
      const env = installNativeEnv({});
      cleanup = env.restore;
      const session = new PttBbsSession();
      const internal = session as unknown as {
        recordLoginBlockCooldown: (
          block: { kind: 'ddos_bot' | 'overload' | 'rate_limit'; cooldownMs: number; message: string },
          targetUsername?: string | null,
        ) => void;
        loginBlocks: Map<string, { kind: string; reason: string; until: number }>;
      };
      const fourteenDays = 14 * 24 * 60 * 60_000;
      internal.recordLoginBlockCooldown(
        {
          kind: 'ddos_bot',
          cooldownMs: fourteenDays,
          message: 'PTT 防護系統暫停連線（約 335 小時後恢復）',
        },
        'alphaUser',
      );
      const before = internal.loginBlocks.get('alphauser')!;
      internal.recordLoginBlockCooldown(
        { kind: 'overload', cooldownMs: 10 * 60_000, message: '系統過載' },
        'alphaUser',
      );
      const after = internal.loginBlocks.get('alphauser')!;
      expect(after.until).toBe(before.until);
      expect(after.kind).toBe('ddos_bot');
      expect(after.reason).toContain('335 小時');
    });

    it('does not leave stale username populated when non-silent tryAutoLogin fails while unauthenticated', async () => {
      const env = installNativeEnv({
        initialStorage: { minptt_bbs_saved_user: 'cmturtle' },
        onConnect: (c) => {
          c.emitError('網路暫時中斷');
        },
      });
      cleanup = env.restore;
      nativeBridge.storedCreds = { username: 'cmturtle', password: 'secret' };

      const session = new PttBbsSession();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        isAuthenticated: false,
        username: null,
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
      });

      const ok = await session.tryAutoLogin(false);
      expect(ok).toBe(false);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'error',
        isAuthenticated: false,
        username: null,
        savedUsername: 'cmturtle',
        effectiveUsername: 'cmturtle',
        lastError: '網路暫時中斷',
      });

      session.disconnect(true);
    });

    it('recomputes getSnapshot() to clear expired autoLoginBlockedUntil once clock advances past expiry', () => {
      vi.useFakeTimers();
      try {
        const t0 = 1_700_000_000_000;
        vi.setSystemTime(t0);
        const expiresAt = t0 + 30_000;

        const env = installNativeEnv({
          initialStorage: {
            minptt_bbs_saved_user: 'cmturtle',
            [AUTO_LOGIN_GUARD_STORAGE_KEY]: JSON.stringify({
              cmturtle: {
                attemptTimestamps: [t0],
                lastAutoAttemptAt: 0,
                consecutiveFailures: 1,
                backoffUntil: expiresAt,
              },
            }),
          },
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const snapBefore = session.getSnapshot();
        expect(snapBefore.autoLoginBlockedUntil).toBe(expiresAt);
        // Memoized identity holds while still active
        expect(session.getSnapshot()).toBe(snapBefore);

        // Advance clock past expiry WITHOUT calling emit()
        vi.setSystemTime(expiresAt + 1);
        const snapAfter = session.getSnapshot();
        expect(snapAfter).not.toBe(snapBefore);
        expect(snapAfter.autoLoginBlockedUntil).toBeNull();
        // Subsequent call returns the fresh cached snapshot reference (useSyncExternalStore-safe)
        expect(session.getSnapshot()).toBe(snapAfter);

        session.disconnect(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects queued userA ops on switchAccount(userB) and prevents cache poisoning during ensureMainMenu (Issue #13)', async () => {
      let activeUser = 'userA';
      let stage = 'login_user';
      let releaseFirstOp: (() => void) | null = null;
      let triggerSwitchOnFavUnwind = false;
      let triggerSwitchOnMailUnwind = false;
      let switchPromise: Promise<void> | null = null;
      let session!: PttBbsSession;
      const userBCommands: string[] = [];

      const env = installNativeEnv({
        onConnect: (c) => {
          stage = 'login_user';
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, emitScreen) => {
          if (activeUser === 'userB' && stage !== 'login_user' && stage !== 'login_pass') {
            userBCommands.push(text);
          }
          if (stage === 'login_user' && text.includes(',')) {
            activeUser = text.replace(/,\r$/, '');
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 'f\r') {
            stage = 'fav';
            const emitFav = () =>
              emitScreen({
                0: '【看板列表】                     批踢踢實業坊',
                2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
                3:
                  activeUser === 'userA'
                    ? '●    1   SecretBoardA 綜合 ◎A板'
                    : '●    1   BoardB       綜合 ◎B板',
                23: ' 我的最愛  (a)增加看板 (d)刪除 (←)回上層 (h)說明',
              });
            if (releaseFirstOp === null && !triggerSwitchOnFavUnwind && activeUser === 'userA') {
              releaseFirstOp = emitFav;
            } else {
              emitFav();
            }
          } else if (stage === 'fav' && text.includes('\x1b[D')) {
            if (triggerSwitchOnFavUnwind && activeUser === 'userA') {
              triggerSwitchOnFavUnwind = false;
              switchPromise = session.switchAccount('userB');
              return;
            }
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 'm\r') {
            stage = 'mail_menu';
            emitScreen(MAIL_MENU_SCREEN);
          } else if (stage === 'mail_menu' && text === 'r\r') {
            stage = 'inbox';
            emitScreen({
              0: '【私人信件區】',
              2: '  編號    日 期  作 者       信 件 標 題',
              3: '●    1 + 12/27 senderA      □ [機密] userA private mail',
              23: ' 閱讀信件  (r)回信 (d)刪除 (←)離開',
            });
          } else if (stage === 'inbox' && text === '$') {
            emitScreen({
              0: '【私人信件區】',
              2: '  編號    日 期  作 者       信 件 標 題',
              3: '●    1 + 12/27 senderA      □ [機密] userA private mail',
              23: ' 閱讀信件  (r)回信 (d)刪除 (←)離開',
            });
          } else if (stage === 'inbox' && text.includes('\x1b[D')) {
            if (triggerSwitchOnMailUnwind && activeUser === 'userA') {
              triggerSwitchOnMailUnwind = false;
              switchPromise = session.switchAccount('userB');
              return;
            }
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          }
        },
      });
      cleanup = env.restore;
      nativeBridge.vaultAccounts = [
        { username: 'userA', password: 'pwA' },
        { username: 'userB', password: 'pwB' },
      ];
      nativeBridge.activeUsername = 'userA';

      session = new PttBbsSession();
      await session.login('userA', 'pwA', { remember: true });

      // 1. Queue op2 (sendMail) behind blocked op1 (fetchFavoriteTree) under userA, then switchAccount('userB')
      const op1 = session.fetchFavoriteTree({ force: true }).catch((e) => e as Error);
      const op2 = session
        .sendMail({ to: 'victim', subject: 'FromA', body: 'Do not send as B' })
        .catch((e) => e as Error);
      await new Promise((r) => setTimeout(r, 15));
      await session.switchAccount('userB');
      await op1;
      const op2Err = await op2;
      expect(op2Err).toBeInstanceOf(Error);
      expect((op2Err as Error).message).toContain('帳號已變更或已登出');
      expect(userBCommands).not.toContain('m\r');

      // 2. switchAccount('userB') while userA's fetchFavoriteTree is in ensureMainMenu() must NOT poison userB cache
      await session.switchAccount('userA');
      releaseFirstOp = () => {};
      triggerSwitchOnFavUnwind = true;
      switchPromise = null;
      await session.fetchFavoriteTree({ force: true }).catch(() => {});
      expect(switchPromise).not.toBeNull();
      await switchPromise;
      expect(session.getSnapshot().username).toBe('userB');
      expect(session.getCachedFavorites()).toBeNull();

      // 3. switchAccount('userB') while userA's fetchMailList is in ensureMainMenu() must NOT poison userB mail cache
      await session.switchAccount('userA');
      triggerSwitchOnMailUnwind = true;
      switchPromise = null;
      await session.fetchMailList(1).catch(() => {});
      expect(switchPromise).not.toBeNull();
      await switchPromise;
      expect(session.getSnapshot().username).toBe('userB');
      expect(session.getCachedMailList().mails).toEqual([]);

      session.disconnect(true);
    });
  });

  describe('P0/P1 concurrency, authEpoch, pre-open WS close, snapshot memoization & push resilience', () => {
    it('rejects Web connect() when ws.onclose fires before onopen and ignores stale socket callbacks', async () => {
      let currentWs: FakePttWebSocket | null = null;
      const OrigWs = globalThis.WebSocket;
      class EarlyCloseWebSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readyState = 0;
        binaryType = 'arraybuffer';
        onopen: ((ev?: unknown) => void) | null = null;
        onmessage: ((ev: { data: ArrayBuffer | string }) => void) | null = null;
        onerror: ((ev?: unknown) => void) | null = null;
        onclose: ((ev?: unknown) => void) | null = null;
        constructor() {
          currentWs = this as unknown as FakePttWebSocket;
          queueMicrotask(() => {
            this.readyState = 3;
            this.onclose?.({});
          });
        }
        send() {}
        close() {
          this.readyState = 3;
        }
      }
      globalThis.WebSocket = EarlyCloseWebSocket as unknown as typeof WebSocket;
      const origWindow = (globalThis as Record<string, unknown>).window;
      (globalThis as Record<string, unknown>).window = {
        location: { protocol: 'http:', host: 'localhost:5173' },
        localStorage: {
          getItem: () => null,
          setItem: () => {},
          removeItem: () => {},
        },
      };
      try {
        const session = new PttBbsSession();
        await expect(session.connect()).rejects.toThrow('連線已關閉');
        expect(currentWs).not.toBeNull();
        // Subsequent stale onopen must not corrupt session state
        currentWs!.onopen?.({});
        expect(session.getSnapshot().status).toBe('error');
      } finally {
        globalThis.WebSocket = OrigWs;
        if (origWindow === undefined) {
          delete (globalThis as Record<string, unknown>).window;
        } else {
          (globalThis as Record<string, unknown>).window = origWindow;
        }
      }
    });

    it('tears down a dirty open socket stuck at needs_2fa when a fresh manual login() starts', async () => {
      let createdSockets = 0;
      const sockets: FakePttWebSocket[] = [];
      const handler = (text: string, ws: FakePttWebSocket) => {
        if (text === 'userA,\r') {
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (text === 'passA\r') {
          ws.emitScreen({ 20: '請輸入兩步驟驗證碼：' });
        } else if (text === 'userB,\r') {
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (text === 'passB\r') {
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      };
      const env = installMockWs(handler);
      const OriginalWrappedWs = globalThis.WebSocket as unknown as new () => FakePttWebSocket;
      globalThis.WebSocket = class extends OriginalWrappedWs {
        constructor() {
          super();
          createdSockets++;
          sockets.push(this);
          queueMicrotask(() => {
            this.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          });
        }
      } as unknown as typeof WebSocket;
      cleanup = env.restore;

      const session = new PttBbsSession();
      await session.login('userA', 'passA', { remember: false });
      expect(session.getSnapshot().status).toBe('needs_2fa');
      expect(createdSockets).toBe(1);

      // Fresh login(userB) must open a brand-new socket rather than reusing the dirty needs_2fa socket
      await session.login('userB', 'passB', { remember: false });
      expect(createdSockets).toBe(2);
      expect(sockets[0].readyState).toBe(FakePttWebSocket.CLOSED);
      expect(session.getSnapshot().isAuthenticated).toBe(true);
      expect(session.getSnapshot().username).toBe('userB');
      // Memoized snapshot returns identical object reference while version is unchanged
      expect(session.getSnapshot()).toBe(session.getSnapshot());
    });

    it('uses getBottomPromptText in pushArticle and aborts 2026 multiline comment screen in ensureMainMenu', async () => {
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'board'
        | 'push_rate'
        | 'push_input'
        | 'push_confirm'
        | 'multiline' = 'login_user';
      const sentAll: string[] = [];
      const env = installMockWs((text, ws) => {
        sentAll.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          ws.emitScreen({ 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
        } else if (stage === 'main' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen({
            0: '【板主:test】看板《Test》',
            3: '●  100     12/27 alice □ [測試] 推文測試',
            23: '文章選讀 (y)回應(X)推文(^X)轉錄',
          });
        } else if (stage === 'board' && text === '#1hBraqnY\r') {
          ws.emitScreen({
            0: '【板主:test】看板《Test》',
            3: '●  100     12/27 alice □ [測試] 推文測試',
            23: '文章選讀 (y)回應(X)推文(^X)轉錄',
          });
        } else if (stage === 'board' && text === 'X') {
          // Put rating prompt on row 22 while row 23 has non-empty status text!
          stage = 'push_rate';
          ws.emitScreen({
            22: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?',
            23: ' 瀏覽狀態列',
          });
        } else if (stage === 'push_rate' && text === '1') {
          stage = 'push_input';
          ws.emitScreen({ 23: '推 demo: ' });
        } else if (stage === 'push_input' && text.endsWith('\r')) {
          stage = 'push_confirm';
          ws.emitScreen({ 23: '確定[y/N]: ' });
        } else if (stage === 'push_confirm' && text === 'y\r') {
          // Transition to 2026 multiline comment screen (real pttbbs vtextarea) to test ensureMainMenu Ctrl-C recovery
          stage = 'multiline';
          ws.emitScreen({
            21: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
            23: ' 留言 1/15  ^X送出  Enter換行  ^C放棄',
          });
        } else if (stage === 'multiline' && text === '\x03') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginP = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      const sentCount = await session.pushArticle('Test', '#1hBraqnY', 'push', 'row22 test');
      expect(sentCount).toBe(1);
      expect(sentAll).toContain('1');
      expect(sentAll).toContain('\x03');
    });

    it('edits article title via T (row 22 標題： -> Ctrl-Y -> new title -> 確定(Y/N)?[n] -> y), validates limits, and handles permission denial', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'select_board' | 'board' | 'edit_title' | 'edit_confirm' =
        'login_user';
      let mode: 'ok' | 'not_author' | 'locked' = 'ok';
      let currentTitle = '[測試] Original Title';
      let editBuf = '';
      const seenCommands: string[] = [];

      const renderBoard = (overrides: Record<number, string> = {}): Record<number, string> => ({
        ...BOARD_LIST_SCREEN,
        18: `●  707    12/27 demo         □ ${currentTitle}`,
        ...overrides,
      });

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(renderBoard());
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen(renderBoard({ 23: '搜尋文章代碼(AID): #1Kd-77xF' }));
            setTimeout(() => ws.emitScreen(renderBoard()), 15);
          } else if (text === 'Q') {
            ws.emitScreen(
              renderBoard({
                14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Original Title       │',
                23: ' 文章資訊',
              }),
            );
          } else if (text === 'T') {
            if (mode === 'not_author') {
              // Real pttbbs silently returns DONOTHING when not author
              return;
            }
            if (mode === 'locked') {
              ws.emitScreen(renderBoard({ 23: '此文章已被鎖定，無法修改' }));
              return;
            }
            stage = 'edit_title';
            editBuf = currentTitle;
            ws.emitScreen(renderBoard({ 22: `標題：${editBuf}` }));
          } else if (text === ' ') {
            ws.emitScreen(renderBoard());
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'edit_title') {
          if (text === '\x19') {
            editBuf = '';
            ws.emitScreen(renderBoard({ 22: '標題：' }));
          } else if (text === '\x19\r') {
            editBuf = '';
            stage = 'board';
            ws.emitScreen(renderBoard());
          } else if (text.endsWith('\r')) {
            editBuf += text.slice(0, -1);
            stage = 'edit_confirm';
            ws.emitScreen(renderBoard({ 22: '確定(Y/N)?[n]' }));
          }
          return;
        }
        if (stage === 'edit_confirm') {
          if (text === 'y\r') {
            currentTitle = editBuf;
          }
          stage = 'board';
          ws.emitScreen(renderBoard());
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // 1. Validation rejects empty & >64 Big5 bytes BEFORE touching BBS
      await expect(
        session.editArticleTitle({ board: 'Test', aid: '#1Kd-77xF', title: '  \n\r  ' }),
      ).rejects.toThrow('不可為空');
      await expect(
        session.editArticleTitle({
          board: 'Test',
          aid: '#1Kd-77xF',
          title: '中'.repeat(33), // 66 Big5 bytes > 64 limit
        }),
      ).rejects.toThrow('64 Bytes');
      expect(seenCommands.filter((c) => c === 'T')).toHaveLength(0);

      // 2. Happy path: T -> Ctrl-Y -> UTF-8 title -> y\r (never sends Ctrl-U \x15!)
      await session.editArticleTitle({
        board: 'Test',
        aid: '#1Kd-77xF',
        title: '[測試] 修改後新標題 New\nLine',
      });
      expect(currentTitle).toBe('[測試] 修改後新標題 New Line');
      expect(seenCommands).toContain('T');
      expect(seenCommands).toContain('\x19');
      expect(seenCommands).not.toContain('\x15');
      expect(seenCommands).toContain('[測試] 修改後新標題 New Line\r');
      expect(seenCommands).toContain('y\r');
      expect(session.getSnapshot().status).toBe('logged_in');

      // 3. Explicit row-23 rejection (locked article)
      mode = 'locked';
      await expect(
        session.editArticleTitle({ board: 'Test', aid: '#1Kd-77xF', title: '[測試] Locked' }),
      ).rejects.toThrow('鎖定');
      expect(session.getSnapshot().status).toBe('logged_in');

      // 4. Silent non-author DONOTHING rejection
      mode = 'not_author';
      vi.useFakeTimers();
      const denyP = session.editArticleTitle({
        board: 'Test',
        aid: '#1Kd-77xF',
        title: '[測試] NotAuthor',
      });
      const denyErr = denyP.catch((e) => e as Error);
      await vi.advanceTimersByTimeAsync(6_000);
      vi.useRealTimers();
      const err = await denyErr;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('無法修改標題，請確認您為該篇文章作者');
      expect(session.getSnapshot().status).toBe('logged_in');

      session.disconnect(false);
    });

    it('edits article body via E (vedit) preserving header, body dividers, origin footer, and pushes on both short and multi-screen posts', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'select_board' | 'board' | 'vedit' | 'save_menu' =
        'login_user';
      let mode: 'ok' | 'not_author' = 'ok';
      let fileLines: string[] = [
        '作者: demo () 看板: Test',
        '標題: [測試] Original',
        '時間: Sun Dec 27 16:12:49 2026',
        '',
        'Old body line 1',
        '--',
        'Body divider paragraph (not origin)',
        'Old body line 3',
        '',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
        '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1798359171.A.BD5.html',
        '*[1;31m→ *[33mdemo*[m*[33m: push that MUST survive',
      ];
      let savedLines: string[] = [];
      let editLines: string[] = [];
      let cursorLine = 0; // 0-based index into editLines
      let topLine = 0;

      const emitVedit = (ws: FakePttWebSocket) => {
        if (cursorLine < topLine) topLine = cursorLine;
        if (cursorLine >= topLine + 23) topLine = cursorLine - 22;
        const chunks = ['\x1b[2J'];
        for (let r = 0; r < 23; r++) {
          const idx = topLine + r;
          const text = idx < editLines.length ? editLines[idx] : '~';
          chunks.push(`\x1b[${r + 1};1H${text}`);
        }
        chunks.push(
          `\x1b[24;1H 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│aipr║${String(cursorLine + 1).padStart(3, ' ')}:  1`,
        );
        // Place terminal cursor on exact editing row (matches real pttbbs vedit!)
        const screenRow = cursorLine - topLine + 1;
        chunks.push(`\x1b[${screenRow};1H`);
        const bytes = new TextEncoder().encode(chunks.join(''));
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        ws.onmessage?.({ data: ab });
      };

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 15);
          } else if (text === 'Q') {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Original             │',
              23: ' 文章資訊',
            });
          } else if (text === ' ') {
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'E') {
            if (mode === 'not_author') return;
            stage = 'vedit';
            editLines = [...fileLines];
            cursorLine = 0;
            topLine = 0;
            emitVedit(ws);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'vedit') {
          if (text === '\x1b[B') {
            if (cursorLine + 1 < editLines.length) cursorLine++;
            emitVedit(ws);
          } else if (/^\x19+$/.test(text)) {
            for (let i = 0; i < text.length; i++) {
              if (cursorLine < editLines.length) {
                editLines.splice(cursorLine, 1);
                if (cursorLine >= editLines.length && editLines.length > 0) {
                  cursorLine = editLines.length - 1;
                }
              }
            }
            emitVedit(ws);
          } else if (text === '\x18') {
            stage = 'save_menu';
            ws.emitScreen({
              0: '【檔案處理】',
              1: '[S/V]儲存 (U)上傳資料 (T)改標題 (A)放棄 (E)繼續',
              2: '確定要儲存檔案嗎？',
            });
          } else if (text.endsWith('\r')) {
            // Insert new line cleanly ABOVE cursorLine (exact vedit insert-mode behavior at col 0)
            const inserted = text.slice(0, -1);
            editLines.splice(cursorLine, 0, inserted);
            cursorLine++;
            emitVedit(ws);
          }
          return;
        }
        if (stage === 'save_menu') {
          if (text === 's\r') {
            savedLines = [
              ...editLines,
              '※ 編輯: demo (114.34.238.12 臺灣), 12/27/2026 16:30:00',
            ];
            fileLines = [...savedLines];
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'a\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // 1. Short post with body `--` divider + origin `--` + push
      await session.editArticleBody({
        board: 'Test',
        aid: '#1Kd-77xF',
        body: '全新第一行中文\r\nNew English line 2',
      });

      expect(savedLines).toEqual([
        '作者: demo () 看板: Test',
        '標題: [測試] Original',
        '時間: Sun Dec 27 16:12:49 2026',
        '',
        '全新第一行中文',
        'New English line 2',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
        '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1798359171.A.BD5.html',
        '*[1;31m→ *[33mdemo*[m*[33m: push that MUST survive',
        '※ 編輯: demo (114.34.238.12 臺灣), 12/27/2026 16:30:00',
      ]);

      // 2. Long multi-screen post (30 body lines -> origin `--` starts OFF-SCREEN beyond row 22!)
      const longBody = Array.from({ length: 30 }, (_, i) => `Old long line #${i + 1}`);
      fileLines = [
        '作者: demo () 看板: Test',
        '標題: [測試] Long Post',
        '時間: Sun Dec 27 16:12:49 2026',
        '',
        ...longBody,
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
        '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1798359171.A.BD5.html',
        '*[1;37m推 *[33malice*[m*[33m: long post push intact',
      ];
      await session.editArticleBody({
        board: 'Test',
        aid: '#1Kd-77xF',
        body: 'Concise replacement after long body',
      });
      expect(savedLines.slice(0, 6)).toEqual([
        '作者: demo () 看板: Test',
        '標題: [測試] Long Post',
        '時間: Sun Dec 27 16:12:49 2026',
        '',
        'Concise replacement after long body',
        '--',
      ]);
      expect(savedLines).toContain('※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)');
      expect(savedLines).toContain('*[1;37m推 *[33malice*[m*[33m: long post push intact');
      expect(savedLines.some((l) => l.startsWith('Old long line'))).toBe(false);

      // 3. Permission denial when not author (E produces no screen change)
      mode = 'not_author';
      vi.useFakeTimers();
      const denyP = session.editArticleBody({
        board: 'Test',
        aid: '#1Kd-77xF',
        body: 'Should fail',
      });
      const denyErr = denyP.catch((e) => e as Error);
      await vi.advanceTimersByTimeAsync(6_000);
      vi.useRealTimers();
      const err = await denyErr;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('無法編輯內文，請確認您為該篇文章作者');

      // 4. Combined editArticle validation & single-field delegation (body+title single-op is covered in P0 regressions)
      await expect(session.editArticle({ board: 'Test', aid: '#1Kd-77xF' })).rejects.toThrow(
        '請提供要修改的標題或內文',
      );
      const spyBody = vi.spyOn(session, 'editArticleBody').mockResolvedValue();
      const spyTitle = vi.spyOn(session, 'editArticleTitle').mockResolvedValue();
      // Overlong title must fail BEFORE calling editArticleBody or entering the board!
      await expect(
        session.editArticle({
          board: 'Test',
          aid: '#1Kd-77xF',
          title: '長'.repeat(33),
          body: 'Should not mutate body',
        }),
      ).rejects.toThrow('64 Bytes');
      expect(spyBody).not.toHaveBeenCalled();

      await session.editArticle({
        board: 'Test',
        aid: '#1Kd-77xF',
        body: 'Body only',
      });
      expect(spyBody).toHaveBeenCalledWith({
        board: 'Test',
        aid: '#1Kd-77xF',
        body: 'Body only',
      });
      await session.editArticle({
        board: 'Test',
        aid: '#1Kd-77xF',
        title: '[測試] Title only',
      });
      expect(spyTitle).toHaveBeenCalledWith({
        board: 'Test',
        aid: '#1Kd-77xF',
        title: '[測試] Title only',
      });

      session.disconnect(false);
    });
  });

  describe('P0 reconnection cooldown, keepalive-only foreground resume & lazy on-demand auth', () => {
    function setupNativeGuardEnv(opts: {
      initialStorage?: Record<string, string>;
      failConnect?: () => boolean;
      ddosActive?: () => boolean;
    } = {}) {
      let stage: 'login_user' | 'login_pass' | 'main' = 'login_user';
      let connectCount = 0;
      const sentBase64: string[] = [];
      const OriginalWindow = globalThis.window;
      const storageMap = new Map<string, string>(Object.entries(opts.initialStorage ?? {}));
      storageMap.set('minptt_analytics_opt_out', '1');

      (globalThis as unknown as Record<string, unknown>).window = {
        location: { protocol: 'https:', host: 'localhost' },
        localStorage: {
          getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
          setItem: (k: string, v: string) => {
            storageMap.set(k, String(v));
          },
          removeItem: (k: string) => {
            storageMap.delete(k);
          },
        },
      };

      let currentToken = 0;
      const fire = (eventName: string, ev?: unknown) => {
        const set = nativeBridge.listeners.get(eventName);
        if (!set) return;
        for (const fn of Array.from(set)) fn(ev);
      };
      const emitScreen = (lines: Record<number, string>) => {
        const chunks = ['\x1b[2J'];
        for (const [rowStr, text] of Object.entries(lines)) {
          chunks.push(`\x1b[${Number(rowStr) + 1};1H${text}`);
        }
        const bytes = new TextEncoder().encode(chunks.join(''));
        fire('wsMessage', { dataBase64: bytesToBase64(bytes), token: currentToken });
      };

      nativeBridge.isNative = true;
      nativeBridge.listeners.clear();
      nativeBridge.vaultAccounts = [
        { username: 'userA', password: 'pwA' },
        { username: 'userB', password: 'pwB' },
      ];
      nativeBridge.activeUsername = 'userA';
      nativeBridge.storedCreds = { username: 'userA', password: 'pwA' };

      nativeBridge.loadCredentials.mockImplementation(async (loadOpts?: { username?: string }) => {
        const target = loadOpts?.username?.trim() || nativeBridge.activeUsername;
        if (!target) return { username: null, password: null };
        const hit = nativeBridge.vaultAccounts.find(
          (a) => a.username.toLowerCase() === target.toLowerCase(),
        );
        return hit ? { username: hit.username, password: hit.password } : { username: null, password: null };
      });
      nativeBridge.saveCredentials.mockImplementation(async ({ username, password }) => {
        const trimmed = username.trim();
        nativeBridge.vaultAccounts = [
          { username: trimmed, password },
          ...nativeBridge.vaultAccounts.filter(
            (a) => a.username.toLowerCase() !== trimmed.toLowerCase(),
          ),
        ];
        nativeBridge.activeUsername = trimmed;
        nativeBridge.storedCreds = { username: trimmed, password };
      });
      nativeBridge.clearCredentials.mockImplementation(async () => {});
      nativeBridge.listSavedAccounts.mockImplementation(async () => ({
        accounts: nativeBridge.vaultAccounts.map((a) => a.username),
        activeUsername: nativeBridge.activeUsername,
      }));
      nativeBridge.wsClose.mockImplementation(async () => {});
      nativeBridge.wsConnect.mockImplementation(async () => {
        connectCount++;
        const token = ++currentToken;
        stage = 'login_user';
        queueMicrotask(() => {
          if (opts.failConnect?.()) {
            fire('wsError', { message: '模擬網路斷線', token });
            return;
          }
          fire('wsOpen', { token });
          emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        });
        return { token };
      });
      nativeBridge.wsSend.mockImplementation(async ({ dataBase64 }) => {
        sentBase64.push(dataBase64);
        const bytes = base64ToBytes(dataBase64);
        // Ignore raw Telnet NOP keepalive (0xFF 0xF1)
        if (bytes.length === 2 && bytes[0] === 0xff && bytes[1] === 0xf1) {
          return;
        }
        const text = new TextDecoder('utf-8').decode(bytes);
        queueMicrotask(() => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            if (opts.ddosActive?.()) {
              emitScreen({
                1: '[PTT DDoS/BOT 偵測系統] 帳號 userA 有疑似不當連續登入行為所以暫停連線，約 15 分鐘後恢復。',
              });
              return;
            }
            stage = 'main';
            emitScreen(MAIN_MENU_SCREEN);
          }
        });
      });

      return {
        storageMap,
        sentBase64,
        getConnectCount: () => connectCount,
        emitClose: () => fire('wsClose', { code: 1006, reason: 'backgrounded', token: currentToken }),
        restore: () => {
          (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
        },
      };
    }

    it('handleAppResume() is keepalive-only: 10+ resumes while disconnected trigger 0 logins, while open session sends TELNET_NOP only', async () => {
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        hasSavedCredentials: true,
        savedUsername: 'userA',
        statusMessage: '待命中 · 操作時自動連線',
        lastError: null,
      });

      // Simulate switching between LINE and MinPtt 12 times while reading over HTTPS
      for (let i = 0; i < 12; i++) {
        await session.handleAppResume();
      }
      expect(env.getConnectCount()).toBe(0);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        hasSavedCredentials: true,
        lastError: null,
      });

      // Once interactively connected, handleAppResume() sends lightweight TELNET_NOP (0xFF 0xF1 -> "//E=") without re-logging in
      await session.ensureAuthenticated();
      expect(env.getConnectCount()).toBe(1);
      expect(session.getSnapshot().accountState).toBe('connected');

      const sentBefore = env.sentBase64.length;
      await session.handleAppResume();
      expect(env.getConnectCount()).toBe(1);
      expect(env.sentBase64.slice(sentBefore)).toEqual([bytesToBase64(new Uint8Array([255, 241]))]);

      // After OS drops the background socket, 10 more foreground resumes produce 0 reconnects!
      env.emitClose();
      expect(session.getSnapshot().accountState).toBe('offline_ready');
      for (let i = 0; i < 10; i++) {
        await session.handleAppResume();
      }
      expect(env.getConnectCount()).toBe(1);
      session.disconnect(false);
    });

    it('enforces 3-minute min interval and 15-minute 3x sliding-window hard cap on tryAutoLogin() (persisted across cold restarts)', async () => {
      let nowMs = new Date('2026-12-27T12:00:00.000Z').getTime();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();

      // Auto-login #1 at t = 0 -> succeeds
      expect(await session.tryAutoLogin(true)).toBe(true);
      expect(env.getConnectCount()).toBe(1);
      expect(session.getSnapshot().autoLoginBlockedUntil).toBe(
        nowMs + AUTO_LOGIN_MIN_INTERVAL_MS,
      );

      // Disconnect immediately -> 2nd tryAutoLogin(true) within 3m is silently blocked (calm standby, no error!)
      env.emitClose();
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(1);
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        lastError: null,
      });

      // Still blocked at 2m 59s
      nowMs += AUTO_LOGIN_MIN_INTERVAL_MS - 1_000;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(1);

      // Allowed at t = 3m -> Auto-login #2 succeeds
      nowMs += 1_000;
      expect(await session.tryAutoLogin(true)).toBe(true);
      expect(env.getConnectCount()).toBe(2);

      // Disconnect, advance 3m -> Auto-login #3 at t = 6m succeeds
      env.emitClose();
      nowMs += AUTO_LOGIN_MIN_INTERVAL_MS;
      expect(await session.tryAutoLogin(true)).toBe(true);
      expect(env.getConnectCount()).toBe(3);

      // Disconnect, advance 3m (t = 9m) -> 4th auto-login is BLOCKED by 15m/3x sliding window cap!
      env.emitClose();
      nowMs += AUTO_LOGIN_MIN_INTERVAL_MS;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(3);
      expect(session.getSnapshot().lastError).toBeNull();

      // Persisted across a fresh cold PttBbsSession restart at t = 14m 59s!
      nowMs += AUTO_LOGIN_WINDOW_MS - 3 * AUTO_LOGIN_MIN_INTERVAL_MS - 1_000;
      const coldRestarted = new PttBbsSession();
      expect(await coldRestarted.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(3);
      expect(coldRestarted.getAutoLoginGuardState('userA').attemptTimestamps).toHaveLength(
        AUTO_LOGIN_MAX_PER_WINDOW,
      );

      // Once oldest timestamp (t = 0) ages past 15m (t = 15m), 4th auto-login succeeds!
      nowMs += 1_000;
      expect(await coldRestarted.tryAutoLogin(true)).toBe(true);
      expect(env.getConnectCount()).toBe(4);

      coldRestarted.disconnect(false);
      session.disconnect(false);
    });

    it('progresses exponential failure backoff 30s -> 2m -> 5m -> 15m and resets consecutiveFailures on successful auth', async () => {
      let nowMs = new Date('2026-12-27T13:00:00.000Z').getTime();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let shouldFail = true;
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
        failConnect: () => shouldFail,
      });
      cleanup = env.restore;

      const session = new PttBbsSession();

      // Failure #1 at t = 0 -> 30s backoff
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(1);
      expect(session.getAutoLoginGuardState('userA')).toMatchObject({
        consecutiveFailures: 1,
        backoffUntil: nowMs + AUTO_LOGIN_FAILURE_BACKOFF_MS[0],
      });
      expect(session.getSnapshot().lastError).toBeNull();

      nowMs += AUTO_LOGIN_FAILURE_BACKOFF_MS[0] - 1_000;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(1);

      // Failure #2 at t = 30s -> 2m (120s) backoff
      nowMs += 1_000;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(2);
      expect(session.getAutoLoginGuardState('userA')).toMatchObject({
        consecutiveFailures: 2,
        backoffUntil: nowMs + AUTO_LOGIN_FAILURE_BACKOFF_MS[1],
      });

      nowMs += AUTO_LOGIN_FAILURE_BACKOFF_MS[1] - 1_000;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(2);

      // Failure #3 at t = 150s -> 5m (300s) backoff (and 15m sliding window cap now holds 3 attempts)
      nowMs += 1_000;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(3);
      expect(session.getAutoLoginGuardState('userA')).toMatchObject({
        consecutiveFailures: 3,
        backoffUntil: nowMs + AUTO_LOGIN_FAILURE_BACKOFF_MS[2],
      });

      // Advance past 15m so oldest attempt ages out; Failure #4 -> 15m (900s) backoff
      nowMs += AUTO_LOGIN_WINDOW_MS;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(4);
      expect(session.getAutoLoginGuardState('userA')).toMatchObject({
        consecutiveFailures: 4,
        backoffUntil: nowMs + AUTO_LOGIN_FAILURE_BACKOFF_MS[3],
      });

      // Still blocked at +14m 59s
      nowMs += AUTO_LOGIN_FAILURE_BACKOFF_MS[3] - 1_000;
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(4);

      // Network recovers at +15m -> succeeds and resets consecutiveFailures & backoffUntil to 0!
      shouldFail = false;
      nowMs += 1_000;
      expect(await session.tryAutoLogin(true)).toBe(true);
      expect(env.getConnectCount()).toBe(5);
      expect(session.getAutoLoginGuardState('userA')).toMatchObject({
        consecutiveFailures: 0,
        backoffUntil: 0,
      });

      session.disconnect(false);
    });

    it('isolates auto-login guard state per account so userA hitting backoff/cap never blocks userB', async () => {
      const nowMs = new Date('2026-12-27T14:00:00.000Z').getTime();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let failForUserA = true;
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
        failConnect: () => failForUserA && nativeBridge.activeUsername === 'userA',
      });
      cleanup = env.restore;

      const sessionA = new PttBbsSession();
      expect(await sessionA.tryAutoLogin(true)).toBe(false);
      expect(sessionA.getAutoLoginGuardState('userA').consecutiveFailures).toBe(1);
      expect(sessionA.getAutoLoginBlockedUntil('userA')).toBeGreaterThan(nowMs);
      expect(sessionA.getAutoLoginBlockedUntil('userB')).toBeNull();

      // Switch native active user to userB -> fresh sessionB auto-logs in immediately without being blocked by userA!
      nativeBridge.activeUsername = 'userB';
      nativeBridge.storedCreds = { username: 'userB', password: 'pwB' };
      env.storageMap.set('minptt_bbs_saved_user', 'userB');

      const sessionB = new PttBbsSession();
      expect(await sessionB.tryAutoLogin(true)).toBe(true);
      expect(sessionB.getSnapshot()).toMatchObject({
        accountState: 'connected',
        username: 'userB',
      });
      // userA guard state remains intact in persisted storage
      const persisted = JSON.parse(env.storageMap.get(AUTO_LOGIN_GUARD_STORAGE_KEY) || '{}');
      expect(persisted.usera?.consecutiveFailures).toBe(1);
      expect(persisted.userb?.consecutiveFailures).toBe(0);

      failForUserA = false;
      sessionB.disconnect(false);
      sessionA.disconnect(false);
    });

    it('interactive ensureAuthenticated() connects seamlessly on demand from standby even within 3m auto-login interval, while strictly obeying PTT DDoS lockout cooldown', async () => {
      let nowMs = new Date('2026-12-27T15:00:00.000Z').getTime();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let ddosActive = false;
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
        ddosActive: () => ddosActive,
      });
      cleanup = env.restore;

      const session = new PttBbsSession();

      // 1. Auto-login succeeds -> arms 3-minute minimum interval for background auto-logins
      expect(await session.tryAutoLogin(true)).toBe(true);
      expect(env.getConnectCount()).toBe(1);
      env.emitClose();

      // Silent auto-login is blocked within 3m...
      expect(await session.tryAutoLogin(true)).toBe(false);
      expect(env.getConnectCount()).toBe(1);

      // ...but interactive ensureAuthenticated() (push/post/mail/favorite edit) connects on demand!
      await session.ensureAuthenticated();
      expect(env.getConnectCount()).toBe(2);
      expect(session.getSnapshot().accountState).toBe('connected');

      // 2. When PTT DDoS lockout is active, interactive ensureAuthenticated() MUST remain strictly blocked for the full lockout cooldown (even past 60s!)
      env.emitClose();
      ddosActive = true;
      await expect(session.ensureAuthenticated()).rejects.toThrow('PTT 防護系統暫停連線');
      expect(env.getConnectCount()).toBe(3);

      // Advance 2 minutes (past 60s hard guard, still within 15m PTT DDoS lockout) -> STILL blocked with 0 new connects!
      nowMs += 2 * 60_000;
      await expect(session.ensureAuthenticated()).rejects.toThrow('PTT 防護系統暫停連線');
      expect(await session.reconnectNow()).toBe(false);
      expect(env.getConnectCount()).toBe(3);

      // After full 15-minute DDoS cooldown expires -> interactive ensureAuthenticated() succeeds cleanly!
      ddosActive = false;
      nowMs += 14 * 60_000;
      await session.ensureAuthenticated();
      expect(env.getConnectCount()).toBe(4);
      expect(session.getSnapshot().accountState).toBe('connected');

      session.disconnect(false);
    });

    it('evaluateAutoLoginGuard() pure helper accurately reports min_interval, window_cap, failure_backoff, and allowed states', () => {
      const t0 = 1_700_000_000_000;
      expect(evaluateAutoLoginGuard(null, t0)).toEqual({
        allowed: true,
        blockedUntil: 0,
        reason: null,
      });

      expect(
        evaluateAutoLoginGuard(
          {
            attemptTimestamps: [t0 - 10_000],
            lastAutoAttemptAt: t0 - 10_000,
            consecutiveFailures: 0,
            backoffUntil: 0,
          },
          t0,
        ),
      ).toEqual({
        allowed: false,
        blockedUntil: t0 - 10_000 + AUTO_LOGIN_MIN_INTERVAL_MS,
        reason: 'min_interval',
      });

      expect(
        evaluateAutoLoginGuard(
          {
            attemptTimestamps: [t0 - 600_000, t0 - 300_000, t0 - 200_000],
            lastAutoAttemptAt: t0 - 200_000,
            consecutiveFailures: 0,
            backoffUntil: 0,
          },
          t0,
        ),
      ).toEqual({
        allowed: false,
        blockedUntil: t0 - 600_000 + AUTO_LOGIN_WINDOW_MS,
        reason: 'window_cap',
      });

      expect(
        evaluateAutoLoginGuard(
          {
            attemptTimestamps: [t0 - 5_000],
            lastAutoAttemptAt: 0,
            consecutiveFailures: 2,
            backoffUntil: t0 + 115_000,
          },
          t0,
        ),
      ).toEqual({
        allowed: false,
        blockedUntil: t0 + 115_000,
        reason: 'failure_backoff',
      });
    });
  });

  describe('GitHub Issue #2: PTT CONFIG_NEST new comments, independent % rating, and E comment management', () => {
    /**
     * Simulates real pttbbs `vans()` -> `vgets(buf, 3, VGET_LOWERCASE)`:
     * - 2-character max buffer (3 bytes incl. NUL terminator)
     * - `\x08` / `\x7f` deletes one buffered character
     * - `\r` commits the lowercased buffer; without `\r`, stays stuck echoing the partial buffer!
     */
    function feedVgets3(
      currentBuf: string,
      input: string,
    ): { committed: boolean; value: string; nextBuf: string } {
      let buf = currentBuf;
      for (const ch of input) {
        if (ch === '\x08' || ch === '\x7f') {
          buf = buf.slice(0, -1);
        } else if (ch === '\r' || ch === '\n') {
          return { committed: true, value: buf.toLowerCase(), nextBuf: '' };
        } else if (ch >= ' ' && buf.length < 2) {
          buf += ch;
        }
      }
      return { committed: false, value: '', nextBuf: buf };
    }

    it('supports legacy PTT1 push regression (34-byte chunking + 只加→註解) alongside Nest vta_line 1-line & vtextarea multiline comments', async () => {
      let mode: 'legacy' | 'nest_single' | 'nest_multi' | 'nest_legacy_compat' = 'legacy';
      let stage = 'login_user';
      const seenCommands: string[] = [];
      let submittedComment = '';
      let compatVoteKey = '';
      let vansBuf = '';

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'X') {
            if (mode === 'legacy') {
              stage = 'legacy_vote';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ',
              });
            } else if (mode === 'nest_legacy_compat') {
              stage = 'compat_vote';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只留言 [1]? ',
              });
            } else {
              stage = 'nest_single_line';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
                23: 'demo: ',
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'legacy_vote' && (text === '1' || text === '2' || text === '3')) {
          stage = 'legacy_input';
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '推 demo: ' });
          return;
        }
        if (stage === 'legacy_input' && text.endsWith('\r')) {
          submittedComment = text.slice(0, -1);
          stage = 'legacy_confirm';
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: `推 demo: ${submittedComment}  確定[y/N]?`,
          });
          return;
        }
        if (stage === 'legacy_confirm' && text === 'y\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        // UF_LEGACY_RECOMMEND uses vkey(): strictly single char without '\r'
        if (stage === 'compat_vote' && (text === '1' || text === '2' || text === '3')) {
          compatVoteKey = text;
          stage = 'nest_single_line';
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
            23: 'demo: ',
          });
          return;
        }
        if (stage === 'nest_single_line') {
          if (text === '\t') {
            stage = 'nest_multiline';
            submittedComment = '';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              19: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              20: '',
              23: ' 留言 1/15  (^X)送出 (Enter)換行 (^K)刪至行尾 (^Y)刪段       (^C)放棄 (^Z)說明',
            });
          } else if (text.endsWith('\r')) {
            submittedComment = text.slice(0, -1);
            stage = 'nest_single_confirm';
            vansBuf = '';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              22: '確定要送出嗎？[y/N]: ',
              23: `demo: ${submittedComment}`,
            });
          }
          return;
        }
        if (stage === 'nest_single_confirm') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              22: `確定要送出嗎？[y/N]: ${vansBuf}`,
              23: `demo: ${submittedComment}`,
            });
            return;
          }
          if (res.value === 'y') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
          return;
        }
        if (stage === 'nest_multiline') {
          if (text === '\x18') {
            stage = 'nest_multi_confirm';
            vansBuf = '';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              19: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              20: submittedComment,
              23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
            });
          } else {
            submittedComment += text;
          }
          return;
        }
        if (stage === 'nest_multi_confirm') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              19: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              20: submittedComment,
              23: `確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ${vansBuf}`,
            });
            return;
          }
          if (res.value === 'y' || res.value === 's') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (res.value === 'q' || res.value === 'a') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // 1. Legacy PTT1 push regression
      mode = 'legacy';
      const legacySent = await session.pushArticle('Test', '#1Kd-77xF', 'push', 'Legacy push');
      expect(legacySent).toBe(1);
      expect(submittedComment).toBe('Legacy push');

      // 2. Nest vta_line 1-line comment (<= 58 cols, no \n): NO \t, NO ^X, confirms with y\r
      //    Including board-footer keywords (`發表`, `評分`) so `isBoardListScreen` collision never recurs!
      mode = 'nest_single';
      seenCommands.length = 0;
      const singleSent = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', '這篇發表得很棒');
      expect(singleSent).toBe(1);
      expect(submittedComment).toBe('這篇發表得很棒');
      expect(seenCommands).not.toContain('\t');
      expect(seenCommands).not.toContain('\x18');
      expect(seenCommands).toContain('y\r');

      seenCommands.length = 0;
      const ratingWordSent = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', '給這篇好評分');
      expect(ratingWordSent).toBe(1);
      expect(submittedComment).toBe('給這篇好評分');
      expect(seenCommands).not.toContain('\t');
      expect(seenCommands).toContain('y\r');

      // 3. Nest vtextarea multiline comment: \t -> paragraphs joined by \r -> ^X -> vans() 'y\r'!
      mode = 'nest_multi';
      seenCommands.length = 0;
      const multiSent = await session.pushArticle(
        'Test',
        '#1Kd-77xF',
        'arrow',
        '第一行\n>>1 第二行\n第三行',
      );
      expect(multiSent).toBe(3);
      expect(submittedComment).toBe('第一行\r>>1 第二行\r第三行');
      expect(seenCommands).toContain('\t');
      expect(seenCommands).toContain('\x18');
      expect(seenCommands).toContain('y\r');
      expect(seenCommands).not.toContain('y');

      // 4. Nest long single paragraph (>58 cols) auto-switches to \t multiline mode and confirms with 'y\r'
      seenCommands.length = 0;
      const longText = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二';
      const longSent = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', longText);
      expect(longSent).toBe(2);
      expect(seenCommands).toContain('\t');
      expect(seenCommands).toContain('\x18');
      expect(seenCommands).toContain('y\r');
      expect(seenCommands).not.toContain('y');

      // 5. UF_LEGACY_RECOMMEND (3.只留言): sends single-char '3' (NO \r), then completes vta_line
      mode = 'nest_legacy_compat';
      seenCommands.length = 0;
      compatVoteKey = '';
      await session.pushArticle('Test', '#1Kd-77xF', 'arrow', '只留言測試');
      expect(compatVoteKey).toBe('3');
      expect(seenCommands).toContain('3');
      expect(seenCommands).not.toContain('3\r');
      expect(submittedComment).toBe('只留言測試');

      session.disconnect(false);
    });

    it('handles % independent rating (1/2/0, BRD_SCORE OFF Ctrl-C, BRD_NO_DOWNVOTE, UF_LEGACY_RECOMMEND Q->V->%, legacy PTT1)', async () => {
      type RateMode =
        | 'score_on'
        | 'no_downvote'
        | 'already_voted'
        | 'score_off'
        | 'legacy_compat'
        | 'legacy_ptt1';
      let mode: RateMode = 'score_on';
      let stage = 'login_user';
      const seenCommands: string[] = [];

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === '%') {
            if (mode === 'score_on' || mode === 'already_voted') {
              stage = 'rate_prompt';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? ',
              });
            } else if (mode === 'no_downvote') {
              stage = 'rate_prompt';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦(推) 0.取消評分 V.評分明細 [1]? ',
              });
            } else if (mode === 'score_off') {
              stage = 'comment_fallback';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
                23: 'demo: ',
              });
            } else if (mode === 'legacy_compat') {
              stage = 'compat_fallback';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只留言 [1]? ',
              });
            } else if (mode === 'legacy_ptt1') {
              stage = 'legacy_push_fallback';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ',
              });
            }
          } else if (text === 'Q') {
            stage = 'q_dialog';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              13: '┌─────────────────────────────────────┐',
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
              15: '│ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html        │',
              16: '│ 價值:0 Ptt幣  留言:5  推:3  噓:1                                     │',
              17: '└─────────────────────────────────────┘',
              23: '請按任意鍵繼續 (V)推噓明細',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (
          (stage === 'comment_fallback' ||
            stage === 'compat_fallback' ||
            stage === 'legacy_push_fallback') &&
          text === '\x03'
        ) {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'rate_prompt') {
          if (text === '\x03') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === '1' || text === '2' || text === '0') {
            stage = 'rate_vmsg';
            const msg =
              mode === 'already_voted'
                ? '已評分過，未重覆計分'
                : text === '1'
                  ? '已推'
                  : text === '2'
                    ? '已噓'
                    : '已取消評分';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `${msg}   [按任意鍵繼續]` });
          }
          return;
        }
        if (stage === 'rate_vmsg' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'q_dialog') {
          if (text === 'V') {
            if (mode === 'score_off') {
              stage = 'rate_vmsg';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '此文章尚無評分紀錄   [按任意鍵繼續]',
              });
            } else {
              stage = 'vote_details';
              ws.emitScreen({
                0: '【文章評分明細】                                       看板《Test》',
                1: '推:3 噓:1 淨分:+2 (共 4 筆)',
                3: '  [  1]  2026/12/27 14:30:05  推   (+1)  alice         1.2.3.4',
                23: ' 評分明細  (%)評分 (q)離開',
              });
            }
          } else if (text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
          return;
        }
        if (stage === 'vote_details') {
          if (text === '%') {
            stage = 'vote_details_rate';
            ws.emitScreen({
              0: '【文章評分明細】                                       看板《Test》',
              1: '推:3 噓:1 淨分:+2 (共 4 筆)',
              23: '您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 [1]? ',
            });
          } else if (text === 'q') {
            stage = 'q_dialog';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              13: '┌─────────────────────────────────────┐',
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
              15: '└─────────────────────────────────────┘',
              23: '請按任意鍵繼續',
            });
          }
          return;
        }
        if (stage === 'vote_details_rate' && (text === '1' || text === '2' || text === '0')) {
          stage = 'vote_details_vmsg';
          ws.emitScreen({
            0: '【文章評分明細】                                       看板《Test》',
            23: text === '0' ? '已取消評分' : text === '1' ? '已推' : '已噓',
          });
          return;
        }
        if (stage === 'vote_details_vmsg' && text === ' ') {
          stage = 'vote_details';
          ws.emitScreen({
            0: '【文章評分明細】                                       看板《Test》',
            1: '推:4 噓:1 淨分:+3 (共 5 筆)',
            23: ' 評分明細  (%)評分 (q)離開',
          });
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // 1. Standard % rating: +1, -1, 0, and already-voted
      mode = 'score_on';
      expect(await session.rateArticle('Test', '#1Kd-77xF', 1)).toEqual({ message: '已推', vote: 1 });
      expect(await session.rateArticle('Test', '#1Kd-77xF', -1)).toEqual({ message: '已噓', vote: -1 });
      expect(await session.rateArticle('Test', '#1Kd-77xF', 0)).toEqual({
        message: '已取消評分',
        vote: 0,
      });

      mode = 'already_voted';
      expect(await session.rateArticle('Test', '#1Kd-77xF', 1)).toEqual({
        message: '已評分過，未重覆計分',
        vote: 1,
      });

      // 2. BRD_SCORE OFF -> % opens vta_line -> immediately Ctrl-C & throws 本板未開放評分
      mode = 'score_off';
      seenCommands.length = 0;
      await expect(session.rateArticle('Test', '#1Kd-77xF', 1)).rejects.toThrow('本板未開放評分');
      expect(seenCommands).toContain('\x03');

      // 3. BRD_NO_DOWNVOTE -> cancels cleanly with Ctrl-C without sending '2'
      mode = 'no_downvote';
      seenCommands.length = 0;
      await expect(session.rateArticle('Test', '#1Kd-77xF', -1)).rejects.toThrow('本板不開放噓文');
      expect(seenCommands).toContain('\x03');
      expect(seenCommands).not.toContain('2');

      // 4. UF_LEGACY_RECOMMEND -> cancels 3.只留言 with Ctrl-C, falls back via Q -> V -> %!
      mode = 'legacy_compat';
      seenCommands.length = 0;
      expect(await session.rateArticle('Test', '#1Kd-77xF', 0)).toEqual({
        message: '已取消評分',
        vote: 0,
      });
      expect(seenCommands).toContain('\x03');
      expect(seenCommands).toContain('Q');
      expect(seenCommands).toContain('V');
      expect(seenCommands).toContain('q');

      // 5. Legacy PTT1 -> cancels 只加→註解 with Ctrl-C & throws 本站尚不支援單獨評分
      mode = 'legacy_ptt1';
      seenCommands.length = 0;
      await expect(session.rateArticle('Test', '#1Kd-77xF', 1)).rejects.toThrow('本站尚不支援單獨評分');
      expect(seenCommands).toContain('\x03');

      session.disconnect(false);
    });

    it('handles E author-with-comments disambiguation ([1] editArticleBody vs [2] list/edit/delete my comments) and fetchArticleRatingDetails', async () => {
      let stage = 'login_user';
      let voteMode: 'has_votes' | 'no_votes' = 'has_votes';
      let commentEditMode: 'multiline' | 'single_line' = 'multiline';
      let myComments = [
        { floor: 1, userId: 'demo', preview: '第一則留言' },
        { floor: 2, userId: 'demo', preview: '舊的多行留言' },
      ];
      let myCommentCursor = 0;
      let editorLines = [
        '作者: demo () 看板: Test',
        '標題: [測試] Hello',
        '時間: Sun Dec 27 16:00:00 2026',
        '',
        'Old body line',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc)',
      ];
      let veditRow = 0;
      let editCommentBuf: string[] = ['舊行一', '舊行二'];
      let vansBuf = '';
      const seenCommands: string[] = [];

      const renderMyComments = (): Record<number, string> => {
        // Exact live pttbbs psb_comment_editor layout (psb.c: .header_lines=2, .footer_lines=2 -> rows 2..21)
        const s: Record<number, string> = {
          0: ' 我的留言  修改留言',
          1: '  樓 層 | 作  者     | 內  容',
          23: ' 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明',
        };
        myComments.forEach((c, idx) => {
          const cur = idx === myCommentCursor ? '>' : ' ';
          s[2 + idx] = `${cur}  ${String(c.floor).padStart(5, ' ')} ${c.userId.padEnd(12, ' ')} ${c.preview}`;
        });
        return s;
      };

      const renderVedit = (): Record<number, string> => {
        const s: Record<number, string> = {};
        editorLines.forEach((line, idx) => {
          s[idx] = line;
        });
        for (let r = editorLines.length; r <= 22; r++) {
          s[r] = '~';
        }
        s[23] = ` 編輯文章  (^X)存檔  ║插入│aipr║  ${veditRow + 1}:  1`;
        return s;
      };

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'E') {
            stage = 'edit_choice';
            vansBuf = '';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ',
            });
          } else if (text === 'Q') {
            stage = 'q_dialog';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              16: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt2.cc] [測試] Hello               │',
              17: '│ 價值:0 Ptt幣  留言:10  推:4  噓:1  轉錄:0                            │',
              23: ' 文章資訊  (Q)價格列表 (C)留言數列表 (V)推噓明細              (←)離開 (h)說明',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'q_dialog') {
          if (text === 'V') {
            if (voteMode === 'no_votes') {
              stage = 'no_votes_vmsg';
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '此文章尚無評分紀錄' });
            } else {
              stage = 'vote_details';
              ws.emitScreen({
                0: '【文章評分明細】                                       看板《Test》',
                1: '推:4 噓:1 淨分:+3 (共 5 筆)',
                3: '  [  1]  2026/12/27 14:30:05  推   (+1)  alice         114.34.238.12',
                4: '  [  2]  2026/12/27 14:31:10  噓   (-1)  bob           203.70.1.2',
                23: ' 評分明細  (%)評分 (q)離開',
              });
            }
          } else if (text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
          return;
        }
        if (stage === 'no_votes_vmsg' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'vote_details' && text === 'q') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        // edit_post() disambiguation uses vans() -> vgets(buf, 3): strictly requires '\r'!
        if (stage === 'edit_choice') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: `編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ${vansBuf}`,
            });
            return;
          }
          if (res.value === '1') {
            stage = 'vedit';
            veditRow = 0;
            ws.emitScreen(renderVedit());
            ws.emitPatch({ 0: '\x1b[1;1H' + editorLines[0] });
          } else if (res.value === '2') {
            stage = 'my_comments';
            myCommentCursor = 0;
            ws.emitScreen(renderMyComments());
          } else if (res.value === 'q') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
          return;
        }
        if (stage === 'vedit') {
          if (text === '\x1b[B') {
            veditRow = Math.min(editorLines.length - 1, veditRow + 1);
            ws.emitScreen(renderVedit());
            ws.emitPatch({ [veditRow]: `\x1b[${veditRow + 1};1H${editorLines[veditRow]}` });
          } else if (text.includes('\x19')) {
            const count = text.split('\x19').length - 1;
            editorLines.splice(veditRow, count);
            ws.emitScreen(renderVedit());
            ws.emitPatch({ [veditRow]: `\x1b[${veditRow + 1};1H${editorLines[veditRow] ?? '~'}` });
          } else if (text === '\x18') {
            stage = 'vedit_save';
            ws.emitScreen({ 0: '【檔案處理】', 23: '確定要儲存檔案嗎 [S]儲存' });
          } else if (text.endsWith('\r')) {
            editorLines.splice(veditRow, 0, text.slice(0, -1));
            veditRow++;
          }
          return;
        }
        if (stage === 'vedit_save' && text === 's\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'my_comments') {
          if (text === 'j') {
            myCommentCursor = Math.min(myComments.length - 1, myCommentCursor + 1);
            ws.emitScreen(renderMyComments());
          } else if (text === 'k') {
            myCommentCursor = Math.max(0, myCommentCursor - 1);
            ws.emitScreen(renderMyComments());
          } else if (text === 'e') {
            if (commentEditMode === 'single_line') {
              stage = 'edit_my_comment_single';
              editCommentBuf = [myComments[myCommentCursor]?.preview ?? ''];
              ws.emitScreen({
                ...renderMyComments(),
                22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)',
                23: `demo: ${editCommentBuf[0]}`,
              });
            } else {
              stage = 'edit_my_comment_multi';
              editCommentBuf = ['舊行一', '舊行二'];
              ws.emitScreen({
                18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                19: editCommentBuf[0],
                20: editCommentBuf[1],
                23: ' 留言 2/15  (^X)送出 (Enter)換行 (^K)刪至行尾 (^Y)刪段       (^C)放棄 (^Z)說明',
              });
            }
          } else if (text === 'd') {
            stage = 'del_my_comment_confirm';
            vansBuf = '';
            ws.emitScreen({
              ...renderMyComments(),
              23: '確定要刪除此留言嗎？[y/N] ',
            });
          } else if (text === 'q') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
          return;
        }
        if (stage === 'edit_my_comment_single') {
          if (text === '\x19') {
            editCommentBuf = [''];
            ws.emitScreen({
              ...renderMyComments(),
              22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)',
              23: 'demo: ',
            });
          } else if (text === '\t') {
            stage = 'edit_my_comment_multi';
            editCommentBuf = [''];
            ws.emitScreen({
              18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              19: '',
              23: ' 留言 1/15  (^X)送出 (Enter)換行 (^K)刪至行尾 (^Y)刪段       (^C)放棄 (^Z)說明',
            });
          } else if (text.endsWith('\r')) {
            editCommentBuf = [text.slice(0, -1)];
            stage = 'edit_my_comment_single_confirm';
            vansBuf = '';
            ws.emitScreen({
              ...renderMyComments(),
              22: '確定要送出嗎？[y/N]: ',
              23: `demo: ${editCommentBuf[0]}`,
            });
          }
          return;
        }
        if (stage === 'edit_my_comment_single_confirm') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...renderMyComments(),
              22: `確定要送出嗎？[y/N]: ${vansBuf}`,
              23: `demo: ${editCommentBuf[0]}`,
            });
            return;
          }
          if (res.value === 'y') {
            myComments[myCommentCursor] = {
              ...myComments[myCommentCursor],
              preview: editCommentBuf[0],
            };
            stage = 'my_comment_vmsg';
            ws.emitScreen({ ...renderMyComments(), 23: '留言已修改。' });
          }
          return;
        }
        if (stage === 'edit_my_comment_multi') {
          if (text === '\x19') {
            if (editCommentBuf.length > 0) {
              editCommentBuf.shift();
              ws.emitScreen({
                18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                19: editCommentBuf[0] ?? '',
                20: editCommentBuf[1] ?? '',
                23: ` 留言 ${editCommentBuf.length}/15  (^X)送出 (Enter)換行 (^K)刪至行尾 (^Y)刪段       (^C)放棄 (^Z)說明`,
              });
            }
          } else if (text === '\x18') {
            stage = 'edit_my_comment_confirm';
            vansBuf = '';
            ws.emitScreen({
              18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              19: editCommentBuf.join(' '),
              23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
            });
          } else {
            editCommentBuf = text.split('\r');
          }
          return;
        }
        // vtextarea Ctrl-X confirm uses vans() -> vgets(buf, 3): strictly requires '\r'!
        if (stage === 'edit_my_comment_confirm') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              19: editCommentBuf.join(' '),
              23: `確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ${vansBuf}`,
            });
            return;
          }
          if (res.value === 'y' || res.value === 's') {
            myComments[myCommentCursor] = {
              ...myComments[myCommentCursor],
              preview: editCommentBuf.join(' / '),
            };
            stage = 'my_comment_vmsg';
            ws.emitScreen({ ...renderMyComments(), 23: '留言已修改。' });
          } else if (res.value === 'q' || res.value === 'a') {
            stage = 'my_comments';
            ws.emitScreen(renderMyComments());
          }
          return;
        }
        // psb_comment_editor delete confirm uses vans() -> vgets(buf, 3): strictly requires '\r'!
        if (stage === 'del_my_comment_confirm') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...renderMyComments(),
              23: `確定要刪除此留言嗎？[y/N] ${vansBuf}`,
            });
            return;
          }
          if (res.value === 'y') {
            myComments.splice(myCommentCursor, 1);
            stage = 'my_comment_vmsg';
            ws.emitScreen({ ...renderMyComments(), 23: '留言已刪除。' });
          } else {
            stage = 'my_comments';
            ws.emitScreen(renderMyComments());
          }
          return;
        }
        if (stage === 'my_comment_vmsg' && text === ' ') {
          stage = 'my_comments';
          ws.emitScreen(renderMyComments());
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // 1. E -> [1] 文章內文 (vans requires '1\r') -> edits body preserving origin footer
      await session.editArticleBody({ board: 'Test', aid: '#1Kd-77xF', body: 'Updated body' });
      expect(seenCommands).toContain('1\r');
      expect(seenCommands).not.toContain('1');
      expect(editorLines).toContain('Updated body');
      expect(editorLines).toContain('※ 發信站: 批踢踢實業坊(ptt.cc)');

      // 2. fetchArticleRatingDetails with votes & with zero votes (including live PTT2 Q footer)
      voteMode = 'has_votes';
      const details = await session.fetchArticleRatingDetails('Test', '#1Kd-77xF');
      expect(details.summary).toEqual({
        enabled: true,
        upvotes: 4,
        downvotes: 1,
        score: 3,
        commentCount: 10,
      });
      expect(details.items).toHaveLength(2);
      expect(details.items[0]).toMatchObject({ index: 1, score: 1, userId: 'alice' });
      expect(details.items[1]).toMatchObject({ index: 2, score: -1, userId: 'bob' });

      voteMode = 'no_votes';
      const emptyDetails = await session.fetchArticleRatingDetails('Test', '#1Kd-77xF');
      expect(emptyDetails.summary).toEqual({
        upvotes: 4,
        downvotes: 1,
        score: 3,
        commentCount: 10,
      });
      expect(emptyDetails.items).toEqual([]);

      // 3. listMyComments via E -> [2] (vans requires '2\r'); row 02 holds floor 1, row 03 holds floor 2
      seenCommands.length = 0;
      const listed = await session.listMyComments('Test', '#1Kd-77xF');
      expect(seenCommands).toContain('2\r');
      expect(seenCommands).not.toContain('2');
      expect(listed).toEqual([
        { floor: 1, userId: 'demo', preview: '第一則留言' },
        { floor: 2, userId: 'demo', preview: '舊的多行留言' },
      ]);

      // 4a. editMyComment moves cursor from row 02 (floor 1) down 1 row via 'j' to row 03 (floor 2) -> clears with ^Y -> writes multiline -> ^X -> 'y\r'
      commentEditMode = 'multiline';
      seenCommands.length = 0;
      await session.editMyComment('Test', '#1Kd-77xF', 2, '修改後第一行\n修改後第二行');
      expect(seenCommands).toContain('j');
      expect(seenCommands).toContain('y\r');
      expect(seenCommands).not.toContain('y');
      expect(myComments.find((c) => c.floor === 2)?.preview).toBe('修改後第一行 / 修改後第二行');

      // 4b. editMyComment on row 02 (floor 1, cursor already on target) single-line -> single-line confirm ('y\r')
      commentEditMode = 'single_line';
      seenCommands.length = 0;
      await session.editMyComment('Test', '#1Kd-77xF', 1, '更新單行留言');
      expect(seenCommands).not.toContain('j');
      expect(seenCommands).toContain('y\r');
      expect(seenCommands).not.toContain('y');
      expect(myComments.find((c) => c.floor === 1)?.preview).toBe('更新單行留言');

      // 4c. editMyComment on row 02 (floor 1) single-line -> \t -> multiline confirm ('y\r')
      seenCommands.length = 0;
      await session.editMyComment('Test', '#1Kd-77xF', 1, '升級多行一\n升級多行二');
      expect(seenCommands).toContain('\t');
      expect(seenCommands).toContain('y\r');
      expect(seenCommands).not.toContain('y');
      expect(myComments.find((c) => c.floor === 1)?.preview).toBe('升級多行一 / 升級多行二');

      // 5. deleteMyComment moves cursor from row 02 (floor 1) to row 03 (floor 2) via 'j' -> d -> 'y\r' -> verifies 留言已刪除
      seenCommands.length = 0;
      await session.deleteMyComment('Test', '#1Kd-77xF', 2);
      expect(seenCommands).toContain('j');
      expect(seenCommands).toContain('d');
      expect(seenCommands).toContain('y\r');
      expect(seenCommands).not.toContain('y');
      expect(myComments.map((c) => c.floor)).toEqual([1]);

      session.disconnect(false);
    });

    it('escapes partially-filled vans() prompts (e.g. `: y` on vtextarea confirm, editChoice, deleteMyComment) in ensureMainMenu using backspaces + Enter', async () => {
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'stuck_vtextarea_confirm'
        | 'stuck_edit_choice'
        | 'stuck_del_comment'
        | 'my_comments'
        | 'board' = 'login_user';
      let vansBuf = '';
      const seenCommands: string[] = [];

      const renderMyComments = (): Record<number, string> => ({
        0: ' 我的留言  修改留言',
        1: '  樓 層 | 作  者     | 內  容',
        2: '>      1 demo         測試留言',
        23: ' 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明',
      });

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'stuck_vtextarea_confirm') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            // Reproduces live PTT2 deadlock if '\r' is omitted (`: yq`)
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              23: `確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ${vansBuf}`,
            });
            return;
          }
          if (res.value === 'q') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else {
            // Invalid input (like 'yq') loops back to the prompt just like pttbbs!
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
              23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
            });
          }
          return;
        }
        if (stage === 'stuck_edit_choice') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: `編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ${vansBuf}`,
            });
            return;
          }
          if (res.value === 'q') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
          return;
        }
        if (stage === 'stuck_del_comment') {
          const res = feedVgets3(vansBuf, text);
          vansBuf = res.nextBuf;
          if (!res.committed) {
            ws.emitScreen({
              ...renderMyComments(),
              23: `確定要刪除此留言嗎？[y/N] ${vansBuf}`,
            });
            return;
          }
          if (res.value === 'n') {
            stage = 'my_comments';
            ws.emitScreen(renderMyComments());
          }
          return;
        }
        if (stage === 'my_comments' && text === 'q') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board' && text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const ensureMainMenu = (session as unknown as { ensureMainMenu(): Promise<void> })
        .ensureMainMenu.bind(session);

      // Case 1: Partially-filled vtextarea submit confirm (`: y`) — exact PTT2 live bug from #381!
      stage = 'stuck_vtextarea_confirm';
      vansBuf = 'y';
      seenCommands.length = 0;
      env.getWs().emitScreen({
        ...BOARD_LIST_SCREEN,
        20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
        23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: y',
      });
      await ensureMainMenu();
      expect(stage).toBe('main');
      expect(seenCommands).toContain('\x08\x08\x08q\r');

      // Case 2: Partially-filled edit_post() disambiguation (`: 1`)
      stage = 'stuck_edit_choice';
      vansBuf = '1';
      seenCommands.length = 0;
      env.getWs().emitScreen({
        ...BOARD_LIST_SCREEN,
        23: '編輯: [1] 文章內文 [2] 我的留言 [q] 取消: 1',
      });
      await ensureMainMenu();
      expect(stage).toBe('main');
      expect(seenCommands).toContain('\x08\x08\x08q\r');

      // Case 3: Partially-filled deleteMyComment confirm (`[y/N] y`)
      stage = 'stuck_del_comment';
      vansBuf = 'y';
      seenCommands.length = 0;
      env.getWs().emitScreen({
        ...renderMyComments(),
        23: '確定要刪除此留言嗎？[y/N] y',
      });
      await ensureMainMenu();
      expect(stage).toBe('main');
      expect(seenCommands).toContain('\x08\x08\x08n\r');
      expect(seenCommands).toContain('q');

      session.disconnect(false);
    });

    it('supports optional configurable BBS endpoint defaulting strictly to wss://ws.ptt.cc/bbs & https://term.ptt.cc', () => {
      const defaultSession = new PttBbsSession();
      expect(defaultSession.getEndpoint()).toEqual({
        wsUrl: 'wss://ws.ptt.cc/bbs',
        origin: 'https://term.ptt.cc',
      });

      const ptt2Session = new PttBbsSession({
        endpoint: { wsUrl: 'wss://ws.ptt2.cc/bbs', origin: 'https://term.ptt.cc' },
      });
      expect(ptt2Session.getEndpoint()).toEqual({
        wsUrl: 'wss://ws.ptt2.cc/bbs',
        origin: 'https://term.ptt.cc',
      });

      ptt2Session.setEndpoint(null);
      expect(ptt2Session.getEndpoint()).toEqual({
        wsUrl: 'wss://ws.ptt.cc/bbs',
        origin: 'https://term.ptt.cc',
      });

      // C3: case-insensitive URL parsing, loopback ws: allowlist, and non-loopback ws: rejection
      ptt2Session.setEndpoint({ wsUrl: '  WSS://WS.PTT2.CC/bbs  ', origin: 'HTTPS://TERM.PTT.CC' });
      expect(ptt2Session.getEndpoint()).toEqual({
        wsUrl: 'wss://ws.ptt2.cc/bbs',
        origin: 'HTTPS://TERM.PTT.CC',
      });
      ptt2Session.setEndpoint({ wsUrl: 'ws://127.0.0.1:8080/api/ws/bbs' });
      expect(ptt2Session.getEndpoint().wsUrl).toBe('ws://127.0.0.1:8080/api/ws/bbs');
      ptt2Session.setEndpoint({ wsUrl: 'ws://evil.example/api/ws/bbs' });
      expect(ptt2Session.getEndpoint().wsUrl).toBe('wss://ws.ptt.cc/bbs');

      // resolveWebWsUrl validates minptt_ws_url consistently
      const origWin = (globalThis as unknown as Record<string, unknown>).window;
      const store = new Map<string, string>();
      (globalThis as unknown as Record<string, unknown>).window = {
        location: { protocol: 'https:', host: 'app.example' },
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, v),
          removeItem: (k: string) => store.delete(k),
        },
      };
      try {
        const resolve = () =>
          (defaultSession as unknown as { resolveWebWsUrl: () => string }).resolveWebWsUrl();
        store.set('minptt_ws_url', 'WSS://Relay.Example/api/ws/bbs');
        expect(resolve()).toBe('wss://relay.example/api/ws/bbs');
        store.set('minptt_ws_url', 'ws://[::1]:3000/api/ws/bbs');
        expect(resolve()).toBe('ws://[::1]:3000/api/ws/bbs');
        store.set('minptt_ws_url', 'ws://192.168.1.50:3000/api/ws/bbs');
        expect(resolve()).toBe('wss://app.example/api/ws/bbs');
        store.set('minptt_ws_url', 'wss://user:pass@relay.example/api/ws/bbs');
        expect(resolve()).toBe('wss://app.example/api/ws/bbs');
      } finally {
        (globalThis as unknown as Record<string, unknown>).window = origWin;
      }
    });

    it('fetchArticleTailPushes captures a 1-page article with OP inline reply and unwinds cleanly via KEY_LEFT', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'select_board' | 'board' | 'reader' =
        'login_user';
      const seenCommands: string[] = [];

      const formatBbsPushRow = (
        tag: '推' | '噓' | '→',
        userId: string,
        content: string,
        ipDt: string,
      ): string => {
        const left = `${tag} ${userId.padEnd(12, ' ')}: ${content}`;
        const cols = (s: string) =>
          Array.from(s).reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) <= 0x7e ? 1 : 2), 0);
        const pad = Math.max(1, 80 - cols(left) - cols(ipDt));
        return `${left}${' '.repeat(pad)}${ipDt}`;
      };

      const singlePageArticle: Record<number, string> = {
        0: '作者: OPAuthor (Demo) 看板: Test',
        1: '標題: [測試] Single Page Tail Sync',
        2: '時間: Sun Dec 27 22:30:00 2026',
        3: '',
        4: '短文章內文',
        5: '--',
        6: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
        7: '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1798359171.A.BD5.html',
        8: formatBbsPushRow('推', 'alice', '一樓好讚', '12/27 22:35'),
        9: '  原PO插行回覆 >>1 謝謝支持',
        10: formatBbsPushRow('噓', 'bob', '二樓補血 https://i.imgur.com/onepage.png', '12/27 22:36'),
        11: '※ 編輯: OPAuthor (114.34.238.12 臺灣), 12/27/2026 22:37:00',
        23: '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~12 行  (y)回應(X%)推文(h)說明(←)離開',
      };

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1hB--asE' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 15);
          } else if (text === '\r') {
            stage = 'reader';
            ws.emitScreen(singlePageArticle);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'reader' && text === '\x1b[D') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const result = await session.fetchArticleTailPushes('Test', '#1hB--asE', 'OPAuthor');

      expect(result.pushes).toHaveLength(2);
      expect(result.pushes[0]).toMatchObject({
        tag: '推',
        userId: 'alice',
        content: '一樓好讚',
        ipDatetime: '12/27 22:35',
        isOp: false,
      });
      expect(result.pushes[0].inlineReplies).toHaveLength(1);
      expect(result.pushes[0].inlineReplies?.[0].segments).toContainEqual({
        type: 'floorRef',
        floor: 1,
        raw: '>>1',
      });
      expect(result.pushes[1]).toMatchObject({
        tag: '噓',
        userId: 'bob',
        ipDatetime: '12/27 22:36',
      });
      expect(result.pushes[1].media).toHaveLength(1);
      // 1-page article never sends 'b' and cleanly returns to board list via KEY_LEFT
      expect(seenCommands).not.toContain('b');
      expect(seenCommands).toContain('\x1b[D');
      expect(stage).toBe('board');
      expect(session.getSnapshot().status).toBe('logged_in');

      session.disconnect(false);
    });

    it('fetchArticleTailPushes jumps directly via G -> b -> KEY_LEFT on multi-page threads, deduplicates overlapping lines, and merges with zero duplication', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'select_board' | 'board' | 'reader' =
        'login_user';
      const seenCommands: string[] = [];

      // Simulate a 4-page thread (lines 1..92):
      // - Initial viewport (page 1/4): lines 1..23
      // - 'G' bottom viewport (page 4/4): lines 70..92
      // - 'b' previous viewport (page 3/4): lines 49..71 (lines 70 & 71 overlap with bottomPage!)
      const page1: Record<number, string> = {
        0: '作者: OPAuthor (Demo) 看板: Test',
        1: '標題: [討論] Very Long Thread',
        2: '時間: Sun Dec 27 21:00:00 2026',
        4: '長文章開頭...',
        23: '  瀏覽 第 1/4 頁 ( 25%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開',
      };

      // Build lines 49..92 as 80-col pushes (with overlap at lines 70..71 and an OP inline reply at line 91)
      const colsOf = (s: string) =>
        Array.from(s).reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) <= 0x7e ? 1 : 2), 0);
      const allTailLines: string[] = [];
      for (let lineNo = 49; lineNo <= 90; lineNo++) {
        const pushNum = lineNo - 48; // 1..42
        const hh = 21 + Math.floor(pushNum / 60);
        const mm = String(pushNum % 60).padStart(2, '0');
        const left = `推 user${String(pushNum).padStart(2, '0')}      : 推文第 ${pushNum} 則`;
        const dt = `12/27 ${hh}:${mm}`;
        const pad = Math.max(1, 80 - colsOf(left) - colsOf(dt));
        allTailLines.push(`${left}${' '.repeat(pad)}${dt}`);
      }
      allTailLines.push('  原PO最後補充回覆：感謝大家討論');
      allTailLines.push('※ 編輯: OPAuthor (114.34.238.12 臺灣), 12/27/2026 22:00:00');

      const makePageScreen = (
        startLine: number,
        footer: string,
      ): Record<number, string> => {
        const s: Record<number, string> = { 23: footer };
        for (let r = 0; r < 23; r++) {
          s[r] = allTailLines[startLine - 49 + r] ?? '';
        }
        return s;
      };

      const pageBottom = makePageScreen(
        70,
        '  瀏覽 第 4/4 頁 (100%)  目前顯示: 第 70~92 行  (y)回應(X%)推文(h)說明(←)離開',
      );
      const pagePrev = makePageScreen(
        49,
        '  瀏覽 第 3/4 頁 ( 78%)  目前顯示: 第 49~71 行  (y)回應(X%)推文(h)說明(←)離開',
      );

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1hB--asE' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 15);
          } else if (text === '\r') {
            stage = 'reader';
            ws.emitScreen(page1);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'reader') {
          if (text === 'G') {
            ws.emitScreen(pageBottom);
          } else if (text === 'b') {
            ws.emitScreen(pagePrev);
          } else if (text === '\x1b[D') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const result = await session.fetchArticleTailPushes('Test', '#1hB--asE', 'OPAuthor');

      // Exact G -> b -> KEY_LEFT sequence (never pages through the thread with Space)
      expect(seenCommands).toContain('G');
      expect(seenCommands).toContain('b');
      expect(seenCommands).toContain('\x1b[D');
      expect(seenCommands).not.toContain(' ');
      expect(stage).toBe('board');

      // Lines 49..92 = 44 unique raw lines (lines 70 & 71 deduplicated!), 42 pushes + OP inline reply on #42
      expect(result.rawLines).toHaveLength(44);
      expect(result.pushes).toHaveLength(42);
      expect(result.pushes[21].userId).toBe('user22'); // line 70 (first overlap line) appears once
      expect(result.pushes[22].userId).toBe('user23'); // line 71 (second overlap line) appears once
      expect(result.pushes[41].userId).toBe('user42');
      expect(result.pushes[41].inlineReplies).toHaveLength(1);

      // Merge onto a stale ArticleDetail that only had pushes 1..38 (missing 39..42)
      const staleDetail = {
        id: 'M.1798359171.A.BD5',
        board: 'Test',
        aid: '#1hB--asE',
        author: 'OPAuthor (Demo)',
        authorId: 'OPAuthor',
        title: '[討論] Very Long Thread',
        category: '討論',
        cleanTitle: 'Very Long Thread',
        date: 'Sun Dec 27 21:00:00 2026',
        url: 'https://www.ptt.cc/bbs/Test/M.1798359171.A.BD5.html',
        lines: [],
        pushes: result.pushes.slice(0, 38).map((p, idx) => ({ ...p, floor: idx + 1 })),
        media: [],
        stats: { total: 38, push: 38, boo: 0, arrow: 0, score: 38 },
      };

      const merged = mergeBbsTailPushes(staleDetail, result.pushes);
      expect(merged.addedCount).toBe(4);
      expect(merged.detail.pushes).toHaveLength(42);
      expect(merged.detail.pushes[41].floor).toBe(42);
      expect(merged.detail.pushes[41].inlineReplies).toHaveLength(1);
      // Second merge is an exact no-op (0 duplicates)
      const mergedAgain = mergeBbsTailPushes(merged.detail, result.pushes);
      expect(mergedAgain.addedCount).toBe(0);
      expect(mergedAgain.updatedInlineReplies).toBe(0);

      session.disconnect(false);
    });

    it('fetchArticleTailPushes throws clean error and recovers to main menu when article is deleted/restricted', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'select_board' | 'board' | 'deleted_banner' =
        'login_user';

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1hB--asE' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 15);
          } else if (text === '\r') {
            stage = 'deleted_banner';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: ' ◆ 本文已被刪除，無法讀取                                      [按任意鍵繼續]',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'deleted_banner' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      await expect(session.fetchArticleTailPushes('Test', '#1hB--asE')).rejects.toThrow(
        '文章已不存在或已被刪除',
      );
      expect(stage).toBe('main');
      expect(session.getSnapshot().status).toBe('logged_in');

      session.disconnect(false);
    });
  });

  describe('classic multi-line push cooldown, cancellation & cap guard', () => {
    function createClassicPushServer(opts: {
      onPushOpen: (
        xCount: number,
        committedCount: number,
        ws: FakePttWebSocket,
      ) => 'allow' | { rateLimitBanner: string };
    }) {
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'select_board'
        | 'board'
        | 'push_type'
        | 'push_input'
        | 'push_confirm'
        | 'rate_limit_vmsg' = 'login_user';
      let xCount = 0;
      let currentChoice = '1';
      let currentDraft = '';
      const committed: Array<{ choice: string; text: string }> = [];

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          return;
        }
        if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'X') {
            xCount++;
            const decision = opts.onPushOpen(xCount, committed.length, ws);
            if (decision === 'allow') {
              stage = 'push_type';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ',
              });
            } else {
              stage = 'rate_limit_vmsg';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: decision.rateLimitBanner,
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'rate_limit_vmsg' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'push_type') {
          if (text === '\x03') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
            return;
          }
          currentChoice = text;
          stage = 'push_input';
          const tag = text === '1' ? '推' : text === '2' ? '噓' : '→';
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `${tag} demo: ` });
          return;
        }
        if (stage === 'push_input') {
          if (text === '\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
            return;
          }
          currentDraft = text.replace(/\r$/, '');
          stage = 'push_confirm';
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: `推 demo: ${currentDraft}  確定[y/N]?`,
          });
          return;
        }
        if (stage === 'push_confirm' && text === 'y\r') {
          committed.push({ choice: currentChoice, text: currentDraft });
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }
      });

      return { env, committed, getStage: () => stage };
    }

    it('counts down exact cooldown seconds on line 2 (請再等 2 秒), retries cleanly, and completes all 3 lines', async () => {
      let hitRateLimitOnce = false;
      const { env, committed, getStage } = createClassicPushServer({
        onPushOpen: (_xCount, committedCount) => {
          if (committedCount === 1 && !hitRateLimitOnce) {
            hitRateLimitOnce = true;
            return { rateLimitBanner: '◆ 禁止快速連續推文，請再等 2 秒 [按任意鍵繼續]' };
          }
          return 'allow';
        },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const progressEvents: Array<{ sent: number; total: number; info?: PushProgressInfo }> = [];
      vi.useFakeTimers();
      try {
        const pushPromise = session.pushArticle(
          'Test',
          '#1Kd-77xF',
          'push',
          '第一行\n第二行\n第三行',
          (sent, total, info) => {
            progressEvents.push({ sent, total, info });
          },
        );

        // Advance timers smoothly through AID settle, 350ms pacing, 2s cooldown + 400ms margin, and final pacing
        await vi.advanceTimersByTimeAsync(4_500);
        const sentCount = await pushPromise;

        expect(sentCount).toBe(3);
        expect(committed).toEqual([
          { choice: '1', text: '第一行' },
          { choice: '3', text: '第二行' },
          { choice: '3', text: '第三行' },
        ]);

        const cooldownEvents = progressEvents.filter((e) => e.info?.phase === 'cooldown');
        expect(cooldownEvents.map((e) => [e.sent, e.total, e.info?.cooldownRemainingSec])).toEqual([
          [1, 3, 2],
          [1, 3, 1],
        ]);
        expect(getStage()).toBe('main');
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }
    });

    it('preserves every character on 2026 pttbbs IP-logging max_col=33 boards and survives partial redraw / stale prompt / delayed cooldown packets without dropping the first char', async () => {
      // Exact 2026 pttbbs `vgetstring_sz` behavior for a 12-char ID (`james4141989`) on a
      // `BRD_COMMENT_SHOWIP` board: `bof_bbs_comment_width(12, 1) = 34`, `max_col = len - 1 = 33`.
      const MAX_COL = 33;
      const truncateLikeVgetstring = (raw: string): string => {
        let out = '';
        let cols = 0;
        for (const ch of raw) {
          const w = (ch.codePointAt(0) ?? 0) <= 0x7f ? 1 : 2;
          if (cols + w > MAX_COL) continue; // pttbbs executes `bell(); continue;`
          out += ch;
          cols += w;
        }
        return out;
      };

      const GOSSIP_BOARD_SCREEN = {
        ...BOARD_LIST_SCREEN,
        0: '【板主:mod】看板《Gossiping》',
      };
      const committed: string[] = [];
      const prematureWrites: Array<{ stage: string; text: string }> = [];
      const sendingStages: Array<{ line: number | undefined; stage: string }> = [];
      const cooldownStages: string[] = [];
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'select_board'
        | 'board'
        | 'redrawing'
        | 'rate_limit'
        | 'rate_limit_dismissing'
        | 'push_type'
        | 'push_type_to_input'
        | 'push_input'
        | 'push_confirm' = 'login_user';
      let currentDraft = '';
      let xCallsOnLine = 0;

      const env = installMockWs((text, ws) => {
        if (stage === 'redrawing' || stage === 'rate_limit_dismissing') {
          prematureWrites.push({ stage, text });
          return;
        }
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
          return;
        }
        if (stage === 'select_board' && text.endsWith('\r')) {
          stage = 'board';
          ws.emitScreen(GOSSIP_BOARD_SCREEN);
          return;
        }
        if (stage === 'board') {
          if (text.startsWith('#') && text.endsWith('\r')) {
            ws.emitScreen({ ...GOSSIP_BOARD_SCREEN, 3: '●  100 12/31 op □ [問卦] 測試文' });
          } else if (text === 'X') {
            xCallsOnLine++;
            if (committed.length === 1 && xCallsOnLine === 1) {
              // Simulate Gossiping 2s cooldown banner on line 2
              stage = 'rate_limit';
              ws.emitScreen({
                ...GOSSIP_BOARD_SCREEN,
                22: '時間太近, 使用 → 加註方式',
                23: '本板禁止快速連續推文，請再等 2 秒 [按任意鍵繼續]',
              });
            } else if (committed.length === 1) {
              // Simulate split-packet `時間太近` on row 22 arriving 40ms before `getdata()` draws row 23
              stage = 'push_type';
              ws.emitScreen({
                ...GOSSIP_BOARD_SCREEN,
                22: '時間太近, 使用 → 加註方式',
                23: '',
              });
              setTimeout(() => {
                if (stage !== 'push_type') return;
                stage = 'push_input';
                ws.emitScreen({
                  ...GOSSIP_BOARD_SCREEN,
                  22: '時間太近, 使用 → 加註方式',
                  23: '→ james4141989: ',
                });
              }, 40);
            } else {
              // Line 1 & line 3: explicit `您覺得這篇文章` `vkey()` prompt (would swallow 1st char if sent early)
              stage = 'push_type';
              ws.emitScreen({
                ...GOSSIP_BOARD_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?',
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'rate_limit' && text === ' ') {
          // Delayed dismissal (600ms): cooldown countdown must wait until the board redraw finishes
          stage = 'rate_limit_dismissing';
          setTimeout(() => {
            stage = 'board';
            ws.emitScreen(GOSSIP_BOARD_SCREEN);
          }, 600);
          return;
        }
        if (stage === 'push_type_to_input') {
          prematureWrites.push({ stage, text });
          return;
        }
        if (stage === 'push_type') {
          if (text === '1' || text === '2' || text === '3') {
            // Asynchronous 30ms transition to stress `beforeChoice !== getPlainText()`
            stage = 'push_type_to_input';
            setTimeout(() => {
              if (stage !== 'push_type_to_input') return;
              stage = 'push_input';
              ws.emitScreen({ ...GOSSIP_BOARD_SCREEN, 23: '→ james4141989: ' });
            }, 30);
            return;
          }
          // Simulate pttbbs `vkey()` consuming ONLY the first char/codepoint if a client blasted chunk early
          prematureWrites.push({ stage, text });
          const rest = Array.from(text).slice(1).join('');
          stage = 'push_input';
          ws.emitScreen({ ...GOSSIP_BOARD_SCREEN, 23: '→ james4141989: ' });
          if (rest.endsWith('\r')) {
            currentDraft = truncateLikeVgetstring(rest.slice(0, -1));
            stage = 'push_confirm';
            ws.emitScreen({
              ...GOSSIP_BOARD_SCREEN,
              23: `→ james4141989: ${currentDraft} 確定[y/N]:`,
            });
          }
          return;
        }
        if (stage === 'push_input' && text.endsWith('\r')) {
          currentDraft = truncateLikeVgetstring(text.slice(0, -1));
          stage = 'push_confirm';
          ws.emitScreen({
            ...GOSSIP_BOARD_SCREEN,
            23: `→ james4141989: ${currentDraft} 確定[y/N]:`,
          });
          return;
        }
        if (stage === 'push_confirm' && text === 'y\r') {
          committed.push(currentDraft);
          xCallsOnLine = 0;
          // Multi-packet partial redraw (500ms > 350ms CLASSIC_PUSH_INTER_LINE_PACING_MS so
          // regressions in `afterCommit`'s `!isPushTextInputPrompt` guard cannot be masked):
          // Packet 1 strips `確定[y/N]:` leaving stale `→ james4141989: ...`
          stage = 'redrawing';
          ws.emitScreen({
            ...GOSSIP_BOARD_SCREEN,
            22: '時間太近, 使用 → 加註方式',
            23: `→ james4141989: ${currentDraft}`,
          });
          setTimeout(() => {
            stage = 'board';
            ws.emitScreen(GOSSIP_BOARD_SCREEN);
          }, 500);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('james4141989', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const fullText = '發現一個問題，我在八卦版推長文，有些單字會被吃掉，不知道是不是推文冷卻時間的關係';
      vi.useFakeTimers();
      try {
        const pushPromise = session
          .pushArticle('Gossiping', '#1Kd-77xF', 'push', fullText, (_cur, _tot, info) => {
            if (info?.phase === 'sending') {
              sendingStages.push({ line: info.currentLine, stage });
            } else if (info?.phase === 'cooldown') {
              cooldownStages.push(stage);
            }
          })
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(12_000);
        const sentCount = await pushPromise;

        expect(sentCount).toBe(3);
        expect(committed.join('')).toBe(fullText);
        expect(committed).toEqual([
          '發現一個問題，我在八卦版推長文，',
          '有些單字會被吃掉，不知道是不是推',
          '文冷卻時間的關係',
        ]);
        expect(prematureWrites).toEqual([]);
        expect(sendingStages.every((s) => s.stage === 'board')).toBe(true);
        expect(cooldownStages.length).toBeGreaterThan(0);
        expect(cooldownStages.every((s) => s === 'board')).toBe(true);
        expect(stage).toBe('main');
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }
    });

    it('fails fast with PushPartialError when disconnecting during RATE_LIMIT dismissal instead of stalling cooldown', async () => {
      const GOSSIP_BOARD_SCREEN = {
        ...BOARD_LIST_SCREEN,
        0: '【板主:mod】看板《Gossiping》',
      };
      const cooldownEvents: number[] = [];
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'select_board'
        | 'board'
        | 'push_type'
        | 'push_input'
        | 'push_confirm'
        | 'rate_limit' = 'login_user';
      let committedCount = 0;

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
        } else if (stage === 'select_board' && text.endsWith('\r')) {
          stage = 'board';
          ws.emitScreen(GOSSIP_BOARD_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#') && text.endsWith('\r')) {
            ws.emitScreen({ ...GOSSIP_BOARD_SCREEN, 3: '●  100 12/31 op □ [問卦] 測試文' });
          } else if (text === 'X') {
            if (committedCount === 0) {
              stage = 'push_type';
              ws.emitScreen({
                ...GOSSIP_BOARD_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?',
              });
            } else {
              stage = 'rate_limit';
              ws.emitScreen({
                ...GOSSIP_BOARD_SCREEN,
                23: '本板禁止快速連續推文，請再等 20 秒 [按任意鍵繼續]',
              });
            }
          }
        } else if (stage === 'push_type' && text === '1') {
          stage = 'push_input';
          ws.emitScreen({ ...GOSSIP_BOARD_SCREEN, 23: '推 james4141989: ' });
        } else if (stage === 'push_input' && text.endsWith('\r')) {
          stage = 'push_confirm';
          ws.emitScreen({ ...GOSSIP_BOARD_SCREEN, 23: '推 james4141989: 第一行 確定[y/N]:' });
        } else if (stage === 'push_confirm' && text === 'y\r') {
          committedCount++;
          stage = 'board';
          ws.emitScreen(GOSSIP_BOARD_SCREEN);
        } else if (stage === 'rate_limit' && text === ' ') {
          // Drop socket 100ms into the 1.5s RATE_LIMIT dismiss wait
          setTimeout(() => ws.close(), 100);
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('james4141989', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      vi.useFakeTimers();
      try {
        const pushPromise = session
          .pushArticle('Gossiping', '#1Kd-77xF', 'push', '第一行\n第二行\n第三行', (_cur, _tot, info) => {
            if (info?.phase === 'cooldown') {
              cooldownEvents.push(info.cooldownRemainingSec ?? -1);
            }
          })
          .catch((e) => e);

        // Must reject well under the 20s cooldown (only pacing + 100ms disconnect delay)
        await vi.advanceTimersByTimeAsync(1_000);
        const err = await pushPromise;

        expect(err).toBeInstanceOf(PushPartialError);
        const partial = err as PushPartialError;
        expect(partial.sentCount).toBe(1);
        expect(partial.totalCount).toBe(3);
        expect(partial.remainingText).toBe('第二行\n第三行');
        expect(cooldownEvents).toEqual([]);
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }
    });

    it('throws PushPartialError immediately on long cooldown (請再等 60 秒 > 30s cap) preserving exact remainingText', async () => {
      const { env, committed, getStage } = createClassicPushServer({
        onPushOpen: (_xCount, committedCount) => {
          if (committedCount === 1) {
            return { rateLimitBanner: '◆ 禁止快速連續推文，請再等 60 秒 [按任意鍵繼續]' };
          }
          return 'allow';
        },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      vi.useFakeTimers();
      try {
        const pushPromise = session
          .pushArticle('Test', '#1Kd-77xF', 'push', '第一行\n第二行\n第三行')
          .catch((e) => e);

        // Only 1200ms needed (AID settle + 350ms pacing + ensureMainMenu) — must NOT block for 60s!
        await vi.advanceTimersByTimeAsync(1_200);
        const err = await pushPromise;

        expect(err).toBeInstanceOf(PushPartialError);
        const partial = err as PushPartialError;
        expect(partial.sentCount).toBe(1);
        expect(partial.totalCount).toBe(3);
        expect(partial.remainingText).toBe('第二行\n第三行');
        expect(partial.cooldownSeconds).toBe(60);
        expect(partial.cancelled).toBeUndefined();
        expect(partial.message).toContain('已送出前 1/3 行');
        expect(partial.message).toContain('60 秒');
        expect(committed).toEqual([{ choice: '1', text: '第一行' }]);
        expect(getStage()).toBe('main');
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }
    });

    it('aborts immediately via AbortController during cooldown and returns PushPartialError with cancelled=true and remainingText', async () => {
      const { env, committed, getStage } = createClassicPushServer({
        onPushOpen: (_xCount, committedCount) => {
          if (committedCount === 1) {
            return { rateLimitBanner: '◆ 禁止快速連續推文，請再等 10 秒 [按任意鍵繼續]' };
          }
          return 'allow';
        },
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const controller = new AbortController();
      const cooldownTicks: number[] = [];
      vi.useFakeTimers();
      try {
        const pushPromise = session
          .pushArticle(
            'Test',
            '#1Kd-77xF',
            'push',
            '第一行\n第二行\n第三行',
            (_sent, _total, info) => {
              if (info?.phase === 'cooldown' && info.cooldownRemainingSec !== undefined) {
                cooldownTicks.push(info.cooldownRemainingSec);
                if (info.cooldownRemainingSec === 9) {
                  controller.abort();
                }
              }
            },
            { signal: controller.signal },
          )
          .catch((e) => e);

        // Advance past AID settle + 350ms pacing + 1s first countdown tick (10 -> 9 -> abort!)
        await vi.advanceTimersByTimeAsync(2_000);
        const err = await pushPromise;

        expect(cooldownTicks).toEqual([10, 9]);
        expect(err).toBeInstanceOf(PushPartialError);
        const partial = err as PushPartialError;
        expect(partial.cancelled).toBe(true);
        expect(partial.sentCount).toBe(1);
        expect(partial.totalCount).toBe(3);
        expect(partial.remainingText).toBe('第二行\n第三行');
        expect(partial.message).toContain('已取消剩餘推文');
        expect(committed).toEqual([{ choice: '1', text: '第一行' }]);
        expect(getStage()).toBe('main');
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }
    });

    it('enforces the 10-line cap guard on classic boards without sending any lines and shows exact first-line cooldown error', async () => {
      let rateLimitFirstLine = false;
      const { env, committed, getStage } = createClassicPushServer({
        onPushOpen: () =>
          rateLimitFirstLine
            ? { rateLimitBanner: '◆ 禁止快速連續推文，請再等 12 秒 [按任意鍵繼續]' }
            : 'allow',
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      vi.useFakeTimers();
      try {
        // 11-line classic push must fail cleanly without committing a single line
        const elevenLines = Array.from({ length: 11 }, (_, i) => `第 ${i + 1} 行`).join('\n');
        const capPromise = session
          .pushArticle('Test', '#1Kd-77xF', 'push', elevenLines)
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(1_000);
        const capErr = await capPromise;
        expect(capErr).toBeInstanceOf(Error);
        expect((capErr as Error).message).toBe('單次推文最多自動分段 10 行，請精簡內容或改用回文');
        expect(committed).toHaveLength(0);
        expect(getStage()).toBe('main');

        // First-line RATE_LIMIT reports exact remaining seconds
        rateLimitFirstLine = true;
        const firstLineErrPromise = session
          .pushArticle('Test', '#1Kd-77xF', 'push', '單行推文')
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(1_000);
        const firstLineErr = await firstLineErrPromise;
        expect(firstLineErr).toBeInstanceOf(Error);
        expect((firstLineErr as Error).message).toBe('推文冷卻中，請再等 12 秒後再試');
        expect(getStage()).toBe('main');
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }
    });
  });

  describe('Hardening regressions: mail LRU bound, page-keyed mail fetch, cross-account mail isolation & resolveBbsAccountState', () => {
    it('caps cachedMailDetails at 50 LRU entries, touching on read and evicting oldest beyond 50', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'mail_menu' | 'inbox' | 'reading' =
        'login_user';
      let selectedMail = 1;

      const renderInbox = (): Record<number, string> => ({
        0: '【私人信件區】',
        2: '  編號    日 期  作 者       信 件 標 題',
        3: '   1    12/27 alice        □ Mail 1',
        23: ' 閱讀信件',
      });

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 'm\r') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
          return;
        }
        if (stage === 'mail_menu' && text === 'r\r') {
          stage = 'inbox';
          ws.emitScreen(renderInbox());
          return;
        }
        if (stage === 'inbox') {
          if (/^\d+\r$/.test(text)) {
            selectedMail = Number.parseInt(text, 10);
            ws.emitScreen({ ...renderInbox(), 3: `●  ${selectedMail}    12/27 alice        □ Mail ${selectedMail}` });
          } else if (text === '\r') {
            stage = 'reading';
            ws.emitScreen({
              0: ` 作者  alice (Alice)`,
              1: ` 標題  Mail ${selectedMail}`,
              2: ` 時間  Sun Dec 27 10:00:00 2026`,
              4: `Body for mail #${selectedMail}`,
              23: ' 瀏覽 第 1/1 頁 (100%)',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'reading' && text.includes('\x1b[D')) {
          stage = 'inbox';
          ws.emitScreen(renderInbox());
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // Seed 50 entries (#1..#50) via internal helper & verify LRU touch + eviction on 51st fetch
      const internal = session as unknown as {
        cachedMailOwner: string | null;
        cachedMailDetails: Map<number, { index: number; author: string; authorId: string; title: string; date: string; lines: string[] }>;
        setCachedMailDetail: (
          index: number,
          detail: { index: number; author: string; authorId: string; title: string; date: string; lines: string[] },
        ) => void;
      };
      internal.cachedMailOwner = 'demo';
      for (let i = 1; i <= 50; i++) {
        internal.setCachedMailDetail(i, {
          index: i,
          author: 'alice',
          authorId: 'alice',
          title: `Mail ${i}`,
          date: '12/27',
          lines: [`Body ${i}`],
        });
      }
      expect(internal.cachedMailDetails.size).toBe(50);

      // Touch #1 on read so #2 becomes the oldest LRU entry
      expect(session.getCachedMailDetail(1)?.title).toBe('Mail 1');

      // Updating an existing entry (#3) must NOT evict #2
      internal.setCachedMailDetail(3, {
        index: 3,
        author: 'alice',
        authorId: 'alice',
        title: 'Mail 3 updated',
        date: '12/27',
        lines: ['Body 3 updated'],
      });
      expect(internal.cachedMailDetails.size).toBe(50);
      expect(session.getCachedMailDetail(2)?.title).toBe('Mail 2');

      // Now #4 is the oldest entry (since #1, #3, #2 were touched). Fetch #51 via fetchMailDetail:
      const mail51 = await session.fetchMailDetail(51, { author: 'alice', title: 'Mail 51' });
      expect(mail51.index).toBe(51);
      expect(internal.cachedMailDetails.size).toBe(50);
      expect(session.getCachedMailDetail(4)).toBeNull();
      expect(session.getCachedMailDetail(1)?.title).toBe('Mail 1');
      expect(session.getCachedMailDetail(51)?.title).toBe('Mail 51');

      session.disconnect(false);
    });

    it('keys in-flight fetchMailList by pages and ignores foreign-owner cachedMailList in fetchOlderMails', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'mail_menu' | 'inbox' = 'login_user';
      let inboxPage = 2; // page 2 = newest (21..22), page 1 = older (1..2)
      let enterInboxCount = 0;

      const renderNewestInbox = (): Record<number, string> => ({
        0: '【私人信件區】',
        2: '  編號    日 期  作 者       信 件 標 題',
        3: '   21    12/26 bob          □ Newest 21',
        4: '   22    12/27 carol        □ Newest 22',
        23: ' 閱讀信件',
      });
      const renderOlderInbox = (): Record<number, string> => ({
        0: '【私人信件區】',
        2: '  編號    日 期  作 者       信 件 標 題',
        3: '    1    12/24 alice        □ Older 1',
        4: '    2    12/25 dave         □ Older 2',
        23: ' 閱讀信件',
      });

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 'm\r') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
          return;
        }
        if (stage === 'mail_menu' && text === 'r\r') {
          enterInboxCount++;
          stage = 'inbox';
          inboxPage = 2;
          ws.emitScreen(renderNewestInbox());
          return;
        }
        if (stage === 'inbox') {
          if (text === '$') {
            inboxPage = 2;
            ws.emitScreen(renderNewestInbox());
          } else if (text === '\x1b[5~') {
            if (inboxPage > 1) {
              inboxPage = 1;
              ws.emitScreen(renderOlderInbox());
            } else {
              ws.emitScreen(renderOlderInbox());
            }
          } else if (/^\d+\r$/.test(text)) {
            ws.emitScreen(renderOlderInbox());
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      // Concurrent fetchMailList(1) and fetchMailList(5) MUST NOT coalesce onto the 1-page promise!
      const [onePage, fivePages] = await Promise.all([
        session.fetchMailList(1),
        session.fetchMailList(5),
      ]);
      expect(enterInboxCount).toBe(2);
      expect(onePage.map((m) => m.index)).toEqual([22, 21]);
      expect(fivePages.map((m) => m.index)).toEqual([22, 21, 2, 1]);

      // Seed cachedMailList belonging to a DIFFERENT user and verify fetchOlderMails ignores it!
      const internal = session as unknown as {
        cachedMailOwner: string | null;
        cachedMailList: Array<{ index: number; date: string; author: string; title: string; isUnread: boolean }>;
      };
      internal.cachedMailOwner = 'otherUser';
      internal.cachedMailList = [
        { index: 99, date: '12/27', author: 'secret', title: 'Foreign private mail', isUnread: true },
      ];

      // Early-return branch (beforeIndex <= 1) must not leak foreign cachedMailList
      expect(await session.fetchOlderMails(1)).toEqual([]);

      // Normal branch (beforeIndex > 1) must not merge foreign cachedMailList
      const older = await session.fetchOlderMails(21);
      expect(older.map((m) => m.index)).toEqual([2, 1]);
      expect(older.some((m) => m.index === 99)).toBe(false);

      session.disconnect(false);
    });

    it('resolves all 4 canonical account states via resolveBbsAccountState', () => {
      expect(
        resolveBbsAccountState({
          isAuthenticated: true,
          status: 'logged_in',
          hasSavedCredentials: false,
        }),
      ).toBe('connected');

      expect(
        resolveBbsAccountState({
          isAuthenticated: false,
          status: 'connecting',
          hasSavedCredentials: true,
        }),
      ).toBe('reconnecting');

      expect(
        resolveBbsAccountState({
          isAuthenticated: false,
          status: 'disconnected',
          hasSavedCredentials: true,
          isReconnecting: true,
        }),
      ).toBe('reconnecting');

      expect(
        resolveBbsAccountState({
          isAuthenticated: false,
          status: 'disconnected',
          hasSavedCredentials: true,
          savedUsername: 'demo',
          username: null,
        }),
      ).toBe('offline_ready');

      expect(
        resolveBbsAccountState({
          isAuthenticated: false,
          status: 'disconnected',
          hasSavedCredentials: false,
        }),
      ).toBe('logged_out');

      // Respects explicit snapshot accountState when not authenticated
      expect(
        resolveBbsAccountState({
          isAuthenticated: false,
          status: 'disconnected',
          hasSavedCredentials: true,
          accountState: 'reconnecting',
        }),
      ).toBe('reconnecting');
    });
  });

  describe('PTT Favorite Folders (fetchFavoriteTree)', () => {
    interface SimFavBoard {
      kind: 'board';
      board: string;
    }
    interface SimFavSeparator {
      kind: 'separator';
    }
    interface SimFavFolder {
      kind: 'folder';
      /** Exact row suffix after number, e.g. `MyFavFolder  目錄 Σ投資理財` */
      rawRow: string;
      /** Optional behavior when pressing Enter: 'normal' (default), 'noop' (stays on same screen), 'class' (non-fav screen) */
      enterMode?: 'normal' | 'noop' | 'class';
      /** Footer variant inside subfolder */
      leaveFooter?: boolean;
      items: SimFavEntry[];
    }
    type SimFavEntry = SimFavBoard | SimFavSeparator | SimFavFolder;

    function createFavTreeMock(rootItems: SimFavEntry[]) {
      let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'class_screen' = 'login_user';
      const stack: Array<{ items: SimFavEntry[]; cursorIdx: number; leaveFooter?: boolean }> = [];
      let favEntryCount = 0;
      const sentCommands: string[] = [];

      const renderCurrentFav = (): Record<number, string> => {
        const frame = stack[stack.length - 1]!;
        const pageStart = Math.floor(frame.cursorIdx / 20) * 20;
        const pageSlice = frame.items.slice(pageStart, pageStart + 20);
        const s: Record<number, string> = {
          0: '【看板列表】                     批踢踢實業坊',
          1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
          2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
          23: frame.leaveFooter
            ? ' 我的最愛  (←)離開 (h)說明'
            : ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
        };
        pageSlice.forEach((item, offset) => {
          const absNum = pageStart + offset + 1;
          const cur = pageStart + offset === frame.cursorIdx ? '●' : ' ';
          const num = String(absNum).padStart(3, ' ');
          if (item.kind === 'board') {
            s[3 + offset] = `${cur}  ${num} ˇ ${item.board.padEnd(12, ' ')} 綜合 ◎說明`;
          } else if (item.kind === 'separator') {
            s[3 + offset] = `${cur}  ${num}   ------------ ---- ------------------------`;
          } else {
            s[3 + offset] = `${cur}  ${num}   ${item.rawRow}`;
          }
        });
        return s;
      };

      const env = installMockWs((text, ws) => {
        sentCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 'f\r') {
          favEntryCount += 1;
          stage = 'fav';
          stack.length = 0;
          stack.push({ items: rootItems, cursorIdx: 0 });
          ws.emitScreen(renderCurrentFav());
          return;
        }
        if (stage === 'class_screen') {
          if (text.includes('\x1b[D')) {
            stage = 'fav';
            ws.emitScreen(renderCurrentFav());
          }
          return;
        }
        if (stage === 'fav') {
          const frame = stack[stack.length - 1]!;
          if (text === '\x1b[1~') {
            frame.cursorIdx = 0;
            ws.emitScreen(renderCurrentFav());
          } else if (/^\d+\r$/.test(text)) {
            const target = parseInt(text, 10) - 1;
            frame.cursorIdx = Math.max(0, Math.min(Math.max(0, frame.items.length - 1), target));
            ws.emitScreen(renderCurrentFav());
          } else if (text === '\x1b[6~') {
            const curPageStart = Math.floor(frame.cursorIdx / 20) * 20;
            const nextPageStart = curPageStart + 20;
            if (nextPageStart < frame.items.length) {
              frame.cursorIdx = nextPageStart;
            } else if (frame.cursorIdx < frame.items.length - 1) {
              frame.cursorIdx = frame.items.length - 1;
            } else {
              frame.cursorIdx = 0;
            }
            ws.emitScreen(renderCurrentFav());
          } else if (/^j+$/.test(text)) {
            frame.cursorIdx = Math.min(Math.max(0, frame.items.length - 1), frame.cursorIdx + text.length);
            ws.emitScreen(renderCurrentFav());
          } else if (/^k+$/.test(text)) {
            frame.cursorIdx = Math.max(0, frame.cursorIdx - text.length);
            ws.emitScreen(renderCurrentFav());
          } else if (text === '\r') {
            const selected = frame.items[frame.cursorIdx];
            if (selected && selected.kind === 'folder') {
              if (selected.enterMode === 'noop') {
                return;
              }
              if (selected.enterMode === 'class') {
                stage = 'class_screen';
                ws.emitScreen({
                  0: '【看板列表】                     批踢踢實業坊',
                  2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
                  3: '●    1   SomeClassBoard 綜合 ◎分類看板',
                  23: ' 選擇看板  (m)加入/移出最愛 (v/V)已讀/未讀 (←)離開 (h)說明',
                });
                return;
              }
              stack.push({
                items: selected.items,
                cursorIdx: 0,
                leaveFooter: selected.leaveFooter,
              });
              ws.emitScreen(renderCurrentFav());
            }
          } else if (text.includes('\x1b[D')) {
            stack.pop();
            if (stack.length === 0) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            } else {
              ws.emitScreen(renderCurrentFav());
            }
          }
        }
      });

      return {
        env,
        getStage: () => stage,
        getStackDepth: () => stack.length,
        getFavEntryCount: () => favEntryCount,
        sentCommands,
      };
    }

    it('recursively scans populated, nested, and empty folders, deduplicates boards, unwinds cleanly, and shares cache with fetchFavorites', async () => {
      const mock = createFavTreeMock([
        { kind: 'board', board: 'Gossiping' },
        {
          kind: 'folder',
          rawRow: 'MyFavFolder  目錄 Σ投資理財',
          items: [
            { kind: 'board', board: 'Stock' },
            {
              kind: 'folder',
              rawRow: 'MyFavFolder  目錄 ◎美股研究',
              items: [
                { kind: 'board', board: 'Foreign_Inv' },
                { kind: 'board', board: 'stock' }, // duplicate of Stock (case-insensitive)
              ],
            },
            { kind: 'board', board: 'Bank_Service' },
          ],
        },
        { kind: 'separator' },
        {
          kind: 'folder',
          rawRow: 'MyFavFolder  我的最愛 Σ空資料夾',
          leaveFooter: true,
          items: [],
        },
        { kind: 'board', board: 'NBA' },
        {
          kind: 'folder',
          rawRow: 'MyFavFolder  目錄',
          items: [
            { kind: 'board', board: 'C_Chat' },
            { kind: 'board', board: 'nba' }, // duplicate of NBA
          ],
        },
      ]);
      cleanup = mock.env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      mock.env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      expect(session.getCachedFavoriteTree()).toBeNull();

      // Concurrent fetchFavoriteTree + fetchFavorites deduplicate into a SINGLE BBS traversal
      const [treeRes, flatRes] = await Promise.all([
        session.fetchFavoriteTree(),
        session.fetchFavorites(),
      ]);

      expect(mock.getFavEntryCount()).toBe(1);
      expect(mock.getStage()).toBe('main');
      expect(mock.getStackDepth()).toBe(0);
      expect(session.getSnapshot().status).toBe('logged_in');

      const expectedTree = [
        { kind: 'board', board: 'Gossiping', pttIndex: 1 },
        {
          kind: 'folder',
          title: '投資理財',
          pttIndex: 2,
          items: [
            { kind: 'board', board: 'Stock', pttIndex: 1 },
            {
              kind: 'folder',
              title: '美股研究',
              pttIndex: 2,
              items: [
                { kind: 'board', board: 'Foreign_Inv', pttIndex: 1 },
                { kind: 'board', board: 'stock', pttIndex: 2 },
              ],
            },
            { kind: 'board', board: 'Bank_Service', pttIndex: 3 },
          ],
        },
        { kind: 'separator', pttIndex: 3 },
        { kind: 'folder', title: '空資料夾', pttIndex: 4, items: [] },
        { kind: 'board', board: 'NBA', pttIndex: 5 },
        {
          kind: 'folder',
          title: '我的最愛目錄',
          pttIndex: 6,
          items: [
            { kind: 'board', board: 'C_Chat', pttIndex: 1 },
            { kind: 'board', board: 'nba', pttIndex: 2 },
          ],
        },
      ];
      const expectedBoards = ['Gossiping', 'Stock', 'Foreign_Inv', 'Bank_Service', 'NBA', 'C_Chat'];

      expect(treeRes.tree).toEqual(expectedTree);
      expect(treeRes.boards).toEqual(expectedBoards);
      expect(flatRes).toEqual(expectedBoards);

      // Cached tree is deep-cloned so external mutation cannot corrupt internal cache
      const cachedTree = session.getCachedFavoriteTree();
      expect(cachedTree).toEqual(expectedTree);
      if (cachedTree?.[1]?.kind === 'folder') {
        cachedTree[1].items.push({ kind: 'board', board: 'Mutated' });
      }
      expect(session.getCachedFavoriteTree()).toEqual(expectedTree);
      expect(session.getCachedFavorites()).toEqual(expectedBoards);

      // Non-forced subsequent calls hit cache with zero BBS round trips
      expect(await session.fetchFavorites()).toEqual(expectedBoards);
      expect((await session.fetchFavoriteTree()).tree).toEqual(expectedTree);
      expect(mock.getFavEntryCount()).toBe(1);

      // Disconnect clears both caches
      session.disconnect(false);
      expect(session.getCachedFavoriteTree()).toBeNull();
      expect(session.getCachedFavorites()).toBeNull();
    });

    it('bounds recursion depth at MAX_FAV_FOLDER_DEPTH=3 and recovers gracefully from non-favorites class directories or no-op folders', async () => {
      const mock = createFavTreeMock([
        {
          kind: 'folder',
          rawRow: '1Class       Σ生活娛樂館',
          enterMode: 'class',
          items: [],
        },
        {
          kind: 'folder',
          rawRow: 'MyFavFolder  目錄 Σ深度1',
          items: [
            {
              kind: 'folder',
              rawRow: 'MyFavFolder  目錄 Σ深度2',
              items: [
                {
                  kind: 'folder',
                  rawRow: 'MyFavFolder  目錄 Σ深度3',
                  items: [
                    { kind: 'board', board: 'Depth3Board' },
                    {
                      kind: 'folder',
                      rawRow: 'MyFavFolder  目錄 Σ深度4',
                      items: [{ kind: 'board', board: 'ShouldNotScanDepth4' }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          kind: 'folder',
          rawRow: 'MyFavFolder  目錄 Σ無法進入',
          enterMode: 'noop',
          items: [{ kind: 'board', board: 'Unreachable' }],
        },
        { kind: 'board', board: 'TailBoard' },
      ]);
      cleanup = mock.env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      mock.env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      vi.useFakeTimers();
      const fetchPromise = session.fetchFavoriteTree({ force: true });
      await vi.advanceTimersByTimeAsync(12_000);
      vi.useRealTimers();

      const res = await fetchPromise;
      expect(mock.getStage()).toBe('main');
      expect(mock.getStackDepth()).toBe(0);
      expect(res.boards).toEqual(['Depth3Board', 'TailBoard']);
      expect(res.tree).toEqual([
        { kind: 'folder', title: '生活娛樂館', pttIndex: 1, items: [] },
        {
          kind: 'folder',
          title: '深度1',
          pttIndex: 2,
          items: [
            {
              kind: 'folder',
              title: '深度2',
              pttIndex: 1,
              items: [
                {
                  kind: 'folder',
                  title: '深度3',
                  pttIndex: 1,
                  items: [
                    { kind: 'board', board: 'Depth3Board', pttIndex: 1 },
                    { kind: 'folder', title: '深度4', pttIndex: 2, items: [] },
                  ],
                },
              ],
            },
          ],
        },
        { kind: 'folder', title: '無法進入', pttIndex: 3, items: [] },
        { kind: 'board', board: 'TailBoard', pttIndex: 4 },
      ]);

      session.disconnect(false);
    });

    it('keeps cachedFavoriteTree & cachedFavorites consistent across add, move, folder-only remove rejection, and dual-present remove', async () => {
      const knownBoards = ['Gossiping', 'Stock', 'Option', 'C_Chat', 'NBA', 'Test'];
      const rootItems: SimFavEntry[] = [
        { kind: 'board', board: 'Gossiping' },
        {
          kind: 'folder',
          rawRow: 'MyFavFolder  目錄 Σ投資理財',
          items: [
            { kind: 'board', board: 'Stock' },
            { kind: 'board', board: 'Option' },
          ],
        },
        { kind: 'board', board: 'C_Chat' },
        { kind: 'board', board: 'NBA' },
      ];

      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'fav'
        | 'add_prompt'
        | 'del_confirm'
        | 'move_prompt' = 'login_user';
      const stack: Array<{ items: SimFavEntry[]; cursorIdx: number }> = [];
      let addBuffer = '';

      const renderCurrentFav = (opts: {
        add?: boolean;
        del?: boolean;
        movePrompt?: boolean;
      } = {}): Record<number, string> => {
        const frame = stack[stack.length - 1]!;
        const s: Record<number, string> = {
          0: opts.add ? '【 增加我的最愛 】' : '【看板列表】                     批踢踢實業坊',
          1: opts.add
            ? `請輸入欲加入的看板名稱(按空白鍵自動搜尋)：${addBuffer}`
            : '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
          2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
          23: opts.del
            ? '你確定刪除嗎? [N/y]'
            : ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
        };
        frame.items.forEach((item, offset) => {
          const cur = offset === frame.cursorIdx ? '●' : ' ';
          const num = String(offset + 1).padStart(3, ' ');
          if (item.kind === 'board') {
            s[3 + offset] = `${cur}  ${num} ˇ ${item.board.padEnd(12, ' ')} 綜合 ◎說明`;
          } else if (item.kind === 'folder') {
            s[3 + offset] = `${cur}  ${num}   ${item.rawRow}`;
          }
        });
        if (opts.movePrompt) {
          s[22] = '請輸入新次序:';
        }
        return s;
      };

      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 'f\r') {
          stage = 'fav';
          stack.length = 0;
          stack.push({ items: rootItems, cursorIdx: 0 });
          ws.emitScreen(renderCurrentFav());
          return;
        }
        if (stage === 'fav') {
          const frame = stack[stack.length - 1]!;
          if (text === '$') {
            frame.cursorIdx = Math.max(0, frame.items.length - 1);
            ws.emitScreen(renderCurrentFav());
          } else if (text === '\x1b[1~') {
            frame.cursorIdx = 0;
            ws.emitScreen(renderCurrentFav());
          } else if (/^\d+\r$/.test(text)) {
            const target = parseInt(text, 10) - 1;
            frame.cursorIdx = Math.max(0, Math.min(Math.max(0, frame.items.length - 1), target));
            ws.emitScreen(renderCurrentFav());
          } else if (text === '\r') {
            const selected = frame.items[frame.cursorIdx];
            if (selected?.kind === 'folder') {
              stack.push({ items: selected.items, cursorIdx: 0 });
              ws.emitScreen(renderCurrentFav());
            }
          } else if (text === 'a') {
            stage = 'add_prompt';
            addBuffer = '';
            ws.emitScreen(renderCurrentFav({ add: true }));
          } else if (text === 'd') {
            stage = 'del_confirm';
            ws.emitScreen(renderCurrentFav({ del: true }));
          } else if (text === 'M') {
            stage = 'move_prompt';
            ws.emitScreen(renderCurrentFav({ movePrompt: true }));
          } else if (text.includes('\x1b[D')) {
            stack.pop();
            if (stack.length === 0) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            } else {
              ws.emitScreen(renderCurrentFav());
            }
          }
          return;
        }
        if (stage === 'add_prompt') {
          const frame = stack[stack.length - 1]!;
          for (const ch of text) {
            if (ch === '\x08') {
              addBuffer = addBuffer.slice(0, -1);
            } else if (ch === '\r') {
              const exact = knownBoards.find((b) => b.toLowerCase() === addBuffer.toLowerCase());
              if (exact) {
                const existingIdx = frame.items.findIndex(
                  (f) => f.kind === 'board' && f.board.toLowerCase() === exact.toLowerCase(),
                );
                if (existingIdx >= 0) {
                  frame.cursorIdx = existingIdx;
                } else {
                  frame.items.push({ kind: 'board', board: exact });
                  frame.cursorIdx = frame.items.length - 1;
                }
              }
              addBuffer = '';
              stage = 'fav';
              ws.emitScreen(renderCurrentFav());
              return;
            } else {
              addBuffer += ch;
            }
          }
          ws.emitScreen(renderCurrentFav({ add: true }));
          return;
        }
        if (stage === 'del_confirm') {
          const frame = stack[stack.length - 1]!;
          if (text === 'y\r') {
            frame.items.splice(frame.cursorIdx, 1);
            frame.cursorIdx = Math.max(0, Math.min(frame.items.length - 1, frame.cursorIdx));
          }
          stage = 'fav';
          ws.emitScreen(renderCurrentFav());
          return;
        }
        if (stage === 'move_prompt') {
          const frame = stack[stack.length - 1]!;
          const destNum = parseInt(text.trim(), 10);
          const [moved] = frame.items.splice(frame.cursorIdx, 1);
          frame.items.splice(destNum - 1, 0, moved);
          stage = 'fav';
          ws.emitScreen(renderCurrentFav());
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      const initial = await session.fetchFavoriteTree({ force: true });
      expect(initial.boards).toEqual(['Gossiping', 'Stock', 'Option', 'C_Chat', 'NBA']);

      // 1. addFavoriteBoard keeps folders & subfolder boards intact in both caches
      await session.addFavoriteBoard('Test');
      expect(session.getCachedFavorites()).toEqual([
        'Gossiping',
        'Stock',
        'Option',
        'C_Chat',
        'NBA',
        'Test',
      ]);
      expect(session.getCachedFavoriteTree()?.some((n) => n.kind === 'folder')).toBe(true);

      // 2. moveFavoriteBoard uses 0-based top-level index (NBA top 2 -> C_Chat top 1) and preserves folder & subfolder boards!
      const movedTop = await session.moveFavoriteBoard('NBA', 1);
      expect(movedTop).toEqual(['Gossiping', 'NBA', 'C_Chat', 'Test']);
      expect(session.getCachedFavorites()).toEqual([
        'Gossiping',
        'Stock',
        'Option',
        'NBA',
        'C_Chat',
        'Test',
      ]);
      expect(session.getCachedFavoriteTree()).toEqual([
        { kind: 'board', board: 'Gossiping' },
        {
          kind: 'folder',
          title: '投資理財',
          pttIndex: 2,
          items: [
            { kind: 'board', board: 'Stock', pttIndex: 1 },
            { kind: 'board', board: 'Option', pttIndex: 2 },
          ],
        },
        { kind: 'board', board: 'NBA' },
        { kind: 'board', board: 'C_Chat' },
        { kind: 'board', board: 'Test' },
      ]);

      // 3. Removing a board that ONLY exists inside a folder rejects and keeps both caches intact!
      await expect(session.removeFavoriteBoard('Stock')).rejects.toThrow(
        '此看板位於自訂目錄內，請於 PTT 調整目錄內容',
      );
      expect(session.getCachedFavorites()).toEqual([
        'Gossiping',
        'Stock',
        'Option',
        'NBA',
        'C_Chat',
        'Test',
      ]);

      // 4. Dual-present board (also added at top-level): removing top-level removes ONLY top-level node,
      //    while folder copy keeps Stock in cachedFavorites!
      await session.addFavoriteBoard('Stock');
      expect(
        session
          .getCachedFavoriteTree()
          ?.some((n) => n.kind === 'board' && n.board === 'Stock'),
      ).toBe(true);
      await session.removeFavoriteBoard('Stock');
      expect(
        session
          .getCachedFavoriteTree()
          ?.some((n) => n.kind === 'board' && n.board === 'Stock'),
      ).toBe(false);
      expect(session.getCachedFavorites()).toContain('Stock');

      session.disconnect(false);
    });

    it('breaks cleanly out of scanFavoriteLevel if exitFavoriteSubfolder stays stuck on subfolder screen', async () => {
      let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'stuck_subfav' = 'login_user';
      const sentCommands: string[] = [];
      let cursorIdx = 0;

      const rootScreen = (): Record<number, string> => ({
        0: '【看板列表】                     批踢踢實業坊',
        2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        3: `${cursorIdx === 0 ? '●' : ' '}    1   MyFavFolder  目錄 Σ卡住目錄`,
        4: `${cursorIdx === 1 ? '●' : ' '}    2   MyFavFolder  目錄 Σ不應掃描`,
        23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
      });
      const subScreen: Record<number, string> = {
        0: '【看板列表】                     批踢踢實業坊',
        2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        3: '●    1 ˇ SubBoard     綜合 ◎子板',
        23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
      };

      const env = installMockWs((text, ws) => {
        sentCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 'f\r') {
          stage = 'fav';
          cursorIdx = 0;
          ws.emitScreen(rootScreen());
          return;
        }
        if (stage === 'fav') {
          if (text === '1\r') {
            cursorIdx = 0;
            ws.emitScreen(rootScreen());
          } else if (text === '2\r') {
            cursorIdx = 1;
            ws.emitScreen(rootScreen());
          } else if (text === '\r' && cursorIdx === 0) {
            stage = 'stuck_subfav';
            ws.emitScreen(subScreen);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'stuck_subfav') {
          // Ignore plain KEY_LEFT so exitFavoriteSubfolder fails all 3 attempts;
          // only escape when ensureMainMenu escalates to q + KEY_LEFT.
          if (text.includes('q')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginPromise = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginPromise;

      vi.useFakeTimers();
      const promise = session.fetchFavoriteTree({ force: true });
      await vi.advanceTimersByTimeAsync(20_000);
      vi.useRealTimers();

      const res = await promise;
      // Must NEVER attempt to jump to sibling folder #2 (`2\r`) while stuck in subfolder!
      expect(sentCommands).not.toContain('2\r');
      expect(res.boards).toEqual(['SubBoard']);
      expect(res.tree).toEqual([
        {
          kind: 'folder',
          title: '卡住目錄',
          pttIndex: 1,
          items: [{ kind: 'board', board: 'SubBoard', pttIndex: 1 }],
        },
        {
          kind: 'folder',
          title: '不應掃描',
          pttIndex: 2,
          items: [],
        },
      ]);
      expect(stage).toBe('main');

      session.disconnect(false);
    });
  });

  describe('P0 regressions: Issues #10, #11, #12, #13', () => {
    function createVeditHarness(opts: {
      fileLines: string[];
      partialBatch?: boolean;
      freezeAfterDeletes?: number;
      statusFlags?: string;
    }) {
      let stage: 'login_user' | 'login_pass' | 'main' | 'select_board' | 'board' | 'q_info' | 'vedit' | 'save_menu' =
        'login_user';
      let fileLines = [...opts.fileLines];
      let savedLines: string[] | null = null;
      let editLines: string[] = [];
      let cursorLine = 0;
      let topLine = 0;
      let deletedCount = 0;
      let statusFlags = opts.statusFlags ?? 'aipr';
      const seenCommands: string[] = [];

      const emitVedit = (ws: FakePttWebSocket) => {
        if (cursorLine < topLine) topLine = cursorLine;
        if (cursorLine >= topLine + 23) topLine = cursorLine - 22;
        const chunks = ['\x1b[2J'];
        for (let r = 0; r < 23; r++) {
          const idx = topLine + r;
          chunks.push(`\x1b[${r + 1};1H${idx < editLines.length ? editLines[idx] : '~'}`);
        }
        chunks.push(
          `\x1b[24;1H 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│${statusFlags}║${String(cursorLine + 1).padStart(3, ' ')}:  1`,
        );
        chunks.push(`\x1b[${cursorLine - topLine + 1};1H`);
        const bytes = new TextEncoder().encode(chunks.join(''));
        ws.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
      };

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
        } else if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
          } else if (text === 'Q') {
            stage = 'q_info';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
              23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
            });
          } else if (text === 'E') {
            stage = 'vedit';
            editLines = [...fileLines];
            cursorLine = 0;
            topLine = 0;
            deletedCount = 0;
            emitVedit(ws);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'q_info' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'vedit') {
          if (text === '\x1b[B') {
            if (cursorLine + 1 < editLines.length) cursorLine++;
            emitVedit(ws);
          } else if (text === '\x1bI') {
            statusFlags = statusFlags[0] + (statusFlags[1] === 'I' ? 'i' : 'I') + statusFlags.slice(2);
            emitVedit(ws);
          } else if (/^\x19+$/.test(text)) {
            if (opts.freezeAfterDeletes !== undefined && deletedCount >= opts.freezeAfterDeletes) {
              return;
            }
            const total = text.length;
            if (opts.partialBatch && total >= 4) {
              // Packet 1 renders only 2 deletions; packet 2 renders the rest 200ms later
              editLines.splice(cursorLine, 2);
              deletedCount += 2;
              emitVedit(ws);
              setTimeout(() => {
                editLines.splice(cursorLine, total - 2);
                deletedCount += total - 2;
                emitVedit(ws);
              }, 200);
            } else {
              editLines.splice(cursorLine, total);
              deletedCount += total;
              emitVedit(ws);
            }
          } else if (text === '\x18a\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === '\x18') {
            stage = 'save_menu';
            ws.emitScreen({ 0: '【檔案處理】', 1: '[S/V]儲存 (A)放棄', 2: '確定要儲存檔案嗎？' });
          } else if (text.endsWith('\r')) {
            editLines.splice(cursorLine, 0, text.slice(0, -1));
            cursorLine++;
            emitVedit(ws);
          }
        } else if (stage === 'save_menu') {
          if (text === 's\r') {
            savedLines = [...editLines];
            fileLines = [...editLines];
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'a\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        }
      });

      return {
        env,
        seenCommands,
        getSavedLines: () => savedLines,
      };
    }

    it('editArticleBody waits for split partial-batch Ctrl-Y renders without overshooting into origin/pushes (Issue #10)', async () => {
      vi.useFakeTimers();
      try {
        const harness = createVeditHarness({
          partialBatch: true,
          fileLines: [
            '作者: demo () 看板: Test',
            '標題: [測試] Partial batch',
            '時間: Sun Dec 27 16:00:00 2026',
            '',
            ...Array.from({ length: 24 }, (_, i) => `Body line #${i + 1}`),
            '--',
            '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
            '*[1;37m推 *[33malice*[m: must survive partial render',
          ],
        });
        cleanup = harness.env.restore;
        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        harness.env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        const editP = session.editArticleBody({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'Safe replacement',
        });
        await vi.advanceTimersByTimeAsync(15_000);
        await editP;

        expect(harness.getSavedLines()).toEqual([
          '作者: demo () 看板: Test',
          '標題: [測試] Partial batch',
          '時間: Sun Dec 27 16:00:00 2026',
          '',
          'Safe replacement',
          '--',
          '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
          '*[1;37m推 *[33malice*[m: must survive partial render',
        ]);
        // Once the boundary became visible on screen, deletes must have stepped 1 Ctrl-Y at a time
        const delCmds = harness.seenCommands.filter((c) => /^\x19+$/.test(c));
        expect(delCmds.some((c) => c.length > 1)).toBe(true);
        expect(delCmds[delCmds.length - 1]).toBe('\x19');
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('editArticleBody deletes 32 identical blank lines cleanly and aborts without inserting if frozen mid-body (Issue #10)', async () => {
      vi.useFakeTimers();
      try {
        const harness = createVeditHarness({
          fileLines: [
            '作者: demo () 看板: Test',
            '標題: [測試] Blank lines',
            '時間: Sun Dec 27 16:00:00 2026',
            '',
            ...Array.from({ length: 32 }, () => ''),
            '--',
            '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
          ],
        });
        cleanup = harness.env.restore;
        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        harness.env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        const editP = session.editArticleBody({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'After 32 blanks',
        });
        await vi.advanceTimersByTimeAsync(20_000);
        await editP;

        expect(harness.getSavedLines()).toEqual([
          '作者: demo () 看板: Test',
          '標題: [測試] Blank lines',
          '時間: Sun Dec 27 16:00:00 2026',
          '',
          'After 32 blanks',
          '--',
          '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
        ]);
        session.disconnect(false);
        harness.env.restore();
        cleanup = null;

        // Frozen mid-body (32 blank lines, stops responding after 3 deletes) -> MUST abort via Ctrl-X a\r
        const frozen = createVeditHarness({
          freezeAfterDeletes: 3,
          fileLines: [
            '作者: demo () 看板: Test',
            '標題: [測試] Frozen',
            '時間: Sun Dec 27 16:00:00 2026',
            '',
            ...Array.from({ length: 32 }, () => ''),
            '--',
            '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
          ],
        });
        cleanup = frozen.env.restore;
        const session2 = new PttBbsSession();
        const loginP2 = session2.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        frozen.env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP2;

        const frozenP = session2
          .editArticleBody({ board: 'Test', aid: '#1Kd-77xF', body: 'NEVER_INSERT' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(20_000);
        const frozenErr = await frozenP;
        expect(frozenErr).toBeInstanceOf(Error);
        expect(frozen.getSavedLines()).toBeNull();
        expect(frozen.seenCommands).not.toContain('NEVER_INSERT\r');
        expect(frozen.seenCommands).toContain('\x18a\r');
        session2.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('editArticleBody skips quoted ※ 發信站: / push lines via originalBody and toggles off vedit auto-indent I (Issue #10)', async () => {
      vi.useFakeTimers();
      try {
        const quotedBody = [
          'Intro line',
          '--',
          '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 9.9.9.9',
          '推 bob: quoted push',
          'Lower half of original body',
        ];
        const harness = createVeditHarness({
          statusFlags: 'aIpr',
          fileLines: [
            '作者: demo () 看板: Test',
            '標題: [測試] Quoted',
            '時間: Sun Dec 27 16:00:00 2026',
            '',
            ...quotedBody,
            '--',
            '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
            '*[1;37m推 *[33mcarol*[m: real push',
          ],
        });
        cleanup = harness.env.restore;
        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        harness.env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        const editP = session.editArticleBody({
          board: 'Test',
          aid: '#1Kd-77xF',
          originalBody: quotedBody.join('\n'),
          body: '  Indented replacement',
        });
        await vi.advanceTimersByTimeAsync(15_000);
        await editP;

        expect(harness.seenCommands).toContain('\x1bI');
        expect(harness.getSavedLines()).toEqual([
          '作者: demo () 看板: Test',
          '標題: [測試] Quoted',
          '時間: Sun Dec 27 16:00:00 2026',
          '',
          '  Indented replacement',
          '--',
          '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
          '*[1;37m推 *[33mcarol*[m: real push',
        ]);
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('editArticle runs body+title in a single board entry and throws EditPartialError when title fails (Issue #10)', async () => {
      vi.useFakeTimers();
      try {
        let stage = 'login_user';
        let titleFails = false;
        let currentTitle = '[測試] Old';
        let savedBody: string[] = [];
        let editLines: string[] = [];
        let cursorLine = 0;
        const seenCommands: string[] = [];

        const emitVedit = (ws: FakePttWebSocket) => {
          const chunks = ['\x1b[2J'];
          for (let r = 0; r < 23; r++) {
            chunks.push(`\x1b[${r + 1};1H${r < editLines.length ? editLines[r] : '~'}`);
          }
          chunks.push(`\x1b[24;1H 編輯文章  (^X)存檔║插入│aipr║${String(cursorLine + 1).padStart(3, ' ')}:  1`);
          chunks.push(`\x1b[${cursorLine + 1};1H`);
          const bytes = new TextEncoder().encode(chunks.join(''));
          ws.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
        };

        const env = installMockWs((text, ws) => {
          seenCommands.push(text);
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 's') {
            stage = 'select_board';
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          } else if (stage === 'select_board' && text === 'Test\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'board') {
            if (text.startsWith('#')) {
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
              setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
            } else if (text === 'Q') {
              stage = 'q_info';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Old                  │',
                23: ' 文章資訊',
              });
            } else if (text === 'E') {
              stage = 'vedit';
              editLines = ['作者: demo () 看板: Test', '標題: [測試] Old', '時間: Sun Dec 27 16:00:00 2026', '', 'Old', '--', '※ 發信站: 批踢踢實業坊(ptt.cc)'];
              cursorLine = 0;
              emitVedit(ws);
            } else if (text === 'T') {
              if (titleFails) {
                ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '此文章已被鎖定，無法修改' });
              } else {
                stage = 'edit_title';
                ws.emitScreen({ ...BOARD_LIST_SCREEN, 22: `標題：${currentTitle}` });
              }
            } else if (text === ' ') {
              ws.emitScreen(BOARD_LIST_SCREEN);
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'q_info' && text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'vedit') {
            if (text === '\x1b[B') {
              cursorLine++;
              emitVedit(ws);
            } else if (/^\x19+$/.test(text)) {
              editLines.splice(cursorLine, text.length);
              emitVedit(ws);
            } else if (text === '\x18') {
              stage = 'save_menu';
              ws.emitScreen({ 0: '【檔案處理】', 1: '[S/V]儲存' });
            } else if (text.endsWith('\r')) {
              editLines.splice(cursorLine, 0, text.slice(0, -1));
              cursorLine++;
              emitVedit(ws);
            }
          } else if (stage === 'save_menu' && text === 's\r') {
            savedBody = [...editLines];
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'edit_title') {
            if (text === '\x19') {
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 22: '標題：' });
            } else if (text.endsWith('\r')) {
              currentTitle = text.slice(0, -1);
              stage = 'edit_confirm';
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 22: '確定(Y/N)?[n]' });
            }
          } else if (stage === 'edit_confirm' && text === 'y\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        // 1. Both succeed in a single board entry & single jumpToAid
        const bothP = session.editArticle({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'New body',
          title: '[測試] New Title',
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await bothP;
        expect(seenCommands.filter((c) => c === 'Test\r')).toHaveLength(1);
        expect(seenCommands.filter((c) => c === '#1Kd-77xF\r')).toHaveLength(1);
        expect(savedBody).toContain('New body');
        expect(currentTitle).toBe('[測試] New Title');

        // 2. Body succeeds, title rejected -> EditPartialError { bodyUpdated: true, titleUpdated: false }
        titleFails = true;
        const partialP = session
          .editArticle({
            board: 'Test',
            aid: '#1Kd-77xF',
            body: 'Body before title fail',
            title: '[測試] Locked',
          })
          .catch((e) => e as unknown);
        await vi.advanceTimersByTimeAsync(10_000);
        const partialErr = await partialP;
        expect(isEditPartialError(partialErr)).toBe(true);
        expect(partialErr).toBeInstanceOf(EditPartialError);
        expect((partialErr as EditPartialError).bodyUpdated).toBe(true);
        expect((partialErr as EditPartialError).titleUpdated).toBe(false);
        expect(savedBody).toContain('Body before title fail');
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('jumpToAid survives RTT > 300ms, ignores pinned row-22 title, validates AID/board, and aborts destructive ops on Q mismatch (Issue #11)', async () => {
      vi.useFakeTimers();
      try {
        let stage = 'login_user';
        let boardMode: 'ok' | 'wrong_board' | 'over18' = 'ok';
        let qAid = '#1Kd-77xF';
        let aidRttMs = 500;
        const seenCommands: string[] = [];

        const boardWithRow22NotFound: Record<number, string> = {
          ...BOARD_LIST_SCREEN,
          22: '    ★  !  1/19 mod          □ [公告] 找不到這個文章代碼 的說明',
        };

        const env = installMockWs((text, ws) => {
          seenCommands.push(text);
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 's') {
            stage = 'select_board';
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          } else if (stage === 'select_board' && text.endsWith('\r')) {
            if (boardMode === 'wrong_board') {
              stage = 'board';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                0: '【板主:SYSOP】 錯誤看板                                   看板《OtherBoard》',
              });
            } else if (boardMode === 'over18') {
              stage = 'over18';
              ws.emitScreen({ 10: '本看板內容需年滿十八歲方可進入，您是否已滿十八歲？[y/N]' });
            } else {
              stage = 'board';
              ws.emitScreen(boardWithRow22NotFound);
            }
          } else if (stage === 'over18' && text === 'n\r') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'board') {
            if (text.startsWith('#')) {
              setTimeout(() => {
                ws.emitScreen({ ...boardWithRow22NotFound, 23: `搜尋文章代碼(AID): ${text.trim()}` });
                setTimeout(() => ws.emitScreen(boardWithRow22NotFound), 50);
              }, aidRttMs);
            } else if (text === 'Q') {
              stage = 'q_info';
              ws.emitScreen({
                ...boardWithRow22NotFound,
                14: `│ 文章代碼(AID): ${qAid} (Test) [ptt.cc] [測試] Target              │`,
                23: ' 文章資訊',
              });
            } else if (text === 'd') {
              stage = 'del_confirm';
              ws.emitScreen({ ...boardWithRow22NotFound, 23: '請確定刪除(Y/N)?[N]' });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'q_info' && text === ' ') {
            stage = 'board';
            ws.emitScreen(boardWithRow22NotFound);
          } else if (stage === 'del_confirm' && text === 'y\r') {
            stage = 'board';
            ws.emitScreen(boardWithRow22NotFound);
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        // 1. RTT 500ms (> old 300ms race) + row-22 `找不到這個文章代碼` succeeds cleanly
        const delOk = session.deleteArticle('Test', '#1Kd-77xF');
        await vi.advanceTimersByTimeAsync(2_000);
        await delOk;
        expect(seenCommands).toContain('Q');
        expect(seenCommands).toContain('d');

        const expectErrorMessage = (val: void | Error, expected: string, exact = false) => {
          expect(val).toBeInstanceOf(Error);
          if (exact) {
            expect((val as Error).message).toBe(expected);
          } else {
            expect((val as Error).message).toContain(expected);
          }
        };

        // 2. Q mismatch aborts deleteArticle, editArticleTitle, and editArticleBody without sending d/T/E
        qAid = '#1Wrong999';
        aidRttMs = 10;
        seenCommands.length = 0;
        const delMismatch = session.deleteArticle('Test', '#1Kd-77xF').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await delMismatch, '無法確認 Test 板目標文章');
        expect(seenCommands).not.toContain('d');

        const titleMismatch = session
          .editArticleTitle({ board: 'Test', aid: '#1Kd-77xF', title: 'New' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await titleMismatch, '無法確認 Test 板目標文章');
        expect(seenCommands).not.toContain('T');

        const bodyMismatch = session
          .editArticleBody({ board: 'Test', aid: '#1Kd-77xF', body: 'New' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await bodyMismatch, '無法確認 Test 板目標文章');
        expect(seenCommands).not.toContain('E');

        // 3. Invalid AID and invalid board name rejected
        const badAid = session.deleteArticle('Test', 'bad\rd').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await badAid, '無效的文章代碼');

        const badBoard = session.deleteArticle('..', '#1Kd-77xF').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await badBoard, '無效的看板名稱');

        // 4. enterBoard rejects mismatched row-0 看板《...》
        boardMode = 'wrong_board';
        const wrongBoard = session.deleteArticle('Test', '#1Kd-77xF').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await wrongBoard, '進入看板不符');

        // 5. enterBoard rejects over-18 when allowOver18 is false
        boardMode = 'over18';
        const enterBoard = (
          session as unknown as {
            enterBoard(board: string, opts?: { allowOver18?: boolean }): Promise<void>;
          }
        ).enterBoard.bind(session);
        const over18Err = enterBoard('Gossiping', { allowOver18: false }).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expectErrorMessage(await over18Err, '此看板為 18 禁看板', true);

        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('waits for multi-packet k arrival past 4 pinned posts, detects row-22 pressanykey AID errors, falls back via $ + Q for freshly published posts, verifies 0-byte redraw via Q, and cancels with bare Ctrl-C', async () => {
      let stage = 'login_user';
      let cursorRow = 8; // 4 pinned posts at rows 5..8, regular posts at rows 3 (demo) & 4 (bob)
      let aidBehavior: 'not_found_row22' | 'invalid_row22' | 'unavailable_row22' | 'hang_prompt' | 'silent_noop' =
        'not_found_row22';
      let blockMultiKArrival = false;
      let pushedRow: number | null = null;
      let aidQueryCount = 0;
      let endKeyCount = 0;
      const seenCommands: string[] = [];

      const renderTestBoard = (cRow = cursorRow): Record<number, string> => ({
        0: '【板主:SYSOP】 測試板                                     看板《Test》',
        1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
        2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
        3: `${cRow === 3 ? '●' : ' '}     1 + 12/28 demo         □ [閒聊] My fresh post`,
        4: `${cRow === 4 ? '●' : ' '}     2 + 12/28 bob          □ [閒聊] Newer stranger post`,
        5: `${cRow === 5 ? '●' : ' '}   ★  !   1/19 mtdas        □ [公告] 置底一`,
        6: `${cRow === 6 ? '●' : ' '}   ★  !   2/19 mtdas        □ [公告] 置底二`,
        7: `${cRow === 7 ? '●' : ' '}   ★  !   3/19 mtdas        □ [公告] 置底三`,
        8: `${cRow === 8 ? '●' : ' '}   ★  !   9/10 hank2579     □ [公告] 置底四`,
        23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
      });

      const aidForRow = (row: number): { aid: string; url: string } => {
        if (row === 3) {
          return {
            aid: '#1Kd-77xF',
            url: 'https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html',
          };
        }
        if (row === 4) {
          return {
            aid: '#1Kd-77xG',
            url: 'https://www.ptt.cc/bbs/Test/M.1419764168.A.ECF.html',
          };
        }
        return {
          aid: '#1Pinned1',
          url: 'https://www.ptt.cc/bbs/Test/M.1400000000.A.001.html',
        };
      };

      const env = installMockWs((text, ws) => {
        seenCommands.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'select_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
        } else if (stage === 'select_board' && text === 'Test\r') {
          stage = 'board';
          cursorRow = 8;
          ws.emitScreen(renderTestBoard(cursorRow));
        } else if (stage === 'board') {
          if (text === '\x10') {
            stage = 'post_cat';
            ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 21: '種類：1.閒聊 (不選)' });
          } else if (text === '$') {
            endKeyCount++;
            cursorRow = 8;
            ws.emitScreen(renderTestBoard(cursorRow));
          } else if (/^k+$/.test(text)) {
            const steps = text.length;
            if (blockMultiKArrival) {
              // Simulate cursor only stepping once and never landing on target
              cursorRow = Math.max(3, cursorRow - 1);
              ws.emitScreen(renderTestBoard(cursorRow));
              return;
            }
            for (let i = 1; i <= steps; i++) {
              setTimeout(() => {
                cursorRow = Math.max(3, cursorRow - 1);
                ws.emitScreen(renderTestBoard(cursorRow));
              }, i * 15);
            }
          } else if (text === 'Q') {
            stage = 'q_info';
            const info = aidForRow(cursorRow);
            ws.emitScreen({
              ...renderTestBoard(cursorRow),
              13: '┌─────────────────────────────────────┐',
              14: `│ 文章代碼(AID): ${info.aid} (Test) [ptt.cc] [閒聊] Post            │`,
              15: `│ 文章網址: ${info.url}        │`,
              16: '└─────────────────────────────────────┘',
              23: ' 文章資訊',
            });
          } else if (text.startsWith('#')) {
            aidQueryCount++;
            if (aidBehavior === 'silent_noop') {
              // pfterm ds == 0 differential redraw: emits 0 bytes when already on target
              return;
            }
            ws.emitScreen({ ...renderTestBoard(cursorRow), 23: `搜尋文章代碼(AID): ${text.trim()}` });
            if (aidBehavior === 'hang_prompt') {
              return;
            }
            setTimeout(() => {
              stage = 'aid_err_overlay';
              const row22 =
                aidBehavior === 'invalid_row22'
                  ? '不合法的文章代碼(AID)，請確定輸入是正確的'
                  : aidBehavior === 'unavailable_row22'
                    ? '此狀態下無法使用搜尋文章代碼(AID)功能'
                    : '找不到這個文章代碼(AID)，可能是文章已消失，或是你找錯看板了';
              ws.emitScreen({
                ...renderTestBoard(cursorRow),
                21: '',
                22: row22,
                23: '請按任意鍵繼續',
              });
            }, 15);
          } else if (text === 'X') {
            pushedRow = cursorRow;
            stage = 'push_choice';
            ws.emitScreen({
              ...renderTestBoard(cursorRow),
              23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解? [1]',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'q_info' && text === ' ') {
          stage = 'board';
          ws.emitScreen(renderTestBoard(cursorRow));
        } else if (stage === 'aid_err_overlay' && text === ' ') {
          stage = 'board';
          ws.emitScreen(renderTestBoard(cursorRow));
        } else if (stage === 'post_cat' && text === '\r') {
          stage = 'post_title';
          ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
        } else if (stage === 'post_title' && text.endsWith('\r')) {
          stage = 'editor';
          ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
        } else if (stage === 'editor' && text === '\x18') {
          stage = 'save_menu';
          ws.emitScreen({ 0: '檔案處理', 23: '確定要儲存檔案嗎 [S]儲存' });
        } else if (stage === 'save_menu' && text === 's\r') {
          stage = 'board';
          cursorRow = 8;
          ws.emitScreen(renderTestBoard(cursorRow));
        } else if (stage === 'push_choice' && text === '3') {
          stage = 'push_text';
          ws.emitScreen({ ...renderTestBoard(cursorRow), 23: '→ demo:' });
        } else if (stage === 'push_text' && text.endsWith('\r')) {
          stage = 'push_confirm';
          ws.emitScreen({ ...renderTestBoard(cursorRow), 23: '確定[y/N]:' });
        } else if (stage === 'push_confirm' && text === 'y\r') {
          stage = 'board';
          ws.emitScreen(renderTestBoard(cursorRow));
        }
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      const loginP = session.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 10));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      // 1. postArticle waits for all 5 incremental k packets (row 8 -> 3 past 4 pinned posts + bob)
      //    instead of reading Q on an intermediate pinned row.
      const published = await session.postArticle({
        board: 'Test',
        category: '閒聊',
        title: 'My fresh post',
        body: 'hello',
      });
      expect(published).toEqual({ aid: '#1Kd-77xF', articleId: 'M.1419764167.A.ECF' });

      // 2. Immediate push hits row-22 `找不到這個文章代碼` twice (stale search.svc), then falls back
      //    to `$` + Q scan, skips bob's newer row 4 (#1Kd-77xG), and pushes demo's row 3 (#1Kd-77xF).
      aidQueryCount = 0;
      endKeyCount = 0;
      pushedRow = null;
      const sent = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', 'immediate');
      expect(sent).toBe(1);
      expect(aidQueryCount).toBe(2);
      expect(endKeyCount).toBeGreaterThanOrEqual(1);
      expect(pushedRow).toBe(3);

      // 3. Stale/unknown AID (neither recently published nor <= 5 min old) fails fast on row-22 error
      //    without triggering `$` fallback scan or retry.
      aidQueryCount = 0;
      endKeyCount = 0;
      await expect(session.pushArticle('Test', '#1Old0000', 'arrow', 'nope')).rejects.toThrow(
        '在 Test 板找不到文章代碼 #1Old0000',
      );
      expect(aidQueryCount).toBe(1);
      expect(endKeyCount).toBe(0);

      // 4. Row-22 `不合法的文章代碼` and `無法使用搜尋文章代碼` are reported directly.
      aidBehavior = 'invalid_row22';
      await expect(session.pushArticle('Test', '#1Old0000', 'arrow', 'nope')).rejects.toThrow(
        '無效的文章代碼',
      );
      aidBehavior = 'unavailable_row22';
      await expect(session.pushArticle('Test', '#1Old0000', 'arrow', 'nope')).rejects.toThrow(
        '目前無法在 Test 板搜尋文章代碼 #1Old0000',
      );

      // 5. If captureLatestPublishedMeta cursor never reaches target, return {} (never a pinned AID).
      blockMultiKArrival = true;
      const stalledPublish = await session.postArticle({
        board: 'Test',
        category: '閒聊',
        title: 'Stalled cursor',
        body: 'hello',
      });
      expect(stalledPublish).toEqual({});
      blockMultiKArrival = false;

      // 6. 0-byte pfterm redraw when cursor is already on target succeeds after Q verification.
      const jumpToAid = (
        session as unknown as {
          enterBoard(board: string): Promise<void>;
          jumpToAid(board: string, aid: string): Promise<string>;
        }
      );
      await jumpToAid.enterBoard('Test');
      cursorRow = 3;
      env.getWs().emitScreen(renderTestBoard(3));
      aidBehavior = 'silent_noop';
      expect(await jumpToAid.jumpToAid('Test', '#1Kd-77xF')).toBe('#1Kd-77xF');

      // 7. Hanging `搜尋文章代碼` prompt cancels with bare Ctrl-C (`\x03`), never `\x03\x1b`.
      seenCommands.length = 0;
      aidBehavior = 'hang_prompt';
      await expect(jumpToAid.jumpToAid('Test', '#1Kd-77xF')).rejects.toThrow();
      expect(seenCommands).toContain('\x03');
      expect(seenCommands).not.toContain('\x03\x1b');

      session.disconnect(false);
    }, 15_000);

    it('debounces split-packet initial DDoS banner and never auto-flips connected_guest to logged_in (Issue #12)', async () => {
      vi.useFakeTimers();
      try {
        const env = installMockWs((text, ws) => {
          if (text === 'demo,\r') {
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (text === 'secret\r') {
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        });
        cleanup = env.restore;
        const session = new PttBbsSession();

        // 1. connect() stays connected_guest even if raw screen contains 【主功能表】
        const connP = session.connect();
        await vi.advanceTimersByTimeAsync(5);
        await connP;
        expect(session.getSnapshot().status).toBe('connected_guest');
        env.getWs().emitScreen({ 5: '【主功能表】 banner quote' });
        expect(session.getSnapshot().status).toBe('connected_guest');
        expect(session.getSnapshot().isAuthenticated).toBe(false);

        // 2. login() split-packet initial banner mentioning DDoS/BOT followed by 請輸入代號 succeeds
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(5);
        env.getWs().emitScreen({ 2: '公告：系統已啟用 DDoS/BOT 偵測保護' });
        await vi.advanceTimersByTimeAsync(80);
        env.getWs().emitPatch({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;
        expect(session.getSnapshot().status).toBe('logged_in');
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('disconnect() during ensureMainMenu() inside a queued op does not resurrect logged_in (Issue #13)', async () => {
      vi.useFakeTimers();
      try {
        let stage = 'login_user';
        let session!: PttBbsSession;
        let disconnectedDuringUnwind = false;
        const env = installMockWs((text, ws) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 'f\r') {
            stage = 'fav';
            ws.emitScreen({
              0: '【看板列表】                     批踢踢實業坊',
              2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
              3: '●    1   Gossiping    綜合 ◎八卦板',
              23: ' 我的最愛  (a)增加看板 (d)刪除 (←)回上層 (h)說明',
            });
          } else if (stage === 'fav' && text.includes('\x1b[D') && !disconnectedDuringUnwind) {
            disconnectedDuringUnwind = true;
            // User clicks Logout while fetchFavoriteTree is awaiting ensureMainMenu()
            session.disconnect(false);
          }
        });
        cleanup = env.restore;
        session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        const favP = session.fetchFavoriteTree({ force: true }).catch(() => null);
        await vi.advanceTimersByTimeAsync(2_000);
        await favP;

        expect(disconnectedDuringUnwind).toBe(true);
        expect(session.getSnapshot().status).toBe('disconnected');
        expect(session.getSnapshot().isAuthenticated).toBe(false);
        expect(session.getSnapshot().accountState).toBe('logged_out');
        expect(session.getSnapshot().username).toBeNull();
        expect(session.getCachedFavorites()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('Wave 2 Track A regressions: Issues #16, #39, #38, #19', () => {
    function setupNativeTestHarness(opts: {
      initialStorage?: Record<string, string>;
      onConnect?: (controls: {
        emitOpen: () => void;
        emitScreen: (lines: Record<number, string>) => void;
        emitRaw: (bytes: Uint8Array) => void;
        emitError: (message: string) => void;
        emitClose: () => void;
      }) => void;
      onSend?: (
        text: string,
        controls: {
          emitScreen: (lines: Record<number, string>) => void;
          emitRaw: (bytes: Uint8Array) => void;
          emitError: (message: string) => void;
          emitClose: () => void;
        },
      ) => void;
    }) {
      const OriginalWindow = globalThis.window;
      const storageMap = new Map<string, string>(Object.entries(opts.initialStorage ?? {}));
      storageMap.set('minptt_analytics_opt_out', '1');
      (globalThis as unknown as Record<string, unknown>).window = {
        location: { protocol: 'https:', host: 'localhost' },
        localStorage: {
          getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
          setItem: (k: string, v: string) => {
            storageMap.set(k, String(v));
          },
          removeItem: (k: string) => {
            storageMap.delete(k);
          },
        },
      };

      let currentToken = 0;
      const fire = (eventName: string, ev?: unknown) => {
        const set = nativeBridge.listeners.get(eventName);
        if (!set) return;
        for (const fn of Array.from(set)) fn(ev);
      };
      const emitRaw = (bytes: Uint8Array) => {
        fire('wsMessage', { dataBase64: bytesToBase64(bytes), token: currentToken });
      };
      const emitScreen = (lines: Record<number, string>) => {
        const chunks = ['\x1b[2J'];
        for (const [r, t] of Object.entries(lines)) {
          chunks.push(`\x1b[${Number(r) + 1};1H${t}`);
        }
        emitRaw(new TextEncoder().encode(chunks.join('')));
      };
      const controls = {
        emitOpen: () => fire('wsOpen', { token: currentToken }),
        emitScreen,
        emitRaw,
        emitError: (message: string) => fire('wsError', { message, token: currentToken }),
        emitClose: () => fire('wsClose', { code: 1006, reason: 'closed', token: currentToken }),
      };

      nativeBridge.isNative = true;
      nativeBridge.listeners.clear();
      nativeBridge.vaultAccounts = [];
      nativeBridge.activeUsername = null;
      nativeBridge.loadCredentials.mockReset();
      nativeBridge.saveCredentials.mockReset();
      nativeBridge.clearCredentials.mockReset();
      nativeBridge.listSavedAccounts.mockReset();
      nativeBridge.wsConnect.mockReset();
      nativeBridge.wsSend.mockReset();
      nativeBridge.wsClose.mockReset();

      nativeBridge.loadCredentials.mockImplementation(async (loadOpts?: { username?: string }) => {
        const target = loadOpts?.username?.trim() || nativeBridge.activeUsername;
        if (!target) return { username: null, password: null };
        const hit = nativeBridge.vaultAccounts.find(
          (a) => a.username.toLowerCase() === target.toLowerCase(),
        );
        return hit ? { username: hit.username, password: hit.password } : { username: null, password: null };
      });
      nativeBridge.saveCredentials.mockImplementation(async ({ username, password }) => {
        nativeBridge.vaultAccounts = [
          { username, password },
          ...nativeBridge.vaultAccounts.filter((a) => a.username.toLowerCase() !== username.toLowerCase()),
        ];
        nativeBridge.activeUsername = username;
      });
      nativeBridge.clearCredentials.mockImplementation(
        async (clearOpts?: { username?: string; deactivateOnly?: boolean }) => {
          if (clearOpts?.deactivateOnly) {
            nativeBridge.activeUsername = null;
            return;
          }
          if (clearOpts?.username) {
            const lower = clearOpts.username.toLowerCase();
            nativeBridge.vaultAccounts = nativeBridge.vaultAccounts.filter(
              (a) => a.username.toLowerCase() !== lower,
            );
            if (nativeBridge.activeUsername?.toLowerCase() === lower) {
              nativeBridge.activeUsername = null;
            }
            return;
          }
          nativeBridge.vaultAccounts = [];
          nativeBridge.activeUsername = null;
        },
      );
      nativeBridge.listSavedAccounts.mockImplementation(async () => ({
        accounts: nativeBridge.vaultAccounts.map((a) => a.username),
        activeUsername: nativeBridge.activeUsername,
      }));
      nativeBridge.wsClose.mockImplementation(async () => {});
      nativeBridge.wsConnect.mockImplementation(async () => {
        const token = ++currentToken;
        queueMicrotask(() => {
          if (opts.onConnect) opts.onConnect(controls);
          else {
            controls.emitOpen();
            controls.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          }
        });
        return { token };
      });
      nativeBridge.wsSend.mockImplementation(async ({ dataBase64 }) => {
        const text = new TextDecoder('utf-8').decode(base64ToBytes(dataBase64));
        queueMicrotask(() => opts.onSend?.(text, controls));
      });

      const countListeners = () => {
        let total = 0;
        for (const set of nativeBridge.listeners.values()) total += set.size;
        return total;
      };

      return {
        storageMap,
        controls,
        countListeners,
        restore: () => {
          (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
        },
      };
    }

    it('hydrates persisted DDoS cooldown & auto-login guard on Web PWA and enforces 60s hard guard (Issue #16)', async () => {
      let nowMs = new Date('2026-12-28T01:00:00.000Z').getTime();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let wsCreated = 0;
      const OriginalWs = globalThis.WebSocket;
      const OriginalWindow = globalThis.window;
      const storageMap = new Map<string, string>([
        ['minptt_analytics_opt_out', '1'],
        [
          'minptt_bbs_login_cooldown_v2',
          JSON.stringify({
            webuser: {
              until: nowMs + 15 * 60_000,
              hardGuardUntil: nowMs + 40_000,
              reason: 'PTT 防護系統暫停連線',
              kind: 'ddos_bot',
            },
          }),
        ],
        [
          AUTO_LOGIN_GUARD_STORAGE_KEY,
          JSON.stringify({
            webuser: {
              attemptTimestamps: [nowMs - 5_000],
              lastAutoAttemptAt: nowMs - 5_000,
              consecutiveFailures: 2,
              backoffUntil: nowMs + 60_000,
            },
          }),
        ],
      ]);

      class CountingWs extends FakePttWebSocket {
        constructor() {
          super((text, ws) => {
            if (text.includes(',')) ws.emitScreen({ 20: '請輸入您的密碼：' });
            else ws.emitScreen(MAIN_MENU_SCREEN);
          });
          wsCreated++;
          queueMicrotask(() => this.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' }));
        }
      }
      nativeBridge.isNative = false;
      (globalThis as unknown as Record<string, unknown>).WebSocket = CountingWs;
      (globalThis as unknown as Record<string, unknown>).window = {
        location: { protocol: 'https:', host: 'localhost' },
        localStorage: {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => void storageMap.set(k, String(v)),
          removeItem: (k: string) => void storageMap.delete(k),
        },
      };
      cleanup = () => {
        (globalThis as unknown as Record<string, unknown>).WebSocket = OriginalWs;
        (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
      };

      const session = new PttBbsSession();
      expect(session.getAutoLoginGuardState('webuser').consecutiveFailures).toBe(2);

      // Within 40s hard guard: Web PWA manual login rejects without opening WebSocket
      await expect(session.login('webuser', 'secret', { remember: false })).rejects.toThrow(
        '請等待 40 秒後再手動重試',
      );
      expect(wsCreated).toBe(0);

      // After hard guard expires (still inside 15m soft cooldown): manual login proceeds
      nowMs += 41_000;
      await session.login('webuser', 'secret', { remember: false });
      expect(wsCreated).toBe(1);
      expect(session.getSnapshot().accountState).toBe('connected');
      session.disconnect(false);
    });

    it('reuses in-flight autoLoginPromise in ensureAuthenticated, keeps normal duplicates on reconnectNow, and pauses only when max duplicate limit is exceeded (Issue #16)', async () => {
      let connectCount = 0;
      let mode: 'hang_then_fail' | 'dup_prompt' | 'max_dup_prompt' = 'hang_then_fail';
      let emitFail!: () => void;
      const env = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
        onConnect: (c) => {
          connectCount++;
          if (mode === 'hang_then_fail') {
            emitFail = () => c.emitError('網路逾時');
            return;
          }
          c.emitOpen();
          c.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        },
        onSend: (text, c) => {
          if (text.includes(',')) {
            c.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (text === 'n\r') {
            c.emitScreen(MAIN_MENU_SCREEN);
          } else if (mode === 'max_dup_prompt') {
            c.emitScreen({
              21: '注意：您已超過最大重複登入次數！',
              22: '您想刪除其他重複登入的連線嗎？[Y/n]',
            });
          } else {
            c.emitScreen({ 22: '您想刪除其他重複登入的連線嗎？[Y/n]' });
          }
        },
      });
      cleanup = env.restore;
      nativeBridge.vaultAccounts = [{ username: 'userA', password: 'pw' }];
      nativeBridge.activeUsername = 'userA';

      const session = new PttBbsSession();
      const silentP = session.tryAutoLogin(true);
      await new Promise((r) => setTimeout(r, 15));
      expect(connectCount).toBe(1);

      // ensureAuthenticated shares the exact in-flight autoLoginPromise and does NOT start attempt #2 when it fails
      const ensureP = session.ensureAuthenticated();
      emitFail();
      expect(await silentP).toBe(false);
      await expect(ensureP).rejects.toThrow('網路逾時');
      expect(connectCount).toBe(1);

      // Silent tryAutoLogin(true) keeps autoKeepDuplicate=true (auto-sends n\r)
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      mode = 'dup_prompt';
      const silentSession = new PttBbsSession();
      expect(await silentSession.tryAutoLogin(true)).toBe(true);
      expect(silentSession.getSnapshot().status).toBe('logged_in');
      silentSession.disconnect(false);

      // Interactive reconnectNow() also keeps normal duplicates (auto-sends n\r) -> logged_in
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      nativeBridge.activeUsername = 'userA';
      const interactiveSession = new PttBbsSession();
      expect(await interactiveSession.reconnectNow()).toBe(true);
      expect(interactiveSession.getSnapshot().status).toBe('logged_in');
      interactiveSession.disconnect(false);

      // Interactive reconnectNow() pauses at needs_kick_confirm only when max duplicate limit is exceeded
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      nativeBridge.activeUsername = 'userA';
      mode = 'max_dup_prompt';
      const maxDupSession = new PttBbsSession();
      expect(await maxDupSession.reconnectNow()).toBe(false);
      expect(maxDupSession.getSnapshot().status).toBe('needs_kick_confirm');
      maxDupSession.disconnect(false);
    });

    it('preserves saved credentials on manual wrong password / 無此帳號, clears only on fromSavedAccount/auto-login, and tears down transport (Issue #16)', async () => {
      let rejectKind: 'wrong_pass' | 'no_user' = 'wrong_pass';
      const env = setupNativeTestHarness({
        initialStorage: {
          minptt_bbs_saved_user: 'alice',
          minptt_bbs_saved_accounts: JSON.stringify(['alice']),
        },
        onSend: (text, c) => {
          if (text.includes(',')) {
            if (rejectKind === 'no_user') {
              c.emitScreen({ 21: '無此帳號，請重新輸入' });
            } else {
              c.emitScreen({ 21: '請輸入您的密碼：' });
            }
            return;
          }
          c.emitScreen({ 22: '密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。' });
        },
      });
      cleanup = env.restore;
      nativeBridge.vaultAccounts = [{ username: 'alice', password: 'real-password' }];
      nativeBridge.activeUsername = 'alice';

      const session = new PttBbsSession();
      const wsCloseBefore = nativeBridge.wsClose.mock.calls.length;
      await expect(session.login('alice', 'typo', { remember: true })).rejects.toThrow('密碼不對');
      expect(nativeBridge.clearCredentials).not.toHaveBeenCalled();
      expect(session.getSnapshot().savedAccounts).toEqual(['alice']);
      expect(session.getSnapshot().hasSavedCredentials).toBe(true);
      expect(nativeBridge.wsClose.mock.calls.length).toBeGreaterThan(wsCloseBefore);

      // Manual login hitting 無此帳號 also preserves saved credentials & closes transport
      rejectKind = 'no_user';
      const wsCloseBeforeNoUser = nativeBridge.wsClose.mock.calls.length;
      await expect(session.login('alice', 'typo', { remember: true })).rejects.toThrow('無此帳號');
      expect(nativeBridge.clearCredentials).not.toHaveBeenCalled();
      expect(session.getSnapshot().savedAccounts).toEqual(['alice']);
      expect(nativeBridge.wsClose.mock.calls.length).toBeGreaterThan(wsCloseBeforeNoUser);

      // 1-tap loginSavedAccount (fromSavedAccount: true) hitting wrong password DOES clear credentials
      rejectKind = 'wrong_pass';
      await expect(session.loginSavedAccount('alice')).rejects.toThrow('密碼不對');
      expect(nativeBridge.clearCredentials).toHaveBeenCalledWith({ username: 'alice' });
      expect(session.getSnapshot().savedAccounts).toEqual([]);
      expect(session.getSnapshot().hasSavedCredentials).toBe(false);
    });

    it('guards connectNative wsError against overwriting error status, clears listeners on wsError/wsClose, and guards removeSavedAccount/syncSavedAccountsFromNative with authEpoch (Issue #16)', async () => {
      const env = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'alice' },
      });
      cleanup = env.restore;
      nativeBridge.vaultAccounts = [
        { username: 'alice', password: 'pw1' },
        { username: 'bob', password: 'pw2' },
      ];
      nativeBridge.activeUsername = 'alice';

      const session = new PttBbsSession();
      await session.connect({ forceReconnect: true });
      expect(env.countListeners()).toBe(4);

      // Simulate a ddos_bot error status already recorded, followed by post-open wsError
      (session as unknown as {
        setStatus: (s: string, m: string, e: string | null, owner?: string | null) => void;
      }).setStatus('error', 'PTT 暫時限制連線', 'PTT 防護系統暫停連線（約 15 分鐘後恢復）', 'alice');
      env.controls.emitError('socket reset');
      await new Promise((r) => setTimeout(r, 10));
      expect(session.getSnapshot().status).toBe('error');
      expect(session.getSnapshot().lastError).toContain('PTT 防護系統暫停連線');
      expect(env.countListeners()).toBe(0);

      // wsClose also clears all 4 native listeners
      await session.connect({ forceReconnect: true });
      expect(env.countListeners()).toBe(4);
      env.controls.emitClose();
      await new Promise((r) => setTimeout(r, 10));
      expect(env.countListeners()).toBe(0);

      // removeSavedAccount must not clobber state if authEpoch bumps while clearCredentials is pending
      let resolveClear!: () => void;
      nativeBridge.clearCredentials.mockImplementationOnce(
        () => new Promise<void>((resolve) => { resolveClear = resolve; }),
      );
      const removeP = session.removeSavedAccount('alice');
      (session as unknown as { bumpAuthEpoch: () => number }).bumpAuthEpoch();
      resolveClear();
      await removeP;
      expect(session.getSnapshot().savedUsername).toBe('alice');

      // syncSavedAccountsFromNative without explicit expectedEpoch must ignore stale response after authEpoch bump
      let resolveList!: (v: { accounts: string[]; activeUsername: string | null }) => void;
      nativeBridge.listSavedAccounts.mockImplementationOnce(
        () => new Promise((resolve) => { resolveList = resolve; }),
      );
      const syncP = (
        session as unknown as { syncSavedAccountsFromNative: () => Promise<void> }
      ).syncSavedAccountsFromNative();
      (session as unknown as { bumpAuthEpoch: () => number }).bumpAuthEpoch();
      resolveList({ accounts: ['staleUser'], activeUsername: 'staleUser' });
      await syncP;
      expect(session.getSnapshot().savedAccounts).not.toContain('staleUser');
    });

    it('v0.5.3 regressions: clears unauth username & pendingRememberCreds on 2FA drop (D-1), keeps ddos cooldown until auth (D-4), skips saved flag on Keychain reject (D-15), unwinds 收信人 prompt (D-11)', async () => {
      // D-1
      const env1 = setupNativeTestHarness({ initialStorage: { minptt_bbs_saved_user: 'alice' } });
      cleanup = env1.restore;
      const s1 = new PttBbsSession();
      await s1.connect({ forceReconnect: true });
      const p1 = s1 as unknown as {
        username: string | null;
        pendingRememberCreds: { username: string; password: string; remember: boolean } | null;
        setStatus: (s: string, m: string, e?: string | null) => void;
      };
      p1.username = 'bob';
      p1.pendingRememberCreds = { username: 'bob', password: 'secret', remember: true };
      p1.setStatus('needs_2fa', '請輸入 2FA');
      env1.controls.emitClose();
      await new Promise((r) => setTimeout(r, 10));
      expect(s1.getSnapshot().username).toBeNull();
      expect(s1.getSnapshot().effectiveUsername).toBe('alice');
      expect(p1.pendingRememberCreds).toBeNull();
      s1.disconnect(false);
      env1.restore();

      // D-4
      const now = Date.now();
      const cooldownUntil = now + 20 * 60_000;
      const env2 = setupNativeTestHarness({
        initialStorage: {
          minptt_bbs_saved_user: 'alice',
          minptt_bbs_login_cooldown_v2: JSON.stringify({
            alice: { until: cooldownUntil, hardGuardUntil: now - 1_000, reason: 'PTT DDoS' },
          }),
        },
      });
      cleanup = env2.restore;
      const s2 = new PttBbsSession();
      const loginP = s2.login('alice', 'pw', { remember: true });
      setTimeout(() => env2.controls.emitError('network timeout'), 20);
      await expect(loginP).rejects.toThrow();
      expect(s2.getSnapshot().autoLoginBlockedUntil).toBeGreaterThanOrEqual(cooldownUntil);
      s2.disconnect(false);
      env2.restore();

      // D-15
      const env3 = setupNativeTestHarness({});
      cleanup = env3.restore;
      nativeBridge.saveCredentials.mockRejectedValueOnce(new Error('Keychain locked'));
      const s3 = new PttBbsSession();
      const p3 = s3 as unknown as {
        authenticated: boolean;
        username: string | null;
        authEpoch: number;
        pendingRememberCreds: { username: string; password: string; remember: boolean } | null;
        finalizeSavedCredentials: (epoch: number) => Promise<void>;
      };
      p3.authenticated = true;
      p3.username = 'bob';
      p3.pendingRememberCreds = { username: 'bob', password: 'pw', remember: true };
      await p3.finalizeSavedCredentials(p3.authEpoch);
      expect(s3.getSnapshot().hasSavedCredentials).toBe(false);
      expect(s3.getSnapshot().savedAccounts).toEqual([]);
      s3.disconnect(false);
      env3.restore();

      // Mail compose prompt unwinds via Ctrl-C (\x03), never Ctrl-U (\x15)
      const sent: string[] = [];
      let env4!: ReturnType<typeof setupNativeTestHarness>;
      env4 = setupNativeTestHarness({
        onSend: (raw) => {
          sent.push(raw);
          if (raw === '\x03') {
            env4.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env4.restore;
      const s4 = new PttBbsSession();
      await s4.connect({ forceReconnect: true });
      (s4 as unknown as { authenticated: boolean; username: string | null }).authenticated = true;
      (s4 as unknown as { username: string | null }).username = 'alice';
      (s4 as unknown as { decoder: { setEncoding: (e: 'utf-8') => void } }).decoder.setEncoding('utf-8');
      env4.controls.emitScreen({ 0: '【 寫 信 】', 2: '收信人：' });
      await new Promise((r) => setTimeout(r, 10));
      await (s4 as unknown as { ensureMainMenu: () => Promise<void> }).ensureMainMenu();
      expect(sent).toContain('\x03');
      expect(sent).not.toContain('\x15\r');
      s4.disconnect(false);
      env4.restore();
    });

    it('v0.5.3 follow-up: ensureMainMenu avoids Ctrl-U on Favorites/any-key/partial mail reader, tryAutoLogin clears pendingRememberCreds, cancelPendingAuth preserves session, and fetchOlderMails marks shifted cache stale', async () => {
      // 1. ensureMainMenu on Favorites with 主題： / 收信人： sends KEY_LEFT, never Ctrl-U or Ctrl-C
      const favSent: string[] = [];
      let envFav!: ReturnType<typeof setupNativeTestHarness>;
      envFav = setupNativeTestHarness({
        onSend: (raw) => {
          favSent.push(raw);
          if (raw === '\x1b[D') {
            envFav.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = envFav.restore;
      const sFav = new PttBbsSession();
      await sFav.connect({ forceReconnect: true });
      const pFav = sFav as unknown as {
        authenticated: boolean;
        username: string | null;
        decoder: { setEncoding: (e: 'utf-8') => void };
        ensureMainMenu: () => Promise<void>;
      };
      pFav.authenticated = true;
      pFav.username = 'alice';
      pFav.decoder.setEncoding('utf-8');
      envFav.controls.emitScreen({
        0: '【看板列表】 批踢踢實業坊',
        2: '  編號    看  板       類別   中   文   敘   述',
        3: '    1   DSLR         攝影   ◎本月主題：街拍',
        22: '   20   Test         測試   收信人：測試板',
        23: ' 選擇看板  (←)離開  (a)增加看板  我的最愛',
      });
      await new Promise((r) => setTimeout(r, 10));
      await pFav.ensureMainMenu();
      expect(favSent).toEqual(['\x1b[D']);
      sFav.disconnect(false);
      envFav.restore();

      const keySent2: string[] = [];
      let env2!: ReturnType<typeof setupNativeTestHarness>;
      env2 = setupNativeTestHarness({
        onSend: (raw) => {
          keySent2.push(raw);
          if (raw === ' ') {
            env2.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          } else if (raw === 'q') {
            env2.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env2.restore;
      const s2 = new PttBbsSession();
      await s2.connect({ forceReconnect: true });
      const p2 = s2 as unknown as typeof pFav;
      p2.authenticated = true;
      p2.username = 'alice';
      p2.decoder.setEncoding('utf-8');
      env2.controls.emitScreen({
        0: '【站內寄信】',
        1: '收信人：nobody',
        23: '無此使用者                                  [請按任意鍵繼續]',
      });
      await new Promise((r) => setTimeout(r, 10));
      await p2.ensureMainMenu();
      expect(keySent2).toEqual([' ']);

      // 3. Partial mail reader frame (row 0 作者, row 3 主題：) sends 'q'
      keySent2.length = 0;
      env2.controls.emitScreen({ 0: ' 作者  alice (a)', 3: '主題：哈囉' });
      await new Promise((r) => setTimeout(r, 10));
      await p2.ensureMainMenu();
      expect(keySent2).toEqual(['q']);

      // 4. cancelPendingAuth while connected cancels pending switchAccount without disconnecting
      (s2 as unknown as { emit: () => void }).emit();
      let resolveCreds!: (v: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () => new Promise((r) => (resolveCreds = r)),
      );
      const switchP = s2.switchAccount('bob');
      s2.cancelPendingAuth();
      resolveCreds({ username: 'bob', password: 'pw' });
      await expect(switchP).rejects.toThrow('登入已取消');
      expect(s2.getSnapshot().accountState).toBe('connected');
      expect(s2.getSnapshot().username).toBe('alice');
      s2.disconnect(false);
      env2.restore();

      // 5. tryAutoLogin early return clears pendingRememberCreds from aborted login
      const env3 = setupNativeTestHarness({});
      cleanup = env3.restore;
      const s3 = new PttBbsSession();
      const p3 = s3 as unknown as {
        pendingRememberCreds: { username: string; password: string; remember: boolean } | null;
        tryAutoLogin: (silent: boolean) => Promise<boolean>;
      };
      p3.pendingRememberCreds = { username: 'bob', password: 'secret', remember: true };
      nativeBridge.loadCredentials.mockResolvedValueOnce({ username: null, password: null });
      nativeBridge.listSavedAccounts.mockResolvedValueOnce({ accounts: [], activeUsername: null });
      const ok = await p3.tryAutoLogin(false);
      expect(ok).toBe(false);
      expect(p3.pendingRememberCreds).toBeNull();
      s3.disconnect(false);
      env3.restore();

      // 6. fetchOlderMails marks cachedMailUpdatedAt = 0 when index shift drops newer rows
      const env4 = setupNativeTestHarness({
        onSend: (raw) => {
          if (raw === 'm\r') {
            env4.controls.emitScreen({ 0: '【電子郵件】', 5: '(R)ead 讀取信件' });
          } else if (raw === 'r\r') {
            env4.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ● 22  12/30 alice        □ 新信 A',
              4: '    21  12/30 bob          □ 新信 B',
              23: ' 郵件選單  (h)說明',
            });
          } else if (/^\d+\r$/.test(raw)) {
            env4.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ● 21  12/30 alice        □ 位移後的信 A',
              4: '    20  12/29 carol        □ 舊信 C',
              23: ' 郵件選單  (h)說明',
            });
          } else if (raw === '\x1b[D') {
            env4.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env4.restore;
      const s4 = new PttBbsSession();
      await s4.connect({ forceReconnect: true });
      const p4 = s4 as unknown as typeof pFav & {
        cachedMailList: unknown[];
        cachedMailOwner: string | null;
        cachedMailUpdatedAt: number;
      };
      p4.authenticated = true;
      p4.username = 'alice';
      p4.decoder.setEncoding('utf-8');
      p4.cachedMailOwner = 'alice';
      p4.cachedMailUpdatedAt = Date.now();
      p4.cachedMailList = [
        { index: 22, date: '12/30', author: 'alice', title: '新信 A', isUnread: false, isReplied: false, isMarked: false, isReply: false },
        { index: 21, date: '12/30', author: 'bob', title: '新信 B', isUnread: false, isReplied: false, isMarked: false, isReply: false },
      ];
      env4.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
      const older = await s4.fetchOlderMails(21);
      expect(older.map((m) => m.index)).toEqual([21, 20]);
      expect(s4.getCachedMailList().updatedAt).toBe(0);
      s4.disconnect(false);
      env4.restore();

      // 7. fetchMailDetail waits through split-packet row-23 clear + partial footer before advancing
      const enc = new TextEncoder();
      const env5 = setupNativeTestHarness({
        onSend: (raw) => {
          if (raw === 'm\r') {
            env5.controls.emitScreen({ 0: '【電子郵件】', 5: '(R)ead 讀取信件' });
          } else if (raw === 'r\r') {
            env5.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ●  1  12/30 alice        □ 長信測試',
              23: ' 郵件選單  (h)說明',
            });
          } else if (raw === '\r' || raw === '1\r') {
            env5.controls.emitScreen({
              0: ' 作者  alice (a)',
              1: ' 標題  長信測試',
              2: ' 時間  Wed Dec 30 12:00:00 2026',
              4: '第一頁內容',
              23: '  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~23 行',
            });
          } else if (raw === ' ') {
            // Packet 1: clear row 23 (simulates split redraw before replacement footer arrives)
            env5.controls.emitRaw(enc.encode('\x1b[24;1H\x1b[K'));
            // Packet 2: partial row-23 update changing 1/2 -> 2/2 while endLine is still 01~23
            setTimeout(() => {
              env5.controls.emitRaw(
                enc.encode('\x1b[24;1H  瀏覽 第 2/2 頁 ( 50%)  目前顯示: 第 01~23 行'),
              );
            }, 25);
            // Packet 3: final page 2 body + updated 24~26 (100%) footer
            setTimeout(() => {
              env5.controls.emitRaw(
                enc.encode(
                  '\x1b[1;1H\x1b[K\x1b[1;33m第二頁最後一行\x1b[m\x1b[2;1H\x1b[K--\x1b[3;1H\x1b[K\x1b[32m※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)\x1b[m\x1b[24;1H\x1b[K  瀏覽 第 2/2 頁 (100%)  目前顯示: 第 24~26 行',
                ),
              );
            }, 55);
          } else if (raw === 'q' || raw === '\x1b[D') {
            env5.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env5.restore;
      const s5 = new PttBbsSession();
      await s5.connect({ forceReconnect: true });
      const p5 = s5 as unknown as typeof pFav;
      p5.authenticated = true;
      p5.username = 'alice';
      p5.decoder.setEncoding('utf-8');
      env5.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
      const detail = await s5.fetchMailDetail(1);
      expect(detail.lines.join('\n')).toContain('第一頁內容');
      expect(detail.lines.join('\n')).toContain('第二頁最後一行');
      expect(detail.richLines).toBeDefined();
      const yellowLine = detail.richLines!.find((l) =>
        l.segments.some((seg) => seg.type === 'text' && seg.text.includes('第二頁最後一行')),
      );
      expect(yellowLine?.segments).toEqual([
        { type: 'text', text: '第二頁最後一行', colorClass: 'f3 hl' },
      ]);
      const sigLine = detail.richLines!.find((l) => l.isSignature);
      expect(sigLine?.segments).toEqual([{ type: 'text', text: '--' }]);
      const originLine = detail.richLines!.find((l) => l.isMeta);
      expect(originLine?.segments).toEqual([
        {
          type: 'text',
          text: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
          colorClass: 'f2',
        },
      ]);
      s5.disconnect(false);
      env5.restore();

      // 8. fetchMailDetail rejects instead of returning empty mail if transport drops during initial settle
      const env6 = setupNativeTestHarness({
        onSend: (raw) => {
          if (raw === 'm\r') {
            env6.controls.emitScreen({ 0: '【電子郵件】', 5: '(R)ead 讀取信件' });
          } else if (raw === 'r\r') {
            env6.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ●  1  12/30 alice        □ 斷線信測試',
              23: ' 郵件選單  (h)說明',
            });
          } else if (raw === '\r' || raw === '1\r') {
            // Partial row-0 header only, then disconnect during waitForScreenQuietSettle
            env6.controls.emitScreen({ 0: ' 作者  alice (a)' });
            setTimeout(() => env6.controls.emitClose(), 20);
          }
        },
      });
      cleanup = env6.restore;
      const s6 = new PttBbsSession();
      await s6.connect({ forceReconnect: true });
      const p6 = s6 as unknown as typeof pFav;
      p6.authenticated = true;
      p6.username = 'alice';
      p6.decoder.setEncoding('utf-8');
      env6.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
      await expect(s6.fetchMailDetail(1)).rejects.toThrow();
      s6.disconnect(false);
      env6.restore();

      // 9. fetchMailDetail page 2 -> 3 (no 作者 on row 0) survives >100ms split redraw without duplicate Space
      let spaceCount = 0;
      const env7 = setupNativeTestHarness({
        onSend: (raw) => {
          if (raw === 'm\r') {
            env7.controls.emitScreen({ 0: '【電子郵件】', 5: '(R)ead 讀取信件' });
          } else if (raw === 'r\r') {
            env7.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ●  1  12/30 alice        □ 三頁長信',
              23: ' 郵件選單  (h)說明',
            });
          } else if (raw === '\r' || raw === '1\r') {
            env7.controls.emitScreen({
              0: ' 作者  alice (a)',
              1: ' 標題  三頁長信',
              2: ' 時間  Wed Dec 30 12:00:00 2026',
              4: '第一頁',
              23: '  瀏覽 第 1/3 頁 ( 33%)  目前顯示: 第 01~23 行',
            });
          } else if (raw === ' ') {
            spaceCount += 1;
            if (spaceCount === 1) {
              env7.controls.emitScreen({
                0: '第二頁頂行',
                23: '  瀏覽 第 2/3 頁 ( 66%)  目前顯示: 第 24~46 行',
              });
            } else if (spaceCount === 2) {
              // Clear row 23 on page 2 (row 0 has no 作者); delay replacement footer by 180ms (> old 100ms settle)
              env7.controls.emitRaw(enc.encode('\x1b[24;1H\x1b[K'));
              setTimeout(() => {
                env7.controls.emitRaw(
                  enc.encode(
                    '\x1b[1;1H\x1b[K第三頁末行\x1b[24;1H\x1b[K  瀏覽 第 3/3 頁 (100%)  目前顯示: 第 47~50 行',
                  ),
                );
              }, 180);
            }
          } else if (raw === 'q' || raw === '\x1b[D') {
            env7.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env7.restore;
      const s7 = new PttBbsSession();
      await s7.connect({ forceReconnect: true });
      const p7 = s7 as unknown as typeof pFav & {
        waitForScreenUpdate: (snap: string, timeoutMs?: number) => Promise<string>;
      };
      p7.authenticated = true;
      p7.username = 'alice';
      p7.decoder.setEncoding('utf-8');
      env7.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
      const d3 = await s7.fetchMailDetail(1);
      expect(spaceCount).toBe(2);
      expect(d3.lines.join('\n')).toContain('第三頁末行');

      // 10. waitForScreenUpdate rejects on disconnect even when screen already changed before the drop
      env7.controls.emitClose();
      await expect(p7.waitForScreenUpdate('old-screen-snapshot', 500)).rejects.toThrow();
      s7.disconnect(false);
      env7.restore();

      // 11. cancelPendingAuth emits when status is already disconnected/standby while autoLoginPromise is non-null
      const env8 = setupNativeTestHarness({ initialStorage: { minptt_bbs_saved_user: 'alice' } });
      cleanup = env8.restore;
      const s8 = new PttBbsSession();
      const p8 = s8 as unknown as {
        hasSavedCredentials: boolean;
        autoLoginPromise: Promise<boolean> | null;
        emit: () => void;
      };
      p8.hasSavedCredentials = true;
      p8.autoLoginPromise = new Promise(() => {});
      p8.emit();
      expect(s8.getSnapshot().accountState).toBe('reconnecting');
      const snapStates: string[] = [];
      const unsub = s8.subscribe((snap) => snapStates.push(snap.accountState));
      s8.cancelPendingAuth();
      unsub();
      expect(s8.getSnapshot().accountState).toBe('offline_ready');
      expect(snapStates).toContain('offline_ready');
      s8.disconnect(false);
      env8.restore();

      // 12. fetchOlderMails keeps cachedMailUpdatedAt = 0 when already 0 (no shift) and clears cache on empty inbox
      const env9 = setupNativeTestHarness({
        onSend: (raw) => {
          if (raw === 'm\r') {
            env9.controls.emitScreen({ 0: '【電子郵件】', 5: '(R)ead 讀取信件' });
          } else if (raw === 'r\r') {
            env9.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ● 21  12/30 alice        □ 信 A',
              23: ' 郵件選單  (h)說明',
            });
          } else if (/^\d+\r$/.test(raw)) {
            env9.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ● 20  12/29 bob          □ 信 B',
              23: ' 郵件選單  (h)說明',
            });
          } else if (raw === '\x1b[D') {
            env9.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env9.restore;
      const s9 = new PttBbsSession();
      await s9.connect({ forceReconnect: true });
      const p9 = s9 as unknown as typeof pFav & {
        cachedMailList: unknown[];
        cachedMailOwner: string | null;
        cachedMailUpdatedAt: number;
      };
      p9.authenticated = true;
      p9.username = 'alice';
      p9.decoder.setEncoding('utf-8');
      p9.cachedMailOwner = 'alice';
      p9.cachedMailUpdatedAt = 0;
      p9.cachedMailList = [
        { index: 21, date: '12/30', author: 'alice', title: '信 A', isUnread: false, isReplied: false, isMarked: false, isReply: false },
      ];
      env9.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
      await s9.fetchOlderMails(21);
      expect(s9.getCachedMailList().updatedAt).toBe(0);
      s9.disconnect(false);
      env9.restore();
    });

    it('v0.5.3 Option A: supersedes concurrent loginSavedAccount, blocks rate_limit cooldown, guards 2FA/kick with activeLoginPromise, cancels removed pending account, and detects disjoint fetchOlderMails shrink', async () => {
      // 1. Newer loginSavedAccount('bob') supersedes earlier pending loginSavedAccount('alice')
      //    while alice's loadCredentials IPC is still unresolved, avoiding any wasted alice WS.
      let resolveAliceCreds!: (v: { username: string; password: string }) => void;
      let env1!: ReturnType<typeof setupNativeTestHarness>;
      let loginStage = 'user';
      env1 = setupNativeTestHarness({
        onSend: (raw) => {
          if (loginStage === 'user' && raw.includes(',')) {
            loginStage = 'pass';
            env1.controls.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (loginStage === 'pass') {
            loginStage = 'main';
            env1.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env1.restore;
      nativeBridge.vaultAccounts = [
        { username: 'alice', password: 'pwA' },
        { username: 'bob', password: 'pwB' },
      ];
      nativeBridge.loadCredentials.mockImplementation(async (opts?: { username?: string }) => {
        if (opts?.username === 'alice') {
          return new Promise<{ username: string; password: string }>((resolve) => {
            resolveAliceCreds = resolve;
          });
        }
        return { username: 'bob', password: 'pwB' };
      });
      const s1 = new PttBbsSession();
      const aliceLoginP = s1.loginSavedAccount('alice');
      const bobLoginP = s1.loginSavedAccount('bob');
      resolveAliceCreds({ username: 'alice', password: 'pwA' });
      await expect(aliceLoginP).rejects.toThrow('登入已取消');
      await bobLoginP;
      expect(s1.getSnapshot().username).toBe('bob');
      expect(nativeBridge.wsConnect).toHaveBeenCalledTimes(1);
      s1.disconnect(false);
      env1.restore();

      // 2. assertNotInDdosCooldown blocks loginSavedAccount when a rate_limit cooldown is active
      const now = Date.now();
      const env2 = setupNativeTestHarness({
        initialStorage: {
          minptt_bbs_saved_user: 'alice',
          minptt_bbs_login_cooldown_v2: JSON.stringify({
            alice: {
              until: now + 5 * 60_000,
              hardGuardUntil: 0,
              reason: '登入太頻繁，請稍候再試',
              kind: 'rate_limit',
            },
          }),
        },
      });
      cleanup = env2.restore;
      const s2 = new PttBbsSession();
      await expect(s2.loginSavedAccount('alice')).rejects.toThrow('登入太頻繁');
      expect(nativeBridge.loadCredentials).not.toHaveBeenCalled();
      s2.disconnect(false);
      env2.restore();

      // 3. respondKickDuplicate & submit2faCode hold activeLoginPromise so concurrent tryAutoLogin yields
      let env3!: ReturnType<typeof setupNativeTestHarness>;
      env3 = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'alice' },
        onSend: (raw) => {
          if (raw === 'n\r') {
            setTimeout(() => {
              env3.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
            }, 35);
          }
        },
      });
      cleanup = env3.restore;
      const s3 = new PttBbsSession();
      await s3.connect({ forceReconnect: true });
      const p3 = s3 as unknown as {
        username: string | null;
        status: string;
        decoder: { setEncoding: (e: 'utf-8') => void };
        setStatus: (s: string, m: string) => void;
      };
      p3.username = 'alice';
      p3.decoder.setEncoding('utf-8');
      p3.setStatus('needs_kick_confirm', '是否剔除其他重複登入？');
      const wsBeforeKick = nativeBridge.wsConnect.mock.calls.length;
      const kickP = s3.respondKickDuplicate(false);
      // Concurrent tryAutoLogin while kick response is awaiting PTT must yield without opening a new WS
      const autoDuringKick = await s3.tryAutoLogin(true);
      await kickP;
      expect(autoDuringKick).toBe(true);
      expect(s3.getSnapshot().accountState).toBe('connected');
      expect(nativeBridge.wsConnect.mock.calls.length).toBe(wsBeforeKick);

      // Same activeLoginPromise protection for submit2faCode
      let env3b!: ReturnType<typeof setupNativeTestHarness>;
      env3b = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'alice' },
        onSend: (raw) => {
          if (raw === '123456\r') {
            setTimeout(() => {
              env3b.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
            }, 35);
          }
        },
      });
      cleanup = env3b.restore;
      const s3b = new PttBbsSession();
      await s3b.connect({ forceReconnect: true });
      const p3b = s3b as unknown as typeof p3;
      p3b.username = 'alice';
      p3b.decoder.setEncoding('utf-8');
      p3b.setStatus('needs_2fa', '請輸入兩步驟驗證碼');
      const wsBefore2fa = nativeBridge.wsConnect.mock.calls.length;
      const twoFaP = s3b.submit2faCode('123456');
      const autoDuring2fa = await s3b.tryAutoLogin(true);
      await twoFaP;
      expect(autoDuring2fa).toBe(true);
      expect(s3b.getSnapshot().accountState).toBe('connected');
      expect(nativeBridge.wsConnect.mock.calls.length).toBe(wsBefore2fa);
      s3.disconnect(false);
      s3b.disconnect(false);
      env3.restore();
      env3b.restore();

      // 4. removeSavedAccount('bob') cancels an in-flight switch to bob without dropping active alice
      let resolveBobCreds!: (v: { username: string; password: string }) => void;
      const env4 = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'alice' },
      });
      cleanup = env4.restore;
      nativeBridge.vaultAccounts = [
        { username: 'alice', password: 'pwA' },
        { username: 'bob', password: 'pwB' },
      ];
      nativeBridge.activeUsername = 'alice';
      nativeBridge.loadCredentials.mockImplementationOnce(
        () =>
          new Promise<{ username: string; password: string }>((resolve) => {
            resolveBobCreds = resolve;
          }),
      );
      const s4 = new PttBbsSession();
      await s4.connect({ forceReconnect: true });
      const p4 = s4 as unknown as {
        authenticated: boolean;
        username: string | null;
        savedAccounts: string[];
      };
      p4.authenticated = true;
      p4.username = 'alice';
      p4.savedAccounts = ['alice', 'bob'];
      const pendingBobSwitch = s4.loginSavedAccount('bob');
      await s4.removeSavedAccount('bob');
      resolveBobCreds({ username: 'bob', password: 'pwB' });
      await expect(pendingBobSwitch).rejects.toThrow('登入已取消');
      expect(s4.getSnapshot().username).toBe('alice');
      expect(s4.getSnapshot().isAuthenticated).toBe(true);
      expect(s4.getSnapshot().savedAccounts).toEqual(['alice']);
      s4.disconnect(false);
      env4.restore();

      // 5. fetchOlderMails detects disjoint inbox shrink (maxSeenIndex < target with zero overlap)
      //    and clears stale cachedMailDetails & cachedMailUpdatedAt
      let env5!: ReturnType<typeof setupNativeTestHarness>;
      env5 = setupNativeTestHarness({
        onSend: (raw) => {
          if (raw === 'm\r') {
            env5.controls.emitScreen({ 0: '【電子郵件】', 5: '(R)ead 讀取信件' });
          } else if (raw === 'r\r') {
            env5.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ●  4  12/30 carol        □ 舊信 4',
              4: '     3  12/29 dave         □ 舊信 3',
              23: ' 郵件選單  (h)說明',
            });
          } else if (/^\d+\r$/.test(raw)) {
            // pttbbs clamps jump target=10 down to inbox max=4 (zero overlap with cached 20..21!)
            env5.controls.emitScreen({
              0: '【郵件選單】',
              2: '  編號    日 期  作  者       信  件  標  題',
              3: '  ●  4  12/30 carol        □ 舊信 4',
              4: '     3  12/29 dave         □ 舊信 3',
              23: ' 郵件選單  (h)說明',
            });
          } else if (raw === '\x1b[D') {
            env5.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
          }
        },
      });
      cleanup = env5.restore;
      const s5 = new PttBbsSession();
      await s5.connect({ forceReconnect: true });
      const p5 = s5 as unknown as {
        authenticated: boolean;
        username: string | null;
        decoder: { setEncoding: (e: 'utf-8') => void };
        cachedMailOwner: string | null;
        cachedMailUpdatedAt: number;
        cachedMailList: Array<Record<string, unknown>>;
        cachedMailDetails: Map<number, Record<string, unknown>>;
      };
      p5.authenticated = true;
      p5.username = 'alice';
      p5.decoder.setEncoding('utf-8');
      p5.cachedMailOwner = 'alice';
      p5.cachedMailUpdatedAt = Date.now();
      p5.cachedMailList = [
        { index: 21, date: '12/30', author: 'alice', title: '舊快取 21', isUnread: false, isReplied: false, isMarked: false, isReply: false },
        { index: 20, date: '12/30', author: 'bob', title: '舊快取 20', isUnread: false, isReplied: false, isMarked: false, isReply: false },
      ];
      p5.cachedMailDetails.set(21, { index: 21, author: 'alice', title: '舊快取 21', date: '12/30', lines: ['stale'] });
      env5.controls.emitScreen({ 0: '【主功能表】', 5: '(F)avorite', 6: '(M)ail' });
      const olderShrunk = await s5.fetchOlderMails(20);
      expect(olderShrunk.map((m) => m.index)).toEqual([4, 3]);
      expect(s5.getCachedMailDetail(21)).toBeNull();
      expect(s5.getCachedMailList().updatedAt).toBe(0);
      s5.disconnect(false);
      env5.restore();

      // 6. loginSavedAccount aborting an unauthenticated login then failing loadCredentials
      //    returns cleanly to standby/disconnected instead of wedging in reconnecting/logging_in
      const env6 = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'alice' },
      });
      cleanup = env6.restore;
      nativeBridge.loadCredentials.mockResolvedValueOnce({ username: null, password: null });
      const s6 = new PttBbsSession();
      const p6 = s6 as unknown as {
        authenticated: boolean;
        username: string | null;
        autoLoginPromise: Promise<boolean> | null;
        pendingRememberCreds: { username: string; password: string; remember: boolean } | null;
        setStatus: (s: string, m: string) => void;
      };
      p6.authenticated = false;
      p6.username = 'alice';
      p6.autoLoginPromise = new Promise(() => {});
      p6.pendingRememberCreds = { username: 'alice', password: 'pw', remember: true };
      p6.setStatus('logging_in', '登入中...');
      await expect(s6.loginSavedAccount('bob')).rejects.toThrow('找不到該帳號的已儲存密碼');
      expect(s6.getSnapshot()).toMatchObject({
        status: 'disconnected',
        accountState: 'offline_ready',
        isReconnecting: false,
        username: null,
        savedUsername: 'alice',
      });
      expect(p6.pendingRememberCreds).toBeNull();
      s6.disconnect(false);
      env6.restore();

      // 7. removeSavedAccount('bob') during unauthenticated post-password/2FA login for bob
      //    cancels bob's pending login while preserving alice's standby savedUsername!
      const env7 = setupNativeTestHarness({
        initialStorage: { minptt_bbs_saved_user: 'alice' },
      });
      cleanup = env7.restore;
      const s7 = new PttBbsSession();
      await s7.connect({ forceReconnect: true });
      const p7 = s7 as unknown as {
        authenticated: boolean;
        username: string | null;
        savedAccounts: string[];
        setStatus: (s: string, m: string) => void;
      };
      p7.authenticated = false;
      p7.username = 'bob';
      p7.savedAccounts = ['alice', 'bob'];
      p7.setStatus('needs_2fa', '請輸入兩步驟驗證碼');
      await s7.removeSavedAccount('bob');
      expect(s7.getSnapshot()).toMatchObject({
        status: 'disconnected',
        accountState: 'offline_ready',
        username: null,
        savedUsername: 'alice',
        hasSavedCredentials: true,
        savedAccounts: ['alice'],
      });
      s7.disconnect(false);
      env7.restore();
    });

    it('detects Big5 wrong-password, locked account, and reverted login prompt immediately after UTF-8 switch (Issue #39)', async () => {
      vi.useFakeTimers();
      try {
        const big5WrongPass = new Uint8Array([
          0x1b, 0x5b, 0x32, 0x32, 0x3b, 0x31, 0x48,
          0xb1, 0x4b, 0xbd, 0x58, 0xa4, 0xa3, 0xb9, 0xef, 0xa9, 0xce, 0xb5, 0x4c,
          0xa6, 0xb9, 0xb1, 0x62, 0xb8, 0xb9, 0xa1, 0x43, 0xbd, 0xd0, 0xc0, 0xcb,
          0xac, 0x64, 0xa4, 0x6a, 0xa4, 0x70, 0xbc, 0x67, 0xa4, 0xce, 0xa6, 0xb3,
          0xb5, 0x4c, 0xbf, 0xe9, 0xa4, 0x4a, 0xbf, 0xf9, 0xbb, 0x7e, 0xa1, 0x43,
        ]);
        const big5Locked = new Uint8Array([
          0x1b, 0x5b, 0x32, 0x32, 0x3b, 0x31, 0x48,
          0xb1, 0x4b, 0xbd, 0x58, 0xbf, 0xf9, 0xbb, 0x7e, 0xa6, 0xb8, 0xbc, 0xc6,
          0xb9, 0x4c, 0xa6, 0x68, 0xa1, 0x41, 0xb1, 0x62, 0xb8, 0xb9, 0xbc, 0xc8,
          0xae, 0xc9, 0xc2, 0xea, 0xa9, 0x77, 0xa1, 0x41, 0xbd, 0xd0, 0xb5, 0x79,
          0xab, 0xe1, 0xa6, 0x41, 0xb8, 0xd5, 0xa1, 0x43,
        ]);
        const big5RevertedPrompt = new Uint8Array([
          0x1b, 0x5b, 0x32, 0x4a, 0x1b, 0x5b, 0x32, 0x30, 0x3b, 0x31, 0x48,
          0xbd, 0xd0, 0xbf, 0xe9, 0xa4, 0x4a, 0xa5, 0x4e, 0xb8, 0xb9, 0xa1, 0x41,
          0xa9, 0xce, 0xa5, 0x48, 0x20, 0x6e, 0x65, 0x77, 0x20, 0xb5, 0xf9, 0xa5,
          0x55, 0x3a, 0x20,
        ]);

        let responseKind: 'wrong_pass' | 'locked' | 'reverted' | 'split_utf8_ok' = 'wrong_pass';
        const env = setupNativeTestHarness({
          initialStorage: {
            minptt_bbs_saved_user: 'demo',
            minptt_bbs_saved_accounts: JSON.stringify(['demo']),
          },
          onSend: (text, c) => {
            if (text.includes(',')) {
              // Switches decoder to UTF-8 while keeping row-20 username echo
              c.emitScreen({
                20: '請輸入代號，或以 new 註冊: demo,',
                21: '請輸入您的密碼：',
              });
              return;
            }
            if (responseKind === 'wrong_pass') c.emitRaw(big5WrongPass);
            else if (responseKind === 'locked') c.emitRaw(big5Locked);
            else if (responseKind === 'reverted') c.emitRaw(big5RevertedPrompt);
            else {
              const okBytes = new TextEncoder().encode(
                '\x1b[2J\x1b[1;1H【主功能表】\x1b[15;1H(F)avorite\x1b[24;1H主選單',
              );
              c.emitRaw(okBytes.subarray(0, 12));
              setTimeout(() => c.emitRaw(okBytes.subarray(12)), 20);
            }
          },
        });
        cleanup = env.restore;
        nativeBridge.vaultAccounts = [{ username: 'demo', password: 'saved' }];
        nativeBridge.activeUsername = 'demo';

        const session = new PttBbsSession();

        // 1. Big5 wrong password fails within 200ms (NOT 9,000ms timeout!) and preserves manual saved creds
        responseKind = 'wrong_pass';
        const p1 = session.login('demo', 'bad', { remember: true }).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(200);
        expect((await p1 as Error).message).toBe('密碼不對');
        expect(nativeBridge.clearCredentials).not.toHaveBeenCalled();

        // 2. Big5 account-locked fails immediately without deleting saved creds
        responseKind = 'locked';
        const p2 = session.loginSavedAccount('demo').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(200);
        expect((await p2 as Error).message).toContain('密碼錯誤次數過多');
        expect(nativeBridge.clearCredentials).not.toHaveBeenCalled();

        // 3. Big5 reverted blank login prompt fails immediately as 密碼不對
        responseKind = 'reverted';
        const p3 = session.login('demo', 'bad', { remember: false }).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(200);
        expect((await p3 as Error).message).toBe('密碼不對');

        // 4. Split-chunk valid UTF-8 main menu stays UTF-8 and completes login cleanly
        responseKind = 'split_utf8_ok';
        const p4 = session.login('demo', 'good', { remember: true });
        await vi.advanceTimersByTimeAsync(300);
        await p4;
        expect(session.getSnapshot().accountState).toBe('connected');
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('skips KEY_HOME/2.5s wait on empty-folder marker, handles split TCP packets on enter/exit, and parses D-tagged folders with custom cursor (Issue #38)', async () => {
      vi.useFakeTimers();
      try {
        let stage: 'login_user' | 'login_pass' | 'main' | 'root' | 'empty_sub' | 'split_sub' = 'login_user';
        let cursor = 0;
        const sent: string[] = [];
        const rootHeader = {
          0: '【看板列表】                     批踢踢實業坊',
          2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
          23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
        };
        const renderRoot = (): Record<number, string> => ({
          ...rootHeader,
          3: `${cursor === 0 ? '◆' : ' '}     1 D MyFavFolder  目錄 □待整理`,
          4: `${cursor === 1 ? '◆' : ' '}     2   MyFavFolder  目錄 □分包目錄`,
        });

        const env = installMockWs((text, ws) => {
          sent.push(text);
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 'f\r') {
            stage = 'root';
            cursor = 0;
            ws.emitScreen(renderRoot());
          } else if (stage === 'root') {
            if (text === '2\r') {
              cursor = 1;
              ws.emitScreen(renderRoot());
            } else if (text === '1\r') {
              cursor = 0;
              ws.emitScreen(renderRoot());
            } else if (text === '\r' && cursor === 0) {
              stage = 'empty_sub';
              ws.emitScreen({
                ...rootHeader,
                3: '          --- 空目錄，請按 a 新增或用 y 列出全部看板後按 z 增刪 ---',
              });
            } else if (text === '\r' && cursor === 1) {
              stage = 'split_sub';
              // Packet 1 overwrites only row 3 (leaving row 4 stale temporarily)
              ws.emitPatch({ 3: '◆     1 ˇ AlphaBoard   綜合 ◎子板1' });
              setTimeout(() => {
                ws.emitPatch({ 4: '      2 ˇ BetaBoard    綜合 ◎子板2' });
              }, 20);
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'empty_sub' && text.includes('\x1b[D')) {
            stage = 'root';
            ws.emitScreen(renderRoot());
          } else if (stage === 'split_sub' && text.includes('\x1b[D')) {
            stage = 'root';
            // Exit also arrives in 2 incremental packets
            ws.emitPatch({ 3: renderRoot()[3] });
            setTimeout(() => ws.emitPatch({ 4: renderRoot()[4] }), 20);
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        const treeP = session.fetchFavoriteTree({ force: true });
        // Far below the 2,500ms KEY_HOME timeout!
        await vi.advanceTimersByTimeAsync(600);
        const res = await treeP;

        expect(sent).not.toContain('\x1b[1~');
        expect(res.boards).toEqual(['AlphaBoard', 'BetaBoard']);
        expect(res.tree).toEqual([
          { kind: 'folder', title: '待整理', pttIndex: 1, items: [] },
          {
            kind: 'folder',
            title: '分包目錄',
            pttIndex: 2,
            items: [
              { kind: 'board', board: 'AlphaBoard', pttIndex: 1 },
              { kind: 'board', board: 'BetaBoard', pttIndex: 2 },
            ],
          },
        ]);
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('schedules fresh fetch on force:true, toggles c count mode back to 編號, handles 2s add echo & duplicate/full vmsg, and rejects empty move redraw (Issue #19)', async () => {
      vi.useFakeTimers();
      try {
        let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'sub' | 'add' | 'move' | 'vmsg' = 'login_user';
        let favEntries = 0;
        let serverBoards = ['OldBoard', 'SecondBoard'];
        let inCountMode = true;
        let hasFolder = true;
        let cursor = 0;
        let addMode: 'slow_ok' | 'dup' | 'full' = 'slow_ok';
        let addBuf = '';
        let sentCountToggle = 0;
        let sentEmptyRedrawOnce = false;

        const renderFav = (): Record<number, string> => {
          const s: Record<number, string> = {
            0: '【看板列表】                     批踢踢實業坊',
            2: inCountMode
              ? '   總數   看  板       類別   中   文   敘   述                 … 板   主'
              : '   編號   看  板       類別   中   文   敘   述                 … 板   主',
            23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
          };
          const rows: Array<{ isFolder?: boolean; name: string }> = [
            ...(hasFolder ? [{ isFolder: true, name: '投資' }] : []),
            ...serverBoards.map((name) => ({ name })),
          ];
          rows.forEach((r, idx) => {
            const cur = idx === cursor ? '●' : ' ';
            const num = inCountMode ? (r.isFolder ? '   ' : 'HOT') : String(idx + 1).padStart(3, ' ');
            s[3 + idx] = r.isFolder
              ? `${cur}  ${num}   MyFavFolder  目錄 □${r.name}`
              : `${cur}  ${num} ˇ ${r.name.padEnd(12, ' ')} 綜合 ◎說明`;
          });
          return s;
        };

        const env = installMockWs((text, ws) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 'f\r') {
            favEntries++;
            stage = 'fav';
            cursor = 0;
            const delayMs = favEntries === 1 ? 150 : 10;
            setTimeout(() => ws.emitScreen(renderFav()), delayMs);
          } else if (stage === 'fav') {
            if (text === 'c') {
              sentCountToggle++;
              inCountMode = !inCountMode;
              ws.emitScreen(renderFav());
            } else if (/^\d+\r$/.test(text)) {
              cursor = parseInt(text, 10) - 1;
              ws.emitScreen(renderFav());
            } else if (text === '$') {
              cursor = (hasFolder ? 1 : 0) + serverBoards.length - 1;
              ws.emitScreen(renderFav());
            } else if (text === '\r' && hasFolder && cursor === 0) {
              stage = 'sub';
              ws.emitScreen({
                0: '【看板列表】                     批踢踢實業坊',
                2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
                3: '●    1 ˇ Stock        學術 ◎股票',
                23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
              });
            } else if (text === 'a') {
              stage = 'add';
              addBuf = '';
              ws.emitScreen({
                ...renderFav(),
                0: '【 增加我的最愛 】',
                1: '請輸入欲加入的看板名稱(按空白鍵自動搜尋)：',
              });
            } else if (text === 'M') {
              stage = 'move';
              ws.emitScreen({ ...renderFav(), 22: '請輸入新次序:' });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'sub' && text.includes('\x1b[D')) {
            stage = 'fav';
            ws.emitScreen(renderFav());
          } else if (stage === 'add') {
            if (text === '\r') {
              if (addMode === 'dup') {
                stage = 'vmsg';
                ws.emitScreen({
                  ...renderFav(),
                  23: ' ◆ 已經在我的最愛裡了, 取消關鍵字就能看到囉                   [按任意鍵繼續]',
                });
              } else if (addMode === 'full') {
                stage = 'vmsg';
                ws.emitScreen({
                  ...renderFav(),
                  23: ' ◆ 你的最愛太多了啦 真花心                                    [按任意鍵繼續]',
                });
              } else {
                serverBoards = [...serverBoards, addBuf];
                cursor = (hasFolder ? 1 : 0) + serverBoards.length - 1;
                stage = 'fav';
                ws.emitScreen(renderFav());
              }
            } else {
              addBuf = text;
              const echoDelay = addMode === 'slow_ok' ? 1_200 : 10;
              setTimeout(() => {
                ws.emitScreen({
                  ...renderFav(),
                  0: '【 增加我的最愛 】',
                  1: `請輸入欲加入的看板名稱(按空白鍵自動搜尋)：${addBuf}`,
                });
              }, echoDelay);
            }
          } else if (stage === 'vmsg' && text === ' ') {
            stage = 'fav';
            ws.emitScreen(renderFav());
          } else if (stage === 'move') {
            const dest = parseInt(text.trim(), 10) - 1;
            const offset = hasFolder ? 1 : 0;
            const [moved] = serverBoards.splice(cursor - offset, 1);
            serverBoards.splice(dest - offset, 0, moved);
            cursor = dest;
            stage = 'fav';
            if (!sentEmptyRedrawOnce) {
              sentEmptyRedrawOnce = true;
              // Emit empty-rows redraw first; moveFavoriteBoard must NOT resolve until rows arrive
              ws.emitScreen({
                0: '【看板列表】                     批踢踢實業坊',
                2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
                23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
              });
              setTimeout(() => ws.emitScreen(renderFav()), 30);
            } else {
              ws.emitScreen(renderFav());
            }
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        // 1. Concurrent force:false + force:true schedules 2 traversals; c-mode toggles back to 編號 & scans folder
        const pFirst = session.fetchFavoriteTree();
        await vi.advanceTimersByTimeAsync(200); // first traversal finishes with OldBoard after toggling 'c'
        serverBoards = ['NewBoard', 'SecondBoard'];
        const pForced = session.fetchFavoriteTree({ force: true });
        await vi.advanceTimersByTimeAsync(1_000);
        const [firstRes, forcedRes] = await Promise.all([pFirst, pForced]);
        expect(favEntries).toBe(2);
        expect(sentCountToggle).toBe(1);
        expect(firstRes.boards).toEqual(['Stock', 'OldBoard', 'SecondBoard']);
        expect(forcedRes.boards).toEqual(['Stock', 'NewBoard', 'SecondBoard']);

        // 2. Also verify simultaneous force:false + force:true BEFORE first completes runs 2 separate fetches
        hasFolder = false;
        serverBoards = ['Stage1'];
        (session as unknown as { clearFavoritesCache: () => void }).clearFavoritesCache();
        const simA = session.fetchFavorites();
        const simB = session.fetchFavorites({ force: true });
        await vi.advanceTimersByTimeAsync(500);
        await Promise.all([simA, simB]);
        expect(favEntries).toBe(4);

        // 3. addFavoriteBoard waits past 700ms for a 1,200ms echo (2,000ms budget)
        addMode = 'slow_ok';
        const addP = session.addFavoriteBoard('SlowBoard');
        await vi.advanceTimersByTimeAsync(2_500);
        await addP;
        expect(serverBoards).toContain('SlowBoard');

        // 4. addFavoriteBoard recognizes duplicate & full vmsg banners
        addMode = 'dup';
        const dupP = session.addFavoriteBoard('SlowBoard').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(1_000);
        expect((await dupP as Error).message).toContain('已經在我的最愛中');

        addMode = 'full';
        const fullP = session.addFavoriteBoard('Overflow').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(1_000);
        expect((await fullP as Error).message).toContain('已滿');

        // 5. moveFavoriteBoard does not resolve prematurely on an empty redraw
        const moveP = session.moveFavoriteBoard('SlowBoard', 0);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await moveP).toEqual(['SlowBoard', 'Stage1']);
        expect(stage).toBe('main');

        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('Wave 3 Track 1 BBS protocol & state-machine regressions', () => {
    it('BBS-4: ignores stale/spoofed Q screens on timeout in postArticle capture, locateRecentArticleAtBottomViaQ, and fetchArticleRatingDetails', async () => {
      vi.useFakeTimers();
      try {
        const { articleIdToAid } = await import('../../shared/aid');
        const freshSpoofAid = articleIdToAid(`M.${Math.floor(Date.now() / 1000)}.A.001`)!;
        let stage = 'login_user';
        let qMode: 'timeout' | 'valid' = 'timeout';
        let aidNotFound = false;
        let qCount = 0;
        const rows = [10, 11, 12, 18];
        let cursorPos = 3;
        const renderSpoofBoard = (): Record<number, string> => {
          const cur = (idx: number) => (cursorPos === idx ? '●' : ' ');
          return {
            ...BOARD_LIST_SCREEN,
            10: `${cur(0)}  701    12/27 troll        □ [閒聊] 文章代碼(AID): ${freshSpoofAid}`,
            11: `${cur(1)}  702    12/27 troll        □ ┌─────────────────────────────────────┐`,
            12: `${cur(2)}  703    12/27 troll        □ │ 文章代碼(AID): ${freshSpoofAid} (Test) [ptt.cc]`,
            18: `${cur(3)}  707    12/27 demo         □ [測試] Fresh`,
          };
        };
        const env = installMockWs((text, ws) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 's') {
            stage = 'select_board';
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          } else if (stage === 'select_board' && text === 'Test\r') {
            stage = 'board';
            cursorPos = 3;
            ws.emitScreen(renderSpoofBoard());
          } else if (stage === 'board') {
            if (text === '$') {
              cursorPos = 3;
              ws.emitScreen(renderSpoofBoard());
            } else if (/^k+$/.test(text)) {
              const targetRow = rows[cursorPos] - text.length;
              const nextIdx = rows.findIndex((r) => r >= targetRow);
              cursorPos = nextIdx >= 0 ? Math.min(cursorPos - 1, nextIdx) : 0;
              cursorPos = Math.max(0, cursorPos);
              ws.emitScreen(renderSpoofBoard());
            } else if (/^j+$/.test(text)) {
              cursorPos = Math.min(rows.length - 1, cursorPos + 1);
              ws.emitScreen(renderSpoofBoard());
            } else if (text === '\x10') {
              stage = 'post_form';
              ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
            } else if (text.startsWith('#')) {
              if (aidNotFound) {
                stage = 'aid_err';
                ws.emitScreen({
                  ...renderSpoofBoard(),
                  21: '',
                  22: '找不到這個文章代碼(AID)，可能是文章已消失，或是你找錯看板了',
                  23: '請按任意鍵繼續',
                });
              } else {
                ws.emitScreen({ ...renderSpoofBoard(), 23: `搜尋文章代碼(AID): ${text.trim()}` });
                setTimeout(() => ws.emitScreen(renderSpoofBoard()), 5);
              }
            } else if (text === 'Q') {
              qCount++;
              if (qMode === 'valid') {
                setTimeout(() => {
                  stage = 'q_info';
                  ws.emitScreen({
                    ...renderSpoofBoard(),
                    13: '┌─────────────────────────────────────┐',
                    14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Fresh                │',
                    15: '│ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html        │',
                    16: '│ 價值:0 Ptt幣  留言:2  推:5  噓:1                                     │',
                    17: '└─────────────────────────────────────┘',
                    23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
                  });
                }, 40);
              }
              // qMode === 'timeout': intentionally send zero bytes so screenRevision stays unchanged
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'aid_err' && text === ' ') {
            stage = 'board';
            ws.emitScreen(renderSpoofBoard());
          } else if (stage === 'post_form' && text.endsWith('\r')) {
            stage = 'vedit';
            ws.emitScreen({ 23: ' 編輯文章  (^X)存檔  ║插入│aipr║  1:  1' });
          } else if (stage === 'vedit' && text === '\x18') {
            stage = 'save';
            ws.emitScreen({ 0: '【檔案處理】', 1: '[S/V]儲存' });
          } else if (stage === 'save' && text === 's\r') {
            stage = 'board';
            ws.emitScreen(renderSpoofBoard());
          } else if (stage === 'q_info') {
            if (text === 'V') {
              stage = 'rate_vmsg';
              ws.emitScreen({ ...renderSpoofBoard(), 23: '此文章尚無評分紀錄' });
            } else if (text === ' ' || text.includes('\x1b[D')) {
              stage = 'board';
              ws.emitScreen(renderSpoofBoard());
            }
          } else if (stage === 'rate_vmsg' && text === ' ') {
            stage = 'q_info';
            ws.emitScreen({ ...renderSpoofBoard(), 23: ' 文章資訊' });
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;

        // 1. Q timeout during captureLatestPublishedMeta returns {} (never freshSpoofAid from troll title)
        const pubP = session.postArticle({ board: 'Test', title: '[測試] Fresh', body: 'hi' });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(await pubP).toEqual({});

        // 2. locateRecentArticleAtBottomViaQ runs for fresh AID and rejects when Q times out
        aidNotFound = true;
        qCount = 0;
        const locateErrP = session
          .deleteArticle('Test', freshSpoofAid)
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(25_000);
        expect(((await locateErrP) as Error).message).toContain('找不到文章代碼');
        expect(qCount).toBeGreaterThanOrEqual(1);

        // 3. fetchArticleRatingDetails waits for a fresh screenRevision after Q and parses the real box
        aidNotFound = false;
        qMode = 'valid';
        const ratingP = session.fetchArticleRatingDetails('Test', '#1Kd-77xF');
        await vi.advanceTimersByTimeAsync(15_000);
        expect((await ratingP).summary).toEqual({
          upvotes: 5,
          downvotes: 1,
          score: 4,
          commentCount: 2,
        });
        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('BBS-5: walks ask_tmpbuf(2) slots 0-9 safely, ignores spoofed draft rows 3..20, and aborts without discarding when all 10 slots are full', async () => {
      vi.useFakeTimers();
      try {
        const occupied = new Set<number>([0, 1]);
        const savedDraft = new Map<number, string>();
        let stage = 'login_user';
        let selectedSlot = 0;
        const sent: string[] = [];

        const emitRestorePrompt = (ws: FakePttWebSocket, withPromptLine: boolean) => {
          const s: Record<number, string> = {
            0: '【編輯器自動復原】                                   批踢踢實業坊',
            3: '== 以下為未完成的文章部份內容 ==',
            5: '【主功能表】 (F)avorite (M)ail 離開，再見',
            6: '密碼不對 DDoS/BOT 請按任意鍵繼續',
          };
          if (withPromptLine) {
            s[1] = '您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S] ';
          }
          ws.emitScreen(s);
        };

        const env = installMockWs((text, ws) => {
          sent.push(text);
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'restore_split';
            // Split packet: vs_hdr + spoofed draft rows arrive before row-1 getdata()
            emitRestorePrompt(ws, false);
            setTimeout(() => {
              stage = 'restore';
              emitRestorePrompt(ws, true);
            }, 60);
          } else if (stage === 'restore' && text === 's\r') {
            stage = 'ask_tmpbuf';
            ws.emitScreen({
              0: '【編輯器自動復原】                                   批踢踢實業坊',
              1: '您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S] s',
              2: `請選擇暫存檔 (0-9)[${selectedSlot}]: `,
              3: '== 以下為未完成的文章部份內容 ==',
              5: '【主功能表】 (F)avorite 請按任意鍵繼續',
            });
          } else if (stage === 'ask_tmpbuf' && /^[0-9]\r$/.test(text)) {
            selectedSlot = parseInt(text[0], 10);
            if (occupied.has(selectedSlot)) {
              stage = 'overwrite';
              ws.emitScreen({
                0: '【暫存檔已有內容】                                   批踢踢實業坊',
                1: '選定暫存檔已有下列內容，確定要覆蓋掉它？ [y/N] ',
                2: '== 以下為暫存檔部份內容 ==',
                4: '您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S]',
                5: '【主功能表】 (F)avorite',
              });
            } else {
              savedDraft.set(selectedSlot, 'my draft');
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'overwrite' && text === 'n\r') {
            stage = 'restore';
            emitRestorePrompt(ws, true);
          }
        });
        cleanup = env.restore;

        // 1. Slots 0 & 1 occupied, slot 2 free -> saves into slot 2 without overwriting or stalling
        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(3_000);
        await loginP;
        expect(session.getSnapshot().isAuthenticated).toBe(true);
        expect(savedDraft.get(2)).toBe('my draft');
        expect(sent).not.toContain('q\r');
        expect(sent).not.toContain('y\r');
        expect(sent.filter((c) => /^[0-9]\r$/.test(c))).toEqual(['0\r', '1\r', '2\r']);
        session.disconnect(false);

        // 2. All 10 slots 0..9 occupied -> aborts cleanly with clear message, never sends q\r or y\r
        for (let i = 0; i <= 9; i++) occupied.add(i);
        savedDraft.clear();
        sent.length = 0;
        stage = 'login_user';
        selectedSlot = 0;
        const fullSession = new PttBbsSession();
        const fullErrP = fullSession
          .login('demo', 'secret', { remember: false })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(((await fullErrP) as Error).message).toContain('暫存檔 0-9');
        expect(sent).not.toContain('q\r');
        expect(sent).not.toContain('y\r');
        expect(sent.filter((c) => /^[0-9]\r$/.test(c))).toEqual([
          '0\r',
          '1\r',
          '2\r',
          '3\r',
          '4\r',
          '5\r',
          '6\r',
          '7\r',
          '8\r',
          '9\r',
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('BBS-6: preserves DDoS/BOT cooldown + 60s hard guard and 帳號系統維護中 when socket closes during post-password settle', async () => {
      vi.useFakeTimers();
      try {
        let stage = 'login_user';
        let mode: 'ddos' | 'maint' = 'ddos';
        let connectCount = 0;

        const env = installMockWs((text, ws) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            if (mode === 'ddos') {
              ws.emitScreen({
                10: '[PTT DDoS/BOT 偵測系統] 疑似不當連續登入，暫停連線，約 20 分鐘後恢復',
              });
            } else {
              ws.emitScreen({ 10: '帳號系統維護中，暫時無法登入，請稍後再試' });
            }
            // Close inside waitForScreenUpdate's 65ms settle window
            setTimeout(() => ws.close(), 10);
          }
        });
        const storage = new Map<string, string>([['minptt_analytics_opt_out', '1']]);
        (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage = {
          getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
          setItem: (k: string, v: string) => {
            storage.set(k, String(v));
          },
          removeItem: (k: string) => {
            storage.delete(k);
          },
          clear: () => {
            storage.clear();
          },
          key: () => null,
          length: 0,
        };
        const OrigMockWs = globalThis.WebSocket;
        globalThis.WebSocket = class extends OrigMockWs {
          constructor(url: string | URL) {
            super(url);
            connectCount++;
          }
        } as typeof WebSocket;
        cleanup = env.restore;

        const session = new PttBbsSession();
        const errP = session
          .login('blockeduser', 'secret', { remember: false })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        const err = (await errP) as Error;
        expect(err.message).toContain('20 分鐘');
        expect(session.getSnapshot().status).toBe('error');

        const persisted = storage.get('minptt_bbs_login_cooldown_v2') ?? '';
        expect(persisted).toContain('blockeduser');
        expect(persisted).toContain('ddos_bot');

        // Immediate manual retry hits the 60s DDOS_HARD_GUARD_MS without opening a new socket
        const countBeforeRetry = connectCount;
        await expect(
          session.login('blockeduser', 'secret', { remember: false }),
        ).rejects.toThrow(/秒/);
        expect(connectCount).toBe(countBeforeRetry);

        // 帳號系統維護中 + rapid close surfaces maintenance error instead of generic close
        mode = 'maint';
        stage = 'login_user';
        const maintErrP = session
          .login('otheruser', 'secret', { remember: false })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        expect(((await maintErrP) as Error).message).toContain('帳號系統維護中');
      } finally {
        vi.useRealTimers();
      }
    });

    it('BBS-7, BBS-8 & BBS-9: editArticle surfaces save-race without T, deletes last line before ~ cleanly, and re-verifies shifted AID before T', async () => {
      vi.useFakeTimers();
      try {
        let stage = 'login_user';
        let scenario:
          | 'race_save'
          | 'prep_error'
          | 'eof_with_header'
          | 'eof_single_line'
          | 'aid_shift_recover'
          | 'aid_shift_fail' = 'race_save';
        let editLines: string[] = [];
        let cursorLine = 0;
        let cursorCol = 0;
        let savedBody: string[] = [];
        let currentAid = '#1Kd-77xF';
        let retitledAid: string | null = null;
        const sent: string[] = [];

        const emitVedit = (ws: FakePttWebSocket) => {
          const chunks = ['\x1b[2J'];
          for (let r = 0; r < 23; r++) {
            chunks.push(`\x1b[${r + 1};1H${r < editLines.length ? editLines[r] : '~'}`);
          }
          chunks.push(
            `\x1b[24;1H 編輯文章  (^X)存檔║插入│aipr║${String(cursorLine + 1).padStart(3, ' ')}:${String(cursorCol + 1).padStart(3, ' ')}`,
          );
          chunks.push(`\x1b[${cursorLine + 1};${cursorCol + 1}H`);
          const bytes = new TextEncoder().encode(chunks.join(''));
          ws.onmessage?.({
            data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
          });
        };

        const env = installMockWs((text, ws) => {
          sent.push(text);
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 's') {
            stage = 'select_board';
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          } else if (stage === 'select_board' && text === 'Test\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'board') {
            if (text.startsWith('#')) {
              if (scenario !== 'aid_shift_fail' || currentAid === '#1Kd-77xF') {
                currentAid = text.trim();
              }
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
              setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
            } else if (text === 'Q') {
              stage = 'q_info';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                13: '┌─────────────────────────────────────┐',
                14: `│ 文章代碼(AID): ${currentAid} (Test) [ptt.cc] [測試] Post              │`,
                15: '└─────────────────────────────────────┘',
                23: ' 文章資訊',
              });
            } else if (text === 'E') {
              if (scenario === 'prep_error') {
                stage = 'anykey';
                ws.emitScreen({
                  ...BOARD_LIST_SCREEN,
                  23: '系統錯誤，無法準備編輯檔案。請至SYSOP報告   [按任意鍵繼續]',
                });
                return;
              }
              stage = 'vedit';
              if (scenario === 'eof_with_header') {
                editLines = [
                  '作者: demo () 看板: Test',
                  '標題: [測試] NoNL',
                  '時間: Sun Dec 27 16:00:00 2026',
                  'OldLastLine',
                ];
              } else if (scenario === 'eof_single_line') {
                editLines = ['OnlyLine'];
              } else {
                editLines = [
                  '作者: demo () 看板: Test',
                  '標題: [測試] Old',
                  '時間: Sun Dec 27 16:00:00 2026',
                  '',
                  'Old',
                  '--',
                  '※ 發信站: 批踢踢實業坊(ptt.cc)',
                ];
              }
              cursorLine = 0;
              cursorCol = 0;
              emitVedit(ws);
            } else if (text === 'T') {
              retitledAid = currentAid;
              stage = 'edit_title';
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 22: '標題：[測試] Old' });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'q_info' && text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'anykey' && text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'vedit') {
            if (text === '\x1b[B') {
              cursorLine++;
              cursorCol = 0;
              emitVedit(ws);
            } else if (text === '\x05') {
              cursorCol = (editLines[cursorLine] ?? '').length;
              emitVedit(ws);
            } else if (text === '\x01') {
              cursorCol = 0;
              emitVedit(ws);
            } else if (/^\x19+$/.test(text)) {
              // Exact mbbsd/edit.c:4442-4464 do_delete_current_line semantics
              for (let i = 0; i < text.length; i++) {
                cursorCol = 0;
                if (cursorLine === editLines.length - 1) {
                  if (cursorLine === 0) {
                    editLines[0] = '';
                  } else {
                    editLines.pop();
                    cursorLine--;
                  }
                } else {
                  editLines.splice(cursorLine, 1);
                }
              }
              emitVedit(ws);
            } else if (text === '\x18') {
              stage = 'save_menu';
              ws.emitScreen({ 0: '【檔案處理】', 1: '[S/V]儲存' });
            } else if (text.endsWith('\r')) {
              const payload = text.slice(0, -1);
              const line = editLines[cursorLine] ?? '';
              const before = line.slice(0, cursorCol);
              const after = line.slice(cursorCol);
              editLines[cursorLine] = before + payload;
              editLines.splice(cursorLine + 1, 0, after);
              cursorLine++;
              cursorCol = 0;
              emitVedit(ws);
            }
          } else if (stage === 'save_menu' && text === 's\r') {
            if (scenario === 'race_save') {
              stage = 'anykey';
              ws.emitScreen({
                0: '【板主:SYSOP】 測試板                                     看板《Test》',
                2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
                6: '檔案全被其他人修改過，無法寫入。',
                7: '新內容已存入您的暫存檔[0]。 請重新編輯。',
                23: '請按任意鍵繼續',
              });
            } else {
              savedBody = [...editLines];
              if (scenario === 'aid_shift_recover' || scenario === 'aid_shift_fail') {
                currentAid = '#1Shift001';
              }
              stage = 'board';
              ws.emitScreen(BOARD_LIST_SCREEN);
            }
          } else if (stage === 'edit_title') {
            if (text === '\x19') {
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 22: '標題：' });
            } else if (text.endsWith('\r')) {
              stage = 'edit_confirm';
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 22: '確定(Y/N)?[n]' });
            }
          } else if (stage === 'edit_confirm' && text === 'y\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(100);
        await loginP;

        // BBS-7: concurrent-edit rejection aborts before T and is NOT EditPartialError
        sent.length = 0;
        const raceErrP = session
          .editArticle({ board: 'Test', aid: '#1Kd-77xF', body: 'New', title: '[測試] New' })
          .catch((e) => e as unknown);
        await vi.advanceTimersByTimeAsync(5_000);
        const raceErr = await raceErrP;
        expect(isEditPartialError(raceErr)).toBe(false);
        expect((raceErr as Error).message).toContain('暫存檔');
        expect(sent).not.toContain('T');

        // BBS-7: prepare error surfaces exact message
        scenario = 'prep_error';
        const prepErrP = session
          .editArticleBody({ board: 'Test', aid: '#1Kd-77xF', body: 'New' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(((await prepErrP) as Error).message).toContain('無法準備編輯檔案');

        // BBS-8: last non-empty line before ~ with prev != NULL (時間: header preserved!)
        scenario = 'eof_with_header';
        const eofHdrP = session.editArticleBody({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'FreshBody',
        });
        await vi.advanceTimersByTimeAsync(5_000);
        await eofHdrP;
        expect(savedBody).toEqual([
          '作者: demo () 看板: Test',
          '標題: [測試] NoNL',
          '時間: Sun Dec 27 16:00:00 2026',
          'FreshBody',
          '',
        ]);

        // BBS-8: headerless single line (prev == NULL cleared to '' in place)
        scenario = 'eof_single_line';
        const eofSoloP = session.editArticleBody({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'Replaced',
        });
        await vi.advanceTimersByTimeAsync(5_000);
        await eofSoloP;
        expect(savedBody).toEqual(['Replaced', '']);

        // BBS-9: shifted cursor after E triggers re-jump & re-verify before T
        scenario = 'aid_shift_recover';
        currentAid = '#1Kd-77xF';
        retitledAid = null;
        sent.length = 0;
        const shiftOkP = session.editArticle({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'Body2',
          title: '[測試] Title2',
        });
        await vi.advanceTimersByTimeAsync(8_000);
        await shiftOkP;
        expect(sent.filter((c) => c === '#1Kd-77xF\r')).toHaveLength(2);
        expect(retitledAid).toBe('#1Kd-77xF');

        // BBS-9: persistent mismatch after re-jump throws EditPartialError without sending T
        scenario = 'aid_shift_fail';
        currentAid = '#1Kd-77xF';
        retitledAid = null;
        sent.length = 0;
        const shiftFailP = session
          .editArticle({
            board: 'Test',
            aid: '#1Kd-77xF',
            body: 'Body3',
            title: '[測試] Title3',
          })
          .catch((e) => e as unknown);
        await vi.advanceTimersByTimeAsync(8_000);
        const shiftFailErr = await shiftFailP;
        expect(isEditPartialError(shiftFailErr)).toBe(true);
        expect((shiftFailErr as EditPartialError).bodyUpdated).toBe(true);
        expect((shiftFailErr as EditPartialError).titleUpdated).toBe(false);
        expect(sent).not.toContain('T');

        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('BBS-10, BBS-13 & BBS-15: real m_read inbox & empty 您沒有來信, UF_LEGACY_RECOMMEND Q->V->% fallback, and row-23 無法發文', async () => {
      vi.useFakeTimers();
      try {
        let stage = 'login_user';
        let mailMode: 'real' | 'empty' | 'tricky_subject' = 'real';
        let rateMode:
          | 'legacy_voted'
          | 'legacy_voted_multiline'
          | 'score_off_history'
          | 'score_off_no_v' = 'legacy_voted';
        let dollarBeforeInbox = false;
        const realMailSubmenu: Record<number, string> = {
          0: '【私人信件區】                                       批踢踢實業坊',
          5: '  (R)ead   讀取信件',
          23: ' 電子郵件',
        };
        const realInbox = (subject: string): Record<number, string> => ({
          0: '【郵件選單】                                         批踢踢實業坊',
          2: '  編號    日 期  作 者          信  件  標  題',
          3: `●    1    12/27 alice          □ ${subject}`,
          23: ' 信件列表  (r)回信 (d)刪除 (←)離開',
        });

        const env = installMockWs((text, ws) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 'm\r') {
            stage = 'mail_menu';
            ws.emitScreen(realMailSubmenu);
          } else if (stage === 'mail_menu') {
            if (text === '$') {
              dollarBeforeInbox = true;
            } else if (text === 'r\r') {
              // Echo submenu first (bumps revision while keeping 【私人信件區】 + (R)ead)
              ws.emitScreen({ ...realMailSubmenu, 22: 'r' });
              setTimeout(() => {
                if (mailMode === 'empty') {
                  stage = 'mail_empty';
                  ws.emitScreen({ ...realMailSubmenu, 23: ' 您沒有來信   [按任意鍵繼續]' });
                } else {
                  stage = 'inbox';
                  ws.emitScreen(
                    realInbox(mailMode === 'tricky_subject' ? '您沒有來信 測試' : 'Real inbox mail'),
                  );
                }
              }, 50);
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'mail_empty' && text === ' ') {
            stage = 'mail_menu';
            ws.emitScreen(realMailSubmenu);
          } else if (stage === 'inbox') {
            if (text === '$') {
              ws.emitScreen(
                realInbox(mailMode === 'tricky_subject' ? '您沒有來信 測試' : 'Real inbox mail'),
              );
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'main' && text === 's') {
            stage = 'select_board';
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          } else if (stage === 'select_board' && text === 'Test\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'board') {
            if (text === '\x10') {
              stage = 'anykey';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: ' 無法發文: 尚未通過身分認證                           [按任意鍵繼續]',
              });
            } else if (text.startsWith('#')) {
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
              setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
            } else if (text === '%') {
              stage = 'comment';
              ws.emitScreen(
                rateMode === 'legacy_voted_multiline'
                  ? {
                      20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                      23: ' 留言 1/15  (^X)送出 (Enter)換行 (^C)放棄',
                    }
                  : {
                      ...BOARD_LIST_SCREEN,
                      22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
                      23: 'demo: ',
                    },
              );
            } else if (text === 'Q') {
              stage = 'q_info';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                13: '┌─────────────────────────────────────┐',
                14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
                15: '└─────────────────────────────────────┘',
                23:
                  rateMode === 'score_off_no_v'
                    ? ' 文章資訊  (Q)價格列表'
                    : ' 文章資訊  (Q)價格列表 (V)推噓明細',
              });
            } else if (text.includes('\x1b[D')) {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else if (stage === 'anykey' && text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'comment' && text === '\x03') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'q_info') {
            if (text === 'V') {
              stage = 'vote_details';
              ws.emitScreen({
                0: '【文章評分明細】                                       看板《Test》',
                1: '推:1 噓:0 淨分:+1 (共 1 筆)',
                23: ' 評分明細  (%)評分 (q)離開',
              });
            } else if (text === ' ' || text.includes('\x1b[D')) {
              stage = 'board';
              ws.emitScreen(BOARD_LIST_SCREEN);
            }
          } else if (stage === 'vote_details') {
            if (text === '%') {
              if (rateMode === 'score_off_history') {
                stage = 'vote_vmsg';
                ws.emitScreen({
                  0: '【文章評分明細】                                       看板《Test》',
                  23: ' 本板未開放評分   [按任意鍵繼續]',
                });
              } else {
                stage = 'vote_prompt';
                ws.emitScreen({
                  0: '【文章評分明細】                                       看板《Test》',
                  23: '您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 [1]? ',
                });
              }
            } else if (text === 'q' || text.includes('\x1b[D')) {
              stage = 'q_info';
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' 文章資訊' });
            }
          } else if (stage === 'vote_prompt' && text === '0') {
            stage = 'vote_vmsg';
            ws.emitScreen({
              0: '【文章評分明細】                                       看板《Test》',
              23: '已取消評分',
            });
          } else if (stage === 'vote_vmsg' && text === ' ') {
            stage = 'vote_details';
            ws.emitScreen({
              0: '【文章評分明細】                                       看板《Test》',
              23: ' 評分明細  (%)評分 (q)離開',
            });
          }
        });
        cleanup = env.restore;

        const session = new PttBbsSession();
        const loginP = session.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(10);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;

        // BBS-10: does not treat submenu 【私人信件區】+(R)ead as inbox; reads real 【郵件選單】
        const mailP = session.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await mailP).map((m) => m.title)).toEqual(['Real inbox mail']);
        expect(dollarBeforeInbox).toBe(false);

        // BBS-10: subject containing 您沒有來信 is NOT misclassified as empty
        mailMode = 'tricky_subject';
        const trickyP = session.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await trickyP).map((m) => m.title)).toEqual(['您沒有來信 測試']);

        // BBS-10: empty mailbox vmsg 您沒有來信 returns [] without sending $
        mailMode = 'empty';
        const emptyP = session.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await emptyP).toEqual([]);
        expect(dollarBeforeInbox).toBe(false);

        // BBS-13: UF_LEGACY_RECOMMEND already voted falls back via Ctrl-C -> Q -> V -> % (single & multiline)
        rateMode = 'legacy_voted';
        const rateOkP = session.rateArticle('Test', '#1Kd-77xF', 0);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(await rateOkP).toEqual({ message: '已取消評分', vote: 0 });

        rateMode = 'legacy_voted_multiline';
        const rateMultiP = session.rateArticle('Test', '#1Kd-77xF', 0);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(await rateMultiP).toEqual({ message: '已取消評分', vote: 0 });

        // BBS-13: BRD_SCORE OFF with historical votes rejects with 本板未開放評分
        rateMode = 'score_off_history';
        const rateOffHistP = session.rateArticle('Test', '#1Kd-77xF', 1).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(((await rateOffHistP) as Error).message).toBe('本板未開放評分');

        // BBS-13: BRD_SCORE OFF without (V) on 文章資訊 rejects immediately
        rateMode = 'score_off_no_v';
        const rateOffNoVP = session.rateArticle('Test', '#1Kd-77xF', 1).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(((await rateOffNoVP) as Error).message).toBe('本板未開放評分');

        // BBS-15: row-23 無法發文: with board chrome surfaces immediately (no 6s timeout)
        const postErrP = session
          .postArticle({ board: 'Test', title: '[測試] Hi', body: 'Body' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(((await postErrP) as Error).message).toBe('無法發文：尚未通過身分認證');

        session.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('APP-1, UI-8 & UI-9: reconnectNow preserves 2FA/kick prompt, connectNative emits connecting before IPC awaits, and moveFavoriteBoard splices across folders', async () => {
      // APP-1 & UI-8 (native mode)
      const nativeEnv = installMockWs(() => {});
      const nativeStorage = new Map<string, string>([
        ['minptt_analytics_opt_out', '1'],
        ['minptt_bbs_saved_user', 'alice'],
      ]);
      (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage = {
        getItem: (k: string) => (nativeStorage.has(k) ? nativeStorage.get(k)! : null),
        setItem: (k: string, v: string) => {
          nativeStorage.set(k, String(v));
        },
        removeItem: (k: string) => {
          nativeStorage.delete(k);
        },
        clear: () => {
          nativeStorage.clear();
        },
        key: () => null,
        length: 0,
      };
      nativeBridge.isNative = true;
      nativeBridge.listeners.clear();
      nativeBridge.vaultAccounts = [{ username: 'alice', password: 'pw' }];
      nativeBridge.activeUsername = 'alice';
      nativeBridge.loadCredentials.mockReset().mockResolvedValue({
        username: 'alice',
        password: 'pw',
      });
      nativeBridge.listSavedAccounts.mockReset().mockResolvedValue({
        accounts: ['alice'],
        activeUsername: 'alice',
      });
      nativeBridge.clearCredentials.mockReset().mockResolvedValue(undefined);
      nativeBridge.wsClose.mockReset().mockResolvedValue(undefined);
      let nextToken = 100;
      nativeBridge.wsConnect.mockReset().mockImplementation(async () => {
        const token = ++nextToken;
        queueMicrotask(() => {
          for (const fn of Array.from(nativeBridge.listeners.get('wsOpen') ?? [])) fn({ token });
        });
        return { token };
      });
      cleanup = nativeEnv.restore;
      const nativeSession = new PttBbsSession();

      for (const promptStatus of ['needs_2fa', 'needs_kick_confirm'] as const) {
        (nativeSession as unknown as {
          setStatus: (s: string, m: string) => void;
        }).setStatus(promptStatus, 'waiting');
        nativeBridge.loadCredentials.mockClear();
        expect(await nativeSession.reconnectNow()).toBe(false);
        expect(nativeBridge.loadCredentials).not.toHaveBeenCalled();
        expect(nativeSession.getSnapshot().status).toBe(promptStatus);
      }

      let resolveWsClose!: () => void;
      const pendingClose = new Promise<void>((resolve) => {
        resolveWsClose = resolve;
      });
      nativeBridge.wsClose.mockImplementation(() => pendingClose);
      const connectP = nativeSession.connect({ forceReconnect: true });
      // Synchronously transitions to 'connecting' before wsClose resolves
      expect(nativeSession.getSnapshot().status).toBe('connecting');
      resolveWsClose();
      await connectP;
      nativeBridge.wsClose.mockResolvedValue(undefined);
      nativeSession.disconnect(false);
      nativeEnv.restore();
      nativeBridge.isNative = false;
      cleanup = null;

      // UI-9: [A, Folder, B] moving A (top 0) to B (top 1) -> [Folder, B, A] (not [B, Folder, A])
      type FavNode =
        | { kind: 'board'; board: string }
        | { kind: 'folder'; title: string; items: string[] };
      const rootItems: FavNode[] = [
        { kind: 'board', board: 'BoardA' },
        { kind: 'folder', title: 'FolderF', items: ['Sub1'] },
        { kind: 'board', board: 'BoardB' },
      ];
      let stage = 'login_user';
      let cursorIdx = 0;
      let inFolder = false;
      const renderFav = (movePrompt = false): Record<number, string> => {
        const s: Record<number, string> = {
          0: '【看板列表】                     批踢踢實業坊',
          2: '   編號   看  板       類別   中   文   敘   述',
          23: ' 我的最愛  (a)增加看板 (d)刪除 (M)移動位置      (←)回上層 (h)說明',
        };
        if (inFolder) {
          s[3] = '●    1 ˇ Sub1         綜合 ◎子板';
        } else {
          rootItems.forEach((item, i) => {
            const cur = i === cursorIdx ? '●' : ' ';
            const num = String(i + 1).padStart(3, ' ');
            s[3 + i] =
              item.kind === 'board'
                ? `${cur}  ${num} ˇ ${item.board.padEnd(12, ' ')} 綜合 ◎說明`
                : `${cur}  ${num}   MyFavFolder  目錄 Σ${item.title}`;
          });
        }
        if (movePrompt) s[22] = '請輸入新次序:';
        return s;
      };
      const wsEnv = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 'f\r') {
          stage = 'fav';
          cursorIdx = 0;
          inFolder = false;
          ws.emitScreen(renderFav());
        } else if (stage === 'fav') {
          if (/^\d+\r$/.test(text)) {
            cursorIdx = parseInt(text.trim(), 10) - 1;
            ws.emitScreen(renderFav());
          } else if (text === '\r' && rootItems[cursorIdx]?.kind === 'folder') {
            inFolder = true;
            ws.emitScreen(renderFav());
          } else if (text === 'M') {
            stage = 'move_prompt';
            ws.emitScreen(renderFav(true));
          } else if (text === '\x1b[D' || text === 'q') {
            if (inFolder) {
              inFolder = false;
              ws.emitScreen(renderFav());
            } else {
              stage = 'main';
              ws.emitScreen(MAIN_MENU_SCREEN);
            }
          } else {
            ws.emitScreen(renderFav());
          }
        } else if (stage === 'move_prompt' && /^\d+\r$/.test(text)) {
          const destIdx = parseInt(text.trim(), 10) - 1;
          const [moved] = rootItems.splice(cursorIdx, 1);
          rootItems.splice(destIdx, 0, moved);
          stage = 'fav';
          ws.emitScreen(renderFav());
        }
      });
      cleanup = wsEnv.restore;

      const wsSession = new PttBbsSession();
      const loginP = wsSession.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 10));
      wsEnv.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;

      await wsSession.fetchFavoriteTree({ force: true });
      await wsSession.moveFavoriteBoard('BoardA', 1);
      expect(wsSession.getCachedFavoriteTree()?.map((n) => (n.kind === 'board' ? n.board : n.kind === 'folder' ? n.title : 'separator'))).toEqual([
        'FolderF',
        'BoardB',
        'BoardA',
      ]);
      expect(wsSession.getCachedFavorites()).toEqual(['Sub1', 'BoardB', 'BoardA']);

      // Moving BoardB (top 0) stays [FolderF, BoardB, BoardA]; moving BoardA (top 1) to 0 -> [FolderF, BoardA, BoardB]
      await wsSession.moveFavoriteBoard('BoardA', 0);
      expect(wsSession.getCachedFavoriteTree()?.map((n) => (n.kind === 'board' ? n.board : n.kind === 'folder' ? n.title : 'separator'))).toEqual([
        'FolderF',
        'BoardA',
        'BoardB',
      ]);
      wsSession.disconnect(false);
    });

    it('skips MAILBOX_LIMIT_WARN via pressanykey + one-shot q despite spoofed mail subjects and preceding bad-login prompt (#49)', async () => {
      let stage: 'user' | 'pass' | 'bad_login' | 'warn' | 'inbox' | 'main' = 'user';
      let qCount = 0;

      const env = installMockWs((text, ws) => {
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'bad_login';
          ws.emitScreen({ 20: '您要刪除以上錯誤嘗試的記錄嗎? [y/N]' });
        } else if (stage === 'bad_login' && text === 'n\r') {
          stage = 'warn';
          ws.emitScreen({
            23: ' 您保存信件數目 205 超出上限 200, 請整理                [按任意鍵繼續]',
          });
        } else if (stage === 'warn' && text === ' ') {
          stage = 'inbox';
          // Packet 1: transient clear; Packet 2: m_read() inbox with spoofed subject
          ws.emitScreen({});
          setTimeout(() => {
            ws.emitScreen({
              0: '【郵件選單】                                         批踢踢實業坊',
              2: '  編號   日 期 作  者       信  件  標  題                 (容量:205/200篇)',
              5: '     1   12/28 alice        □ 【主功能表】 (F)avorite 請按任意鍵繼續',
              22: '     2   12/28 bob          □ 密碼不對 您保存信件數目 999 遠超出上限 200',
              23: ' 郵件選單  (r)讀信 (d)刪除 (q)離開',
            });
          }, 15);
        } else if (stage === 'inbox' && text === 'q') {
          qCount++;
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const s = new PttBbsSession();
      const loginP = s.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;
      expect(s.getSnapshot().isAuthenticated).toBe(true);
      expect(s.getSnapshot().username).toBe('demo');
      expect(qCount).toBe(1);
      s.disconnect(false);
    });

    it('aborts cleanly on MAILBOX_LIMIT_TIDY (遠超出上限) with exact count/limit and never loops sending q (#49)', async () => {
      let stage: 'user' | 'pass' | 'warn' | 'inbox' | 'tidy' = 'user';
      let qCount = 0;

      const env = installMockWs((text, ws) => {
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'warn';
          ws.emitScreen({
            23: ' 您保存信件數目 500 超出上限 200, 請整理                [按任意鍵繼續]',
          });
        } else if (stage === 'warn' && text === ' ') {
          stage = 'inbox';
          ws.emitScreen({
            0: '【郵件選單】                                         批踢踢實業坊',
            2: '  編號   日 期 作  者       信  件  標  題                 (容量:500/200篇)',
            23: ' 郵件選單  (r)讀信 (d)刪除 (q)離開',
          });
        } else if (stage === 'inbox' && text === 'q') {
          qCount++;
          stage = 'tidy';
          ws.emitScreen({
            0: '【郵件選單】                                         批踢踢實業坊',
            2: '  編號   日 期 作  者       信  件  標  題                 (容量:500/200篇)',
            23: ' 您保存信件數目 500 遠超出上限 200, 請整理              [按任意鍵繼續]',
          });
        }
      });
      cleanup = env.restore;

      const s = new PttBbsSession();
      const loginP = s.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await expect(loginP).rejects.toThrow(/遠超出上限（500\/200 封）/);
      expect(s.getSnapshot().isAuthenticated).toBe(false);
      expect(s.getSnapshot().status).toBe('error');
      expect(qCount).toBe(1);
    });

    it('fails fast when MAIL submenu chkmailbox() blocks leaving and still allows enterMailInbox() to re-enter directly (#49)', async () => {
      let stage: 'user' | 'pass' | 'main' | 'mail_menu' | 'mail_menu_warn' | 'inbox' = 'user';
      let leftAttempts = 0;

      const INBOX_SCREEN: Record<number, string> = {
        0: '【郵件選單】                                         批踢踢實業坊',
        2: '  編號   日 期 作  者       信  件  標  題                 (容量:205/200篇)',
        3: '●    1   12/28 alice        □ 測試信件',
        23: ' 郵件選單  (r)讀信 (d)刪除 (q)離開',
      };

      const env = installMockWs((text, ws) => {
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 'm\r') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        } else if (stage === 'mail_menu' && text === 'r\r') {
          stage = 'inbox';
          ws.emitScreen(INBOX_SCREEN);
        } else if (stage === 'inbox' && text === '$') {
          ws.emitScreen(INBOX_SCREEN);
        } else if (stage === 'inbox' && (text === 'q' || text.includes('\x1b[D'))) {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        } else if (stage === 'mail_menu' && text.includes('\x1b[D')) {
          leftAttempts++;
          stage = 'mail_menu_warn';
          ws.emitScreen({
            ...MAIL_MENU_SCREEN,
            23: ' 您保存信件數目 205 超出上限 200, 請整理                [按任意鍵繼續]',
          });
        } else if (stage === 'mail_menu_warn' && text === ' ') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      const s = new PttBbsSession();
      const loginP = s.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await loginP;
      const first = await s.fetchMailList(1);
      expect(first.length).toBe(1);
      // Stopped at 2 quota blocks instead of spinning all 12 ensureMainMenu iterations
      expect(leftAttempts).toBe(2);

      // Subsequent fetchFavorites surfaces the clear mailbox-quota error
      await expect(s.fetchFavorites({ force: true })).rejects.toThrow(/無法離開電子郵件選單/);

      // Re-reading mail still works directly from 【電子郵件】 submenu so user can tidy mail
      const second = await s.fetchMailList(1);
      expect(second.length).toBe(1);
      s.disconnect(false);
    });
  });

  describe('Issue #18 & cross-track BBS safety regressions', () => {
    const asError = (val: unknown): Error => {
      expect(val).toBeInstanceOf(Error);
      return val as Error;
    };

    it('sanitizeBbsLine and sanitizeBbsSingleLine strip ASCII control chars safely', () => {
      expect(sanitizeBbsLine('ok\x00\x03\x08\t\x0b\x18\x1f\x7fend')).toBe('ok\tend');
      expect(sanitizeBbsSingleLine('  hi\r\n\tthere\x18\x00\x7f ')).toBe('hi there');
    });

    it('deleteMail refuses m-marked mail, spoofed 確定 titles, cursor mismatch, fingerprint mismatch, and confirm-screen shift without shifting cache', async () => {
      type DelMode = 'marked' | 'ignored_with_spoof' | 'stuck_cursor' | 'confirm_shift';
      let mode: DelMode = 'marked';
      let stage: 'user' | 'pass' | 'main' | 'mail_menu' | 'inbox' | 'confirm' = 'user';
      const sent: string[] = [];

      const renderInbox = (cursorIdx: number | null): Record<number, string> => {
        const mark = (i: number) => (cursorIdx === i ? '●' : ' ');
        return {
          0: '【郵件選單】',
          2: '  編號    日 期  作 者       信 件 標 題',
          3: `${mark(1)}    1   12/25 alice        □ 確定要刪除嗎 [y/N]?`,
          4: `${mark(2)}    2 ${mode === 'marked' ? 'm' : ' '} 12/26 bob          □ Target mail`,
          5: `${mark(3)}    3   12/27 carol        □ Third mail`,
          22: `${mark(4)}    4   12/28 dave         □ 無法刪除 確定(Y/N)?[N]`,
          23: ' 郵件選單  (r)讀信 (d)刪除',
        };
      };

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 'm\r') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        } else if (stage === 'mail_menu' && text === 'r\r') {
          stage = 'inbox';
          ws.emitScreen(renderInbox(4));
        } else if (stage === 'inbox') {
          if (text === '$') {
            ws.emitScreen(renderInbox(4));
          } else if (/^\d+\r$/.test(text)) {
            const idx = Number.parseInt(text, 10);
            ws.emitScreen(renderInbox(mode === 'stuck_cursor' ? 1 : idx));
          } else if (text === 'd') {
            if (mode === 'confirm_shift') {
              stage = 'confirm';
              ws.emitScreen({ ...renderInbox(1), 23: '請確定刪除(Y/N)?[N]' });
            }
            // In ignored_with_spoof / marked, server intentionally ignores 'd'
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'confirm' && text === 'n\r') {
          stage = 'inbox';
          ws.emitScreen(renderInbox(1));
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const loginP = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;

        const listP = s.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(1_000);
        await listP;
        const initialIndices = s.getCachedMailList().mails.map((m) => m.index);
        expect(initialIndices).toEqual([4, 3, 2, 1]);

        // 1. m-marked mail: rejected before sending 'd' or 'y\r'
        mode = 'marked';
        sent.length = 0;
        const p1 = s.deleteMail(2).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(asError(await p1).message).toContain('標記保留');
        expect(sent).not.toContain('d');
        expect(sent).not.toContain('y\r');
        expect(s.getCachedMailList().mails.map((m) => m.index)).toEqual([4, 3, 2, 1]);

        // 2. Unmarked mail ignored by server while row 3 & row 22 contain 確定/[y/N]/無法刪除
        mode = 'ignored_with_spoof';
        sent.length = 0;
        const p2 = s.deleteMail(2).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await p2).toBeInstanceOf(Error);
        expect(sent).toContain('d');
        expect(sent).not.toContain('y\r');
        expect(s.getCachedMailList().mails.map((m) => m.index)).toEqual([4, 3, 2, 1]);

        // 3. Expected fingerprint mismatch: rejected before sending 'd'
        sent.length = 0;
        const p3 = s.deleteMail(2, { author: 'wrong', title: 'Target mail' }).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(asError(await p3).message).toContain('內容已變更');
        expect(sent).not.toContain('d');
        expect(sent).not.toContain('y\r');

        // 4. Cursor stays on #1 when targeting #2
        mode = 'stuck_cursor';
        sent.length = 0;
        const p4 = s.deleteMail(2).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(asError(await p4).message).toContain('游標定位');
        expect(sent).not.toContain('d');
        expect(sent).not.toContain('y\r');

        // 5. Confirm screen cursor shifts to #1 -> sends 'n\r', never 'y\r', cache untouched
        mode = 'confirm_shift';
        sent.length = 0;
        const p5 = s.deleteMail(2).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(asError(await p5).message).toContain('游標位置異常');
        expect(sent).toContain('n\r');
        expect(sent).not.toContain('y\r');
        expect(s.getCachedMailList().mails.map((m) => m.index)).toEqual([4, 3, 2, 1]);

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('fetchMailDetail rejects spoofed inbox, avoids caching pagination timeouts & 24-page truncation, enforces TTL, clears on shift & owner switch', async () => {
      type ReadMode = 'spoof_stay' | 'page_timeout' | 'cap_24' | 'normal';
      let mode: ReadMode = 'spoof_stay';
      let stage: 'user' | 'pass' | 'main' | 'mail_menu' | 'inbox' | 'reading' = 'user';
      let pageNum = 1;
      let inboxMails = [
        { index: 1, author: 'alice', title: '作者測試 100%' },
        { index: 2, author: 'bob', title: 'Second' },
        { index: 3, author: 'carol', title: 'Third' },
      ];
      const sent: string[] = [];

      const renderInbox = (cursorIdx: number | null): Record<number, string> => {
        const s: Record<number, string> = {
          0: '【郵件選單】',
          2: '  編號    日 期  作 者       信 件 標 題',
          23: ' 郵件選單  (r)讀信',
        };
        inboxMails.forEach((m, i) => {
          s[3 + i] = `${cursorIdx === m.index ? '●' : ' '}   ${String(m.index).padStart(2, ' ')}   12/27 ${m.author.padEnd(12, ' ')} □ ${m.title}`;
        });
        return s;
      };

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 'm\r') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        } else if (stage === 'mail_menu' && text === 'r\r') {
          stage = 'inbox';
          ws.emitScreen(renderInbox(inboxMails[inboxMails.length - 1]?.index ?? null));
        } else if (stage === 'inbox') {
          if (text === '$') {
            ws.emitScreen(renderInbox(inboxMails[inboxMails.length - 1]?.index ?? null));
          } else if (/^\d+\r$/.test(text)) {
            ws.emitScreen(renderInbox(Number.parseInt(text, 10)));
          } else if (text === '\r') {
            if (mode === 'spoof_stay') {
              // Stay on inbox where subject has 作者 and 100%
              return;
            }
            stage = 'reading';
            pageNum = 1;
            if (mode === 'page_timeout') {
              ws.emitScreen({
                0: ' 作者  bob (Bob)',
                1: ' 標題  Second',
                4: 'Page 1 content',
                23: '  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~23 行',
              });
            } else if (mode === 'cap_24') {
              ws.emitScreen({
                0: ' 作者  bob (Bob)',
                1: ' 標題  Huge',
                4: 'Page 1',
                23: '  瀏覽 第 1/30 頁 (  3%)  目前顯示: 第 01~23 行',
              });
            } else {
              ws.emitScreen({
                0: ' 作者  bob(Bob)',
                1: ' 標題  Second',
                4: 'Hello cached',
                23: '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~05 行',
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'reading') {
          if (text === ' ' && mode === 'cap_24') {
            pageNum++;
            const start = (pageNum - 1) * 23 + 1;
            const end = pageNum * 23;
            const pct = Math.min(99, Math.round((pageNum / 30) * 100));
            ws.emitScreen({
              0: `Page ${pageNum} line 1`,
              23: `  瀏覽 第 ${pageNum}/30 頁 ( ${pct}%)  目前顯示: 第 ${start}~${end} 行`,
            });
          } else if (text === 'q' || text.includes('\x1b[D')) {
            stage = 'inbox';
            ws.emitScreen(renderInbox(1));
          }
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const loginP = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;

        // 1. Fingerprint mismatch rejects without sending '\r'
        sent.length = 0;
        const mismatchP = s
          .fetchMailDetail(2, {}, true, { author: 'other', title: 'Second' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(asError(await mismatchP).message).toContain('內容已變更');
        expect(sent).not.toContain('\r');

        // 2. Spoofed title containing 作者 & 100% stays on inbox -> throws & never cached
        mode = 'spoof_stay';
        const spoofP = s.fetchMailDetail(1, {}, true).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await spoofP).toBeInstanceOf(Error);
        expect(s.getCachedMailDetail(1)).toBeNull();

        // 3. Pagination timeout throws & does NOT cache truncated letter
        mode = 'page_timeout';
        const timeoutP = s.fetchMailDetail(2, {}, true).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(asError(await timeoutP).message).toContain('翻頁逾時');
        expect(s.getCachedMailDetail(2)).toBeNull();

        // 4. 24-page cap sets truncated: true and does NOT cache truncated copy
        mode = 'cap_24';
        const capP = s.fetchMailDetail(2, {}, true);
        await vi.advanceTimersByTimeAsync(15_000);
        const capDetail = await capP;
        expect(capDetail.truncated).toBe(true);
        expect(pageNum).toBe(24);
        expect(s.getCachedMailDetail(2)).toBeNull();

        // 5. Normal fetch caches with 10-min TTL & strips nickname on authorId
        mode = 'normal';
        const okP = s.fetchMailDetail(2, {}, true);
        await vi.advanceTimersByTimeAsync(2_000);
        const okDetail = await okP;
        expect(okDetail.authorId).toBe('bob');
        expect(okDetail.truncated).toBeUndefined();
        expect(s.getCachedMailDetail(2)?.lines).toEqual(['Hello cached']);

        // Advance past 10-min TTL -> evicted
        await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000);
        expect(s.getCachedMailDetail(2)).toBeNull();

        // 6. fetchMailList shift invalidates cachedMailDetails; non-shifting append keeps it
        const list1P = s.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(1_000);
        await list1P;
        const ok2P = s.fetchMailDetail(2, {}, true);
        await vi.advanceTimersByTimeAsync(2_000);
        await ok2P;
        expect(s.getCachedMailDetail(2)).not.toBeNull();

        inboxMails = [...inboxMails, { index: 4, author: 'dave', title: 'Brand new' }];
        const list2P = s.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(1_000);
        await list2P;
        expect(s.getCachedMailDetail(2)).not.toBeNull();

        // Simulate external deletion of #2 (3->2, 4->3)
        inboxMails = [
          { index: 1, author: 'alice', title: '作者測試 100%' },
          { index: 2, author: 'carol', title: 'Third' },
          { index: 3, author: 'dave', title: 'Brand new' },
        ];
        const list3P = s.fetchMailList(1);
        await vi.advanceTimersByTimeAsync(1_000);
        await list3P;
        expect(s.getCachedMailDetail(2)).toBeNull();

        // 7. Owner switch during fetchMailDetail clears cachedMailList & cachedMailUpdatedAt
        const internal = s as unknown as {
          cachedMailOwner: string | null;
          cachedMailList: Array<{ index: number; date: string; author: string; title: string; isUnread: boolean; isReplied: boolean; isMarked: boolean; isReply: boolean }>;
          cachedMailUpdatedAt: number;
        };
        internal.cachedMailOwner = 'otherUser';
        internal.cachedMailList = [
          { index: 99, date: '12/01', author: 'x', title: 'stale', isUnread: false, isReplied: false, isMarked: false, isReply: false },
        ];
        internal.cachedMailUpdatedAt = Date.now();
        const ownerP = s.fetchMailDetail(2, {}, true);
        await vi.advanceTimersByTimeAsync(2_000);
        await ownerP;
        expect(s.getCachedMailList()).toEqual({ mails: [], updatedAt: 0 });
        expect(s.getCachedMailDetail(2)).not.toBeNull();

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('commitVeditSave fails if save menu never returns, sanitizes controls, and guards anonymous boards; sendMail validates & uses one-shot flags', async () => {
      type Scenario =
        | 'post_hang'
        | 'post_anon_default'
        | 'post_anon_true'
        | 'post_anon_false'
        | 'mail_ok'
        | 'mail_post_reject'
        | 'mail_hang';
      let scenario: Scenario = 'post_hang';
      let stage = 'user';
      const sent: string[] = [];

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text.endsWith('\r')) {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board' && text === '\x10') {
          stage = 'post_title';
          ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
        } else if (stage === 'board' && text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'post_title' && text.endsWith('\r')) {
          stage = 'editor';
          ws.emitScreen({
            0: '編輯文章',
            10: '檔案處理 確定要儲存檔案嗎',
            23: '編輯文章 (^X)存檔 輔助說明',
          });
        } else if (stage === 'editor' && text === '\x18') {
          stage = 'save_menu';
          ws.emitScreen({ 0: '【檔案處理】', 1: '[S/V]儲存 (A)放棄' });
        } else if (stage === 'save_menu') {
          if (text === 'a\r') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (text === 's\r') {
            if (scenario.startsWith('post_anon')) {
              stage = 'anon';
              ws.emitScreen({ 0: '【檔案處理】', 22: '請輸入你想用的ID (預設=匿名, r=使用真實ID):' });
            } else if (scenario === 'mail_ok') {
              stage = 'mail_sign';
              ws.emitScreen({ 0: '【檔案處理】', 21: '請選擇簽名檔 (0=不加 x=隨機)' });
            } else if (scenario === 'mail_post_reject') {
              stage = 'mail_err';
              ws.emitScreen({ 23: '對方信箱已滿，無法寄出 [按任意鍵繼續]' });
            }
            // post_hang / mail_hang intentionally stay on save_menu
          }
        } else if (stage === 'anon') {
          if (text === '\x03') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === '\r' || text === 'r\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        } else if (stage === 'main' && text === 'm\r') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        } else if (stage === 'mail_menu' && text === 's\r') {
          stage = 'mail_to';
          ws.emitScreen({ 0: '【站內寄信】', 1: '收信人：' });
        } else if (stage === 'mail_menu' && text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'mail_to' && text.endsWith('\r')) {
          stage = 'mail_subj';
          ws.emitScreen({ 0: '【站內寄信】', 2: '主題：' });
        } else if (stage === 'mail_subj' && text.endsWith('\r')) {
          stage = 'editor';
          ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
        } else if (stage === 'mail_sign' && text === '0\r') {
          stage = 'mail_copy';
          // Keep 簽名檔 echoed on row 21 to verify one-shot sentSign!
          ws.emitScreen({
            0: '【檔案處理】',
            21: '請選擇簽名檔 (0=不加 x=隨機) 0',
            22: '是否自存底稿[y/N]?',
          });
        } else if (stage === 'mail_copy' && (text === 'y\r' || text === 'n\r')) {
          stage = 'mail_anykey';
          // Keep both prompts echoed to verify one-shot sentSaveCopy!
          ws.emitScreen({
            0: '【檔案處理】',
            21: '請選擇簽名檔 (0=不加 x=隨機) 0',
            22: `是否自存底稿[y/N]? ${text.trim()}`,
            23: '信件已寄出 [請按任意鍵繼續]',
          });
        } else if (stage === 'mail_anykey' && text === ' ') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        } else if (stage === 'mail_err' && text === ' ') {
          stage = 'mail_menu';
          ws.emitScreen(MAIL_MENU_SCREEN);
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const loginP = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;

        // 1. sendMail upfront recipient & subject validation
        sent.length = 0;
        await expect(s.sendMail({ to: '', subject: 'Hi', body: 'x' })).rejects.toThrow('收件人');
        await expect(s.sendMail({ to: 'a', subject: 'Hi', body: 'x' })).rejects.toThrow('收件人格式');
        await expect(s.sendMail({ to: 'bad user', subject: 'Hi', body: 'x' })).rejects.toThrow('收件人格式');
        await expect(s.sendMail({ to: 'alice\x18', subject: 'Hi', body: 'x' })).rejects.toThrow('無效字元');
        await expect(s.sendMail({ to: 'alice', subject: '\x00\x03', body: 'x' })).rejects.toThrow('信件主旨');
        await expect(
          s.sendMail({ to: 'alice', subject: '一'.repeat(33), body: 'x' }),
        ).rejects.toThrow('主旨過長');
        expect(sent).toHaveLength(0);

        // 2. postArticle hangs in save_menu -> rejects (never reports false success) & sanitizes controls
        scenario = 'post_hang';
        sent.length = 0;
        const hangP = s
          .postArticle({ board: 'Test', title: 'Hi\x03!\x7f', body: 'Line\x18one\x00' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(asError(await hangP).message).toContain('未收到看板完成回應');
        expect(sent).toContain('Hi!\r');
        expect(sent).toContain('Lineone\r');
        expect(sent.filter((c) => c === 's\r')).toHaveLength(1);

        // 3. Anonymous board: undefined aborts with Ctrl-C (never silently sends 'r\r')
        scenario = 'post_anon_default';
        stage = 'main';
        env.getWs().emitScreen(MAIN_MENU_SCREEN);
        sent.length = 0;
        const anonErrP = s.postArticle({ board: 'Test', title: 'Anon', body: 'hi' }).catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(asError(await anonErrP).message).toContain('匿名板');
        expect(sent).toContain('\x03');
        expect(sent).not.toContain('r\r');

        // 4. Anonymous board: anonymous: true sends '\r', anonymous: false sends 'r\r'
        scenario = 'post_anon_true';
        sent.length = 0;
        const anonTrueP = s.postArticle({ board: 'Test', title: 'AnonT', body: 'hi', anonymous: true });
        await vi.advanceTimersByTimeAsync(5_000);
        await anonTrueP;
        expect(sent).not.toContain('r\r');

        scenario = 'post_anon_false';
        sent.length = 0;
        const anonFalseP = s.postArticle({ board: 'Test', title: 'AnonF', body: 'hi', anonymous: false });
        await vi.advanceTimersByTimeAsync(5_000);
        await anonFalseP;
        expect(sent).toContain('r\r');

        // 5. sendMail one-shot flags & sanitization
        scenario = 'mail_ok';
        sent.length = 0;
        const mailOkP = s.sendMail({
          to: 'alice',
          subject: 'Subj\x07',
          body: 'Safe\x1bbody',
          saveCopy: true,
        });
        await vi.advanceTimersByTimeAsync(5_000);
        await mailOkP;
        expect(sent).toContain('Subj\r');
        expect(sent).toContain('Safebody\r');
        expect(sent.filter((c) => c === 's\r')).toHaveLength(2); // 1 for (S)end, 1 for save_menu
        expect(sent.filter((c) => c === '0\r')).toHaveLength(1);
        expect(sent.filter((c) => c === 'y\r')).toHaveLength(1);

        // 6. sendMail post-save rejection prompt
        scenario = 'mail_post_reject';
        const mailRejP = s
          .sendMail({ to: 'alice', subject: 'Full', body: 'hi' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(asError(await mailRejP).message).toContain('對方信箱已滿');

        // 7. sendMail hang in save_menu -> rejects
        scenario = 'mail_hang';
        const mailHangP = s
          .sendMail({ to: 'alice', subject: 'Hang', body: 'hi' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(asError(await mailHangP).message).toContain('未收到完成回應');

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('handles real pttbbs write_header() row-3/4 anonymous prompts, optional-anon real-ID protection, and trapped Ctrl-C teardown', async () => {
      let defanony = true;
      let forceShownName: string | null = null;
      let stage = 'user';
      const sent: string[] = [];
      let publishedAuthor: string | null = null;
      let closedCount = 0;

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text.endsWith('\r')) {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board' && text === '\x10') {
          stage = 'post_title';
          ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
        } else if (stage === 'board' && text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'post_title' && text.endsWith('\r')) {
          stage = 'editor';
          ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
        } else if (stage === 'editor' && text === '\x18') {
          stage = 'save_menu';
          ws.emitScreen({
            0: '【檔案處理】',
            1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
            2: '確定要儲存檔案嗎？ ',
          });
        } else if (stage === 'save_menu' && text === 's\r') {
          // Real pttbbs mbbsd/edit.c:1870 writes row 3 (split packet after row-2 echo).
          stage = 'anon_id';
          ws.emitScreen({
            0: '【檔案處理】',
            1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
            2: '確定要儲存檔案嗎？ s',
          });
          setTimeout(() => {
            ws.emitScreen({
              0: '【檔案處理】',
              1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
              2: '確定要儲存檔案嗎？ s',
              3: defanony
                ? '請輸入你想用的ID，或直接按[Enter]暱名，或按[r][R]用真名：'
                : '請輸入你想用的ID，也可直接按[Enter]或[r]或[R]使用原ID：',
            });
          }, 20);
        } else if (stage === 'anon_id') {
          // Real pttbbs ignores Ctrl-C inside write_header()'s do/while loop!
          if (text === '\x03') return;
          if (text.endsWith('\r')) {
            const raw = text.slice(0, -1).trim();
            const resolved =
              forceShownName ??
              (raw.toLowerCase() === 'r'
                ? 'demo'
                : raw === ''
                  ? defanony
                    ? 'Anonymous'
                    : 'demo'
                  : raw);
            publishedAuthor = resolved;
            stage = 'anon_confirm';
            ws.emitScreen({
              0: '【檔案處理】',
              1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
              2: '確定要儲存檔案嗎？ s',
              3: `使用名稱: ${resolved}`,
              4: '確定[y/N]? ',
            });
          }
        } else if (stage === 'anon_confirm' && text === 'y\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const loginFresh = async (s: PttBbsSession) => {
          stage = 'user';
          const p = s.login('demo', 'secret', { remember: false });
          await vi.advanceTimersByTimeAsync(20);
          const ws = env.getWs();
          const origClose = ws.close.bind(ws);
          ws.close = (...args: Parameters<typeof origClose>) => {
            closedCount++;
            return origClose(...args);
          };
          ws.emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          await vi.advanceTimersByTimeAsync(200);
          await p;
        };

        // 1. Optional-anonymous board (!defanony): anonymous: true MUST send 'Anonymous\r' (not '\r').
        defanony = false;
        const s = new PttBbsSession();
        await loginFresh(s);
        sent.length = 0;
        const optAnonP = s.postArticle({ board: 'Test', title: 'Opt', body: 'hi', anonymous: true });
        await vi.advanceTimersByTimeAsync(3_000);
        await optAnonP;
        expect(sent).toContain('Anonymous\r');
        expect(sent).toContain('y\r');
        expect(publishedAuthor).toBe('Anonymous');

        // 2. Default-anonymous board: anonymous: false sends 'r\r' and confirms row-4 確定[y/N]?.
        defanony = true;
        sent.length = 0;
        const realP = s.postArticle({ board: 'Test', title: 'Real', body: 'hi', anonymous: false });
        await vi.advanceTimersByTimeAsync(3_000);
        await realP;
        expect(sent).toContain('r\r');
        expect(sent).toContain('y\r');
        expect(publishedAuthor).toBe('demo');

        // 3. Privacy guard: if server echoes real ID when anonymous: true, refuse 'y\r' and tear down transport.
        forceShownName = 'demo';
        sent.length = 0;
        const prevClosed = closedCount;
        const leakP = s
          .postArticle({ board: 'Test', title: 'Leak', body: 'hi', anonymous: true })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(asError(await leakP).message).toContain('避免身分外洩');
        expect(sent).not.toContain('y\r');
        expect(closedCount).toBeGreaterThan(prevClosed);
        forceShownName = null;

        // 4. anonymous: undefined when server ignores Ctrl-C: never sends 'a\r', tears down transport, keeps saved creds.
        await loginFresh(s);
        (s as unknown as { hasSavedCredentials: boolean; savedUsername: string }).hasSavedCredentials = true;
        (s as unknown as { savedUsername: string }).savedUsername = 'demo';
        sent.length = 0;
        publishedAuthor = null;
        const prevClosed2 = closedCount;
        const undefP = s
          .postArticle({ board: 'Test', title: 'Undef', body: 'hi' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(3_000);
        const undefErr = asError(await undefP);
        expect(undefErr.name).toBe('AnonymousBoardRequiredError');
        expect(sent).toContain('\x03');
        expect(sent).not.toContain('a\r');
        expect(sent).not.toContain('y\r');
        expect(publishedAuthor).toBeNull();
        expect(closedCount).toBeGreaterThan(prevClosed2);
        expect(s.getSnapshot().hasSavedCredentials).toBe(true);
        expect(s.getSnapshot().accountState).toBe('offline_ready');

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('replyArticle rejects when (F)看板 is absent and waits for KEY_CTRL_Y echo before typing custom title', async () => {
      let allowBoardReply = false;
      let stage = 'user';
      let titleCleared = false;
      let titleSentBeforeClear = false;
      const sent: string[] = [];

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1hB--asE' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'y') {
            stage = 'reply_dest';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              22: allowBoardReply
                ? '▲ 回應至 (F)看板 (M)作者信箱 (Q)取消？[F]'
                : '▲ 回應至 (M)作者信箱 (Q)取消？[M]',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'reply_dest') {
          if (text === 'q\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'f\r') {
            stage = 'reply_adopt';
            ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 21: '採用原標題[Y/n]?' });
          }
        } else if (stage === 'reply_adopt' && text === 'n\r') {
          stage = 'reply_title';
          titleCleared = false;
          ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：Re: Old' });
        } else if (stage === 'reply_title') {
          if (text === '\x19') {
            setTimeout(() => {
              titleCleared = true;
              ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
            }, 150);
          } else if (text.endsWith('\r')) {
            if (!titleCleared) titleSentBeforeClear = true;
            stage = 'reply_quote';
            ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '請問要引用原文嗎?[Y]' });
          }
        } else if (stage === 'reply_quote' && text === 'n\r') {
          stage = 'editor';
          ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
        } else if (stage === 'editor' && text === '\x18') {
          stage = 'save';
          ws.emitScreen({ 0: '【檔案處理】', 1: '[S/V]儲存' });
        } else if (stage === 'save' && text === 's\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const loginP = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await loginP;

        const noBoardP = s
          .replyArticle({ board: 'Test', aid: '#1hB--asE', body: 'hi' })
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(asError(await noBoardP).message).toContain('不支援回應至看板');
        expect(sent).toContain('q\r');
        expect(sent).not.toContain('f\r');

        allowBoardReply = true;
        const okP = s.replyArticle({
          board: 'Test',
          aid: '#1hB--asE',
          title: 'Re: Clean',
          body: 'hi',
          quoteOriginal: false,
        });
        await vi.advanceTimersByTimeAsync(5_000);
        await okP;
        expect(titleCleared).toBe(true);
        expect(titleSentBeforeClear).toBe(false);

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('pushArticle wraps idx > 0 timeouts/disconnects in PushPartialError, checks restrictions after 1/2/3 & y, chunks Nest payload, and emits PushArticleResult', async () => {
      type PushMode =
        | 'timeout_line2'
        | 'disconnect_line2'
        | 'restrict_after_choice'
        | 'restrict_after_commit'
        | 'nest_chunk';
      let mode: PushMode = 'timeout_line2';
      let stage = 'user';
      let lineIdx = 0;
      const nestFrames: Uint8Array[] = [];
      const sent: string[] = [];

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'X') {
            if (mode === 'nest_chunk') {
              stage = 'nest_multi';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                19: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                20: '',
                23: ' 留言 1/15  (^X)送出',
              });
            } else if (mode === 'timeout_line2' && lineIdx === 1) {
              // Hang silently on line 2 open
              return;
            } else if (mode === 'disconnect_line2' && lineIdx === 1) {
              ws.close();
            } else {
              stage = 'push_choice';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?',
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'push_choice' && (text === '1' || text === '2' || text === '3')) {
          if (mode === 'restrict_after_choice') {
            stage = 'vmsg';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '本板不開放噓文 [按任意鍵繼續]' });
          } else {
            stage = 'push_input';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '推 demo: ' });
          }
        } else if (stage === 'push_input' && text.endsWith('\r')) {
          stage = 'push_confirm';
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '確定[y/N]?' });
        } else if (stage === 'push_confirm' && text === 'y\r') {
          if (mode === 'restrict_after_commit') {
            stage = 'vmsg';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '抱歉, 禁止推薦 [按任意鍵繼續]' });
          } else {
            lineIdx++;
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        } else if (stage === 'vmsg' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'nest_multi') {
          if (text === '\x18') {
            stage = 'nest_confirm';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
            });
          } else {
            nestFrames.push(new TextEncoder().encode(text));
          }
        } else if (stage === 'nest_confirm' && text === 'y\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const loginFresh = async () => {
          stage = 'user';
          lineIdx = 0;
          const s = new PttBbsSession();
          const lp = s.login('demo', 'secret', { remember: false });
          await vi.advanceTimersByTimeAsync(20);
          env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          await vi.advanceTimersByTimeAsync(200);
          await lp;
          return s;
        };

        // 1. Timeout on idx=1 -> PushPartialError
        const s = await loginFresh();
        mode = 'timeout_line2';
        const pTimeout = s
          .pushArticle('Test', '#1Kd-77xF', 'push', '第一行\n第二行\n第三行')
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(10_000);
        const timeoutErr = await pTimeout;
        expect(timeoutErr).toBeInstanceOf(PushPartialError);
        expect((timeoutErr as PushPartialError).sentCount).toBe(1);
        expect((timeoutErr as PushPartialError).totalCount).toBe(3);
        expect((timeoutErr as PushPartialError).remainingText).toBe('第二行\n第三行');

        // 2. Restriction after classic 1/2/3 choice & after y\r commit
        lineIdx = 0;
        mode = 'restrict_after_choice';
        const pChoice = s.pushArticle('Test', '#1Kd-77xF', 'boo', 'hi').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(asError(await pChoice).message).toContain('不開放噓文');

        lineIdx = 0;
        mode = 'restrict_after_commit';
        const pCommit = s.pushArticle('Test', '#1Kd-77xF', 'push', 'hi').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(asError(await pCommit).message).toContain('禁止推文');

        // 3. Nest payload chunking (<= 64 UTF-8 bytes per frame, valid UTF-8) + PushArticleResult onResult
        mode = 'nest_chunk';
        nestFrames.length = 0;
        let capturedResult: PushArticleResult | undefined;
        const longLines = Array.from({ length: 16 }, (_, i) => `第${String(i + 1).padStart(2, '0')}行中文內容`).join('\n');
        const pNest = s.pushArticle('Test', '#1Kd-77xF', 'arrow', longLines, undefined, {
          onResult: (r) => {
            capturedResult = r;
          },
        });
        await vi.advanceTimersByTimeAsync(10_000);
        const nestCount = await pNest;
        expect(nestCount).toBe(15);
        expect(nestFrames.length).toBeGreaterThanOrEqual(4);
        const fatalDecoder = new TextDecoder('utf-8', { fatal: true });
        for (const frame of nestFrames) {
          expect(frame.byteLength).toBeLessThanOrEqual(64);
          expect(() => fatalDecoder.decode(frame)).not.toThrow();
        }
        expect(capturedResult).toMatchObject({ mode: 'nest', truncated: true });
        expect(capturedResult?.sentLines).toHaveLength(15);
        s.disconnect(false);

        // 4. Disconnect on idx=1 -> PushPartialError
        const s2 = await loginFresh();
        mode = 'disconnect_line2';
        const pDisc = s2
          .pushArticle('Test', '#1Kd-77xF', 'push', '一\n二\n三')
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(5_000);
        const discErr = await pDisc;
        expect(discErr).toBeInstanceOf(PushPartialError);
        expect((discErr as PushPartialError).sentCount).toBe(1);
        expect((discErr as PushPartialError).remainingText).toBe('二\n三');
        s2.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('editMyComment waits 1000ms for ^Y clear and aborts with Ctrl-C if lines remain uncleared', async () => {
      type EditCase = 'multi_timeout' | 'multi_slow_ok' | 'single_timeout';
      let editCase: EditCase = 'multi_timeout';
      let stage = 'user';
      const sent: string[] = [];

      const myCommentsScreen: Record<number, string> = {
        0: '【我的留言】                                           看板《Test》',
        1: ' 樓層  作者         預覽',
        2: '●  1F  demo         舊留言',
        23: ' 我的留言  (e)編輯 (q)離開',
      };

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'E') {
            stage = 'edit_choice';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'edit_choice' && text === '2\r') {
          stage = 'my_comments';
          ws.emitScreen(myCommentsScreen);
        } else if (stage === 'my_comments') {
          if (text === 'e') {
            if (editCase === 'single_timeout') {
              stage = 'edit_single';
              ws.emitScreen({
                ...myCommentsScreen,
                22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)',
                23: 'demo: 舊單行',
              });
            } else {
              stage = 'edit_multi';
              ws.emitScreen({
                18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                19: '舊多行內容',
                23: ' 留言 1/15  (^X)送出',
              });
            }
          } else if (text === 'q' || text.includes('\x1b[D')) {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        } else if (stage === 'edit_multi') {
          if (text === '\x19' && editCase === 'multi_slow_ok') {
            // 500ms RTT (> old 250ms limit, < new 1000ms limit)
            setTimeout(() => {
              ws.emitScreen({
                18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                19: '',
                23: ' 留言 1/15  (^X)送出',
              });
            }, 500);
          } else if (text === '\x03') {
            stage = 'discard_confirm';
            ws.emitScreen({ ...myCommentsScreen, 22: '確定要放棄嗎？[y/N]: ' });
          } else if (text === '\x18') {
            stage = 'edit_confirm';
            ws.emitScreen({
              ...myCommentsScreen,
              23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
            });
          }
        } else if (stage === 'edit_single') {
          if (text === '\x03') {
            stage = 'my_comments';
            ws.emitScreen(myCommentsScreen);
          }
        } else if (stage === 'discard_confirm' && text === 'y\r') {
          stage = 'my_comments';
          ws.emitScreen(myCommentsScreen);
        } else if (stage === 'edit_confirm' && text === 'y\r') {
          stage = 'my_comments';
          ws.emitScreen({ ...myCommentsScreen, 23: '留言已修改。' });
        } else if (stage === 'my_comments' && text === ' ') {
          ws.emitScreen(myCommentsScreen);
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const lp = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await lp;

        // 1. Multiline timeout -> Ctrl-C + discard confirm, never sends new text or ^X
        editCase = 'multi_timeout';
        sent.length = 0;
        const p1 = s.editMyComment('Test', '#1Kd-77xF', 1, 'NEVER_APPEND').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(asError(await p1).message).toContain('舊留言內容已清除');
        expect(sent).toContain('\x03');
        expect(sent).not.toContain('NEVER_APPEND');
        expect(sent).not.toContain('\x18');

        // 2. Single-line timeout -> Ctrl-C, never sends new text
        editCase = 'single_timeout';
        sent.length = 0;
        const p2 = s.editMyComment('Test', '#1Kd-77xF', 1, 'NEVER_SINGLE').catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(asError(await p2).message).toContain('舊留言內容已清除');
        expect(sent).toContain('\x03');
        expect(sent).not.toContain('NEVER_SINGLE\r');

        // 3. Slow 500ms ^Y RTT succeeds cleanly within 1000ms wait
        editCase = 'multi_slow_ok';
        sent.length = 0;
        const p3 = s.editMyComment('Test', '#1Kd-77xF', 1, '新內容');
        await vi.advanceTimersByTimeAsync(5_000);
        await p3;
        expect(sent).toContain('新內容');
        expect(sent).toContain('\x18');

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('editMyComment treats vtextarea 1;30 underscore rules as empty after ^Y and aborts if 0;7 user underscores remain', async () => {
      let stage = 'user';
      let mode: 'clear_to_rule' | 'stuck_user_underscores' = 'clear_to_rule';
      let ctrlYCount = 0;
      const sent: string[] = [];

      const myCommentsScreen: Record<number, string> = {
        0: '【我的留言】                                           看板《Test》',
        1: ' 樓層  作者         預覽',
        2: '●  1F  demo         舊多行內容',
        23: ' 我的留言  (e)編輯 (q)離開',
      };

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'E') {
            stage = 'edit_choice';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'edit_choice' && text === '2\r') {
          stage = 'my_comments';
          ws.emitScreen(myCommentsScreen);
        } else if (stage === 'my_comments') {
          if (text === 'e') {
            stage = 'edit_multi';
            ctrlYCount = 0;
            if (mode === 'clear_to_rule') {
              ws.emitScreen({
                20: '\x1b[1;36m請編輯留言內容\x1b[m (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                21: `  \x1b[0;7m第一段\x1b[m \x1b[0;1;30m${'_'.repeat(54)}\x1b[m`,
                22: `  \x1b[0;7m第二段\x1b[m \x1b[0;1;30m${'_'.repeat(54)}\x1b[m`,
                23: ' 修改留言 2/15  (^X)送出',
              });
            } else {
              ws.emitScreen({
                20: '\x1b[1;36m請編輯留言內容\x1b[m (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                21: `  \x1b[0;7m${'_'.repeat(60)}\x1b[m `,
                22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
                23: ' 修改留言 1/15  (^X)送出',
              });
            }
          } else if (text === 'q' || text.includes('\x1b[D')) {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        } else if (stage === 'edit_multi') {
          if (text === '\x19' && mode === 'clear_to_rule') {
            ctrlYCount++;
            if (ctrlYCount === 1) {
              setTimeout(() => {
                ws.emitScreen({
                  20: '\x1b[1;36m請編輯留言內容\x1b[m (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                  21: `  \x1b[0;7m第一段\x1b[m \x1b[0;1;30m${'_'.repeat(54)}\x1b[m`,
                  22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
                  23: ' 修改留言 1/15  (^X)送出',
                });
              }, 20);
            } else {
              setTimeout(() => {
                ws.emitScreen({
                  20: '\x1b[1;36m請編輯留言內容\x1b[m (Enter換行, ^Y刪行, ^X送出, ^C取消)',
                  21: `  \x1b[0;7m \x1b[m\x1b[0;1;30m${'_'.repeat(60)}\x1b[m`,
                  22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
                  23: ' 修改留言 1/15  (^X)送出',
                });
              }, 20);
            }
          } else if (text === '\x03') {
            stage = 'discard_confirm';
            ws.emitScreen({ ...myCommentsScreen, 22: '確定要放棄嗎？[y/N]: ' });
          } else if (text === '\x18') {
            stage = 'edit_confirm';
            ws.emitScreen({
              ...myCommentsScreen,
              23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
            });
          }
        } else if (stage === 'discard_confirm' && text === 'y\r') {
          stage = 'my_comments';
          ws.emitScreen(myCommentsScreen);
        } else if (stage === 'edit_confirm' && text === 'y\r') {
          stage = 'my_comments';
          ws.emitScreen({ ...myCommentsScreen, 23: '留言已修改。' });
        } else if (stage === 'my_comments' && text === ' ') {
          ws.emitScreen(myCommentsScreen);
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const lp = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await lp;

        // 1. Two-paragraph clear to VCLR_TEXTAREA_BLANK underscore rules succeeds cleanly.
        mode = 'clear_to_rule';
        sent.length = 0;
        const pOk = s.editMyComment('Test', '#1Kd-77xF', 1, '已更新');
        await vi.advanceTimersByTimeAsync(5_000);
        await pOk;
        expect(ctrlYCount).toBe(2);
        expect(sent).toContain('已更新');
        expect(sent).toContain('\x18');

        // 2. Full-width 0;7 user-typed underscores that fail to clear must abort with Ctrl-C.
        mode = 'stuck_user_underscores';
        sent.length = 0;
        const pAbort = s
          .editMyComment('Test', '#1Kd-77xF', 1, 'NEVER_WRITE')
          .catch((e) => e as Error);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(asError(await pAbort).message).toContain('舊留言內容已清除');
        expect(sent).toContain('\x03');
        expect(sent).not.toContain('NEVER_WRITE');
        expect(sent).not.toContain('\x18');

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('fetchArticleTailPushes guards isArticleReaderScreen before/after b and sets hasGap accurately (#17)', async () => {
      type TailMode = 'one_page' | 'two_page' | 'four_page' | 'exit_on_G' | 'exit_on_b';
      let mode: TailMode = 'one_page';
      let stage = 'user';
      const sent: string[] = [];

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'user' && text.includes(',')) {
          stage = 'pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          stage = 'sel_board';
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱:' });
        } else if (stage === 'sel_board' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board') {
          if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1hB--asE' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === '\r') {
            stage = 'reader';
            if (mode === 'one_page') {
              ws.emitScreen({
                0: '作者: op',
                23: '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~10 行',
              });
            } else {
              ws.emitScreen({
                0: '作者: op',
                1: 'OPENED_PAGE_1',
                23: '  瀏覽 第 1/4 頁 ( 25%)  目前顯示: 第 01~23 行',
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        } else if (stage === 'reader') {
          if (text === 'G') {
            if (mode === 'exit_on_G') {
              stage = 'board';
              ws.emitScreen(BOARD_LIST_SCREEN);
            } else if (mode === 'two_page') {
              ws.emitScreen({
                0: 'BOTTOM_LINE',
                23: '  瀏覽 第 2/2 頁 (100%)  目前顯示: 第 20~42 行',
              });
            } else {
              ws.emitScreen({
                0: 'BOTTOM_LINE_4',
                23: '  瀏覽 第 4/4 頁 (100%)  目前顯示: 第 70~92 行',
              });
            }
          } else if (text === 'b') {
            if (mode === 'exit_on_b') {
              stage = 'board';
              ws.emitScreen(BOARD_LIST_SCREEN);
            } else if (mode === 'two_page') {
              ws.emitScreen({
                0: 'TOP_LINE',
                23: '  瀏覽 第 1/2 頁 ( 55%)  目前顯示: 第 01~23 行',
              });
            } else {
              ws.emitScreen({
                0: 'PAGE_3_LINE',
                23: '  瀏覽 第 3/4 頁 ( 78%)  目前顯示: 第 49~71 行',
              });
            }
          } else if (text.includes('\x1b[D')) {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        }
      });
      cleanup = env.restore;

      vi.useFakeTimers();
      try {
        const s = new PttBbsSession();
        const lp = s.login('demo', 'secret', { remember: false });
        await vi.advanceTimersByTimeAsync(20);
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await vi.advanceTimersByTimeAsync(200);
        await lp;

        mode = 'one_page';
        const r1P = s.fetchArticleTailPushes('Test', '#1hB--asE');
        await vi.advanceTimersByTimeAsync(2_000);
        expect((await r1P).hasGap).toBe(false);

        mode = 'two_page';
        const r2P = s.fetchArticleTailPushes('Test', '#1hB--asE');
        await vi.advanceTimersByTimeAsync(2_000);
        expect((await r2P).hasGap).toBe(false);

        mode = 'four_page';
        const r4P = s.fetchArticleTailPushes('Test', '#1hB--asE');
        await vi.advanceTimersByTimeAsync(2_000);
        expect((await r4P).hasGap).toBe(true);

        // Exiting reader on 'G' must NOT send 'b' and must NOT return board chrome lines
        mode = 'exit_on_G';
        sent.length = 0;
        const rExitGP = s.fetchArticleTailPushes('Test', '#1hB--asE');
        await vi.advanceTimersByTimeAsync(5_000);
        const rExitG = await rExitGP;
        expect(sent).not.toContain('b');
        expect(rExitG.hasGap).toBe(true);
        expect(rExitG.rawLines.some((l) => l.includes('水桶一年'))).toBe(false);
        expect(rExitG.rawLines.some((l) => l.includes('OPENED_PAGE_1'))).toBe(true);

        // Exiting reader on 'b' must NOT merge board chrome lines into bottomPage
        mode = 'exit_on_b';
        sent.length = 0;
        const rExitBP = s.fetchArticleTailPushes('Test', '#1hB--asE');
        await vi.advanceTimersByTimeAsync(5_000);
        const rExitB = await rExitBP;
        expect(rExitB.hasGap).toBe(true);
        expect(rExitB.rawLines.some((l) => l.includes('水桶一年'))).toBe(false);
        expect(rExitB.rawLines.some((l) => l.includes('BOTTOM_LINE_4'))).toBe(true);

        s.disconnect(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('PTT Favorites native separators (FAVT_LINE)', () => {
    it('adds separators before/after boards (including append-at-bottom via L + M), handles limit vmsg, preserves folder items, and safely removes separators with fingerprint & cursor guards', async () => {
      type MockItem =
        | { kind: 'board'; board: string }
        | { kind: 'separator' }
        | { kind: 'folder'; title: string; items: MockItem[] };

      const root: MockItem[] = [
        { kind: 'board', board: 'Android' },
        { kind: 'folder', title: '遊戲', items: [{ kind: 'board', board: 'KOF' }] },
        { kind: 'board', board: 'Windows' },
      ];
      let cursorIdx = 0;
      let stage: 'login_user' | 'login_pass' | 'main' | 'fav' | 'fav_move' | 'fav_del' | 'fav_vmsg' =
        'login_user';
      let simulateLimit = false;
      let driftCursorOnDelete = false;
      let moveSrcIdx = 0;
      let moveBuf = '';
      const sent: string[] = [];

      const renderFav = (extra: Record<number, string> = {}) => {
        const s: Record<number, string> = {
          0: '【看板列表】                                  批踢踢實業坊',
          2: '  編號    看  板       類別 敘  述                                   人氣 版主',
          23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置 (L)加分隔線  (←)離開',
        };
        root.slice(0, 20).forEach((item, idx) => {
          const cur = idx === cursorIdx ? '●' : ' ';
          const num = String(idx + 1).padStart(5, ' ');
          if (item.kind === 'board') {
            s[3 + idx] = `${cur}${num} ˇ ${item.board.padEnd(12, ' ')} 綜合 ◎說明`;
          } else if (item.kind === 'separator') {
            s[3 + idx] = `${cur}${num}   ------------      ------------------------------------------`;
          } else {
            s[3 + idx] = `${cur}${num}   MyFavFolder  目錄 Σ${item.title}`;
          }
        });
        return { ...s, ...extra };
      };

      const env = installMockWs((text, ws) => {
        sent.push(text);
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
          return;
        }
        if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
          return;
        }
        if (stage === 'main' && text === 'f\r') {
          stage = 'fav';
          cursorIdx = 0;
          ws.emitScreen(renderFav());
          return;
        }
        if (stage === 'fav_vmsg' && text === ' ') {
          stage = 'fav';
          ws.emitScreen(renderFav());
          return;
        }
        if (stage === 'fav_move') {
          moveBuf += text;
          if (moveBuf.includes('\r')) {
            const dest = parseInt(moveBuf.replace(/\r/g, '').trim(), 10) - 1;
            moveBuf = '';
            stage = 'fav';
            if (Number.isInteger(dest) && dest >= 0 && dest < root.length) {
              const [moved] = root.splice(moveSrcIdx, 1);
              root.splice(dest, 0, moved);
              cursorIdx = dest;
            }
            ws.emitScreen(renderFav());
          }
          return;
        }
        if (stage === 'fav_del') {
          stage = 'fav';
          if (text.startsWith('y') && cursorIdx >= 0 && cursorIdx < root.length) {
            root.splice(cursorIdx, 1);
            cursorIdx = Math.max(0, Math.min(cursorIdx, root.length - 1));
          }
          ws.emitScreen(renderFav());
          return;
        }
        if (stage === 'fav') {
          if (text === '\x1b[D') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
            return;
          }
          if (text === '\x1b[1~' || text === '\x1b[H') {
            cursorIdx = 0;
            ws.emitScreen(renderFav());
            return;
          }
          const jump = /^(\d+)\r$/.exec(text);
          if (jump) {
            cursorIdx = Math.max(0, Math.min(root.length - 1, parseInt(jump[1], 10) - 1));
            ws.emitScreen(renderFav());
            return;
          }
          if (text === '\r' && root[cursorIdx]?.kind === 'folder') {
            const folder = root[cursorIdx] as Extract<MockItem, { kind: 'folder' }>;
            ws.emitScreen({
              0: '【看板列表】                                  批踢踢實業坊',
              2: '  編號    看  板       類別 敘  述                                   人氣 版主',
              3: `●    1 ˇ ${(folder.items[0] as Extract<MockItem, { kind: 'board' }>).board.padEnd(12, ' ')} 格鬥 ◎說明`,
              23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
            });
            return;
          }
          if (text === 'L') {
            if (simulateLimit) {
              stage = 'fav_vmsg';
              ws.emitScreen(renderFav({ 23: '新增失敗，分隔線/總最愛 數量達最大值。 [按任意鍵繼續]' }));
              return;
            }
            // Mirrors pttbbs fav_cmd_add_line_or_link: inserts at cursorIdx, pushing cursorIdx down
            root.splice(cursorIdx, 0, { kind: 'separator' });
            ws.emitScreen(renderFav());
            return;
          }
          if (text === 'M') {
            stage = 'fav_move';
            moveSrcIdx = cursorIdx;
            moveBuf = '';
            ws.emitScreen(renderFav({ 22: '請輸入新次序:' }));
            return;
          }
          if (text === 'd') {
            stage = 'fav_del';
            if (driftCursorOnDelete) {
              cursorIdx = 0; // simulate cursor drifting onto Android board
            }
            ws.emitScreen(renderFav({ 23: '你確定刪除嗎? [N/y]' }));
            return;
          }
        }
      });

      const session = new PttBbsSession();
      try {
        const loginP = session.login('demo', 'secret', { remember: false });
        await new Promise((r) => setTimeout(r, 15));
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await loginP;

        // Seed cached tree with subfolder contents (Android, [遊戲: KOF], Windows)
        await session.fetchFavoriteTree();
        expect(stage).toBe('main');

        // 1. Insert BEFORE Windows (#3) -> focuses #3 and sends 'L' (no 'M' needed)
        const r1 = await session.addFavoriteSeparator('Windows', 'before');
        expect(stage).toBe('main');
        expect(r1.tree.map((n) => (n.kind === 'board' ? n.board : n.kind))).toEqual([
          'Android',
          'folder',
          'separator',
          'Windows',
        ]);
        expect(r1.tree[1].kind === 'folder' ? r1.tree[1].items : []).toEqual([
          { kind: 'board', board: 'KOF', pttIndex: 1 },
        ]);
        expect(sent).toContain('L');
        expect(sent).not.toContain('M');

        // 2. Append AFTER last entry Windows (#4) -> inserts at #4, then moves to #5 via 'M'
        sent.length = 0;
        const r2 = await session.addFavoriteSeparator('Windows', 'after');
        expect(stage).toBe('main');
        expect(r2.tree.map((n) => (n.kind === 'board' ? n.board : n.kind))).toEqual([
          'Android',
          'folder',
          'separator',
          'Windows',
          'separator',
        ]);
        expect(sent).toContain('L');
        expect(sent).toContain('M');

        // 3. Limit vmsg is dismissed cleanly and throws actionable message without mutating root
        simulateLimit = true;
        await expect(session.addFavoriteSeparator('Android', 'after')).rejects.toThrow('已達上限');
        expect(stage).toBe('main');
        simulateLimit = false;

        // 4. Neighbor fingerprint mismatch aborts remove without sending 'd'
        sent.length = 0;
        await expect(
          session.removeFavoriteSeparator(0, { prevBoard: 'WrongBoard', nextBoard: 'Windows' }),
        ).rejects.toThrow('順序已變更');
        expect(sent).not.toContain('d');
        expect(stage).toBe('main');

        // 5. Cursor drift onto a board during delete confirmation sends 'n\r' and spares Android
        driftCursorOnDelete = true;
        sent.length = 0;
        await expect(
          session.removeFavoriteSeparator(0, { prevBoard: 'Android', nextBoard: 'Windows' }),
        ).rejects.toThrow('游標位置異常');
        expect(sent).toContain('n\r');
        expect(sent).not.toContain('y\r');
        expect(root[0]).toEqual({ kind: 'board', board: 'Android' });
        driftCursorOnDelete = false;

        // 6. Valid removal deletes the 1st separator (ordinal 0) and preserves folder items
        const r3 = await session.removeFavoriteSeparator(0, {
          prevBoard: 'Android',
          nextBoard: 'Windows',
        });
        expect(stage).toBe('main');
        expect(r3.tree.map((n) => (n.kind === 'board' ? n.board : n.kind))).toEqual([
          'Android',
          'folder',
          'Windows',
          'separator',
        ]);
        expect(r3.tree[1].kind === 'folder' ? r3.tree[1].items : []).toEqual([
          { kind: 'board', board: 'KOF', pttIndex: 1 },
        ]);
      } finally {
        session.disconnect(false);
        env.restore();
      }
    });
  });
});

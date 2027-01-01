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

import {
  PttBbsSession,
} from './session';
import {
  createFastIt,
  BOARD_LIST_SCREEN,
  installMockWs,
  MAIL_MENU_SCREEN,
  MAIN_MENU_SCREEN,
} from './sessionTestHelpers';

const fastIt = createFastIt(it, vi);

describe('PttBbsSession protocol state machine (core)', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    vi.useRealTimers();
    cleanup?.();
    cleanup = null;
    nativeBridge.isNative = false;
    nativeBridge.storedCreds = { username: null, password: null };
    nativeBridge.vaultAccounts = [];
    nativeBridge.activeUsername = null;
    nativeBridge.listeners.clear();
    vi.restoreAllMocks();
  });

  fastIt('re-indexes cachedMailList and clears cachedMailDetails after deleteMail without resurrecting stale indices', async () => {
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

  fastIt('handles replyArticle with 採用原標題 on row 21, custom title, and 檔案處理 one-shot save', async () => {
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

  fastIt('returns newly published { aid, articleId } past pinned ★ notices via $ -> k -> Q', async () => {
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

  fastIt('deletes own article via 2026 full-screen form + pressanykey and handles m-marked rejection cleanly', async () => {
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

  fastIt('fetches multi-page favorites (>4 pages, folders/separators, remembered cursor, split frame) with cache & deduplication', async () => {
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

  fastIt('supports safe two-way addFavoriteBoard / removeFavoriteBoard with CompleteBoard echo guard & rollback', async () => {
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

  fastIt('moves favorites UP/DOWN across pages with interleaved folders & separators, clamping, and no-op handling', async () => {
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

  fastIt('keeps logging_in through stale screen + echo on respondKickDuplicate(true/false) and logs in on first call', async () => {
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

  fastIt('handles stale screen on submit2faCode, distinguishes actual 2FA error, and completes login on valid code', async () => {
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
});

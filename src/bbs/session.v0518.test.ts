import { afterEach, describe, expect, it, vi } from 'vitest';

const nativeBridge = vi.hoisted(() => ({
  isNative: false,
  loadCredentials: vi.fn<
    (opts?: { username?: string }) => Promise<{ username: string | null; password: string | null }>
  >(),
  saveCredentials: vi.fn<(opts: { username: string; password: string }) => Promise<void>>(),
  clearCredentials: vi.fn<
    (opts?: { username?: string; deactivateOnly?: boolean }) => Promise<void>
  >(),
  listSavedAccounts: vi.fn<() => Promise<{ accounts: string[]; activeUsername: string | null }>>(),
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
    },
  };
});

import { PttBbsSession, PushPartialError } from './session';
import {
  createFastIt,
  BOARD_LIST_SCREEN,
  FakePttWebSocket,
  MAIN_MENU_SCREEN,
  installMockWs,
} from './sessionTestHelpers';

const fastIt = createFastIt(it, vi);

const MY_COMMENTS_SCREEN: Record<number, string> = {
  0: ' 我的留言  修改留言',
  1: '  樓 層 | 作  者     | 內  容',
  2: '>     1 demo         原始留言',
  23: ' 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明',
};

const EDIT_CHOICE_SCREEN: Record<number, string> = {
  ...BOARD_LIST_SCREEN,
  23: '編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ',
};

async function startLoggedInSession(
  handler: (text: string, ws: FakePttWebSocket, state: { stage: string }) => void,
) {
  const state = { stage: 'login_user' };
  const env = installMockWs((text, ws) => {
    if (state.stage === 'login_user' && text.includes(',')) {
      state.stage = 'login_pass';
      ws.emitScreen({ 21: '請輸入您的密碼：' });
      return;
    }
    if (state.stage === 'login_pass' && text.endsWith('\r')) {
      state.stage = 'main';
      ws.emitScreen(MAIN_MENU_SCREEN);
      return;
    }
    if (state.stage === 'main' && text === 's') {
      state.stage = 'board_prompt';
      ws.emitScreen({ ...MAIN_MENU_SCREEN, 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
      return;
    }
    if (state.stage === 'board_prompt' && text.endsWith('\r')) {
      state.stage = 'board';
      ws.emitScreen(BOARD_LIST_SCREEN);
      return;
    }
    if (state.stage === 'board' && text.startsWith('#')) {
      ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
      setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
      return;
    }
    if (state.stage === 'board' && (text === '\x1b[D' || text === 'q')) {
      state.stage = 'main';
      ws.emitScreen(MAIN_MENU_SCREEN);
      return;
    }
    handler(text, ws, state);
  });

  const session = new PttBbsSession();
  const loginPromise = session.login('demo', 'secret', { remember: false });
  await new Promise((r) => setTimeout(r, 15));
  env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
  await loginPromise;
  return { session, env, state };
}

describe('PttBbsSession v0.5.18 stability regressions', () => {
  let restoreWs: (() => void) | null = null;
  let activeSession: PttBbsSession | null = null;

  afterEach(() => {
    vi.useRealTimers();
    try {
      activeSession?.disconnect();
    } catch {
      // ignore teardown errors
    }
    activeSession = null;
    restoreWs?.();
    restoreWs = null;
    nativeBridge.isNative = false;
    nativeBridge.loadCredentials.mockReset();
    nativeBridge.saveCredentials.mockReset();
    nativeBridge.clearCredentials.mockReset();
    nativeBridge.listSavedAccounts.mockReset();
    vi.restoreAllMocks();
  });

  it('does not false-trigger pressanykey on echoed 任意鍵 in classic pushArticle (including split commit packet)', async () => {
    const pushText = '按任意鍵繼續';
    const { session, env } = await startLoggedInSession((text, ws, state) => {
      if (state.stage === 'board' && text === 'X') {
        state.stage = 'push_input';
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          22: '※ 時間太近, 使用 → 加註方式',
          23: '→ demo: ',
        });
      } else if (state.stage === 'push_input' && text.endsWith('\r')) {
        state.stage = 'push_confirm';
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          23: `→ demo: ${pushText}  確定[y/N]? `,
        });
      } else if (state.stage === 'push_confirm' && text === 'y\r') {
        state.stage = 'push_committing';
        // Packet 1: strips `確定[y/N]?` while leaving the echoed `→ demo: 按任意鍵繼續` on row 23.
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          22: '',
          23: `→ demo: ${pushText}`,
        });
        setTimeout(() => {
          state.stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }, 40);
      }
    });
    activeSession = session;
    restoreWs = env.restore;

    const sent = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', pushText);
    expect(sent).toBe(1);
  });

  it('does not false-trigger pressanykey on echoed 任意鍵 in Nest single-line pushArticle', async () => {
    const commentText = '請按任意鍵繼續測試';
    const { session, env } = await startLoggedInSession((text, ws, state) => {
      if (state.stage === 'board' && text === 'X') {
        state.stage = 'nest_input';
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
          23: 'demo: ',
        });
      } else if (state.stage === 'nest_input' && text.endsWith('\r')) {
        state.stage = 'nest_confirm';
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          22: '確定要送出嗎？[y/N]: ',
          23: `demo: ${commentText}`,
        });
      } else if (state.stage === 'nest_confirm' && text === 'y\r') {
        state.stage = 'nest_committing';
        // Split packet removes confirm line while echoed `demo: 請按任意鍵繼續測試` stays on row 23.
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          22: '',
          23: `demo: ${commentText}`,
        });
        setTimeout(() => {
          state.stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        }, 40);
      }
    });
    activeSession = session;
    restoreWs = env.restore;

    const sent = await session.pushArticle('Test', '#1Kd-77xF', 'arrow', commentText);
    expect(sent).toBe(1);
  });

  fastIt('waits past echoed 任意鍵/留言已修改 in editMyComment and rejects unexpected row-23 failure banners on edit/delete', async () => {
    let mode: 'edit_ok_echo' | 'edit_fail' | 'delete_fail' = 'edit_ok_echo';
    const { session, env } = await startLoggedInSession((text, ws, state) => {
      if (state.stage === 'board' && text === 'E') {
        state.stage = 'edit_choice';
        ws.emitScreen(EDIT_CHOICE_SCREEN);
      } else if (state.stage === 'edit_choice' && text === '2\r') {
        state.stage = 'my_comments';
        ws.emitScreen(MY_COMMENTS_SCREEN);
      } else if (state.stage === 'my_comments' && text === 'e') {
        state.stage = 'edit_single';
        ws.emitScreen({
          ...MY_COMMENTS_SCREEN,
          22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)',
          23: 'demo: 原始留言',
        });
      } else if (state.stage === 'edit_single' && text === '\x19') {
        ws.emitScreen({
          ...MY_COMMENTS_SCREEN,
          22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)',
          23: 'demo: ',
        });
      } else if (state.stage === 'edit_single' && text.endsWith('\r')) {
        state.stage = 'edit_single_confirm';
        ws.emitScreen({
          ...MY_COMMENTS_SCREEN,
          22: '確定要送出嗎？[y/N]: ',
          23: `demo: ${text.slice(0, -1)}`,
        });
      } else if (state.stage === 'edit_single_confirm' && text === 'y\r') {
        if (mode === 'edit_ok_echo') {
          // Intermediate packet keeps echoed user row with `留言已修改 按任意鍵繼續`.
          ws.emitScreen({
            ...MY_COMMENTS_SCREEN,
            22: '',
            23: 'demo: 留言已修改 按任意鍵繼續',
          });
          setTimeout(() => {
            state.stage = 'my_comment_vmsg';
            ws.emitScreen({ ...MY_COMMENTS_SCREEN, 23: '留言已修改。' });
          }, 40);
        } else {
          state.stage = 'my_comment_vmsg';
          ws.emitScreen({ ...MY_COMMENTS_SCREEN, 23: '修改留言失敗。 [按任意鍵繼續]' });
        }
      } else if (state.stage === 'my_comments' && text === 'd') {
        state.stage = 'del_confirm';
        ws.emitScreen({ ...MY_COMMENTS_SCREEN, 23: '確定要刪除此留言嗎？[y/N] ' });
      } else if (state.stage === 'del_confirm' && text === 'y\r') {
        state.stage = 'my_comment_vmsg';
        ws.emitScreen({ ...MY_COMMENTS_SCREEN, 23: '刪除留言失敗。 [按任意鍵繼續]' });
      } else if (state.stage === 'my_comment_vmsg' && text === ' ') {
        state.stage = 'my_comments';
        ws.emitScreen(MY_COMMENTS_SCREEN);
      } else if (state.stage === 'my_comments' && (text === '\x1b[D' || text === 'q')) {
        state.stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
      }
    });
    activeSession = session;
    restoreWs = env.restore;

    mode = 'edit_ok_echo';
    await expect(
      session.editMyComment('Test', '#1Kd-77xF', 1, '留言已修改 按任意鍵繼續'),
    ).resolves.toBeUndefined();

    mode = 'edit_fail';
    await expect(session.editMyComment('Test', '#1Kd-77xF', 1, '新內容')).rejects.toThrow(
      '修改留言失敗',
    );

    mode = 'delete_fail';
    await expect(session.deleteMyComment('Test', '#1Kd-77xF', 1)).rejects.toThrow('刪除留言失敗');
  });

  it('isolates saved account status when captureDisconnectedLoginBlock fires for a foreign account', async () => {
    const storage = new Map<string, string>([['minptt_analytics_opt_out', '1']]);
    const env = installMockWs(() => {});
    (globalThis.window as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v));
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
      key: () => null,
      length: 0,
    };
    restoreWs = env.restore;

    const session = new PttBbsSession();
    activeSession = session;
    const priv = session as unknown as {
      hasSavedCredentials: boolean;
      savedUsername: string | null;
      status: string;
      authEpoch: number;
      screen: { feed(text: string): void; getPlainText(): string };
      screenRevision: number;
      captureDisconnectedLoginBlock(
        err: unknown,
        epoch: number,
        owner: string | null | undefined,
        beforeText: string,
        beforeRev: number,
      ): Error | null;
      getCooldownUntilForUser(user: string): number;
    };

    priv.hasSavedCredentials = true;
    priv.savedUsername = 'savedUser';
    priv.status = 'disconnected';
    priv.screen.feed('\x1b[2J\x1b[10;1H[PTT DDoS/BOT 偵測系統] 暫停連線 15 分鐘');
    priv.screenRevision += 1;

    const err = priv.captureDisconnectedLoginBlock(
      new Error('closed'),
      priv.authEpoch,
      'otherUser',
      '',
      0,
    );
    expect(err).not.toBeNull();
    expect(session.getSnapshot().status).toBe('disconnected');
    expect(session.getSnapshot().lastError).toBeNull();
    expect(storage.get('minptt_bbs_login_cooldown_v2') ?? '').toContain('otheruser');
  });

  it('keeps connected_guest + activeLoginPromise in reconnecting state and prevents refreshSavedAccounts from wiping saved credentials', async () => {
    nativeBridge.isNative = true;
    nativeBridge.listSavedAccounts.mockResolvedValue({ accounts: [], activeUsername: null });
    const env = installMockWs(() => {});
    restoreWs = env.restore;

    const session = new PttBbsSession();
    activeSession = session;
    const priv = session as unknown as {
      hasSavedCredentials: boolean;
      savedUsername: string | null;
      status: string;
      authenticated: boolean;
      activeLoginPromise: Promise<void> | null;
    };

    priv.hasSavedCredentials = true;
    priv.savedUsername = 'savedUser';
    priv.status = 'connected_guest';
    priv.authenticated = false;
    priv.activeLoginPromise = new Promise<void>(() => {});

    expect(session.getSnapshot().accountState).toBe('reconnecting');

    await session.refreshSavedAccounts();
    expect(session.getSnapshot().hasSavedCredentials).toBe(true);
    expect(session.getSnapshot().savedUsername).toBe('savedUser');
  });

  it('recovers empty-error status in tryAutoLogin on non-silent credential failure and silent guard block', async () => {
    nativeBridge.isNative = true;
    nativeBridge.listSavedAccounts.mockResolvedValue({
      accounts: ['savedUser'],
      activeUsername: 'savedUser',
    });
    nativeBridge.loadCredentials.mockRejectedValueOnce(new Error('Keychain locked'));
    const env = installMockWs(() => {});
    restoreWs = env.restore;

    const session = new PttBbsSession();
    activeSession = session;
    const priv = session as unknown as {
      hasSavedCredentials: boolean;
      savedUsername: string | null;
      status: string;
      statusMessage: string;
      lastError: string | null;
      autoLoginGuards: Map<string, { lastAttemptAt: number; attemptTimestamps: number[]; backoffUntil: number; consecutiveFailures: number }>;
    };

    priv.hasSavedCredentials = true;
    priv.savedUsername = 'savedUser';
    priv.status = 'error';
    priv.statusMessage = '正在自動重連 PTT…';
    priv.lastError = null;

    await session.tryAutoLogin(false).catch(() => {});
    expect(session.getSnapshot().status).toBe('error');
    expect(session.getSnapshot().lastError).toBe('Keychain locked');

    // Silent tryAutoLogin hitting active anti-storm guard clears stale status='error' with null lastError.
    priv.status = 'error';
    priv.lastError = null;
    priv.autoLoginGuards.set('saveduser', {
      lastAttemptAt: Date.now(),
      attemptTimestamps: [Date.now()],
      backoffUntil: 0,
      consecutiveFailures: 0,
    });
    nativeBridge.loadCredentials.mockResolvedValueOnce({
      username: 'savedUser',
      password: 'secret',
    });
    const ok = await session.tryAutoLogin(true);
    expect(ok).toBe(false);
    expect(session.getSnapshot().status).toBe('disconnected');
  });

  it('ignores initial welcome-banner rate-limit notice when login prompt remains visible after wrong password', async () => {
    const storage = new Map<string, string>([['minptt_analytics_opt_out', '1']]);
    let stage = 'user';
    const env = installMockWs((text, ws) => {
      if (stage === 'user' && text.includes(',')) {
        stage = 'pass';
        ws.emitPatch({ 21: '請輸入您的密碼：' });
      } else if (stage === 'pass' && text.endsWith('\r')) {
        stage = 'done';
        // Banner still contains `登入太頻繁` and row 20 still says `請輸入代號`, while row 22 rejects password.
        ws.emitPatch({ 22: '密碼不對或無此帳號。' });
      }
    });
    (globalThis.window as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v));
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
      key: () => null,
      length: 0,
    };
    restoreWs = env.restore;

    const session = new PttBbsSession();
    activeSession = session;
    const p = session.login('demo', 'wrong', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({
      5: '公告：請勿登入太頻繁以免觸發系統防護',
      20: '請輸入代號，或以 guest 參觀：',
    });

    await expect(p).rejects.toThrow(/密碼/);
    expect(storage.get('minptt_bbs_login_cooldown_v2') ?? '').toBe('');
  });

  it('still detects a freshly emitted post-password DDoS block even when the initial welcome banner had an advisory and row 20 stays visible', async () => {
    const storage = new Map<string, string>([['minptt_analytics_opt_out', '1']]);
    let stage = 'user';
    const env = installMockWs((text, ws) => {
      if (stage === 'user' && text.includes(',')) {
        stage = 'pass';
        ws.emitPatch({ 21: '請輸入您的密碼：' });
      } else if (stage === 'pass' && text.endsWith('\r')) {
        stage = 'done';
        ws.emitPatch({ 22: '[PTT DDoS/BOT 偵測系統] 暫停連線 15 分鐘' });
      }
    });
    (globalThis.window as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v));
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
      key: () => null,
      length: 0,
    };
    restoreWs = env.restore;

    const session = new PttBbsSession();
    activeSession = session;
    const p = session.login('demo', 'secret', { remember: false });
    await new Promise((r) => setTimeout(r, 15));
    env.getWs().emitScreen({
      5: '公告：請勿登入太頻繁以免觸發系統防護',
      20: '請輸入代號，或以 guest 參觀：',
    });

    await expect(p).rejects.toThrow(/暫停|頻繁|防護|限制/);
    expect(storage.get('minptt_bbs_login_cooldown_v2') ?? '').toContain('demo');
  });

  fastIt('aborts pushArticle before transmitting line 2 when AbortController fires inside onProgress at info.sent === 1', async () => {
    let xCount = 0;
    const { session, env } = await startLoggedInSession((text, ws, state) => {
      if (state.stage === 'board' && text === 'X') {
        xCount += 1;
        state.stage = 'push_input';
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          22: '※ 時間太近, 使用 → 加註方式',
          23: '→ demo: ',
        });
      } else if (state.stage === 'push_input' && text.endsWith('\r')) {
        state.stage = 'push_confirm';
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          23: `→ demo: ${text.slice(0, -1)}  確定[y/N]? `,
        });
      } else if (state.stage === 'push_confirm' && text === 'y\r') {
        state.stage = 'board';
        ws.emitScreen(BOARD_LIST_SCREEN);
      }
    });
    activeSession = session;
    restoreWs = env.restore;

    const ac = new AbortController();
    let caught: unknown = null;
    try {
      await session.pushArticle(
        'Test',
        '#1Kd-77xF',
        'arrow',
        '第一行\n第二行',
        (_cur, _total, info) => {
          if ((info?.sent ?? 0) >= 1) ac.abort();
        },
        { signal: ac.signal },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PushPartialError);
    expect(caught).toMatchObject({ sentCount: 1, cancelled: true, remainingText: '第二行' });
    expect(xCount).toBe(1);
  });
});

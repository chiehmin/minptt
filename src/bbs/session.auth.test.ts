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
  AUTO_LOGIN_FAILURE_BACKOFF_MS,
  AUTO_LOGIN_GUARD_STORAGE_KEY,
  AUTO_LOGIN_MAX_PER_WINDOW,
  AUTO_LOGIN_MIN_INTERVAL_MS,
  AUTO_LOGIN_WINDOW_MS,
  evaluateAutoLoginGuard,
  PttBbsSession,
} from './session';
import { base64ToBytes, bytesToBase64 } from '../native/pttNative';
import { clearAllDailyLoginState } from '../lib/bbsDailyLogin';
import {
  createFastIt,
  BOARD_LIST_SCREEN,
  FakePttWebSocket,
  installMockWs,
  MAIL_MENU_SCREEN,
  MAIN_MENU_SCREEN,
} from './sessionTestHelpers';

const fastIt = createFastIt(it, vi);

describe('PttBbsSession protocol state machine (auth & concurrency)', () => {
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

    fastIt('transitions cleanly across all 4 accountStates, hydrates savedUsername safely, and wipes on wrong password or explicit logout', async () => {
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

    fastIt('auto-waits for reconnect on favorite mutations and BBS actions (moveFavoriteBoard & fetchMailList) with clear statusMessage phases', async () => {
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

    fastIt('runs full native offline_ready -> auto-reconnect (duplicate + wrong attempt + unfinished draft + anykey) -> post -> editTitle -> push -> delete E2E', async () => {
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

    fastIt('supports multi-account MRU ordering, switchAccount with cache clearing, removeSavedAccount, targeted wrong-password removal, and per-account DDoS cooldown isolation', async () => {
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

    fastIt('isolates failed switchAccount / manual login errors and per-account cooldowns so cmturtle DDoS never bleeds onto gorilla1234', async () => {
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

    fastIt('rejects queued userA ops on switchAccount(userB) and prevents cache poisoning during ensureMainMenu (Issue #13)', async () => {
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

    fastIt('edits article title via T (row 22 標題： -> Ctrl-Y -> new title -> 確定(Y/N)?[n] -> y), validates limits, and handles permission denial', async () => {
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
      const err = await session
        .editArticleTitle({
          board: 'Test',
          aid: '#1Kd-77xF',
          title: '[測試] NotAuthor',
        })
        .catch((e) => e as Error);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('無法修改標題，請確認您為該篇文章作者');
      expect(session.getSnapshot().status).toBe('logged_in');

      session.disconnect(false);
    });

    fastIt('edits article body via E (vedit) preserving header, body dividers, origin footer, and pushes on both short and multi-screen posts', async () => {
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
      const err = await session
        .editArticleBody({
          board: 'Test',
          aid: '#1Kd-77xF',
          body: 'Should fail',
        })
        .catch((e) => e as Error);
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
      require2fa?: () => boolean;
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
            if (opts.require2fa?.()) {
              emitScreen({ 20: '請輸入兩步驟驗證碼：' });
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

    it('tryDailyAutoLogin aborts silently on 2FA without leaving needs_2fa or retrying the same UTC+8 day, records lastConnectedAt, and clears user record on removal (Issue #97)', async () => {
      let nowMs = Date.parse('2027-01-02T09:00:00+08:00');
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let trigger2fa = true;
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
        require2fa: () => trigger2fa,
      });
      cleanup = env.restore;

      const session = new PttBbsSession();
      expect(await session.tryDailyAutoLogin()).toBe(false);
      expect(env.getConnectCount()).toBe(1);
      expect(nativeBridge.wsClose).toHaveBeenCalled();
      expect(session.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        isAuthenticated: false,
        lastError: null,
        lastConnectedAt: null,
      });

      // Even hours later on the same UTC+8 day, after anti-storm 3m guard expired, zero retries
      nowMs = Date.parse('2027-01-02T22:00:00+08:00');
      expect(await session.tryDailyAutoLogin()).toBe(false);
      expect(env.getConnectCount()).toBe(1);

      // Next UTC+8 day -> succeeds and updates lastConnectedAt
      trigger2fa = false;
      nowMs = Date.parse('2027-01-03T08:00:00+08:00');
      expect(await session.tryDailyAutoLogin()).toBe(true);
      expect(env.getConnectCount()).toBe(2);
      expect(session.getSnapshot().isAuthenticated).toBe(true);
      expect(session.getSnapshot().lastConnectedAt).toBe(nowMs);

      // Removing the saved account drops userA's lastConnectedAt while keeping device cooldown
      await session.removeSavedAccount('userA');
      expect(session.getSnapshot().lastConnectedAt).toBeNull();
      const rawDaily = env.storageMap.get('minptt_bbs_daily_login_v1');
      expect(rawDaily).toBeTruthy();
      const parsed = JSON.parse(rawDaily!) as {
        lastAnyLoginAt?: number;
        lastAnyLoginUser?: string;
        users: Record<string, unknown>;
      };
      expect(parsed.users.usera).toBeUndefined();
      expect(parsed.lastAnyLoginUser).toBeUndefined();
      expect(parsed.lastAnyLoginAt).toBe(nowMs);
    });

    it('tryDailyAutoLogin fails closed on storage quota error, cross-account vault drift, and mid-flight backgrounding (Issue #97)', async () => {
      const nowMs = Date.parse('2027-01-04T09:00:00+08:00');
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      const env = setupNativeGuardEnv({
        initialStorage: { minptt_bbs_saved_user: 'userA' },
      });
      cleanup = () => {
        clearAllDailyLoginState();
        env.restore();
      };

      // 1. localStorage.setItem throws -> fail closed before touching vault or WebSocket
      const origSetItem = window.localStorage.setItem.bind(window.localStorage);
      window.localStorage.setItem = () => {
        throw new Error('QuotaExceededError');
      };
      const session1 = new PttBbsSession();
      expect(await session1.tryDailyAutoLogin()).toBe(false);
      expect(nativeBridge.loadCredentials).not.toHaveBeenCalled();
      expect(env.getConnectCount()).toBe(0);

      // Restore writable storage & clear in-memory fallback before next sub-case
      window.localStorage.setItem = origSetItem;
      clearAllDailyLoginState();

      // 2. loadCredentials() returns a different user than savedUsername -> abort silently & sync metadata
      nativeBridge.loadCredentials.mockResolvedValueOnce({ username: 'userB', password: 'pwB' });
      const session2 = new PttBbsSession();
      expect(await session2.tryDailyAutoLogin()).toBe(false);
      expect(env.getConnectCount()).toBe(0);
      expect(env.storageMap.get('minptt_bbs_saved_user')).toBe('userB');
      expect(session2.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        isAuthenticated: false,
      });

      // 3. App backgrounds while loadCredentials() is pending -> abort cleanly to standby
      clearAllDailyLoginState();
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      let resolveCreds!: (v: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () => new Promise((r) => { resolveCreds = r; }),
      );
      let foreground = true;
      const session3 = new PttBbsSession();
      const pending = session3.tryDailyAutoLogin({ isForeground: () => foreground });
      foreground = false;
      resolveCreds({ username: 'userA', password: 'pwA' });
      expect(await pending).toBe(false);
      expect(env.getConnectCount()).toBe(0);
      expect(session3.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        statusMessage: '待命中 · 操作時自動連線',
        isAuthenticated: false,
        lastError: null,
      });

      // 4. Backgrounding mid-loadCredentials from a prior `error` status still resets cleanly to `disconnected`
      clearAllDailyLoginState();
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      let resolveCreds4!: (v: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () => new Promise((r) => { resolveCreds4 = r; }),
      );
      let fg4 = true;
      const session4 = new PttBbsSession();
      (session4 as unknown as { status: string; statusMessage: string }).status = 'error';
      (session4 as unknown as { statusMessage: string }).statusMessage = '上次逾時';
      const pending4 = session4.tryDailyAutoLogin({ isForeground: () => fg4 });
      fg4 = false;
      resolveCreds4({ username: 'userA', password: 'pwA' });
      expect(await pending4).toBe(false);
      expect(session4.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        statusMessage: '待命中 · 操作時自動連線',
        lastError: null,
      });

      // 5. connectNative background pause right before wsConnect: enters connectNative, 0 WS, no error flash, no failure backoff, listeners removed
      clearAllDailyLoginState();
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      let fg5 = true;
      const session5 = new PttBbsSession();
      const observedStatuses5: string[] = [];
      const unsub5 = session5.subscribe((s) => observedStatuses5.push(s.status));
      let enteredConnectNative5 = false;
      nativeBridge.wsClose.mockClear();
      nativeBridge.wsClose.mockImplementationOnce(async () => {
        enteredConnectNative5 = true;
        fg5 = false;
      });
      expect(await session5.tryDailyAutoLogin({ isForeground: () => fg5 })).toBe(false);
      unsub5();
      await Promise.resolve();
      await Promise.resolve();
      expect(enteredConnectNative5).toBe(true);
      expect(nativeBridge.wsClose.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(observedStatuses5).toContain('connecting');
      expect(observedStatuses5).not.toContain('error');
      expect(env.getConnectCount()).toBe(0);
      const totalListeners5 = Array.from(nativeBridge.listeners.values()).reduce(
        (sum, set) => sum + set.size,
        0,
      );
      expect(totalListeners5).toBe(0);
      expect(session5.getSnapshot()).toMatchObject({
        accountState: 'offline_ready',
        status: 'disconnected',
        statusMessage: '待命中 · 操作時自動連線',
        lastError: null,
      });
      const guards5 = (
        session5 as unknown as { autoLoginGuards: Map<string, { consecutiveFailures?: number }> }
      ).autoLoginGuards;
      expect(guards5.get('usera')?.consecutiveFailures ?? 0).toBe(0);

      // 6. Non-silent tryAutoLogin(false) upgrade overrides autoLoginIsForeground and succeeds
      clearAllDailyLoginState();
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      let resolveCreds6!: (v: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockImplementationOnce(
        () => new Promise((r) => { resolveCreds6 = r; }),
      );
      let fg6 = true;
      const session6 = new PttBbsSession();
      const silentP = session6.tryDailyAutoLogin({ isForeground: () => fg6 });
      const upgradedP = session6.tryAutoLogin(false);
      fg6 = false;
      resolveCreds6({ username: 'userA', password: 'pwA' });
      expect(await upgradedP).toBe(true);
      expect(await silentP).toBe(true);
      expect(env.getConnectCount()).toBe(1);
      session6.disconnect(false);

      // 6b. Microtask-gap upgrade: tryAutoLogin(false) invoked after connectNative pauses silently retries once and succeeds
      clearAllDailyLoginState();
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      let fg6b = true;
      let sawConnecting6b = false;
      let upgraded6b: Promise<boolean> | null = null;
      const session6b = new PttBbsSession();
      const unsub6b = session6b.subscribe((s) => {
        if (s.status === 'connecting') sawConnecting6b = true;
        else if (sawConnecting6b && s.status === 'disconnected' && !upgraded6b) {
          upgraded6b = session6b.tryAutoLogin(false);
        }
      });
      nativeBridge.wsClose.mockImplementationOnce(async () => {
        fg6b = false;
      });
      const silent6b = session6b.tryDailyAutoLogin({ isForeground: () => fg6b });
      expect(await silent6b).toBe(true);
      expect(upgraded6b).not.toBeNull();
      expect(await upgraded6b!).toBe(true);
      unsub6b();
      expect(env.getConnectCount()).toBe(2);
      session6b.disconnect(false);

      // 7. removeSavedAccount cancels in-flight unauthenticated tryDailyAutoLogin and blocks while clearCredentials is pending (via pendingRemoveCount)
      clearAllDailyLoginState();
      env.storageMap.set('minptt_bbs_saved_user', 'userA');
      env.storageMap.delete(AUTO_LOGIN_GUARD_STORAGE_KEY);
      let resolveCreds7!: (v: { username: string | null; password: string | null }) => void;
      nativeBridge.loadCredentials.mockClear();
      nativeBridge.loadCredentials.mockImplementationOnce(
        () => new Promise((r) => { resolveCreds7 = r; }),
      );
      let resolveClear7!: () => void;
      nativeBridge.clearCredentials.mockImplementationOnce(
        () => new Promise<void>((r) => { resolveClear7 = r; }),
      );
      const session7 = new PttBbsSession();
      const daily7 = session7.tryDailyAutoLogin({ isForeground: () => true });
      const remove7 = session7.removeSavedAccount('userA');
      // Clear daily slot & anti-storm guard so only pendingRemoveCount > 0 can block this nested call
      clearAllDailyLoginState();
      (session7 as unknown as { autoLoginGuards: Map<string, unknown> }).autoLoginGuards.clear();
      expect(await session7.tryDailyAutoLogin({ isForeground: () => true })).toBe(false);
      expect(nativeBridge.loadCredentials).toHaveBeenCalledTimes(1);
      resolveCreds7({ username: 'userA', password: 'pwA' });
      resolveClear7();
      await remove7;
      expect(await daily7).toBe(false);
      expect(env.getConnectCount()).toBe(2);
      expect(session7.getSnapshot()).toMatchObject({
        accountState: 'logged_out',
        hasSavedCredentials: false,
      });
    });
  });
});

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
  PttBbsSession,
  PushPartialError,
  type PushArticleResult,
  type PushProgressInfo,
} from './session';
import { resolveBbsAccountState } from '../hooks/useBbsSession';
import {
  createFastIt,
  BOARD_LIST_SCREEN,
  FakePttWebSocket,
  installMockWs,
  MAIL_MENU_SCREEN,
  MAIN_MENU_SCREEN,
} from './sessionTestHelpers';

const fastIt = createFastIt(it, vi);

describe('PttBbsSession protocol state machine (comments & favorites)', () => {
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

    fastIt('supports legacy PTT1 push regression (34-byte chunking + 只加→註解) alongside Nest vta_line 1-line & vtextarea multiline comments', async () => {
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

    fastIt('handles % independent rating (1/2/0, BRD_SCORE OFF Ctrl-C, BRD_NO_DOWNVOTE, UF_LEGACY_RECOMMEND Q->V->%, legacy PTT1)', async () => {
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

    fastIt('handles E author-with-comments disambiguation ([1] editArticleBody vs [2] list/edit/delete my comments) and fetchArticleRatingDetails', async () => {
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

    fastIt('escapes partially-filled vans() prompts (e.g. `: y` on vtextarea confirm, editChoice, deleteMyComment) in ensureMainMenu using backspaces + Enter', async () => {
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

    it('probes b_config via i only when a classic line exceeds 33 cols, handles split packets, caches per session, and clears on endpoint change/disconnect', async () => {
      let stage:
        | 'login_user'
        | 'login_pass'
        | 'main'
        | 'select_board'
        | 'board'
        | 'board_config'
        | 'board_config_vmsg'
        | 'push_type'
        | 'push_input'
        | 'push_confirm' = 'login_user';
      let iPressCount = 0;
      let qPressOnBoardCount = 0;
      let aidSentOutsideBoard = 0;
      let currentDraft = '';
      let configMode: 'aligned_no_ip' | 'unaligned_no_ip' | 'nest_only' | 'ignore' | 'vmsg_in_config' =
        'aligned_no_ip';
      let serverMaxCols = 48;
      let splitConfirmMode: 'none' | 'before_colon' | 'embedded_literal' = 'none';
      let confirmPacket2Sent = true;
      let prematureConfirmReply = false;
      let nAbortCount = 0;
      const committed: string[] = [];

      const clipCols = (input: string, maxCols: number): string => {
        let out = '';
        let cols = 0;
        for (const ch of input) {
          const w = (ch.codePointAt(0) ?? 0) <= 0x7f ? 1 : 2;
          // Mirror pttbbs `vgetstring_sz` `bell(); continue;` (drops wide char at odd 1-col gap, keeps later ASCII).
          if (cols + w > maxCols) continue;
          out += ch;
          cols += w;
        }
        return out;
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
        if (stage !== 'board' && text.startsWith('#')) {
          aidSentOutsideBoard++;
        }
        if (stage === 'board') {
          if (text === 'i') {
            iPressCount++;
            if (configMode === 'ignore') return;
            if (configMode === 'vmsg_in_config') {
              stage = 'board_config_vmsg';
              ws.emitScreen({
                0: '看板設定與管理                                                [管理權限: 無]',
                1: '名稱: Test  板主: (無)',
                23: ' ◆ 測試提示訊息 [按任意鍵繼續]',
              });
              return;
            }
            stage = 'board_config';
            if (configMode === 'nest_only') {
              ws.emitScreen({
                0: '看板設定與管理                                                [管理權限: 無]',
                1: '名稱: Test  板主: (無)',
                12: '  12.    冷靜模式                   未設定',
              });
              return;
            }
            // Packet 1 omits the alignment value to stress multi-packet parsing
            ws.emitScreen({
              0: '看板設定與管理                                                [管理權限: 無]',
              1: '名稱: Test  板主: (無)',
              12: '  12.    推文時記錄來源 IP          不會記錄',
              13: '  13.    推文開頭自動對齊           ',
            });
            setTimeout(() => {
              if (stage !== 'board_config') return;
              ws.emitScreen({
                0: '看板設定與管理                                                [管理權限: 無]',
                1: '名稱: Test  板主: (無)',
                12: '  12.    推文時記錄來源 IP          不會記錄',
                13:
                  configMode === 'aligned_no_ip'
                    ? '  13.    推文開頭自動對齊           對齊'
                    : '  13.    推文開頭自動對齊           不用對齊',
              });
            }, 20);
          } else if (text === 'q') {
            qPressOnBoardCount++;
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '搜尋文章代碼(AID): #1Kd-77xF' });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 10);
          } else if (text === 'X') {
            stage = 'push_type';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
          return;
        }
        if (stage === 'board_config_vmsg' && text === ' ') {
          stage = 'board_config';
          ws.emitScreen({
            0: '看板設定與管理                                                [管理權限: 無]',
            1: '名稱: Test  板主: (無)',
          });
          return;
        }
        if (stage === 'board_config' && (text === 'q' || text === '\x1b[D')) {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
          return;
        }
        if (stage === 'push_type' && (text === '1' || text === '2' || text === '3')) {
          stage = 'push_input';
          const shownId = configMode === 'unaligned_no_ip' ? 'demo' : 'demo        ';
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `推 ${shownId}: ` });
          return;
        }
        if (stage === 'push_input' && text.endsWith('\r')) {
          currentDraft = clipCols(text.slice(0, -1), serverMaxCols);
          stage = 'push_confirm';
          const shownId = configMode === 'unaligned_no_ip' ? 'demo' : 'demo        ';
          if (splitConfirmMode === 'before_colon') {
            // Packet 1 omits trailing `:`, Packet 2 completes `確定[y/N]:`
            confirmPacket2Sent = false;
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: `推 ${shownId}: ${currentDraft} 確定[y/N]`,
            });
            setTimeout(() => {
              if (stage !== 'push_confirm') return;
              confirmPacket2Sent = true;
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: `推 ${shownId}: ${currentDraft} 確定[y/N]:`,
              });
            }, 20);
            return;
          }
          if (splitConfirmMode === 'embedded_literal') {
            // Packet 1 cuts off after embedded literal `確定[y/N]` inside user payload
            confirmPacket2Sent = false;
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: `推 ${shownId}: ${currentDraft}`,
            });
            setTimeout(() => {
              if (stage !== 'push_confirm') return;
              confirmPacket2Sent = true;
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: `推 ${shownId}: ${currentDraft} 確定[y/N]:`,
              });
            }, 20);
            return;
          }
          confirmPacket2Sent = true;
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: `推 ${shownId}: ${currentDraft} 確定[y/N]:`,
          });
          return;
        }
        if (stage === 'push_confirm') {
          if (!confirmPacket2Sent && (text === 'y\r' || text === 'n\r')) {
            prematureConfirmReply = true;
          }
          if (text === 'y\r') {
            committed.push(currentDraft);
          } else if (text === 'n\r') {
            nAbortCount++;
            splitConfirmMode = 'none';
          }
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

      vi.useFakeTimers();
      try {
        // 1. Short push (<= 33 cols) skips probing `i`.
        const pShort = session.pushArticle('Test', '#1Kd-77xF', 'push', '短推文測試');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pShort).toBe(1);
        expect(iPressCount).toBe(0);

        // 2. 44-col push on aligned non-IP board probes once, sends as 1 line, and caches attrs.
        const line44 = '綠色條未讀，灰色已讀，藍色新推文，紫色置底文';
        let result1: PushArticleResult | null = null;
        const pLong1 = session.pushArticle('Test', '#1Kd-77xF', 'push', line44, undefined, {
          onResult: (r) => {
            result1 = r;
          },
        });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pLong1).toBe(1);
        expect(iPressCount).toBe(1);
        expect(session.getCachedBoardPushAttrs('test')).toEqual({ showIp: false, aligned: true });
        expect(result1).toEqual({ mode: 'legacy', sentLines: [line44], truncated: false });

        // 3. Second long push hits cache (no extra `i` probe).
        const pLong2 = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pLong2).toBe(1);
        expect(iPressCount).toBe(1);

        // 4. Layer 3 safety net: board mod enables IP logging (33 cols) while cache still says 48.
        // Confirm prompt echoes truncated 32-col prefix -> aborts with n\r, clears cache, re-splits at 33.
        serverMaxCols = 33;
        committed.length = 0;
        const emittedChunkLists: Array<readonly string[]> = [];
        const pFallback = session.pushArticle('Test', '#1Kd-77xF', 'push', line44, (_s, _t, info) => {
          if (info?.chunks) emittedChunkLists.push(info.chunks);
        });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await pFallback).toBe(2);
        expect(nAbortCount).toBe(1);
        expect(session.getCachedBoardPushAttrs('Test')).toBeNull();
        expect(committed).toEqual([
          '綠色條未讀，灰色已讀，藍色新推文',
          '，紫色置底文',
        ]);
        expect(emittedChunkLists).toEqual([
          [line44],
          ['綠色條未讀，灰色已讀，藍色新推文', '，紫色置底文'],
        ]);

        // 5. Unaligned non-IP board for 4-char ID `demo` gets `60 - 4 = 56` cols in 1 line.
        configMode = 'unaligned_no_ip';
        serverMaxCols = 56;
        committed.length = 0;
        const line56 = 'a'.repeat(56);
        const pUnaligned = session.pushArticle('Test', '#1Kd-77xF', 'push', line56);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pUnaligned).toBe(1);
        expect(committed).toEqual([line56]);
        expect(session.getCachedBoardPushAttrs('Test')).toEqual({ showIp: false, aligned: false });

        // 6. Endpoint change clears cached board attrs; `nest_only` config exits immediately without waiting for timeout.
        session.setEndpoint({ wsUrl: 'wss://ws.ptt2.cc/bbs' });
        expect(session.getCachedBoardPushAttrs('Test')).toBeNull();
        configMode = 'nest_only';
        serverMaxCols = 33;
        committed.length = 0;
        const iBeforeNest = iPressCount;
        const pNestMarker = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pNestMarker).toBe(2);
        expect(iPressCount).toBe(iBeforeNest + 1);
        expect(session.getCachedBoardPushAttrs('Test')).toBeNull();
        // Second push skips probing `i` because 'unsupported' is cached.
        const pNestMarker2 = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pNestMarker2).toBe(2);
        expect(iPressCount).toBe(iBeforeNest + 1);

        // 7. `vmsg` inside `b_config` is dismissed AND `b_config` is exited back to board list before `jumpToAid`.
        session.setEndpoint({ wsUrl: 'wss://ws.ptt.cc/bbs' });
        configMode = 'vmsg_in_config';
        committed.length = 0;
        const pVmsg = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await pVmsg).toBe(2);
        expect(aidSentOutsideBoard).toBe(0);

        // 8. Server ignoring `i` times out without pressing `q` on the board list.
        configMode = 'ignore';
        committed.length = 0;
        const pIgnore = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await pIgnore).toBe(2);
        expect(qPressOnBoardCount).toBe(0);
        expect(committed).toEqual(['綠色條未讀，灰色已讀，藍色新推文', '，紫色置底文']);

        // 9. Mixed CJK+ASCII `vgetstring_sz` `continue` truncation (`<16 CJK>中!x` -> `<16 CJK>!` at cap 33).
        configMode = 'aligned_no_ip';
        serverMaxCols = 48;
        const pWarm = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pWarm).toBe(1);
        expect(session.getCachedBoardPushAttrs('Test')).toEqual({ showIp: false, aligned: true });
        serverMaxCols = 33;
        committed.length = 0;
        const mixed36 = '一二三四五六七八九十甲乙丙丁戊己中!x';
        const nBeforeMixed = nAbortCount;
        const pMixed = session.pushArticle('Test', '#1Kd-77xF', 'push', mixed36);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await pMixed).toBe(2);
        expect(nAbortCount).toBe(nBeforeMixed + 1);
        expect(committed).toEqual(['一二三四五六七八九十甲乙丙丁戊己', '中!x']);
        expect(session.getCachedBoardPushAttrs('Test')).toBeNull();

        // 10. `idx > 0` fallback enforces `maxLines` with PushPartialError preserving committed line & remainder.
        configMode = 'aligned_no_ip';
        serverMaxCols = 48;
        const pWarm2 = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pWarm2).toBe(1);
        serverMaxCols = 33;
        committed.length = 0;
        const pCap = session
          .pushArticle('Test', '#1Kd-77xF', 'push', `hi\n${line44}`, undefined, { maxLines: 2 })
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(2_000);
        const capErr = await pCap;
        expect(capErr).toBeInstanceOf(PushPartialError);
        const capPartial = capErr as PushPartialError;
        expect(capPartial.sentCount).toBe(1);
        expect(capPartial.sentLines).toEqual(['hi']);
        expect(capPartial.totalCount).toBe(3);
        expect(capPartial.remainingText).toBe('綠色條未讀，灰色已讀，藍色新推文\n，紫色置底文');

        // 11. `disconnect(false)` clears a populated cache BEFORE notifying subscribers.
        configMode = 'aligned_no_ip';
        serverMaxCols = 48;
        const pWarm3 = session.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pWarm3).toBe(1);
        expect(session.getCachedBoardPushAttrs('Test')).toEqual({ showIp: false, aligned: true });
        // Defensive copy: mutating returned object must not corrupt the cached entry.
        const copy = session.getCachedBoardPushAttrs('Test')!;
        copy.showIp = true;
        expect(session.getCachedBoardPushAttrs('Test')?.showIp).toBe(false);
        const observedOnDisconnect: Array<unknown> = [];
        const unsub = session.subscribe(() => {
          observedOnDisconnect.push(session.getCachedBoardPushAttrs('Test'));
        });
        session.disconnect(false);
        unsub();
        expect(observedOnDisconnect.length).toBeGreaterThan(0);
        expect(observedOnDisconnect.every((v) => v === null)).toBe(true);
        expect(session.getCachedBoardPushAttrs('Test')).toBeNull();
      } finally {
        vi.useRealTimers();
        session.disconnect(false);
      }

      // 12. Passive `ws.onclose` clears populated cache before notifying subscribers.
      const session2 = new PttBbsSession();
      stage = 'login_user';
      configMode = 'aligned_no_ip';
      serverMaxCols = 48;
      const login2 = session2.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await login2;
      vi.useFakeTimers();
      try {
        const pWarm4 = session2.pushArticle('Test', '#1Kd-77xF', 'push', '綠色條未讀，灰色已讀，藍色新推文，紫色置底文');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pWarm4).toBe(1);
        expect(session2.getCachedBoardPushAttrs('Test')).toEqual({ showIp: false, aligned: true });
        const seenOnClose: Array<unknown> = [];
        const unsub2 = session2.subscribe(() => {
          seenOnClose.push(session2.getCachedBoardPushAttrs('Test'));
        });
        env.getWs().onclose?.({} as CloseEvent);
        unsub2();
        expect(seenOnClose.length).toBeGreaterThan(0);
        expect(seenOnClose.every((v) => v === null)).toBe(true);
        expect(session2.getCachedBoardPushAttrs('Test')).toBeNull();
      } finally {
        vi.useRealTimers();
        session2.disconnect(false);
      }

      // 13. Split-packet confirm before `:` and after embedded literal `確定[y/N]` still wait for EOL `:` and run Layer 3.
      const session3 = new PttBbsSession();
      stage = 'login_user';
      configMode = 'aligned_no_ip';
      serverMaxCols = 48;
      splitConfirmMode = 'none';
      const login3 = session3.login('demo', 'secret', { remember: false });
      await new Promise((r) => setTimeout(r, 15));
      env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
      await login3;
      vi.useFakeTimers();
      try {
        const line44 = '綠色條未讀，灰色已讀，藍色新推文，紫色置底文';
        const pWarm5 = session3.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pWarm5).toBe(1);

        // (a) Truncated confirm split before `:` must still trigger Layer 3 fallback (not commit truncated text).
        serverMaxCols = 33;
        splitConfirmMode = 'before_colon';
        prematureConfirmReply = false;
        committed.length = 0;
        const nBeforeSplit = nAbortCount;
        const pSplit = session3.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await pSplit).toBe(2);
        expect(prematureConfirmReply).toBe(false);
        expect(nAbortCount).toBe(nBeforeSplit + 1);
        expect(committed).toEqual(['綠色條未讀，灰色已讀，藍色新推文', '，紫色置底文']);

        // (b) Embedded literal `確定[y/N]` split before trailing `確定[y/N]:` must wait and NOT falsely abort.
        serverMaxCols = 48;
        splitConfirmMode = 'none';
        const pWarm6 = session3.pushArticle('Test', '#1Kd-77xF', 'push', line44);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pWarm6).toBe(1);
        splitConfirmMode = 'embedded_literal';
        prematureConfirmReply = false;
        committed.length = 0;
        const nBeforeEmbed = nAbortCount;
        const literal40 = 'aaaaaaaaaaaaaaaaaaaaaaaaa 確定[y/N] ok12';
        const pEmbed = session3.pushArticle('Test', '#1Kd-77xF', 'push', literal40);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await pEmbed).toBe(1);
        expect(prematureConfirmReply).toBe(false);
        expect(nAbortCount).toBe(nBeforeEmbed);
        expect(committed).toEqual([literal40]);

        // 14. Re-login as another user with populated cache emits ZERO torn snapshots and notifies after clear.
        expect(session3.getCachedBoardPushAttrs('Test')).toEqual({ showIp: false, aligned: true });
        const tornSnapshots: Array<{ status: string; isAuthenticated: boolean; username: string | null }> = [];
        let postClearEmitCount = 0;
        const unsub3 = session3.subscribe((snap) => {
          if (session3.getCachedBoardPushAttrs('Test') === null) {
            postClearEmitCount++;
          }
          if (
            (snap.isAuthenticated && !snap.username) ||
            (!snap.isAuthenticated && snap.status === 'logged_in') ||
            (snap.status === 'busy' && !snap.isAuthenticated)
          ) {
            tornSnapshots.push({
              status: snap.status,
              isAuthenticated: snap.isAuthenticated,
              username: snap.username,
            });
          }
        });
        stage = 'login_user';
        const relogin = session3.login('otheruser', 'secret', { remember: false }).catch(() => {});
        await vi.advanceTimersByTimeAsync(50);
        unsub3();
        expect(tornSnapshots).toEqual([]);
        expect(postClearEmitCount).toBeGreaterThan(0);
        expect(session3.getCachedBoardPushAttrs('Test')).toBeNull();
        session3.disconnect(false);
        await relogin;
      } finally {
        vi.useRealTimers();
        session3.disconnect(false);
      }
    });
  });

  describe('Hardening regressions: mail LRU bound, page-keyed mail fetch, cross-account mail isolation & resolveBbsAccountState', () => {
    fastIt('caps cachedMailDetails at 50 LRU entries, touching on read and evicting oldest beyond 50', async () => {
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

    fastIt('keys in-flight fetchMailList by pages and ignores foreign-owner cachedMailList in fetchOlderMails', async () => {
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

    fastIt('recursively scans populated, nested, and empty folders, deduplicates boards, unwinds cleanly, and shares cache with fetchFavorites', async () => {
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

    fastIt('keeps cachedFavoriteTree & cachedFavorites consistent across add, move, folder-only remove rejection, and dual-present remove', async () => {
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
});

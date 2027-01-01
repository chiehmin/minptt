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
  AUTO_LOGIN_GUARD_STORAGE_KEY,
  EditPartialError,
  isEditPartialError,
  PttBbsSession,
  PushPartialError,
  sanitizeBbsLine,
  sanitizeBbsSingleLine,
  type PushArticleResult,
} from './session';
import { base64ToBytes, bytesToBase64 } from '../native/pttNative';
import {
  createFastIt,
  BOARD_LIST_SCREEN,
  FakePttWebSocket,
  installMockWs,
  MAIL_MENU_SCREEN,
  MAIN_MENU_SCREEN,
} from './sessionTestHelpers';

const fastIt = createFastIt(it, vi);

describe('PttBbsSession protocol state machine (regressions)', () => {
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

    fastIt('waits for multi-packet k arrival past 4 pinned posts, detects row-22 pressanykey AID errors, falls back via $ + Q for freshly published posts, verifies 0-byte redraw via Q, and cancels with bare Ctrl-C', async () => {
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

    fastIt('v0.5.3 follow-up: ensureMainMenu avoids Ctrl-U on Favorites/any-key/partial mail reader, tryAutoLogin clears pendingRememberCreds, cancelPendingAuth preserves session, and fetchOlderMails marks shifted cache stale', async () => {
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

    fastIt('v0.5.3 Option A: supersedes concurrent loginSavedAccount, blocks rate_limit cooldown, guards 2FA/kick with activeLoginPromise, cancels removed pending account, and detects disjoint fetchOlderMails shrink', async () => {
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

    fastIt('APP-1, UI-8 & UI-9: reconnectNow preserves 2FA/kick prompt, connectNative emits connecting before IPC awaits, and moveFavoriteBoard splices across folders', async () => {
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

    fastIt('fails fast when MAIL submenu chkmailbox() blocks leaving and still allows enterMailInbox() to re-enter directly (#49)', async () => {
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
    fastIt('adds separators before/after boards (including append-at-bottom via L + M), handles limit vmsg, preserves folder items, and safely removes separators with fingerprint & cursor guards', async () => {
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

  describe('v0.5.15 store-release BBS hardening regressions', () => {
    it('persists DDoS/BOT cooldown when socket closes inside 65ms settle after respondKickDuplicate, submit2faCode, or MOTD', async () => {
      vi.useFakeTimers();
      try {
        for (const scenario of ['kick', '2fa', 'motd'] as const) {
          let stage = 'login_user';
          const env = installMockWs((text, ws) => {
            if (stage === 'login_user' && text.includes(',')) {
              stage = 'login_pass';
              ws.emitScreen({ 20: '請輸入您的密碼：' });
            } else if (stage === 'login_pass') {
              if (scenario === 'kick') {
                stage = 'kick';
                ws.emitScreen({ 22: '注意: 您有其他連線，您想刪除其他重複登入嗎？[y/N]' });
              } else if (scenario === '2fa') {
                stage = '2fa';
                ws.emitScreen({ 20: '請輸入兩步驟驗證碼 (2FA)：' });
              } else {
                stage = 'motd';
                ws.emitScreen({ 23: '歡迎光臨 [請按任意鍵繼續]' });
              }
            } else if (
              (scenario === 'kick' && stage === 'kick' && text === 'n\r') ||
              (scenario === '2fa' && stage === '2fa' && text === '123456\r') ||
              (scenario === 'motd' && stage === 'motd' && text === ' ')
            ) {
              stage = 'blocked';
              ws.emitScreen({
                10: '[PTT DDoS/BOT 偵測系統] 疑似不當連續登入，暫停連線，約 2 小時後恢復',
              });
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
          const user = `u_${scenario}`;
          const session = new PttBbsSession();
          try {
            if (scenario === 'motd') {
              const errP = session.login(user, 'secret', { remember: false }).catch((e) => e as Error);
              await vi.advanceTimersByTimeAsync(10);
              env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
              await vi.advanceTimersByTimeAsync(300);
              expect(((await errP) as Error).message).toContain('2 小時');
            } else {
              const loginP = session.login(user, 'secret', { remember: false });
              await vi.advanceTimersByTimeAsync(10);
              env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
              await vi.advanceTimersByTimeAsync(200);
              await loginP;
              const stepP =
                scenario === 'kick'
                  ? session.respondKickDuplicate(false).catch((e) => e as Error)
                  : session.submit2faCode('123456').catch((e) => e as Error);
              await vi.advanceTimersByTimeAsync(250);
              expect(((await stepP) as Error).message).toContain('2 小時');
            }
            expect(session.getSnapshot().status).toBe('error');
            expect(session.getDdosBlockedUntil(user)).not.toBeNull();
            expect(storage.get('minptt_bbs_login_cooldown_v2') ?? '').toContain(user);
          } finally {
            session.disconnect(false);
            env.restore();
          }
        }
      } finally {
        vi.useRealTimers();
      }
    });

    fastIt('rejects anonymous=false on trailing-dot Anonymous. and skips captureLatestPublishedMeta on anonymous=true', async () => {
      let stage = 'login_user';
      let sentQ = false;
      const runPost = async (anonymous: boolean, shown: string) => {
        stage = 'login_user';
        sentQ = false;
        const env = installMockWs((text, ws) => {
          if (stage === 'login_user' && text.includes(',')) {
            stage = 'login_pass';
            ws.emitScreen({ 20: '請輸入您的密碼：' });
          } else if (stage === 'login_pass') {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'main' && text === 's') {
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
          } else if (stage === 'main' && text === 'Test\r') {
            stage = 'board';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              3: '●  100     12/31 demo         □ [閒聊] old real post',
            });
          } else if (stage === 'board' && text === '\x10') {
            stage = 'title';
            ws.emitScreen({ 19: '發表文章於【 Test 】 看板', 22: '標題：' });
          } else if (stage === 'title' && text.endsWith('\r')) {
            stage = 'editor';
            ws.emitScreen({ 0: '編輯文章', 23: '編輯文章 (^X)存檔 輔助說明' });
          } else if (stage === 'editor' && text === '\x18') {
            stage = 'save';
            ws.emitScreen({
              0: '【檔案處理】',
              1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
              2: '確定要儲存檔案嗎？ ',
            });
          } else if (stage === 'save' && text === 's\r') {
            stage = 'anon';
            ws.emitScreen({
              0: '【檔案處理】',
              1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
              2: '確定要儲存檔案嗎？ s',
              3: '請輸入你想用的ID，或直接按[Enter]暱名，或按[r][R]用真名：',
            });
          } else if (stage === 'anon' && (text === '\r' || text === 'r\r')) {
            stage = 'anon_confirm';
            ws.emitScreen({
              0: '【檔案處理】',
              3: `使用名稱: ${shown}`,
              4: '確定[y/N]? ',
            });
          } else if (stage === 'anon_confirm' && text === 'y\r') {
            stage = 'board_after';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              3: '   100     12/31 demo         □ [閒聊] old real post',
              4: '●  101     12/31 Anonymous.   □ [閒聊] new anon post',
            });
          } else if (text === 'Q') {
            sentQ = true;
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [閒聊] old real post        │',
              23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
            });
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        });
        const session = new PttBbsSession();
        try {
          const loginP = session.login('demo', 'secret', { remember: false });
          await new Promise((r) => setTimeout(r, 10));
          env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          await loginP;
          return await session.postArticle({
            board: 'Test',
            title: 'hello',
            body: 'body',
            anonymous,
          });
        } finally {
          session.disconnect(false);
          env.restore();
        }
      };

      await expect(runPost(false, 'Anonymous.')).rejects.toThrow(/匿名/);
      const anonRes = await runPost(true, 'Anonymous.');
      expect(anonRes).toEqual({});
      expect(sentQ).toBe(false);
    });

    fastIt('pushArticle does not resolve on transiently cleared row 23 before rejection vmsg', async () => {
      let stage = 'login_user';
      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
        } else if (stage === 'main' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board' && text.startsWith('#')) {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
          setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
        } else if (stage === 'board' && text === 'X') {
          stage = 'push_choice';
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?',
          });
        } else if (stage === 'push_choice' && (text === '1' || text === '2' || text === '3')) {
          stage = 'push_input';
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '→ demo: ' });
        } else if (stage === 'push_input' && text.endsWith('\r')) {
          stage = 'push_confirm';
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '確定[y/N]: ' });
        } else if (stage === 'push_confirm' && text === 'y\r') {
          stage = 'cleared';
          // First packet clears row 23 before vmsg arrives
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '' });
          setTimeout(() => {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '無法推文：權限不足 [請按任意鍵繼續]' });
          }, 30);
        } else if (stage === 'cleared' && text === ' ') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      const session = new PttBbsSession();
      try {
        const loginP = session.login('demo', 'secret', { remember: false });
        await new Promise((r) => setTimeout(r, 10));
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await loginP;
        await expect(session.pushArticle('Test', '#1Kd-77xF', 'arrow', 'hi')).rejects.toThrow(
          /無法推文/,
        );
      } finally {
        session.disconnect(false);
        env.restore();
      }
    });

    fastIt('editArticleBody refuses to skip mismatched boundary lines when originalBody is stale', async () => {
      let stage = 'login_user';
      let ctrlYCount = 0;
      const env = installMockWs((text, ws) => {
        if (stage === 'login_user' && text.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && text === 's') {
          ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
        } else if (stage === 'main' && text === 'Test\r') {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board' && text.startsWith('#')) {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
          setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
        } else if (stage === 'board' && text === 'Q') {
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Title                │',
            23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
          });
        } else if (stage === 'board' && text === ' ') {
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (stage === 'board' && text === 'E') {
          stage = 'editor';
          const raw = [
            '\x1b[2J',
            '\x1b[1;1H作者: demo (demo) 看板: Test',
            '\x1b[2;1H標題: [測試] Title',
            '\x1b[3;1H時間: Thu Dec 31 12:00:00 2026',
            '\x1b[5;1H--',
            '\x1b[6;1H※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
            '\x1b[7;1H※ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html',
            '\x1b[24;1H 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│aipr║  5:  1',
            '\x1b[5;1H',
          ].join('');
          const bytes = new TextEncoder().encode(raw);
          ws.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
        } else if (stage === 'editor' && text === '\x19') {
          ctrlYCount++;
        } else if (stage === 'editor' && text.startsWith('\x18')) {
          stage = 'board';
          ws.emitScreen(BOARD_LIST_SCREEN);
        } else if (text.includes('\x1b[D')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      const session = new PttBbsSession();
      try {
        const loginP = session.login('demo', 'secret', { remember: false });
        await new Promise((r) => setTimeout(r, 10));
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await loginP;
        // Stale originalBody claims there was a quoted `-- / ※ 發信站: 舊站` that no longer exists
        await expect(
          session.editArticleBody({
            board: 'Test',
            aid: '#1Kd-77xF',
            body: 'updated',
            originalBody: '--\n※ 發信站: 舊站\n※ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html',
          }),
        ).rejects.toThrow(/保護/);
        expect(ctrlYCount).toBe(0);
      } finally {
        session.disconnect(false);
        env.restore();
      }
    });

    it('rejects sendMail immediately on real pttbbs err_uid row-23 prompt (這裡沒有這個人啦！) without 5s timeout', async () => {
      const sent: string[] = [];
      let stage: 'login_user' | 'login_pass' | 'main' | 'mail_menu' | 'ask_user' | 'err_uid' = 'login_user';
      const env = installMockWs((raw, ws) => {
        sent.push(raw);
        if (stage === 'login_user' && raw.includes(',')) {
          stage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (stage === 'login_pass') {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else if (stage === 'main' && raw.startsWith('m')) {
          stage = 'mail_menu';
          ws.emitScreen({
            0: '【私人信件區】                     新批踢踢',
            12: '> (R)ead          我的信箱',
            13: '  (S)end          站內寄信',
            23: ' 電子郵件  (←)回到上層 (h)說明',
          });
        } else if (stage === 'mail_menu' && raw.startsWith('s')) {
          stage = 'ask_user';
          ws.emitScreen({
            0: '【站內寄信】',
            1: '請輸入使用者代號:',
          });
        } else if (stage === 'ask_user' && raw.startsWith('nosuchuser99')) {
          stage = 'err_uid';
          ws.emitScreen({
            0: '【站內寄信】',
            1: '請輸入使用者代號: nosuchuser99',
            23: ' ◆ 這裡沒有這個人啦！                                          [按任意鍵繼續]',
          });
        } else if (stage === 'err_uid' && raw === ' ') {
          stage = 'mail_menu';
          ws.emitScreen({
            0: '【私人信件區】                     新批踢踢',
            13: '> (S)end          站內寄信',
            23: ' 電子郵件  (←)回到上層 (h)說明',
          });
        } else if (stage === 'mail_menu' && (raw === '\x1b[D' || raw === 'q' || raw === 'e')) {
          stage = 'main';
          ws.emitScreen(MAIN_MENU_SCREEN);
        }
      });
      const session = new PttBbsSession();
      try {
        const loginP = session.login('testertwo', 'secret', { remember: false });
        await new Promise((r) => setTimeout(r, 10));
        env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await loginP;

        const t0 = Date.now();
        await expect(
          session.sendMail({ to: 'nosuchuser99', subject: '測試', body: '內文', saveCopy: false }),
        ).rejects.toThrow('找不到收件人，無法寄出');
        expect(Date.now() - t0).toBeLessThan(1_500);
        expect(sent).toContain(' ');
        expect(session.getSnapshot().status).toBe('logged_in');
      } finally {
        session.disconnect(false);
        env.restore();
      }
    });

    fastIt('v0.6.0 pushArticle/replyArticle/rateArticle/editArticleTitle report permission denials and vans() aborts fast across split packets', async () => {
      const longDiamond =
        ' ◆ 此文章因特殊站方規則目前暫停所有外部互動請稍後再試或洽詢看板管理員處理謝謝';
      const runPushScenario = async (
        onX: (ws: FakePttWebSocket, setStage: (s: string) => void) => void,
        onModalKey?: (text: string, ws: FakePttWebSocket, setStage: (s: string) => void) => boolean,
        body = 'hi',
      ) => {
        const sent: string[] = [];
        let stage = 'login_user';
        let pushCount = 0;
        const setStage = (s: string) => {
          stage = s;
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
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
          } else if (stage === 'main' && text === 'Test\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'board' && text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
          } else if (stage === 'board' && text === 'X') {
            pushCount++;
            if (body.includes('\n') && pushCount === 1) {
              stage = 'push_choice';
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?',
              });
            } else {
              onX(ws, setStage);
            }
          } else if (stage === 'push_choice' && (text === '1' || text === '2' || text === '3')) {
            stage = 'push_input';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '→ demo: ' });
          } else if (stage === 'push_input' && text.endsWith('\r')) {
            stage = 'push_confirm';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '確定[y/N]: ' });
          } else if (stage === 'push_confirm' && text === 'y\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (onModalKey && onModalKey(text, ws, setStage)) {
            // handled
          } else if (stage === 'vmsg' && text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'vans' && text === 'n\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        });
        const session = new PttBbsSession();
        try {
          const loginP = session.login('demo', 'secret', { remember: false });
          await new Promise((r) => setTimeout(r, 10));
          env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          await loginP;
          const t0 = Date.now();
          const err: Error = await session
            .pushArticle('Test', '#1Kd-77xF', 'arrow', body)
            .then(
              () => {
                throw new Error('expected pushArticle to reject');
              },
              (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
            );
          return { err, elapsed: Date.now() - t0, sent, status: session.getSnapshot().status };
        } finally {
          session.disconnect(false);
          env.restore();
        }
      };

      // 1. 無法推文: 帳號尚未認證 (split across cleared row 23 -> vmsg)
      const unverified = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '' });
        setTimeout(() => {
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: ' ◆ 無法推文: 帳號尚未認證                                      [按任意鍵繼續]',
          });
        }, 15);
      });
      expect(unverified.err.message).toBe('無法推文：帳號尚未認證');
      expect(unverified.elapsed).toBeLessThan(1_500);
      expect(unverified.sent).toContain(' ');
      expect(unverified.status).toBe('logged_in');

      // 2. 未達看板發文限制: 登入次數未滿 180 (目前5)
      const loginLimit = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          23: ' ◆ 未達看板發文限制: 登入次數未滿 180 (目前5) [按任意鍵繼續]',
        });
      });
      expect(loginLimit.err.message).toBe('未達看板發文限制：登入次數未滿 180 (目前5)');
      expect(loginLimit.elapsed).toBeLessThan(1_500);

      // 3. Classic `抱歉, 禁止推文`
      const noCmt = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({
          ...BOARD_LIST_SCREEN,
          23: ' ◆ 抱歉, 禁止推文                                              [按任意鍵繼續]',
        });
      });
      expect(noCmt.err.message).toBe('此看板或文章禁止推文');
      expect(noCmt.elapsed).toBeLessThan(1_500);

      // 4. Short partial `◆ 無法`, before-colon `◆ 無法推文`, trailing-colon, and mid-reason wait for final packet
      const splitColon = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法' });
        setTimeout(() => {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文' });
        }, 10);
        setTimeout(() => {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文: ' });
        }, 20);
        setTimeout(() => {
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文: 未完成' });
        }, 30);
        setTimeout(() => {
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: ' ◆ 無法推文: 未完成認證                                        [按任意鍵繼續]',
          });
        }, 40);
      });
      expect(splitColon.err.message).toBe('無法推文：未完成認證');
      expect(splitColon.elapsed).toBeLessThan(1_500);

      // 5. `vans()` force-push and paid-archive prompts (including TCP splits before `[y/N]`) send `'n\r'` (never `' '`)
      const forcePush = await runPushScenario((ws, setStage) => {
        setStage('vans');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '此板目前禁止推文，' });
        setTimeout(() => {
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: '此板目前禁止推文，要以管理身份強制推文嗎？ [y/N]: ',
          });
        }, 15);
      });
      expect(forcePush.err.message).toBe('此看板目前禁止推文（未以管理身份強制送出）');
      expect(forcePush.sent).toContain('n\r');
      expect(forcePush.sent).not.toContain(' ');
      expect(forcePush.elapsed).toBeLessThan(1_500);

      const archivePaid = await runPushScenario((ws, setStage) => {
        setStage('vans');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '文章已封存，推文要付 10 Ptt幣，' });
        setTimeout(() => {
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: '文章已封存，推文要付 10 Ptt幣，確定嗎？[y/N]: ',
          });
        }, 15);
      });
      expect(archivePaid.err.message).toBe('此文章已封存且需付費，請改用終端機手動確認後再試');
      expect(archivePaid.sent).toContain('n\r');
      expect(archivePaid.sent).not.toContain(' ');

      // 5b. `dismissVmsgAndWait` awaits delayed RTT ACK so `ensureMainMenu` does not emit a duplicate Space
      const delayedAck = await runPushScenario(
        (ws, setStage) => {
          setStage('vmsg');
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 抱歉, 禁止推文 [按任意鍵繼續]' });
        },
        (text, ws, setStage) => {
          if (text === ' ') {
            // Unrelated row-0 clock redraw while `任意鍵` stays on row 23 must not trigger a 2nd Space.
            setTimeout(() => {
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                0: '【板主:mod】Test (clock tick)                看板《Test》',
                23: ' ◆ 抱歉, 禁止推文 [按任意鍵繼續]',
              });
            }, 10);
            setTimeout(() => {
              setStage('board');
              ws.emitScreen(BOARD_LIST_SCREEN);
            }, 30);
            return true;
          }
          return false;
        },
      );
      expect(delayedAck.err.message).toBe('此看板或文章禁止推文');
      expect(delayedAck.sent.filter((k) => k === ' ')).toHaveLength(1);

      // 5c. `dismissVmsgAndWait` ignores continuation/clock frames while `任意鍵` stays on row 23,
      // and preserves the captured rejection error if the socket closes mid-ACK.
      const disconnectMidAck = await runPushScenario(
        (ws, setStage) => {
          setStage('vmsg');
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文: 帳號尚未認證 [按任意鍵繼續]' });
        },
        (text, ws) => {
          if (text === ' ') {
            setTimeout(() => ws.close(), 10);
            return true;
          }
          return false;
        },
      );
      expect(disconnectMidAck.err.message).toBe('無法推文：帳號尚未認證');

      // 6. Full-screen `alert_screen`, unrecognized `vmsg`, and long >= 60-col `◆ ` without `任意鍵`
      const alertScreen = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({
          0: '【 使用限制 】',
          3: '有問題的內容',
          4: '帳號暫停推文至明日',
          23: '請按任意鍵繼續',
        });
      });
      expect(alertScreen.err.message).toBe('使用限制：帳號暫停推文至明日');
      expect(alertScreen.sent).toContain(' ');

      const customVmsg = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 自訂新限制 [按任意鍵繼續]' });
      });
      expect(customVmsg.err.message).toBe('自訂新限制');

      const longNoAnyKey = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: longDiamond });
      });
      expect(longNoAnyKey.err.message).toBe(longDiamond.replace(' ◆ ', ''));
      expect(longNoAnyKey.elapsed).toBeLessThan(1_500);

      // 7. Short `◆ 無法推文: ` with no follow-up packet surfaces cleanly on timeout instead of generic timeout
      const shortTimeout = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文: ' });
      });
      expect(shortTimeout.err.message).toBe('無法推文');
      expect(shortTimeout.sent).toContain(' ');

      // 8. Disconnect during `'X'` wait does not swallow disconnect error or send `' '`
      const disconnected = await runPushScenario((ws, setStage) => {
        setStage('vmsg');
        ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文: ' });
        setTimeout(() => ws.close(), 15);
      });
      expect(disconnected.err.message).not.toBe('無法推文');
      expect(disconnected.sent).not.toContain(' ');

      // 9. `idx > 0` (`PushPartialError`) on `無法推文` and `vans()` preserves `remainingText`
      const partialVmsg = await runPushScenario(
        (ws, setStage) => {
          setStage('vmsg');
          ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法推文: 權限不足 [按任意鍵繼續]' });
        },
        undefined,
        'line1\nline2',
      );
      expect(partialVmsg.err).toBeInstanceOf(PushPartialError);
      expect((partialVmsg.err as PushPartialError).sentCount).toBe(1);
      expect((partialVmsg.err as PushPartialError).totalCount).toBe(2);
      expect((partialVmsg.err as PushPartialError).remainingText).toBe('line2');
      expect(partialVmsg.err.message).toContain('無法推文：權限不足');

      const partialVans = await runPushScenario(
        (ws, setStage) => {
          setStage('vans');
          ws.emitScreen({
            ...BOARD_LIST_SCREEN,
            23: '此板目前禁止推文，要以管理身份強制推文嗎？ [y/N]: ',
          });
        },
        undefined,
        'line1\nline2',
      );
      expect(partialVans.err).toBeInstanceOf(PushPartialError);
      expect((partialVans.err as PushPartialError).remainingText).toBe('line2');
      expect(partialVans.sent).toContain('n\r');

      // 10. `replyArticle`, `rateArticle`, `editArticleTitle`, and `ensureMainMenu`
      const runBoardOp = async (
        action: (session: PttBbsSession) => Promise<unknown>,
        onBoardKey: (text: string, ws: FakePttWebSocket, setStage: (s: string) => void) => void,
      ) => {
        const sent: string[] = [];
        let stage = 'login_user';
        const setStage = (s: string) => {
          stage = s;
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
            ws.emitScreen({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋): ' });
          } else if (stage === 'main' && text === 'Test\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'board' && text.startsWith('#')) {
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: `搜尋文章代碼(AID): ${text.trim()}` });
            setTimeout(() => ws.emitScreen(BOARD_LIST_SCREEN), 5);
          } else if (text.includes('\x1b[D')) {
            stage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          } else if (stage === 'board') {
            onBoardKey(text, ws, setStage);
          } else if (stage === 'vmsg' && text === ' ') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'vans' && text === 'n\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (stage === 'reply_dest' && text === 'q\r') {
            stage = 'board';
            ws.emitScreen(BOARD_LIST_SCREEN);
          }
        });
        const session = new PttBbsSession();
        try {
          const loginP = session.login('demo', 'secret', { remember: false });
          await new Promise((r) => setTimeout(r, 10));
          env.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
          await loginP;
          const t0 = Date.now();
          const err: Error = await action(session).then(
            () => {
              throw new Error('expected board op to reject');
            },
            (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
          );
          return { err, elapsed: Date.now() - t0, sent };
        } finally {
          session.disconnect(false);
          env.restore();
        }
      };

      const replyDenied = await runBoardOp(
        (s) => s.replyArticle({ board: 'Test', aid: '#1Kd-77xF', body: 'hi' }),
        (text, ws, setStage) => {
          if (text === 'y') {
            setStage('reply_dest');
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              22: '▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q] ',
              23: '',
            });
          }
        },
      );
      expect(replyDenied.err.message).toContain('無法回應至看板');
      expect(replyDenied.sent).toContain('q\r');
      expect(replyDenied.sent).not.toContain('f\r');
      expect(replyDenied.elapsed).toBeLessThan(1_500);

      const rateDenied = await runBoardOp(
        (s) => s.rateArticle('Test', '#1Kd-77xF', 1),
        (text, ws, setStage) => {
          if (text === '%') {
            setStage('vmsg');
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法評分: 未達看板要求權限 [按任意鍵繼續]' });
          }
        },
      );
      expect(rateDenied.err.message).toBe('無法評分：未達看板要求權限');
      expect(rateDenied.elapsed).toBeLessThan(1_500);

      const rateVans = await runBoardOp(
        (s) => s.rateArticle('Test', '#1Kd-77xF', 1),
        (text, ws, setStage) => {
          if (text === '%') {
            setStage('vans');
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '此板目前禁止留言，要以管理身份強制留言嗎？ [y/N]: ',
            });
          }
        },
      );
      expect(rateVans.err.message).toBe('此看板目前禁止留言（未以管理身份強制送出）');
      expect(rateVans.sent).toContain('n\r');
      expect(rateVans.sent).not.toContain(' ');

      const editTitleDenied = await runBoardOp(
        (s) => s.editArticleTitle({ board: 'Test', aid: '#1Kd-77xF', title: 'New' }),
        (text, ws, setStage) => {
          if (text === 'Q') {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Title                │',
              23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
            });
          } else if (text === ' ') {
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'T') {
            setStage('vmsg');
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: '' });
            setTimeout(() => {
              ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法修改標題: 罰單未繳 [按任意鍵繼續]' });
            }, 15);
          }
        },
      );
      expect(editTitleDenied.err.message).toBe('無法修改標題：罰單未繳');
      expect(editTitleDenied.elapsed).toBeLessThan(1_500);

      const editTitleStalled = await runBoardOp(
        (s) => s.editArticleTitle({ board: 'Test', aid: '#1Kd-77xF', title: 'New' }),
        (text, ws, setStage) => {
          if (text === 'Q') {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Title                │',
              23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
            });
          } else if (text === ' ') {
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'T') {
            setStage('vmsg');
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法修改標題: ' });
          }
        },
      );
      expect(editTitleStalled.err.message).toBe('無法修改標題');

      const splitVoteDeny = await runBoardOp(
        (s) => s.rateArticle('Test', '#1Kd-77xF', 1),
        (text, ws, setStage) => {
          if (text === '%') {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '您覺得這篇文章 1.值得推薦(推) 2.給它噓聲(噓) 0.取消評分 [0]? ',
            });
          } else if (text === '1') {
            setStage('vmsg');
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 無法評分: 權限不足' });
            setTimeout(() => {
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: ' ◆ 無法評分: 權限不足 [按任意鍵繼續]',
              });
            }, 15);
          }
        },
      );
      expect(splitVoteDeny.err.message).toBe('無法評分：權限不足');

      // `deleteArticle` settled wait catches split `◆ 使用者不可發言`
      const deleteSplitDeny = await runBoardOp(
        (s) => s.deleteArticle('Test', '#1Kd-77xF'),
        (text, ws, setStage) => {
          if (text === 'Q') {
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Title                │',
              23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
            });
          } else if (text === ' ') {
            ws.emitScreen(BOARD_LIST_SCREEN);
          } else if (text === 'd') {
            setStage('vmsg');
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: ' ◆ 使用者不可發言' });
            setTimeout(() => {
              ws.emitScreen({
                ...BOARD_LIST_SCREEN,
                23: ' ◆ 使用者不可發言(尚有2天) [按任意鍵繼續]',
              });
            }, 15);
          }
        },
      );
      expect(deleteSplitDeny.err.message).toBe('你目前無法在此看板發言（尚有2天）');

      // ensureMainMenu unwinds `vans()` (both force-push & paid-archive) with `\x08\x08\x08n\r` and long `◆ ` without `任意鍵` with `' '`
      const unwindSent: string[] = [];
      let unwindStage: 'login_user' | 'login_pass' | 'vans' | 'archive' | 'vmsg' | 'main' = 'login_user';
      const unwindEnv = installMockWs((text, ws) => {
        if (unwindStage === 'login_user' && text.includes(',')) {
          unwindStage = 'login_pass';
          ws.emitScreen({ 20: '請輸入您的密碼：' });
        } else if (unwindStage === 'login_pass') {
          unwindStage = 'vans';
          ws.emitScreen(MAIN_MENU_SCREEN);
        } else {
          unwindSent.push(text);
          if (unwindStage === 'vans' && text === '\x08\x08\x08n\r') {
            unwindStage = 'archive';
            ws.emitScreen({
              ...BOARD_LIST_SCREEN,
              23: '文章已封存，推文要付 10 Ptt幣，確定嗎？[y/N]: ',
            });
          } else if (unwindStage === 'archive' && text === '\x08\x08\x08n\r') {
            unwindStage = 'vmsg';
            ws.emitScreen({ ...BOARD_LIST_SCREEN, 23: longDiamond });
          } else if (unwindStage === 'vmsg' && text === ' ') {
            unwindStage = 'main';
            ws.emitScreen(MAIN_MENU_SCREEN);
          }
        }
      });
      const unwindSession = new PttBbsSession();
      try {
        const loginP = unwindSession.login('demo', 'secret', { remember: false });
        await new Promise((r) => setTimeout(r, 10));
        unwindEnv.getWs().emitScreen({ 20: '請輸入代號，或以 guest 參觀：' });
        await loginP;
        unwindSent.length = 0;
        unwindEnv.getWs().emitScreen({
          ...BOARD_LIST_SCREEN,
          23: '此板目前禁止推文，要以管理身份強制推文嗎？ [y/N]: ',
        });
        await (unwindSession as unknown as { ensureMainMenu: () => Promise<void> }).ensureMainMenu();
        expect(unwindSent.slice(0, 3)).toEqual(['\x08\x08\x08n\r', '\x08\x08\x08n\r', ' ']);
      } finally {
        unwindSession.disconnect(false);
        unwindEnv.restore();
      }
    });
  });
});

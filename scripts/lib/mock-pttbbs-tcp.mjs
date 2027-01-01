// Minimal deterministic 24x80 ANSI TCP mock responder for `verify:ios:docker --mock-bbs`
// and `verify:android:docker --mock-bbs` when Docker `pttbbs` is unavailable locally.
//
// Strictly binds to `127.0.0.1:0`. Clearly tagged `isMock: true` in smoke reports so it
// never masquerades as real `pttbbs` `mbbsd` verification.

import net from 'node:net';

function padRight(s, len) {
  return String(s).length >= len ? String(s) : String(s) + ' '.repeat(len - String(s).length);
}

function encodeScreen(lines, cursorRow, cursorCol) {
  const parts = ['\x1b[2J'];
  for (const [r, text] of Object.entries(lines)) {
    parts.push(`\x1b[${Number(r) + 1};1H${text}`);
  }
  if (cursorRow !== undefined && cursorCol !== undefined) {
    parts.push(`\x1b[${cursorRow + 1};${cursorCol + 1}H`);
  }
  return Buffer.from(parts.join(''), 'utf8');
}

function stripTelnetIac(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0xff && i + 1 < buf.length) {
      const cmd = buf[i + 1];
      if (cmd === 0xf1) {
        i += 1; // IAC NOP
        continue;
      }
      if (cmd === 0xfa) {
        // Subnegotiation until IAC SE
        i += 2;
        while (i + 1 < buf.length && !(buf[i] === 0xff && buf[i + 1] === 0xf0)) i++;
        i += 1;
        continue;
      }
      if (cmd >= 0xfb && cmd <= 0xfe) {
        i += 2; // WILL/WONT/DO/DONT + option
        continue;
      }
    }
    out.push(buf[i]);
  }
  return Buffer.from(out).toString('utf8');
}

const LOGIN_PROMPT = {
  0: '批踢踢實業坊 (MinPtt Mock Test BBS)',
  20: '請輸入代號，或以 guest 參觀，或以 new 註冊: ',
};

const MAIN_MENU = {
  0: '【主功能表】                     批踢踢實業坊',
  14: '                      (F)avorite     【 我 的 最愛 】',
  16: '                      (M)ail         【 私人信件區 】',
  22: '                      (G)oodbye         離開，再見…',
  23: ' 主選單  | tester12char | 線上1人 (h)說明',
};

const PUBLISHED_ID = 'M.1798400001.A.123';
const PUBLISHED_AID = '#1hCMW14Z';

export async function startMockPttbbsTcp({ username = 'tester12char', password = 'ptt1234' } = {}) {
  let postTitle = '';
  let hasPost = false;
  let postPushes = [];

  const renderBoard = (cursorRow) => {
    const s = {
      0: '【板主:SYSOP】 Classic Test                              看板《TestClassic》',
      1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:1',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    };
    if (hasPost) {
      s[3] = `${cursorRow === 3 ? '●' : ' '}     1    1/01 ${padRight(username, 12)} □ ${postTitle}`;
      s[4] = `${cursorRow === 4 ? '●' : ' '}   ★  M  12/01 SYSOP        □ [公告] 置底公告對照（不可誤抓）`;
    } else {
      s[3] = `${cursorRow === 3 ? '●' : ' '}   ★  M  12/01 SYSOP        □ [公告] 置底公告對照（不可誤抓）`;
    }
    return s;
  };

  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.setNoDelay(true);
    let stage = 'login_user';
    let lineBuf = '';
    let userInput = '';
    let cursorRow = 3;
    let bodyLines = [];
    let pushTextBuf = '';

    const send = (lines, cr, cc) => {
      if (!sock.destroyed) sock.write(encodeScreen(lines, cr, cc));
    };

    // Greet immediately with login prompt (after short tick so client listener is ready)
    setTimeout(() => send(LOGIN_PROMPT, 20, 46), 15);

    sock.on('data', (chunk) => {
      const text = stripTelnetIac(chunk);
      if (!text) return;

      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\x1b' && text[i + 1] === '[') {
          let seqEnd = i + 2;
          while (seqEnd < text.length && !/[A-Za-z~]/.test(text[seqEnd])) seqEnd++;
          const seq = text.slice(i, seqEnd + 1);
          i = seqEnd;
          if (seq === '\x1b[D') {
            if (stage === 'board' || stage === 'fav' || stage === 'mail_menu') {
              stage = 'main';
              send(MAIN_MENU);
            } else if (stage === 'inbox') {
              stage = 'mail_menu';
              send({ 0: '【電子郵件】', 5: '  (R)ead   讀取信件', 23: ' 郵件選單' });
            } else if (stage === 'q_info') {
              stage = 'board';
              send(renderBoard(cursorRow));
            }
          }
          continue;
        }
        if (stage === 'login_user') {
          if (ch === '\r' || ch === '\n') {
            userInput = lineBuf.replace(/,\s*$/, '').trim();
            lineBuf = '';
            stage = 'login_pass';
            send({ ...LOGIN_PROMPT, 21: '請輸入您的密碼：' }, 21, 16);
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'login_pass') {
          if (ch === '\r' || ch === '\n') {
            const pw = lineBuf;
            lineBuf = '';
            if (userInput === username && pw === password) {
              stage = 'main';
              send(MAIN_MENU, 14, 22);
            } else {
              stage = 'login_user';
              send({ 21: '密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。', 23: '請按任意鍵繼續' });
            }
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'main') {
          if (ch === 's') {
            stage = 'select_board';
            lineBuf = '';
            send({ 0: '【 選擇看板 】', 1: '請輸入看板名稱(按空白鍵自動搜尋):' });
          } else if (ch === 'f' || ch === 'F') {
            stage = 'fav';
            send({
              0: '【我的最愛】                                            批踢踢實業坊',
              1: '  選擇看板  (a)增加 (d)刪除 (m)移動 (v/V)已讀/未讀',
              2: '   編號   看  板      類別   敘 述                      人氣 板主',
              3: '●    1   TestClassic TEST ◎Classic E2E Test Board         1 SYSOP',
              23: ' 我的最愛  (a)增加看板 (d)刪除 (m)移動位置 (←)離開 (h)說明',
            });
          } else if (ch === 'm' || ch === 'M') {
            stage = 'mail_menu';
            send({
              0: '【電子郵件】',
              5: '  (R)ead   讀取信件',
              23: ' 郵件選單',
            });
          } else if (ch === '\x1b') {
            // ignore escape sequences on main menu
          }
        } else if (stage === 'fav') {
          if (ch === 'q' || ch === '\x1b' || ch === 'h') {
            stage = 'main';
            send(MAIN_MENU);
          }
        } else if (stage === 'mail_menu') {
          if (ch === 'r' || ch === 'R') {
            stage = 'inbox';
            send({ 23: '您沒有任何信件。 按任意鍵繼續' });
          } else if (ch === 'q' || ch === '\x1b') {
            stage = 'main';
            send(MAIN_MENU);
          }
        } else if (stage === 'inbox') {
          if (ch === ' ' || ch === 'q' || ch === '\x1b') {
            stage = 'mail_menu';
            send({ 0: '【電子郵件】', 5: '  (R)ead   讀取信件', 23: ' 郵件選單' });
          }
        } else if (stage === 'select_board') {
          if (ch === '\r' || ch === '\n') {
            lineBuf = '';
            stage = 'board';
            cursorRow = hasPost ? 4 : 3;
            send(renderBoard(cursorRow));
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'board') {
          if (ch === 'q' || ch === 'e' || ch === 'h') {
            stage = 'main';
            send(MAIN_MENU);
          } else if (ch === '$') {
            cursorRow = hasPost ? 4 : 3;
            send(renderBoard(cursorRow));
          } else if (ch === 'k') {
            cursorRow = Math.max(3, cursorRow - 1);
            send(renderBoard(cursorRow));
          } else if (ch === 'j') {
            cursorRow = Math.min(hasPost ? 4 : 3, cursorRow + 1);
            send(renderBoard(cursorRow));
          } else if (ch === '\x10') {
            stage = 'post_cat';
            lineBuf = '';
            send({ 19: '發表文章於【 TestClassic 】 看板', 21: '種類：1.測試 (不選)', 22: '請選擇文章類別 (按 Enter 跳過):' });
          } else if (ch === 'Q' && hasPost && cursorRow === 3) {
            stage = 'q_info';
            send({
              ...renderBoard(cursorRow),
              14: `│ 文章代碼(AID): ${PUBLISHED_AID} (TestClassic) [ptt.cc] ${postTitle} │`,
              15: `│ 文章網址: https://www.ptt.cc/bbs/TestClassic/${PUBLISHED_ID}.html │`,
              23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
            });
          } else if (ch === '#') {
            stage = 'aid_input';
            lineBuf = '';
            send({ ...renderBoard(cursorRow), 23: '搜尋文章代碼(AID): #' });
          } else if (ch === 'X' && hasPost && cursorRow === 3) {
            stage = 'push_type';
            send({ ...renderBoard(cursorRow), 23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?' });
          } else if (ch === 'T' && hasPost && cursorRow === 3) {
            stage = 'edit_title';
            lineBuf = '';
            send({ ...renderBoard(cursorRow), 23: `新標題: ${postTitle}` });
          } else if (ch === 'd' && hasPost && cursorRow === 3) {
            stage = 'del_confirm';
            send({ ...renderBoard(cursorRow), 23: '請確定刪除(Y/N)?[N]' });
          }
        } else if (stage === 'q_info') {
          if (ch === 'q' || ch === ' ' || ch === '\r' || ch === '\x1b') {
            stage = 'board';
            send(renderBoard(cursorRow));
          }
        } else if (stage === 'aid_input') {
          if (ch === '\r' || ch === '\n') {
            lineBuf = '';
            stage = 'board';
            if (hasPost) cursorRow = 3;
            send(renderBoard(cursorRow));
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'post_cat') {
          if (ch === '\r' || ch === '\n') {
            lineBuf = '';
            stage = 'post_title';
            send({ 19: '發表文章於【 TestClassic 】 看板', 22: '標題：' });
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'post_title') {
          if (ch === '\r' || ch === '\n') {
            postTitle = lineBuf.trim() || 'Mock Post';
            lineBuf = '';
            bodyLines = [];
            stage = 'post_body';
            send({ 23: ' 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│aipr║  1:  1' }, 0, 0);
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'post_body') {
          if (ch === '\x18') {
            stage = 'post_save';
            send({ 0: '檔案處理  [S]儲存檔案 [A]放棄 [T]改標題 [E]繼續 [R/W/D]讀寫刪暫存檔' });
          } else if (ch === '\r' || ch === '\n') {
            bodyLines.push(lineBuf);
            lineBuf = '';
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'post_save') {
          if (ch === 's' || ch === 'S' || ch === '\r') {
            hasPost = true;
            stage = 'post_sign';
            send({ 22: '請選擇簽名檔 (1-9, 0=不加簽名檔, r=亂數) [0]:' });
          }
        } else if (stage === 'post_sign') {
          if (ch === '\r' || ch === '0') {
            stage = 'board';
            cursorRow = 3;
            send(renderBoard(cursorRow));
          }
        } else if (stage === 'push_type') {
          if (ch === '1' || ch === '2' || ch === '3' || ch === '\r') {
            stage = 'push_text';
            pushTextBuf = '';
            send({ ...renderBoard(cursorRow), 23: `→ ${username}: ` });
          }
        } else if (stage === 'push_text') {
          if (ch === '\r' || ch === '\n') {
            stage = 'push_confirm';
            send({ ...renderBoard(cursorRow), 23: '確定[y/N]:' });
          } else {
            pushTextBuf += ch;
          }
        } else if (stage === 'push_confirm') {
          if (ch === 'y' || ch === 'Y') {
            postPushes.push(pushTextBuf);
          }
          if (ch === '\r' || ch === '\n') {
            stage = 'board';
            send(renderBoard(cursorRow));
          }
        } else if (stage === 'edit_title') {
          if (ch === '\x19') {
            lineBuf = '';
          } else if (ch === '\r' || ch === '\n') {
            if (lineBuf.trim()) postTitle = lineBuf.trim();
            lineBuf = '';
            stage = 'board';
            send(renderBoard(cursorRow));
          } else {
            lineBuf += ch;
          }
        } else if (stage === 'del_confirm') {
          if (ch === 'y' || ch === 'Y') {
            hasPost = false;
            postPushes = [];
            cursorRow = 3;
          }
          if (ch === '\r' || ch === '\n') {
            stage = 'board';
            send(renderBoard(cursorRow));
          }
        }
      }
    });

    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => sockets.delete(sock));
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    publishedId: PUBLISHED_ID,
    publishedAid: PUBLISHED_AID,
    getState: () => ({ hasPost, postTitle, postPushes }),
    close: async () => {
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {
          // ignore
        }
      }
      await new Promise((r) => server.close(() => r()));
    },
  };
}

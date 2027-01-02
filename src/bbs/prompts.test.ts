import { describe, expect, it } from 'vitest';
import { flattenFavoriteBoards, type FavoriteTreeNode } from '../../shared/types';
import { AnsiScreen } from './screen';
import {
  choosePushOptionKey,
  countVeditOriginBoundariesInBody,
  detectBbsRestriction,
  detectDeleteRejection,
  detectEditRejection,
  isMailComposePrompt,
  detectMailSendRejection,
  detectMailboxQuotaPrompt,
  detectPttLoginBlock,
  detectPushYesNoAbortPrompt,
  detectVeditBodyStartRow,
  extractBbsCooldownSeconds,
  extractClassicPushConfirmText,
  extractUnexpectedRow23Vmsg,
  extractVeditOriginBoundariesInBody,
  findLatestRegularBoardArticle,
  findReplyDestPromptLine,
  formatSanitizedLoginSnippet,
  getTopBottomPromptText,
  hasBoardConfigPostCommentMarker,
  hasBoardDirectoryListChrome,
  hasBoardListChrome,
  hasEmptyFavoritesMarker,
  hasMailListChrome,
  isAddFavoritePrompt,
  isAnonymousConfirmPrompt,
  isAnonymousIdPrompt,
  isArticleReaderScreen,
  isBoardConfigScreen,
  isBoardListScreen,
  isClassicPushConfirmTruncated,
  isDeleteConfirmPrompt,
  isDeleteMyCommentConfirmPrompt,
  isEditChoicePrompt,
  isEditTitleConfirmPrompt,
  isEditTitlePrompt,
  isEditorScreen,
  isFavoriteDeleteConfirmPrompt,
  isFavoritesArticleCountMode,
  isFavoritesScreen,
  isIncompleteClassicPushConfirm,
  isIndependentRatingPrompt,
  isLegacyCompatVotePrompt,
  isLegacyPushTypePrompt,
  isMailDeleteConfirmPrompt,
  isMailInboxScreen,
  isMailReaderScreen,
  isMailSubmenuScreen,
  isMainMenuScreen,
  isModRemovalFormScreen,
  isMoveFavoritePrompt,
  isMyCommentsListScreen,
  isNewCommentDiscardConfirmPrompt,
  isNewCommentMultilineEditorEmpty,
  isNewCommentMultilinePrompt,
  isNewCommentMultilineSubmitConfirmPrompt,
  isNewCommentSingleLineEditorEmpty,
  isNewCommentSingleLinePrompt,
  isNewCommentSingleLineSubmitConfirmPrompt,
  isNewCommentSubmitConfirmPrompt,
  isPagerScreen,
  isPostCategoryPrompt,
  isPostFormScreen,
  isModernUnfinishedEditRecoveryPrompt,
  isPostInfoOverlayScreen,
  isPostTitlePrompt,
  isPushConfirmPrompt,
  isPushTextInputPrompt,
  isReplyAdoptTitlePrompt,
  isReplyDestPrompt,
  isReplyQuotePrompt,
  isTmpbufOverwritePrompt,
  isTmpbufSelectPrompt,
  isUnfinishedEditRecoveryPrompt,
  isVeditEofTilde,
  isVeditOriginBoundary,
  isVeditSaveMenuScreen,
  isVoteDetailsScreen,
  parseAddFavoriteEcho,
  parseArticleInfoFromScreen,
  parseArticleViewerPageInfo,
  parseBoardPushAttrs,
  parseFavoritesScreen,
  parseMyCommentsScreen,
  parseMyCommentsScreenRows,
  parsePostInfoRating,
  parseVeditStatusPosition,
  parseVoteDetailsScreen,
  stripVeditAnsiEscapes,
} from './prompts';

function makeScreen(overrides: Record<number, string>): string[] {
  const lines = Array.from({ length: 24 }, () => '');
  for (const [k, v] of Object.entries(overrides)) {
    lines[Number(k)] = v;
  }
  return lines;
}

describe('BBS 24x80 bottom-line prompt detection', () => {
  it('never triggers false water-bucket or confirm errors from board article titles', () => {
    const testBoard = makeScreen({
      0: '【板主:SYSOP】 測試專用看板                              看板《Test》',
      1: '[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定 [h]說明',
      2: '   編號   日 期 作  者       文  章  標  題                        人氣:12',
      5: '   101   12/26 tester       □ [公告] 水桶名單與禁止推薦說明',
      6: '   102   12/26 tester2      □ [測試] 確定要送出嗎？登入次數不足測試',
      23: '文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面',
    });

    expect(isBoardListScreen(testBoard)).toBe(true);
    expect(detectBbsRestriction(testBoard)).toBeNull();
    expect(isPushConfirmPrompt(testBoard)).toBe(false);
    expect(isPushTextInputPrompt(testBoard)).toBe(false);
  });

  it('recognizes 2026 pttbbs board list layout with 文章列表 footer and compact cmd bar', () => {
    const board2026 = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      1: '[←]離開 [→]閱讀 [z]精華區 [Tab]文摘 [s]選擇看板 [b]進板 [i]看板設定',
      2: '  編號      日 期 作  者        文  章  標  題                       人氣:5',
      23: '文章列表  [^P]發表 [y]回應 [X]留言 [d]刪除 [h]說明',
    });

    expect(isBoardListScreen(board2026)).toBe(true);
  });

  it('detects multi-page welcome screen pagers (more_doc)', () => {
    const pager = makeScreen({
      0: '歡迎來到 Test 板 進板畫面',
      23: '  瀏覽 第 1/2 頁 (50%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開',
    });
    expect(isPagerScreen(pager)).toBe(true);
    expect(isBoardListScreen(pager)).toBe(false);
  });

  it('matches post category & title prompts strictly on bottom rows (ignoring board rules)', () => {
    const postCategoryStep = makeScreen({
      5: '※ 板規提醒：發文時請務必填寫正確的標題：格式，違者刪文。',
      19: '發表文章於【 Test 】 測試看板',
      21: '種類：1.閒聊 2.測試 3.心得 (1-3或不選)',
    });
    expect(isPostCategoryPrompt(postCategoryStep)).toBe(true);
    expect(isPostTitlePrompt(postCategoryStep)).toBe(false);

    const postTitleStep = makeScreen({
      19: '發表文章於【 Test 】 測試看板',
      21: '種類：1.閒聊 2.測試 3.心得 (1-3或不選)',
      22: '標題：',
    });
    expect(isPostFormScreen(postTitleStep)).toBe(true);
    expect(isPostTitlePrompt(postTitleStep)).toBe(true);
  });

  it('detects reply adopt-title, custom title (without matching 原標題:), and quote prompts on rows 19..23', () => {
    const adoptScreen = makeScreen({
      19: '發表文章於【 Test 】 [測試] 每週定期清除本板文章 看板',
      20: '原標題: Re: [測試] MinPtt e2e',
      21: '採用原標題[Y/n]?',
    });
    expect(isReplyAdoptTitlePrompt(adoptScreen)).toBe(true);
    // CRITICAL: `原標題:` on row 20 must NOT falsely match `isPostTitlePrompt`
    expect(isPostTitlePrompt(adoptScreen)).toBe(false);
    expect(isReplyQuotePrompt(adoptScreen)).toBe(false);

    const customTitleScreen = makeScreen({
      19: '發表文章於【 Test 】 看板',
      20: '原標題: Re: [測試] MinPtt e2e',
      21: '採用原標題[Y/n]? n',
      22: '標題：',
    });
    expect(isPostTitlePrompt(customTitleScreen)).toBe(true);

    const quoteScreen = makeScreen({
      19: '發表文章於【 Test 】 看板',
      22: '請問要引用原文嗎(Y/N/All/Repost)?[Y]',
    });
    expect(isReplyQuotePrompt(quoteScreen)).toBe(true);

    const destScreen = makeScreen({
      22: '▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F]',
    });
    expect(isReplyDestPrompt(destScreen)).toBe(true);
  });

  it('detects real restrictions on bottom prompt lines and official post error banners', () => {
    const fastPush = makeScreen({
      23: '◆ 禁止快速連續推文，請稍候再試',
    });
    expect(detectBbsRestriction(fastPush)).toBe('RATE_LIMIT');

    const noPerm = makeScreen({
      10: '無法發文: 未達看板要求權限',
      23: '請按任意鍵繼續',
    });
    expect(detectBbsRestriction(noPerm)).toContain('權限不足');

    const silenced = makeScreen({
      23: '使用者不可發言',
    });
    expect(detectBbsRestriction(silenced)).toContain('無法在此看板發言');
  });

  it('detects push input prompt and confirmation strictly on bottom lines', () => {
    const inputPrompt = makeScreen({
      23: '推 cmturtle: ',
    });
    expect(isPushTextInputPrompt(inputPrompt)).toBe(true);
    expect(isPushConfirmPrompt(inputPrompt)).toBe(false);

    const confirmPrompt = makeScreen({
      23: '推 cmturtle: 測試推文                                         確定[y/N]?',
    });
    expect(isPushConfirmPrompt(confirmPrompt)).toBe(true);
    expect(isPushTextInputPrompt(confirmPrompt)).toBe(false);

    // Row-22 `時間太近, 使用 → 加註方式` arriving before `getdata()` draws row-23 `→ id:` must NOT match yet
    const partialTooClose = makeScreen({
      0: '【板主:mod】看板《Gossiping》',
      22: '時間太近, 使用 → 加註方式',
      23: '',
    });
    expect(isPushTextInputPrompt(partialTooClose)).toBe(false);
    const readyTooClose = makeScreen({
      0: '【板主:mod】看板《Gossiping》',
      22: '時間太近, 使用 → 加註方式',
      23: '→ james4141989: ',
    });
    expect(isPushTextInputPrompt(readyTooClose)).toBe(true);
    const tooCloseWithRateLimit = makeScreen({
      0: '【板主:mod】看板《Gossiping》',
      22: '時間太近, 使用 → 加註方式',
      23: '本板禁止快速連續推文，請再等 5 秒 [按任意鍵繼續]',
    });
    expect(isPushTextInputPrompt(tooCloseWithRateLimit)).toBe(false);
    // Author-self notice arriving before row-23 prompt must also wait; aligned short ID matches once drawn
    const partialOwner = makeScreen({
      0: '【板主:mod】看板《Gossiping》',
      22: '作者本人, 使用 → 加註方式',
      23: '',
    });
    expect(isPushTextInputPrompt(partialOwner)).toBe(false);
    const alignedShortId = makeScreen({
      0: '【板主:mod】看板《Gossiping》',
      22: '作者本人, 使用 → 加註方式',
      23: '→ a3n         : ',
    });
    expect(isPushTextInputPrompt(alignedShortId)).toBe(true);
  });

  it('chooses the exact option key supported by the board push prompt', () => {
    expect(choosePushOptionKey('push', '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?')).toBe('1');
    expect(choosePushOptionKey('boo', '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]?')).toBe('2');
    expect(choosePushOptionKey('arrow', '您覺得這篇文章 1.值得推薦 3.只留言 [1]?')).toBe('3');
    // Fallback when downvoting is disabled on a board
    expect(choosePushOptionKey('boo', '您覺得這篇文章 1.值得推薦 3.只加→註解 [1]?')).toBe('1');
  });

  it('detects 2026 full-screen and classic bottom-line delete prompts without false-matching article titles', () => {
    const boardWithTrickyTitles = makeScreen({
      0: '【板主:SYSOP】 測試專用看板                              看板《Test》',
      1: '[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定 [h]說明',
      2: '   編號   日 期 作  者       文  章  標  題                        人氣:12',
      5: '   101   12/27 tester       □ [問卦] 請確定刪除(Y/N)?[N] 文章被標記保留',
      6: '   102   12/27 tester2      □ [閒聊] 無權刪除 這不是您的文章 已鎖定',
      23: '文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面',
    });
    expect(isDeleteConfirmPrompt(boardWithTrickyTitles)).toBe(false);
    expect(detectDeleteRejection(boardWithTrickyTitles)).toBeNull();

    // Regression: row 22 is the 20th article/pinned notice row — must NEVER trigger confirm or rejection!
    const boardWithRow22TrickyTitles = makeScreen({
      0: '【板主:SYSOP】 測試專用看板                              看板《Test》',
      1: '[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定 [h]說明',
      2: '   編號   日 期 作  者       文  章  標  題                        人氣:12',
      22: '    ★  !  1/19 mod          □ [公告] 板規（保留最終解釋權）請確定刪除(Y/N)?[N]',
      23: '文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面',
    });
    expect(isDeleteConfirmPrompt(boardWithRow22TrickyTitles)).toBe(false);
    expect(detectDeleteRejection(boardWithRow22TrickyTitles)).toBeNull();

    // Even when row 23 is transiently overwritten by AID search or another vmsg(), rows 3..22 must NEVER trigger!
    const boardTransientRow23 = makeScreen({
      0: '【板主:SYSOP】 測試專用看板                              看板《Test》',
      2: '   編號   日 期 作  者       文  章  標  題                        人氣:12',
      5: '   101   12/27 tester       □ [問卦] 請確定刪除(Y/N)?[N] 移除文章 原因',
      22: '    ★  !  1/19 mod          □ [公告] 板規（保留最終解釋權）文章被標記',
      23: '搜尋文章代碼(AID): #1Kd-77xF',
    });
    expect(isDeleteConfirmPrompt(boardTransientRow23)).toBe(false);
    expect(detectDeleteRejection(boardTransientRow23)).toBeNull();
    expect(isModRemovalFormScreen(boardTransientRow23)).toBe(false);

    // Real row-23 rejection while row 22 has tricky text must report row 23's exact reason
    const boardRow23RealRejection = makeScreen({
      ...Object.fromEntries(boardTransientRow23.map((v, i) => [i, v])),
      23: '文章被置底，無法刪除，請洽板主',
    });
    expect(detectDeleteRejection(boardRow23RealRejection)).toContain('置底');

    // 2026 pttbbs full-screen modlog_form delete confirmation (rows 4..6)
    const fullScreen2026 = makeScreen({
      0: '【刪除文章】 看板《Test》',
      2: '   707   12/27 demo         □ [測試] MinPtt e2e',
      4: '刪除此文會收回稿酬 1 Ptt幣，您現在有 100 Ptt幣。',
      6: '請確定刪除(Y/N)?[N] ',
    });
    expect(isDeleteConfirmPrompt(fullScreen2026)).toBe(true);
    expect(isModRemovalFormScreen(fullScreen2026)).toBe(false);

    // Classic bottom-line delete confirmation
    const classicBottom = makeScreen({
      0: '【板主:SYSOP】 測試專用看板                              看板《Test》',
      2: '   編號   日 期 作  者       文  章  標  題                        人氣:12',
      23: '請確定刪除(Y/N)?[N] ',
    });
    expect(isDeleteConfirmPrompt(classicBottom)).toBe(true);

    // Moderator removal screen should be flagged as mod removal, not self-delete confirm
    const modRemoval = makeScreen({
      0: '【移除文章】 看板《Test》',
      2: '   707   12/27 someone      □ [測試] Other user post',
      4: '請選擇移除原因：1.廣告 2.不當用辭',
    });
    expect(isModRemovalFormScreen(modRemoval)).toBe(true);
    expect(isDeleteConfirmPrompt(modRemoval)).toBe(false);
  });

  it('detects all pttbbs del_post rejection messages on bottom lines', () => {
    expect(detectDeleteRejection(makeScreen({ 23: '文章被標記，無法刪除，請洽板主' }))).toContain('標記保留');
    expect(detectDeleteRejection(makeScreen({ 23: '此文章已標記保留' }))).toContain('標記保留');
    expect(detectDeleteRejection(makeScreen({ 23: '板規保留最終解釋權' }))).toBeNull();
    expect(detectDeleteRejection(makeScreen({ 23: '文章被置底，無法刪除，請洽板主' }))).toContain('置底');
    expect(detectDeleteRejection(makeScreen({ 23: '抱歉，本看板目前禁止自刪文章。' }))).toContain('禁止自行刪除');
    expect(detectDeleteRejection(makeScreen({ 23: '無法刪除文章，文章已被鎖定。' }))).toContain('鎖定');
    expect(detectDeleteRejection(makeScreen({ 23: '這不是您的文章，無權刪除' }))).toContain('無權刪除');
    expect(detectDeleteRejection(makeScreen({ 23: '無法刪除文章，文章已不存在，請重新進入看板。' }))).toContain('已不存在');
    expect(detectDeleteRejection(makeScreen({ 23: '您身上的Ptt幣不夠，刪除此文要 10 Ptt幣' }))).toContain('Ptt 幣');
  });

  it('finds the newest regular non-pinned article and parses Q view_postinfo overlay', () => {
    const boardWithPinned = makeScreen({
      16: '   707   12/27 alice        □ [測試] Older post',
      17: '   708   12/27 demo         □ [測試] My new post',
      18: '   709   12/27 bob          □ [測試] Another post',
      19: '    ★  !  1/19 mtdas        □ [公告] 每週六清除本板文章',
      20: '●   ★  !  9/10 hank2579     □ [公告] Test 板規',
    });
    expect(findLatestRegularBoardArticle(boardWithPinned, 'demo')).toEqual({
      articleNum: 708,
      row: 17,
      cursorRow: 20,
      isCursorOnTarget: false,
    });
    expect(findLatestRegularBoardArticle(boardWithPinned, null)).toEqual({
      articleNum: 709,
      row: 18,
      cursorRow: 20,
      isCursorOnTarget: false,
    });

    const boardTightAndCustomCursor = makeScreen({
      3: '      1 + 12/28 cmturtle     □ [閒聊] Single post on Test',
      4: '    ★  !  1/19 mtdas        □ [公告] 1',
      5: '    ★  !  2/19 mtdas        □ [公告] 2',
      6: '    ★  !  3/19 mtdas        □ [公告] 3',
      7: '▶   ★  !  9/10 hank2579     □ [公告] 4',
    });
    expect(findLatestRegularBoardArticle(boardTightAndCustomCursor, 'cmturtle')).toEqual({
      articleNum: 1,
      row: 3,
      cursorRow: 7,
      isCursorOnTarget: false,
    });

    const boardSixDigit = makeScreen({
      16: ' 123456+12/28 alice        □ [測試] Tight plus',
      17: '●123457m12/28 cmturtle     □ [測試] Tight m mark',
      18: '    ★  !  9/10 mod          □ [公告] Pinned without cursor',
    });
    expect(findLatestRegularBoardArticle(boardSixDigit, 'cmturtle')).toEqual({
      articleNum: 123457,
      row: 17,
      cursorRow: 17,
      isCursorOnTarget: true,
    });
    expect(findLatestRegularBoardArticle(boardSixDigit, 'alice')).toEqual({
      articleNum: 123456,
      row: 16,
      cursorRow: 17,
      isCursorOnTarget: false,
    });

    const qOverlay = makeScreen({
      13: '┌─────────────────────────────────────┐',
      14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
      15: '│ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html        │',
      16: '│ 價值:0 Ptt幣  留言:0  推:0  噓:0                                     │',
      17: '└─────────────────────────────────────┘',
    });
    expect(parseArticleInfoFromScreen(qOverlay)).toEqual({
      aid: '#1Kd-77xF',
      articleId: 'M.1419764167.A.ECF',
    });
  });

  it('strictly identifies PTT Favorites screen and rejects partial frames, main menu, class list, and overlays', () => {
    const realFavorites = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      3: '●    1   Prob_Solve   研討 ◎計算數學版, 請勿亂入',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isFavoritesScreen(realFavorites)).toBe(true);

    // Partial chunk 1: row 0 changed to 【看板列表】 while row 23 is still 主選單
    const partialChunk1 = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 主選單  [ 處女時 ]    12/27 週日 10:09 | demo | 線上17998人       (h)說明',
    });
    expect(isFavoritesScreen(partialChunk1)).toBe(false);

    // Main menu must never match
    const mainMenu = makeScreen({
      0: '【主功能表】                     批踢踢實業坊',
      14: '                      (F)avorite     【 我 的 最愛 】',
      22: '                      (G)oodbye         離開，再見…',
      23: ' 主選單  | demo | 線上100人 (h)說明',
    });
    expect(isFavoritesScreen(mainMenu)).toBe(false);

    // Regular Class / All-boards list (has 看板列表 + 加入/移出最愛, NOT 我的最愛)
    const classBoardList = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 選擇看板  (m)加入/移出最愛 (v/V)已讀/未讀 (←)離開 (h)說明',
    });
    expect(isFavoritesScreen(classBoardList)).toBe(false);

    // Add favorite overlay ('a')
    const addPrompt = makeScreen({
      0: '【 增加我的最愛 】',
      1: '請輸入欲加入的看板名稱(按空白鍵自動搜尋)：Test',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isFavoritesScreen(addPrompt)).toBe(false);
    expect(isAddFavoritePrompt(addPrompt)).toBe(true);
    expect(parseAddFavoriteEcho(addPrompt)).toBe('Test');

    const partialEchoPrompt = makeScreen({
      0: '【 增加我的最愛 】',
      1: '請輸入欲加入的看板名稱(按空白鍵自動搜尋)：NoteBo',
    });
    expect(isAddFavoritePrompt(partialEchoPrompt)).toBe(true);
    expect(parseAddFavoriteEcho(partialEchoPrompt)).toBe('NoteBo');

    // Help overlay ('h')
    const helpOverlay = makeScreen({
      0: '【我的最愛】                    操作說明 (Help)',
      23: ' 操作說明  [第 1/2 頁] (PgUp)上頁 (PgDn)下頁 (Enter)執行 (h)小天使  (q/←)離開',
    });
    expect(isFavoritesScreen(helpOverlay)).toBe(false);

    // Delete confirmation prompt ('d')
    const deletePrompt = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      3: '●   56   Test         嘰哩 ◎[測試] 每週定期清除本板文章        2 hank2579',
      23: '你確定刪除嗎? [N/y]',
    });
    expect(isFavoritesScreen(deletePrompt)).toBe(false);
    expect(isFavoriteDeleteConfirmPrompt(deletePrompt)).toBe(true);

    // Chinese keyword search overlay ('/')
    const searchOverlay = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      22: '請輸入看板中文關鍵字:',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isFavoritesScreen(searchOverlay)).toBe(false);

    // Move favorite position prompt ('M' -> row 22 '請輸入新次序:')
    const movePrompt = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      3: '●    1   Prob_Solve   研討 ◎計算數學版, 請勿亂入',
      22: '請輸入新次序:',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isMoveFavoritePrompt(movePrompt)).toBe(true);
    expect(isFavoritesScreen(movePrompt)).toBe(false);

    const movePromptWithDigits = makeScreen({
      ...Object.fromEntries(movePrompt.map((v, i) => [i, v])),
      22: '請輸入新次序：12',
    });
    expect(isMoveFavoritePrompt(movePromptWithDigits)).toBe(true);
    expect(isFavoritesScreen(movePromptWithDigits)).toBe(false);

    // After blank Enter or out-of-range input, row 23 becomes error + pressanykey banner
    const moveRangeError = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      22: '請輸入新次序:',
      23: ' ◆ 輸入範圍有誤!                                               [按任意鍵繼續]',
    });
    expect(isMoveFavoritePrompt(moveRangeError)).toBe(false);
    expect(isFavoritesScreen(moveRangeError)).toBe(false);

    // Board row on row 22 whose description mentions '請輸入新次序:' must NEVER match move prompt
    const boardRow22WithTrickyDesc = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      22: '     20 ˇ Test         嘰哩 ◎請輸入新次序: 測試說明              2 mod',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isMoveFavoritePrompt(boardRow22WithTrickyDesc)).toBe(false);
    expect(isFavoritesScreen(boardRow22WithTrickyDesc)).toBe(true);
    expect(isMoveFavoritePrompt(mainMenu)).toBe(false);
  });

  it('parses all real PTT Favorites markers, tight 7X hidden boards, folders, separators, and preserves order', () => {
    const favPage = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      3: '●    1   Prob_Solve   研討 ◎計算數學版, 請勿亂入',
      4: '      2 ˇ CodeJob      工作 ◎Codejob板 新版規v1.2出爐           1 femlro/joh',
      5: '      3X  forsale      [隱板]  [唯讀] 有意參選者請洽管理群',
      6: '      4 ☆ SecretFriend 好友 ◎好友私密板                          2 mod',
      7: '      5 ● UnreadHot    綜合 ◎熱門未讀                         HOTmod',
      8: '      6 ★ StarBoard    綜合 ◎星號標記                          爆!mod',
      9: '      7 ◆ DiamondBd    綜合 ◎菱形標記                           10 mod',
      10: '      8 ◇ HollowBd     綜合 ◎空心菱形                            3 mod',
      11: '      9 ◎ CircleBd     綜合 ◎雙圈標記                            4 mod',
      12: '     10   MyFavFolder  目錄 ◇ 我的遊戲資料夾',
      13: '     11   ------------ ---- ------------------------------------------',
      14: '          ------------ ---- ------------------------------------------',
      15: '     12 ˇ nb-shopping  硬體 ◎板主徵選中                          16 lio',
      16: '     13   XBox         遊戲 ◎微軟主機                            5 mod',
      17: '     14X  X_Files      [隱板] ◎檔案板',
      18: '     15 ˇ NBA          NBA. ◎NBA 26-27 聖誕大戰 [樂透]爆!hasebe',
      19: '     16 ˇ GO           棋類 ◎圍棋                                1 CLloyd',
      20: '     17   1Class       Σ生活娛樂館',
      21: '     18   (看板已消失)',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });

    const parsed = parseFavoritesScreen(favPage);
    expect(parsed.boards).toEqual([
      'Prob_Solve',
      'CodeJob',
      'forsale',
      'SecretFriend',
      'UnreadHot',
      'StarBoard',
      'DiamondBd',
      'HollowBd',
      'CircleBd',
      'nb-shopping',
      'XBox',
      'X_Files',
      'NBA',
      'GO',
    ]);
    expect(parsed.cursorEntry).toEqual({
      index: 1,
      row: 3,
      isCursor: true,
      kind: 'board',
      board: 'Prob_Solve',
    });
    expect(parsed.minIndex).toBe(1);
    expect(parsed.maxIndex).toBe(18);
    expect(parsed.isFullPage).toBe(false);

    // Verify folders & separators were classified properly (not dropped from index tracking)
    expect(parsed.entries.find((e) => e.index === 10)).toMatchObject({
      kind: 'folder',
      folderTitle: '我的遊戲資料夾',
    });
    expect(parsed.entries.find((e) => e.index === 11)?.kind).toBe('separator');
    expect(parsed.entries.find((e) => e.row === 14)?.kind).toBe('separator');
    expect(parsed.entries.find((e) => e.index === 17)).toMatchObject({
      kind: 'folder',
      folderTitle: '生活娛樂館',
    });
    expect(parsed.entries.find((e) => e.index === 18)?.kind).toBe('separator');
  });

  it('extracts clean PTT favorite folder titles across all row variants and detects empty subfolders', () => {
    const folderScreen = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      3: '      1   MyFavFolder  目錄 Σ投資理財',
      4: '      2 ● MyFavFolder  目錄 ◎科技開發',
      5: '      3   MyFavFolder  我的最愛 Σ美食清單',
      6: '      4   目錄         Σ閒聊區',
      7: '      5   MyFavFolder  目錄',
      8: '●     6   MyFavFolder  [目錄] ▼ 遊戲清單',
      9: '      7   MyFavFolder  目錄 ◇',
      10: '      8   MyFavFolder  目錄 Σ目錄整理',
      11: '      9   MyFavFolder  目錄 Σ目錄 1',
      12: '     10   MyFavFolder  目錄 Σ我的最愛 投資',
      13: '     11   目錄         目錄 2',
      14: '     12   MyFavFolder  目錄 ΣΣ雙符號',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });

    const parsed = parseFavoritesScreen(folderScreen);
    expect(parsed.boards).toEqual([]);
    expect(
      parsed.entries.map((e) => ({
        index: e.index,
        kind: e.kind,
        isCursor: e.isCursor,
        folderTitle: e.folderTitle,
      })),
    ).toEqual([
      { index: 1, kind: 'folder', isCursor: false, folderTitle: '投資理財' },
      { index: 2, kind: 'folder', isCursor: false, folderTitle: '科技開發' },
      { index: 3, kind: 'folder', isCursor: false, folderTitle: '美食清單' },
      { index: 4, kind: 'folder', isCursor: false, folderTitle: '閒聊區' },
      { index: 5, kind: 'folder', isCursor: false, folderTitle: '我的最愛目錄' },
      { index: 6, kind: 'folder', isCursor: true, folderTitle: '遊戲清單' },
      { index: 7, kind: 'folder', isCursor: false, folderTitle: '我的最愛目錄' },
      { index: 8, kind: 'folder', isCursor: false, folderTitle: '目錄整理' },
      { index: 9, kind: 'folder', isCursor: false, folderTitle: '目錄 1' },
      { index: 10, kind: 'folder', isCursor: false, folderTitle: '我的最愛 投資' },
      { index: 11, kind: 'folder', isCursor: false, folderTitle: '目錄 2' },
      { index: 12, kind: 'folder', isCursor: false, folderTitle: 'Σ雙符號' },
    ]);

    // Article-count (c) mode preserves MyFavFolder rows without numeric count column
    const countModeWithFolders = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   總數   看  板       類別   中   文   敘   述                 … 板   主',
      3: '●         MyFavFolder  目錄 Σ投資理財',
      4: '        ● MyFavFolder  目錄 ◎科技開發',
      5: '          目錄         Σ閒聊區',
      6: '    HOT ˇ Gossiping    綜合 ◎[八卦] 討論板',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    const parsedCountFolders = parseFavoritesScreen(countModeWithFolders);
    expect(parsedCountFolders.boards).toEqual(['Gossiping']);
    expect(
      parsedCountFolders.entries.map((e) => ({
        kind: e.kind,
        isCursor: e.isCursor,
        index: e.index,
        board: e.board,
        folderTitle: e.folderTitle,
      })),
    ).toEqual([
      { kind: 'folder', isCursor: true, index: null, board: null, folderTitle: '投資理財' },
      { kind: 'folder', isCursor: false, index: null, board: null, folderTitle: '科技開發' },
      { kind: 'folder', isCursor: false, index: null, board: null, folderTitle: '閒聊區' },
      { kind: 'board', isCursor: false, index: null, board: 'Gossiping', folderTitle: undefined },
    ]);

    // Empty subfolder screen with (←)回上層 footer
    const emptySubfolderReturn = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      1: '[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isFavoritesScreen(emptySubfolderReturn)).toBe(true);
    expect(parseFavoritesScreen(emptySubfolderReturn).entries).toEqual([]);

    // Empty subfolder screen with compact (←)離開 footer
    const emptySubfolderLeave = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 我的最愛  (←)離開 (h)說明',
    });
    expect(isFavoritesScreen(emptySubfolderLeave)).toBe(true);

    // Empty subfolder with 【我的最愛】 title bar and 離開 footer
    const emptySubfolderTitle = makeScreen({
      0: '【我的最愛】                     批踢踢實業坊',
      23: ' 我的最愛  (←)離開',
    });
    expect(isFavoritesScreen(emptySubfolderTitle)).toBe(true);

    // flattenFavoriteBoards depth-first + case-insensitive dedupe + malformed input hardening
    const tree: FavoriteTreeNode[] = [
      { kind: 'board', board: 'Gossiping', pttIndex: 1 },
      {
        kind: 'folder',
        title: '投資理財',
        pttIndex: 2,
        items: [
          { kind: 'board', board: 'Stock', pttIndex: 1 },
          {
            kind: 'folder',
            title: '美股',
            pttIndex: 2,
            items: [
              { kind: 'board', board: 'Foreign_Inv', pttIndex: 1 },
              { kind: 'board', board: 'gossiping', pttIndex: 2 },
            ],
          },
        ],
      },
      { kind: 'folder', title: '空資料夾', pttIndex: 3, items: [] },
      { kind: 'board', board: 'stock', pttIndex: 4 },
      { kind: 'board', board: 'NBA', pttIndex: 5 },
    ];
    expect(flattenFavoriteBoards(tree)).toEqual(['Gossiping', 'Stock', 'Foreign_Inv', 'NBA']);
    expect(flattenFavoriteBoards(null as unknown as FavoriteTreeNode[])).toEqual([]);
    expect(
      flattenFavoriteBoards([
        null as unknown as FavoriteTreeNode,
        { kind: 'board', board: '   ' },
        { kind: 'folder', title: 'Broken', items: null as unknown as FavoriteTreeNode[] },
        { kind: 'board', board: 'Test' },
      ]),
    ).toEqual(['Test']);
  });

  it('handles empty favorites and article-count (c) mode cleanly', () => {
    const emptyFav = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isFavoritesScreen(emptyFav)).toBe(true);
    expect(parseFavoritesScreen(emptyFav)).toEqual({
      entries: [],
      boards: [],
      cursorEntry: null,
      minIndex: null,
      maxIndex: null,
      isFullPage: false,
    });

    const countModeFav = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   總數   看  板       類別   中   文   敘   述                 … 板   主',
      3: '>   HOT ˇ Gossiping    綜合 ◎[八卦] 討論板',
      4: '    爆! ˇ Stock        學術 ◎[股票] 討論板',
      5: '  12345   C_Chat       希洽 ◎[希洽]',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(isFavoritesScreen(countModeFav)).toBe(true);
    const parsed = parseFavoritesScreen(countModeFav);
    expect(parsed.boards).toEqual(['Gossiping', 'Stock', 'C_Chat']);
    expect(parsed.cursorEntry?.board).toBe('Gossiping');
    expect(parsed.minIndex).toBeNull();
    expect(parsed.maxIndex).toBeNull();
  });

  it('detects edit-title (T) prompts & confirmations strictly on bottom rows without false-matching article titles', () => {
    // Board with tricky article titles containing 標題： and 確定(Y/N)?[n] on rows 5, 6, and 22 (pinned)
    const trickyBoard = makeScreen({
      0: '【板主:hank2579】         [測試] 每週定期清除本板文章              看板《Test》',
      1: '[→]閱讀 [z]精華區 [Tab]文摘 [s]選擇看板 [b]進板 [i]看板設定',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:2',
      5: '   770    12/27 alice        □ 標題：假冒標題提示 確定(Y/N)?[n]',
      6: '   771    12/27 bob          □ 確定要修改標題嗎 禁止修改 已鎖定',
      22: '    ★  m17 9/25 hank2579     □ [公告] 標題：測試 確定(Y/N)?[n] 無權修改',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(isBoardListScreen(trickyBoard)).toBe(true);
    expect(isEditTitlePrompt(trickyBoard)).toBe(false);
    expect(isEditTitleConfirmPrompt(trickyBoard)).toBe(false);
    expect(detectEditRejection(trickyBoard)).toBeNull();

    // Real 2026 pttbbs `T` title input prompt on row 22 (board footer stays on row 23)
    const editTitleInput = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      22: '標題：[測試] Original Title',
    });
    expect(isEditTitlePrompt(editTitleInput)).toBe(true);
    expect(isEditTitleConfirmPrompt(editTitleInput)).toBe(false);
    expect(isBoardListScreen(editTitleInput)).toBe(false);

    // Cleared prompt after Ctrl-Y
    const editTitleCleared = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      22: '標題：',
    });
    expect(isEditTitlePrompt(editTitleCleared)).toBe(true);
    expect(isBoardListScreen(editTitleCleared)).toBe(false);

    // Real 2026 pttbbs `T` confirmation prompt on row 22
    const editTitleConfirm = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      22: '確定(Y/N)?[n]',
    });
    expect(isEditTitleConfirmPrompt(editTitleConfirm)).toBe(true);
    expect(isEditTitlePrompt(editTitleConfirm)).toBe(false);
    expect(isBoardListScreen(editTitleConfirm)).toBe(false);

    // Classic variant on row 23
    const classicConfirm = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      23: '確定要修改標題嗎(Y/N)?[N]',
    });
    expect(isEditTitleConfirmPrompt(classicConfirm)).toBe(true);

    // Rejection on row 23 (never false-matched from row 22)
    const lockedReject = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      23: '此文章已被鎖定，無法修改',
    });
    expect(detectEditRejection(lockedReject)).toContain('鎖定');
    expect(detectEditRejection(makeScreen({ 23: '此看板禁止修改文章' }))).toContain('禁止編輯');
    expect(detectEditRejection(makeScreen({ 23: '這不是您的文章，無權編輯' }))).toContain('無權編輯');
  });

  it('accurately detects vedit header end, origin boundary (including ANSI pushes), EOF tildes, and status position', () => {
    const veditScreen = makeScreen({
      0: '作者: CMturtle () 看板: Test',
      1: '標題: [測試] Probe',
      2: '時間: Sun Dec 27 16:12:49 2026',
      3: '',
      4: 'Body line 1',
      5: '--',
      6: 'Just a horizontal divider in body, not origin!',
      7: '',
      8: '--',
      9: '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 114.34.238.12 (臺灣)',
      10: '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1798359171.A.BD5.html',
      11: '*[1;31m→ *[33mCMturtle*[m*[33m: probe push text',
      12: '※ 編輯: CMturtle (114.34.238.12 臺灣), 12/27/2026 16:14:04',
      13: '~',
      14: '~',
      15: '~',
      16: '~',
      17: '~',
      18: '~',
      19: '~',
      20: '~',
      21: '~',
      22: '~',
      23: ' 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│aipr║  5:  1',
    });

    expect(detectVeditBodyStartRow(veditScreen)).toBe(4);
    expect(isVeditOriginBoundary(veditScreen, 4)).toBe(false);
    // Body `--` NOT followed by `※ 發信站:` must NOT stop deletion prematurely
    expect(isVeditOriginBoundary(veditScreen, 5)).toBe(false);
    expect(isVeditOriginBoundary(veditScreen, 6)).toBe(false);
    // Real origin `--` followed by `※ 發信站:` MUST be detected as boundary
    expect(isVeditOriginBoundary(veditScreen, 8)).toBe(true);
    expect(isVeditOriginBoundary(veditScreen, 9)).toBe(true);
    expect(isVeditOriginBoundary(veditScreen, 10)).toBe(true);
    // Escaped ANSI push line MUST be detected as protected boundary
    expect(stripVeditAnsiEscapes(veditScreen[11])).toBe('→ CMturtle: probe push text');
    expect(isVeditOriginBoundary(veditScreen, 11)).toBe(true);
    expect(isVeditOriginBoundary(veditScreen, 12)).toBe(true);
    expect(isVeditEofTilde(veditScreen, 13)).toBe(true);
    expect(isVeditEofTilde(veditScreen, 12)).toBe(false);
    expect(parseVeditStatusPosition(veditScreen)).toEqual({ line: 5, col: 1 });

    // No blank separator after 時間: -> starts at row 3
    const noBlankSep = makeScreen({
      0: '作者: demo () 看板: Test',
      1: '標題: [測試] Compact',
      2: '時間: Sun Dec 27 16:12:49 2026',
      3: '--',
      4: '※ 發信站: 批踢踢實業坊(ptt.cc)',
    });
    expect(detectVeditBodyStartRow(noBlankSep)).toBe(3);
    expect(isVeditOriginBoundary(noBlankSep, 3)).toBe(true);

    // Headerless article -> starts at row 0
    const headerless = makeScreen({
      0: 'Raw body line 1',
      1: '推 alice: nice post',
    });
    expect(detectVeditBodyStartRow(headerless)).toBe(0);
    expect(isVeditOriginBoundary(headerless, 0)).toBe(false);
    expect(isVeditOriginBoundary(headerless, 1)).toBe(true);
  });

  it('detects PTT DDoS/BOT lockout screens (including 80-col wrapped duration), rate limits, overload, maintenance, and unfinished edit recovery', () => {
    // Exact 80-column wrapped screen captured from live PTT DDoS/BOT detector
    const wrappedDdos = [
      '',
      '[PTT DDoS/BOT 偵測系統] 帳號 demo 有疑似不當連續登入行為所以暫停連線，約 144',
      '0 小時後恢復。',
      '',
      '過度頻繁的自動登入或重新連線會影響系統資源，本系統會自動偵測並暫停這類連線。',
      '請停止使用機器人或行為不正常的App（部份App需要關閉自動登入）。',
    ].join('\n');
    const block = detectPttLoginBlock(wrappedDdos);
    expect(block).not.toBeNull();
    expect(block?.kind).toBe('ddos_bot');
    expect(block?.message).toContain('約 1440 小時後恢復');
    expect(block?.message).toContain('已暫停自動重連');
    expect(block?.cooldownMs).toBe(14 * 24 * 60 * 60_000); // clamped to 14-day (336h) max local backoff

    const multiDayDdos =
      '[PTT DDoS/BOT 偵測系統] 帳號 demo 有疑似不當連續登入行為所以暫停連線，約 335 小時後恢復。';
    const multiDayBlock = detectPttLoginBlock(multiDayDdos);
    expect(multiDayBlock?.kind).toBe('ddos_bot');
    expect(multiDayBlock?.message).toContain('約 335 小時後恢復');
    expect(multiDayBlock?.cooldownMs).toBe(335 * 3_600_000);

    const minutesDdos =
      '[PTT DDoS/BOT 偵測系統] 帳號 demo 有疑似不當連續登入行為所以暫停連線，約 12 分鐘後恢復。';
    const minBlock = detectPttLoginBlock(minutesDdos);
    expect(minBlock?.kind).toBe('ddos_bot');
    expect(minBlock?.message).toContain('約 12 分鐘後恢復');
    expect(minBlock?.cooldownMs).toBe(12 * 60_000);

    expect(detectPttLoginBlock('登入太頻繁，請稍後再試')).toMatchObject({
      kind: 'rate_limit',
      cooldownMs: 30_000,
    });
    expect(detectPttLoginBlock('目前系統過載，請稍後再試')).toMatchObject({
      kind: 'overload',
      cooldownMs: 30_000,
    });
    expect(detectPttLoginBlock('系統目前維護中，預計 08:00 開放')).toMatchObject({
      kind: 'maintenance',
      cooldownMs: 60_000,
    });
    expect(detectPttLoginBlock('【主功能表】 批踢踢實業坊 (F)avorite')).toBeNull();
    // Advance maintenance/detector announcements in normal login banner or dismissible MOTD must NOT false-trigger!
    expect(
      detectPttLoginBlock(
        '【公告】本週日 03:00-05:00 系統維護停機維護，偵測系統升級\n請輸入代號，或以 guest 參觀：',
      ),
    ).toBeNull();
    expect(
      detectPttLoginBlock(
        '【公告】本週日系統維護通知\n請輸入您的密碼：',
      ),
    ).toBeNull();
    expect(
      detectPttLoginBlock(
        '【站方公告】明日凌晨將進行系統維護與停機維護作業\n請按任意鍵繼續',
      ),
    ).toBeNull();

    expect(isUnfinishedEditRecoveryPrompt('您有一篇文章尚未完成，要繼續編輯嗎? [Y/n]')).toBe(true);
    expect(isUnfinishedEditRecoveryPrompt('發現編輯暫存檔，請問要繼續編輯嗎 (Y/N)?')).toBe(true);
    expect(
      isUnfinishedEditRecoveryPrompt('您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S]'),
    ).toBe(true);
    expect(isUnfinishedEditRecoveryPrompt('【主功能表】 批踢踢實業坊')).toBe(false);
    expect(detectPttLoginBlock(' 由於人數過多，請您稍後再來... ')?.kind).toBe('overload');
    expect(detectPttLoginBlock('抱歉，部份系統正在維護中，請稍候再試。')?.kind).toBe('maintenance');
    expect(detectPttLoginBlock('帳號系統維護中，暫時無法登入，請稍後再試。')?.kind).toBe(
      'maintenance',
    );
    expect(
      formatSanitizedLoginSnippet(
        [
          '歡迎 alice 來自 203.0.113.42',
          '────────────────────────',
          '請輸入代號: alice,',
          '請輸入您的密碼: secret',
          '請輸入兩步驟驗證碼: 123456',
          '連線異常，請稍後再試',
        ],
        'alice',
      ),
    ).toBe('歡迎 [ID] 來自 [IP] / 連線異常，請稍後再試');
  });

  it('unambiguously detects all 6 CONFIG_NEST / legacy comment, rating, and edit-choice screen states', () => {
    const boardChrome: Record<number, string> = {
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
    };

    // 1. Legacy Push (!CONFIG_RATING)
    const legacyVote = makeScreen({
      ...boardChrome,
      23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ',
    });
    expect(isLegacyPushTypePrompt(legacyVote)).toBe(true);
    expect(isLegacyCompatVotePrompt(legacyVote)).toBe(false);
    expect(isIndependentRatingPrompt(legacyVote)).toBe(false);
    expect(isNewCommentSingleLinePrompt(legacyVote)).toBe(false);

    // 2. New Comment (CONFIG_NEST) — Single-line (vta_line) & confirm
    const singleLine = makeScreen({
      ...boardChrome,
      22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
      23: 'demo: ',
    });
    expect(isNewCommentSingleLinePrompt(singleLine)).toBe(true);
    expect(isNewCommentMultilinePrompt(singleLine)).toBe(false);
    expect(isPushTextInputPrompt(singleLine)).toBe(false);
    expect(isEditorScreen(singleLine)).toBe(false);

    const singleLineEdit = makeScreen({
      0: '【修改留言】',
      22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)',
      23: 'demo: old text',
    });
    expect(isNewCommentSingleLinePrompt(singleLineEdit)).toBe(true);
    expect(isNewCommentMultilinePrompt(singleLineEdit)).toBe(false);

    const singleLineConfirm = makeScreen({
      ...boardChrome,
      22: '確定要送出嗎？[y/N]: ',
      23: 'demo: hello',
    });
    expect(isNewCommentSingleLineSubmitConfirmPrompt(singleLineConfirm)).toBe(true);
    expect(isNewCommentSubmitConfirmPrompt(singleLineConfirm)).toBe(true);
    expect(isNewCommentMultilineSubmitConfirmPrompt(singleLineConfirm)).toBe(false);

    // 3. New Comment (CONFIG_NEST) — Multiline (vtextarea) & Ctrl-X confirm
    const multiline = makeScreen({
      ...boardChrome,
      19: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      20: '第一行留言',
      21: '第二行留言',
      23: ' 留言 2/15  ^X送出  Enter換行  ^C放棄',
    });
    expect(isNewCommentMultilinePrompt(multiline)).toBe(true);
    expect(isNewCommentSingleLinePrompt(multiline)).toBe(false);
    // CRITICAL: vtextarea footer has `^X送出`, MUST NOT false-match as vedit `isEditorScreen`!
    expect(isEditorScreen(multiline)).toBe(false);

    const multilineEdit = makeScreen({
      18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      19: 'line 1',
      23: ' 留言 1/15  ^X送出  Enter換行  ^C放棄',
    });
    expect(isNewCommentMultilinePrompt(multilineEdit)).toBe(true);
    expect(isEditorScreen(multilineEdit)).toBe(false);

    const multilineConfirm = makeScreen({
      ...boardChrome,
      19: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      20: '第一行留言',
      23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ',
    });
    expect(isNewCommentMultilineSubmitConfirmPrompt(multilineConfirm)).toBe(true);
    expect(isNewCommentSubmitConfirmPrompt(multilineConfirm)).toBe(true);
    expect(isNewCommentSingleLineSubmitConfirmPrompt(multilineConfirm)).toBe(false);
    expect(isEditorScreen(multilineConfirm)).toBe(false);

    const discardConfirm = makeScreen({
      ...boardChrome,
      23: '確定要放棄嗎？[y/N]: ',
    });
    expect(isNewCommentDiscardConfirmPrompt(discardConfirm)).toBe(true);

    // 4. UF_LEGACY_RECOMMEND + BRD_SCORE (3.只留言)
    const legacyCompat = makeScreen({
      ...boardChrome,
      23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只留言 [1]? ',
    });
    expect(isLegacyCompatVotePrompt(legacyCompat)).toBe(true);
    expect(isLegacyPushTypePrompt(legacyCompat)).toBe(false);
    expect(isIndependentRatingPrompt(legacyCompat)).toBe(false);

    // 5. Independent Rating (% on BRD_SCORE)
    const ratingPrompt = makeScreen({
      ...boardChrome,
      23: '您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? ',
    });
    expect(isIndependentRatingPrompt(ratingPrompt)).toBe(true);
    expect(isLegacyCompatVotePrompt(ratingPrompt)).toBe(false);
    expect(isLegacyPushTypePrompt(ratingPrompt)).toBe(false);

    const ratingNoDownvote = makeScreen({
      ...boardChrome,
      23: '您覺得這篇文章 1.值得推薦(推) 0.取消評分 [1]? ',
    });
    expect(isIndependentRatingPrompt(ratingNoDownvote)).toBe(true);

    // 6. Edit disambiguation (E by OP with comments)
    const editChoice = makeScreen({
      ...boardChrome,
      23: '編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ',
    });
    expect(isEditChoicePrompt(editChoice)).toBe(true);
    expect(isEditorScreen(editChoice)).toBe(false);

    // My Comments PSB screen & Vote Details PSB screen (psb.c: .header_lines=2, .footer_lines=2 -> rows 2..21)
    const myCommentsScreen = makeScreen({
      0: ' 我的留言  修改留言',
      1: '  樓 層 | 作  者     | 內  容',
      2: '>      1 demo         第一則留言',
      3: '       2 demo         第二則留言',
      23: ' 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明',
    });
    expect(isMyCommentsListScreen(myCommentsScreen)).toBe(true);
    expect(isEditorScreen(myCommentsScreen)).toBe(false);

    const deleteMyCommentConfirm = makeScreen({
      ...Object.fromEntries(myCommentsScreen.map((v, i) => [i, v])),
      23: '確定要刪除此留言嗎？[y/N] ',
    });
    expect(isDeleteMyCommentConfirmPrompt(deleteMyCommentConfirm)).toBe(true);
    expect(isMyCommentsListScreen(deleteMyCommentConfirm)).toBe(false);

    const voteDetailsScreen = makeScreen({
      0: '【文章評分明細】                                       看板《Test》',
      1: '推:12 噓:3 淨分:+9 (共 15 筆)',
      3: '  [  1]  2026/12/27 14:30:05  推   (+1)  alice         114.34.238.12',
      23: ' 評分明細  (%)評分 (q)離開',
    });
    expect(isVoteDetailsScreen(voteDetailsScreen)).toBe(true);
    expect(isEditorScreen(voteDetailsScreen)).toBe(false);

    // Regression: user comment text containing board-footer keywords (`發表`, `評分`, `進板`, `找作者`)
    // and `此文章尚無評分紀錄` (without `任意鍵`) MUST NEVER false-match `isBoardListScreen`!
    const singleConfirmWithPublishKeyword = makeScreen({
      ...boardChrome,
      22: '確定要送出嗎？[y/N]: ',
      23: 'demo: 這篇發表得很棒',
    });
    expect(isBoardListScreen(singleConfirmWithPublishKeyword)).toBe(false);
    expect(isNewCommentSingleLineSubmitConfirmPrompt(singleConfirmWithPublishKeyword)).toBe(true);

    const singleConfirmWithRatingKeyword = makeScreen({
      ...boardChrome,
      22: '確定要送出嗎？[y/N]: ',
      23: 'demo: 給這篇好評分',
    });
    expect(isBoardListScreen(singleConfirmWithRatingKeyword)).toBe(false);
    expect(isNewCommentSingleLineSubmitConfirmPrompt(singleConfirmWithRatingKeyword)).toBe(true);

    const singleInputWithKeyword = makeScreen({
      ...boardChrome,
      22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
      23: 'demo: 進板找作者發表評分',
    });
    expect(isBoardListScreen(singleInputWithKeyword)).toBe(false);
    expect(isNewCommentSingleLinePrompt(singleInputWithKeyword)).toBe(true);

    const legacyPushConfirmWithKeyword = makeScreen({
      ...boardChrome,
      23: '推 demo: 這篇發表得很棒  確定[y/N]?',
    });
    expect(isBoardListScreen(legacyPushConfirmWithKeyword)).toBe(false);
    expect(isPushConfirmPrompt(legacyPushConfirmWithKeyword)).toBe(true);

    const noVotesWithoutAnyKey = makeScreen({
      ...boardChrome,
      23: '此文章尚無評分紀錄',
    });
    expect(isBoardListScreen(noVotesWithoutAnyKey)).toBe(false);
  });

  it('never false-matches CONFIG_NEST prompts or restrictions from article titles (including pinned row 22 & transient AID row 23)', () => {
    const poisonedBoard = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:5',
      5: '   101    12/27 alice        □ 請輸入留言 (Tab/Ctrl-I 改為多行) 確定要送出嗎？[y/N]',
      6: '   102    12/27 bob          □ 請輸入留言 (Enter換行, ^Y刪行, ^X送出) 確定要送出嗎? (Y/S)送出',
      7: '   103    12/27 carol        □ 您覺得這篇文章 1.值得推薦(推) 0.取消評分 3.只留言',
      8: '   104    12/27 dave         □ 編輯: [1] 文章內文 [2] 我的留言 抱歉, 禁止留言 本板未開放評分',
      22: '    ★  !  1/19 mod          □ [公告] 本看板禁止修改或刪除留言 抱歉, 禁止評分 確定要送出嗎？[y/N]',
      23: ' 文章列表  (^P)發表 (y)回應 (X)留言 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });

    for (const screen of [
      poisonedBoard,
      makeScreen({
        ...Object.fromEntries(poisonedBoard.map((v, i) => [i, v])),
        23: '搜尋文章代碼(AID): #1Kd-77xF',
      }),
    ]) {
      expect(isNewCommentSingleLinePrompt(screen)).toBe(false);
      expect(isNewCommentMultilinePrompt(screen)).toBe(false);
      expect(isNewCommentSubmitConfirmPrompt(screen)).toBe(false);
      expect(isLegacyCompatVotePrompt(screen)).toBe(false);
      expect(isIndependentRatingPrompt(screen)).toBe(false);
      expect(isLegacyPushTypePrompt(screen)).toBe(false);
      expect(isEditChoicePrompt(screen)).toBe(false);
      expect(isMyCommentsListScreen(screen)).toBe(false);
      expect(isVoteDetailsScreen(screen)).toBe(false);
      expect(detectBbsRestriction(screen)).toBeNull();
    }
  });

  it('detects all new pttbbs CONFIG_NEST comment, rating, and comment-edit restrictions', () => {
    expect(detectBbsRestriction(makeScreen({ 23: '系統禁止短時間內大量留言' }))).toBe('RATE_LIMIT');
    expect(
      detectBbsRestriction(makeScreen({ 23: '本文已過長, 禁止快速連續留言, 請再等 10 秒' })),
    ).toBe('RATE_LIMIT');
    expect(detectBbsRestriction(makeScreen({ 23: '抱歉, 禁止留言' }))).toBe('抱歉, 禁止留言');
    expect(detectBbsRestriction(makeScreen({ 23: '無法留言: 文章已鎖定' }))).toContain('無法留言');
    expect(detectBbsRestriction(makeScreen({ 23: '未達看板發文限制: 登入次數不足' }))).toContain(
      '未達看板發文限制',
    );
    expect(detectBbsRestriction(makeScreen({ 23: '抱歉, 禁止評分' }))).toBe('抱歉, 禁止評分');
    expect(detectBbsRestriction(makeScreen({ 23: '無法評分: 權限不足' }))).toContain('無法評分');
    expect(detectBbsRestriction(makeScreen({ 23: '本板未開放評分' }))).toBe('本板未開放評分');
    expect(detectBbsRestriction(makeScreen({ 23: '本板不開放噓文' }))).toBe('本板不開放噓文');
    expect(detectBbsRestriction(makeScreen({ 23: '本站尚不支援單獨評分' }))).toBe(
      '本站尚不支援單獨評分',
    );
    expect(detectBbsRestriction(makeScreen({ 23: '評分失敗' }))).toBe('評分失敗');
    expect(detectBbsRestriction(makeScreen({ 23: '本看板禁止修改或刪除留言。' }))).toBe(
      '本看板禁止修改或刪除留言',
    );
    expect(detectBbsRestriction(makeScreen({ 23: '已刪除或移除的留言無法修改。' }))).toBe(
      '已刪除或移除的留言無法修改',
    );
    expect(detectBbsRestriction(makeScreen({ 23: '這則留言太長，無法在這裡修改。' }))).toBe(
      '這則留言太長，無法在這裡修改',
    );
    expect(detectBbsRestriction(makeScreen({ 23: '您在此文章沒有留言。' }))).toBe(
      '您在此文章沒有留言',
    );
  });

  it('parses Q post-info rating, V vote details screen, and E my-comments PSB screen', () => {
    const qScreen = makeScreen({
      13: '┌─────────────────────────────────────┐',
      14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
      15: '│ 文章網址: https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html        │',
      16: '│ 價值:5 Ptt幣  留言:24  推:18  噓:3  轉錄:1                           │',
      17: '└─────────────────────────────────────┘',
    });
    expect(parsePostInfoRating(qScreen)).toEqual({
      upvotes: 18,
      downvotes: 3,
      score: 15,
      commentCount: 24,
    });
    expect(parsePostInfoRating(makeScreen({ 14: '│ 文章代碼(AID): #1Kd-77xF │' }))).toBeNull();

    const voteScreen = makeScreen({
      0: '【文章評分明細】                                       看板《Test》',
      1: '推:12 噓:15 淨分:-3 (共 28 筆)',
      3: '  [  1]  2026/12/27 14:30:05  推   (+1)  alice         114.34.238.12',
      4: '> [  2]  2026/12/27 14:31:10  噓   (-1)  bob_99        203.70.1.2',
      5: '  [  3]  2026/12/27 14:32:00  取消 ( 0)  carol',
      23: ' 評分明細  (%)評分 (q)離開',
    });
    expect(parseVoteDetailsScreen(voteScreen)).toEqual({
      summary: { enabled: true, upvotes: 12, downvotes: 15, score: -3 },
      items: [
        {
          index: 1,
          timestamp: '2026/12/27 14:30:05',
          score: 1,
          userId: 'alice',
          ip: '114.34.238.12',
        },
        {
          index: 2,
          timestamp: '2026/12/27 14:31:10',
          score: -1,
          userId: 'bob_99',
          ip: '203.70.1.2',
        },
        {
          index: 3,
          timestamp: '2026/12/27 14:32:00',
          score: 0,
          userId: 'carol',
          ip: '',
        },
      ],
    });

    const myComments = makeScreen({
      0: ' 我的留言  修改留言',
      1: '  樓 層 | 作  者     | 內  容',
      2: '>      1 gorilla1234  MinPtt 單行留言測試 發表評分關鍵字',
      3: '       2 gorilla1234  第一行多行測試 / 第二行 >>1 引用測試',
      4: '     ~ 7 demo         已編輯的留言',
      5: '      12 demo         (已刪除)',
      6: '     !15 demo         [已移除] 違反板規',
      7: '      18 demo         <已刪除>',
      8: '      21 demo         <已移除>',
      23: ' 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明',
    });
    expect(parseMyCommentsScreen(myComments)).toEqual([
      { floor: 1, userId: 'gorilla1234', preview: 'MinPtt 單行留言測試 發表評分關鍵字' },
      { floor: 2, userId: 'gorilla1234', preview: '第一行多行測試 / 第二行 >>1 引用測試' },
      { floor: 7, userId: 'demo', preview: '已編輯的留言' },
      { floor: 12, userId: 'demo', preview: '(已刪除)', isDeleted: true },
      { floor: 15, userId: 'demo', preview: '[已移除] 違反板規', isRemoved: true },
      { floor: 18, userId: 'demo', preview: '<已刪除>', isDeleted: true },
      { floor: 21, userId: 'demo', preview: '<已移除>', isRemoved: true },
    ]);
    const rows = parseMyCommentsScreenRows(myComments);
    expect(rows[0]).toMatchObject({ row: 2, isCursor: true, floor: 1 });
    expect(rows[1]).toMatchObject({ row: 3, isCursor: false, floor: 2 });
    expect(rows[2]).toMatchObject({ row: 4, isCursor: false, floor: 7 });
    expect(rows[5]).toMatchObject({ row: 7, floor: 18, preview: '<已刪除>', isDeleted: true });
    expect(rows[6]).toMatchObject({ row: 8, floor: 21, preview: '<已移除>', isRemoved: true });
  });

  it('detects real pttbbs write_header() row-3 anonymous ID & row-4 confirm prompts and excludes them from save menu', () => {
    const anonIdDef = makeScreen({
      0: '【檔案處理】',
      1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
      2: '確定要儲存檔案嗎？ s',
      3: '請輸入你想用的ID，或直接按[Enter]暱名，或按[r][R]用真名：',
    });
    expect(isAnonymousIdPrompt(anonIdDef)).toBe(true);
    expect(isAnonymousConfirmPrompt(anonIdDef)).toBe(false);
    expect(isVeditSaveMenuScreen(anonIdDef)).toBe(false);

    const anonConfirm = makeScreen({
      0: '【檔案處理】',
      1: '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔',
      2: '確定要儲存檔案嗎？ s',
      3: '使用名稱: Anonymous',
      4: '確定[y/N]? ',
    });
    expect(isAnonymousIdPrompt(anonConfirm)).toBe(false);
    expect(isAnonymousConfirmPrompt(anonConfirm)).toBe(true);
    expect(isVeditSaveMenuScreen(anonConfirm)).toBe(false);

    // Article titles or editor body text on row 3 must never spoof anonymous prompts.
    const boardSpoof = makeScreen({
      0: '【板主:sysop】              [測試] 看板《Test》',
      1: '[←]離開 [→]閱讀 [Ctrl-P]發表文章',
      2: '   編號   日 期 作  者       文  章  標  題',
      3: '●     1 12/31 demo         請輸入你想用的ID 使用名稱: demo',
      4: '      2 12/31 demo         確定[y/N]?',
      23: ' 文章選讀  (y)回應(X)推文(^X)轉錄 [←]離開',
    });
    expect(isAnonymousIdPrompt(boardSpoof)).toBe(false);
    expect(isAnonymousConfirmPrompt(boardSpoof)).toBe(false);

    const editorSpoof = makeScreen({
      0: '【檔案處理】',
      3: '請輸入你想用的ID',
      23: '編輯文章 (^X)存檔 輔助說明',
    });
    expect(isAnonymousIdPrompt(editorSpoof)).toBe(false);
    expect(isAnonymousConfirmPrompt(editorSpoof)).toBe(false);
  });

  it('matches live PTT2 CONFIG_NEST rows (文章列表, 文章資訊, 留言 1/15, partial vans buffer)', () => {
    const ptt2Board = makeScreen({
      0: '【板主:holishing】          [測試] 測試網 Test web                 看板《Test》',
      23: ' 文章列表  (^P)發表 (y)回應 (X)留言 (%)評分 (d)刪除 (→)閱讀  (←)離開 (h)說明',
    });
    expect(isBoardListScreen(ptt2Board)).toBe(true);
    expect(isEditorScreen(ptt2Board)).toBe(false);

    const ptt2PostInfo = makeScreen({
      0: '【板主:holishing】          [測試] 測試網 Test web                 看板《Test》',
      16: '│ 文章代碼(AID): #1hCIH56s (Test) [ptt2.cc] [測試] MinPtt v0.3.21 PTT2 新? │',
      17: '│ 價值:0 Ptt幣  留言:0  推:0  噓:0  轉錄:0                                 │',
      23: ' 文章資訊  (Q)價格列表 (C)留言數列表 (V)推噓明細              (←)離開 (h)說明',
    });
    expect(isBoardListScreen(ptt2PostInfo)).toBe(false);
    expect(parseArticleInfoFromScreen(ptt2PostInfo)).toEqual({
      aid: '#1hCIH56s',
      articleId: 'M.1798382661.A.1B6',
    });
    expect(parsePostInfoRating(ptt2PostInfo)).toEqual({
      upvotes: 0,
      downvotes: 0,
      score: 0,
      commentCount: 0,
    });

    const ptt2Vtextarea = makeScreen({
      20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      23: ' 留言 1/15  (^X)送出 (Enter)換行 (^K)刪至行尾 (^Y)刪段       (^C)放棄 (^Z)說明',
    });
    expect(isNewCommentMultilinePrompt(ptt2Vtextarea)).toBe(true);
    expect(isEditorScreen(ptt2Vtextarea)).toBe(false);
    expect(isBoardListScreen(ptt2Vtextarea)).toBe(false);

    // Even if row 20 header scrolls away, row 23 `留言 1/15 (^X)送出` must not match vedit
    const ptt2VtextareaRow23Only = makeScreen({
      23: ' 留言 1/15  (^X)送出 (Enter)換行 (^K)刪至行尾 (^Y)刪段       (^C)放棄 (^Z)說明',
    });
    expect(isEditorScreen(ptt2VtextareaRow23Only)).toBe(false);

    // Partially-filled vans() confirm prompt (`: y`) is still recognized for ensureMainMenu recovery
    const ptt2PartialConfirm = makeScreen({
      0: '【板主:holishing】          [測試] 測試網 Test web                 看板《Test》',
      20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      23: '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: y',
    });
    expect(isNewCommentMultilineSubmitConfirmPrompt(ptt2PartialConfirm)).toBe(true);
    expect(isBoardListScreen(ptt2PartialConfirm)).toBe(false);
    expect(isEditorScreen(ptt2PartialConfirm)).toBe(false);

    // deleteMyComment confirm must not be conflated with article delete confirm
    const ptt2DelMyComment = makeScreen({
      0: '【我的留言】                                           看板《Test》',
      2: '  樓 層 | 作  者     | 內  容',
      23: '確定要刪除此留言嗎？[y/N] y',
    });
    expect(isDeleteMyCommentConfirmPrompt(ptt2DelMyComment)).toBe(true);
    expect(isDeleteConfirmPrompt(ptt2DelMyComment)).toBe(false);
  });

  it('detects PTT article viewer screen, parses page/line info, and excludes it from isBoardListScreen', () => {
    const viewerBottom = makeScreen({
      0: '推 alice       : 好文推                                                  12/27 22:35',
      23: '  瀏覽 第 3/3 頁 (100%)  目前顯示: 第 33~55 行  (y)回應(X%)推文(h)說明(←)離開',
    });
    expect(isArticleReaderScreen(viewerBottom)).toBe(true);
    expect(isBoardListScreen(viewerBottom)).toBe(false);
    expect(parseArticleViewerPageInfo(viewerBottom)).toEqual({
      currentPage: 3,
      totalPages: 3,
      percent: 100,
      startLine: 33,
      endLine: 55,
    });

    // Straddled pages (第 1~2/3 頁) and 2026 PTT2 footer containing `(%)評分`
    // even when article body quotes board-list chrome on rows 0..2
    const viewerQuotingBoard = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      23: '  瀏覽 第 1~2/3 頁 ( 65%)  目前顯示: 第 12~34 行  (y)回應(X)留言(%)評分(←)離開',
    });
    expect(isArticleReaderScreen(viewerQuotingBoard)).toBe(true);
    expect(isBoardListScreen(viewerQuotingBoard)).toBe(false);
    expect(parseArticleViewerPageInfo(viewerQuotingBoard)).toEqual({
      currentPage: 2,
      totalPages: 3,
      percent: 65,
      startLine: 12,
      endLine: 34,
    });

    // Line-range + (←)離開 compact viewer bar
    const compactViewer = makeScreen({
      23: '  目前顯示: 第 01~20 行 (100%)  (←)離開',
    });
    expect(isArticleReaderScreen(compactViewer)).toBe(true);
    expect(parseArticleViewerPageInfo(compactViewer)).toEqual({
      currentPage: 1,
      totalPages: 1,
      percent: 100,
      startLine: 1,
      endLine: 20,
    });

    // Board list whose row 22 article title mentions viewer status bar MUST NOT false-match
    const trickyBoard = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      22: '   710   12/27 troll        □ 瀏覽 第 3/3 頁 (100%) 目前顯示: 第 33~55 行',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(isArticleReaderScreen(trickyBoard)).toBe(false);
    expect(parseArticleViewerPageInfo(trickyBoard)).toBeNull();
    expect(isBoardListScreen(trickyBoard)).toBe(true);

    // Favorites help overlay `[第 1/2 頁]` and Main Menu must NOT trigger article viewer
    const helpOverlay = makeScreen({
      0: '【我的最愛】                    操作說明 (Help)',
      23: ' 操作說明  [第 1/2 頁] (PgUp)上頁 (PgDn)下頁 (Enter)執行 (h)小天使  (q/←)離開',
    });
    expect(isArticleReaderScreen(helpOverlay)).toBe(false);
    expect(parseArticleViewerPageInfo(helpOverlay)).toBeNull();
  });

  it('extracts exact PTT cooldown seconds from bottom lines or full-screen notices without false-matching article titles', () => {
    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          23: '◆ 禁止快速連續推文，請再等 5 秒 [按任意鍵繼續]',
        }),
      ),
    ).toBe(5);

    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          23: '◆ 推文間隔 15 秒，請再等 4 秒後再試',
        }),
      ),
    ).toBe(4);

    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          23: '◆ 本板推文間隔 60 秒 [按任意鍵繼續]',
        }),
      ),
    ).toBe(60);

    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          22: '推文冷卻時間剩餘 12 秒',
        }),
      ),
    ).toBe(12);

    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          21: '請稍候，再等 3 秒即可繼續推文',
        }),
      ),
    ).toBe(3);

    // Full-screen notice (no board chrome)
    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          10: '推文冷卻中，請再等 25 秒後再試',
          23: '請按任意鍵繼續',
        }),
      ),
    ).toBe(25);

    // Clamping 1..600
    expect(extractBbsCooldownSeconds(makeScreen({ 23: '請再等 0 秒' }))).toBe(1);
    expect(extractBbsCooldownSeconds(makeScreen({ 23: '請再等 999 秒' }))).toBe(600);

    // No numeric countdown -> null
    expect(
      extractBbsCooldownSeconds(
        makeScreen({
          23: '◆ 禁止快速連續推文，請稍候再試',
        }),
      ),
    ).toBeNull();

    // Board list article titles must NEVER spoof cooldown seconds
    const trickyBoard = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      5: '   701    12/27 alice        □ [問卦] 為什麼推文要再等 45 秒？',
      22: '    ★  !   1/19 mod          □ [公告] 本板推文間隔 30 秒，請再等 30 秒',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(extractBbsCooldownSeconds(trickyBoard)).toBeNull();

    // Board chrome + transient non-cooldown row 23 (e.g. AID search) must STILL ignore row 5/22 titles
    const transientBoard = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      23: '搜尋文章代碼(AID): #1Kd-77xF',
    });
    expect(extractBbsCooldownSeconds(transientBoard)).toBeNull();

    // Board chrome + genuine row 23 cooldown banner extracts exact seconds & triggers RATE_LIMIT
    const boardWithCooldown = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      23: '◆ 請再等 2 秒後再推文 [按任意鍵繼續]',
    });
    expect(extractBbsCooldownSeconds(boardWithCooldown)).toBe(2);
    expect(detectBbsRestriction(boardWithCooldown)).toBe('RATE_LIMIT');

    // User typing "請再等 5 秒" in their own push input or confirm prompt must NEVER trigger RATE_LIMIT
    const userPushEcho = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      23: '推 demo: 請再等 5 秒',
    });
    expect(detectBbsRestriction(userPushEcho)).toBeNull();

    const userPushConfirm = makeScreen({
      ...Object.fromEntries(trickyBoard.map((v, i) => [i, v])),
      23: '推 demo: 請再等 5 秒                                          確定[y/N]?',
    });
    expect(detectBbsRestriction(userPushConfirm)).toBeNull();
  });

  it('rejects row-22 board titles, echoed push text, 文章代碼 titles, and article-body main menu false positives (Issues #11/#12)', () => {
    const boardRow22Tricky = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      10: '   701    12/27 alice        □ [問卦] 文章代碼 推:100 噓:50 價值:0',
      22: '    ★  !   1/19 mod          □ [教學] 編輯文章 ^X Ctrl-X 輔助說明 游標移動 瀏覽 第1/2頁',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(isBoardListScreen(boardRow22Tricky)).toBe(true);
    expect(isEditorScreen(boardRow22Tricky)).toBe(false);
    expect(isPagerScreen(boardRow22Tricky)).toBe(false);
    expect(isPostInfoOverlayScreen(boardRow22Tricky)).toBe(false);
    expect(parsePostInfoRating(boardRow22Tricky)).toBeNull();

    // Even when row 23 is transiently overwritten by 文章資訊 or AID search, bare article titles must NOT parse
    const boardWithArticleInfoFooter = makeScreen({
      ...Object.fromEntries(boardRow22Tricky.map((v, i) => [i, v])),
      23: ' 文章資訊  (Q)價格列表 (V)推噓明細',
    });
    expect(isPostInfoOverlayScreen(boardWithArticleInfoFooter)).toBe(true);
    expect(parsePostInfoRating(boardWithArticleInfoFooter)).toBeNull();
    expect(isEditorScreen(boardWithArticleInfoFooter)).toBe(false);

    // Row 22 in vedit (when row 23 is NOT a vedit status bar) must NOT match isEditorScreen
    expect(
      isEditorScreen(makeScreen({ 0: '編輯文章', 22: '編輯文章 ^X 輔助說明 游標移動', 23: '檔案處理' })),
    ).toBe(false);
    // Genuine vedit status bars on row 23 match (both classic and 2026 Markdown/compact)
    expect(
      isEditorScreen(makeScreen({ 23: '編輯文章 (^X)存檔 輔助說明' })),
    ).toBe(true);
    expect(
      isEditorScreen(makeScreen({ 23: ' 編輯 Markdown  (^X)存檔║插入│aipr║  1:  1' })),
    ).toBe(true);
    // Article reader quoting vedit status bar on row 22 and multiline prompt in body
    const readerWithQuotes = makeScreen({
      0: ' 作者  alice (A)                                              看板  Test',
      5: '【主功能表】 (F)avorite (M)ail (G)oodbye 離開，再見',
      6: '無法發文: 未達看板要求權限',
      7: '使用者不可發言',
      10: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      22: '編輯文章 (^X)存檔 輔助說明 太快了 唯讀',
      23: '  瀏覽 第 1/2 頁 (50%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開',
    });
    expect(isMainMenuScreen(readerWithQuotes)).toBe(false);
    expect(isEditorScreen(readerWithQuotes)).toBe(false);
    expect(isNewCommentMultilinePrompt(readerWithQuotes)).toBe(false);
    expect(detectBbsRestriction(readerWithQuotes)).toBeNull();

    // Standalone mail/article body without reader footer containing a single main-menu keyword
    expect(
      isMainMenuScreen(makeScreen({ 0: '作者: alice', 5: '(F)avorite', 6: '(M)ail', 7: '離開，再見' })),
    ).toBe(false);
    expect(isMainMenuScreen(makeScreen({ 5: '請回到【主功能表】按 (F)avorite' }))).toBe(false);
    expect(
      isMainMenuScreen(
        makeScreen({
          0: '【主功能表】                     批踢踢實業坊',
          23: ' 主選單  | demo | 線上100人 (h)說明',
        }),
      ),
    ).toBe(true);

    // vedit quoting vtextarea prompt stays isEditorScreen=true, isNewCommentMultilinePrompt=false
    const veditQuotingNest = makeScreen({
      10: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      23: ' 編輯文章  (^X)存檔  ║插入│aipr║  1:  1',
    });
    expect(isEditorScreen(veditQuotingNest)).toBe(true);
    expect(isNewCommentMultilinePrompt(veditQuotingNest)).toBe(false);

    // Echoed push text containing restriction keywords must NOT trigger detectBbsRestriction
    expect(detectBbsRestriction(makeScreen({ 23: '推 demo: 太快了吧' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ 23: '→ demo: 這板好像唯讀' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ 23: '噓 demo: 禁止推薦 禁止留言 劣文' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ 23: 'demo: 太快了吧' }))).toBeNull();
  });

  it('parses #AID ending in "-" and ptt2.cc URLs, returns null for missing preferredAuthor, and counts quoted boundaries', () => {
    // `#1Kd-77x-` ends with `-` (non-word char where \b would fail before space / │ / EOL)
    const trailingDashQ = makeScreen({
      13: '┌─────────────────────────────────────┐',
      14: '│ 文章代碼(AID): #1Kd-77x- (Test) [ptt2.cc] [測試] Dash AID │',
      15: '└─────────────────────────────────────┘',
    });
    const parsedDash = parseArticleInfoFromScreen(trailingDashQ);
    expect(parsedDash?.aid).toBe('#1Kd-77x-');
    expect(parsedDash?.articleId).toMatch(/^M\.\d+\.A\.[0-9A-F]{3}$/);

    // ptt2.cc URL fallback when AID header is absent
    const ptt2UrlOnly = makeScreen({
      14: '┌─────────────────────────────────────┐',
      15: '│ 文章網址: https://www.ptt2.cc/bbs/Test/M.1419434423.A.DF0.html │',
      16: '└─────────────────────────────────────┘',
    });
    expect(parseArticleInfoFromScreen(ptt2UrlOnly)).toEqual({
      aid: '#1Kcjcttm',
      articleId: 'M.1419434423.A.DF0',
    });

    // findLatestRegularBoardArticle must return null (not a stranger's row) when preferredAuthor is missing
    const busyBoard = makeScreen({
      17: '   708   12/27 alice        □ [測試] Stranger 1',
      18: '   709   12/27 bob          □ [測試] Stranger 2',
      19: '    ★  !  1/19 mod          □ [公告] Pinned',
    });
    expect(findLatestRegularBoardArticle(busyBoard, 'demo')).toBeNull();
    expect(findLatestRegularBoardArticle(busyBoard, 'bob')?.articleNum).toBe(709);

    // countVeditOriginBoundariesInBody reuses isVeditOriginBoundary including `--` + `※ 發信站:` pairs and >23 lines
    const longQuotedBody = [
      ...Array.from({ length: 25 }, (_, i) => `line ${i + 1}`),
      '--',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 9.9.9.9',
      'middle body',
      '--',
      'just a divider',
      '推 alice: quoted push',
      '※ bob:轉錄至看板 Other 12/27 10:00',
      'tail body',
    ].join('\n');
    // Matches: `--` (before 發信站), `※ 發信站:`, `推 alice:`, `※ bob:轉錄至看板` = 4
    expect(countVeditOriginBoundariesInBody(longQuotedBody)).toBe(4);
    expect(countVeditOriginBoundariesInBody('')).toBe(0);
    expect(countVeditOriginBoundariesInBody('plain text only')).toBe(0);
  });

  it('detects exact pttbbs empty-folder banners without misclassifying them as separators (Issue #38)', () => {
    const banners = [
      '          --- 空目錄，請按 a 新增或用 y 列出全部看板後按 z 增刪 ---',
      '          --- 通過認證的使用者才能新增看板喔 (可按 s 手動選取) ---',
      '          --- 本目錄目前尚無看板 ---',
    ];
    for (const banner of banners) {
      const screen = makeScreen({
        0: '【看板列表】                     批踢踢實業坊',
        2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
        3: banner,
        23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
      });
      expect(isFavoritesScreen(screen)).toBe(true);
      expect(hasEmptyFavoritesMarker(screen)).toBe(true);
      expect(parseFavoritesScreen(screen)).toEqual({
        entries: [],
        boards: [],
        cursorEntry: null,
        minIndex: null,
        maxIndex: null,
        isFullPage: false,
      });
    }

    const regularSep = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      3: '          ------------ ---- ------------------------------------------',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });
    expect(hasEmptyFavoritesMarker(regularSep)).toBe(false);
    expect(parseFavoritesScreen(regularSep).entries).toHaveLength(1);
    expect(parseFavoritesScreen(regularSep).entries[0].kind).toBe('separator');
  });

  it('parses D-tagged (NBRD_TAG) folders/boards/separators and custom PTT cursor glyphs strictly (Issues #38, #19)', () => {
    const screen = makeScreen({
      0: '【看板列表】                     批踢踢實業坊',
      2: '   編號   看  板       類別   中   文   敘   述                 … 板   主',
      3: '◆     1 D MyFavFolder  目錄 □投資理財',
      4: '      2 D 目錄         Σ閒聊區',
      5: '      3XD forsale      [隱板] <目前無法進入此看板>',
      6: '      4)D SecretRead   綜合 ◎私密板',
      7: '      5 D Gossiping    綜合 ◎八卦板',
      8: '      6 D ------------ ---- ------------------------------------------',
      9: '      7   D            綜合 ◎單字測試板',
      10: '     [8]  NotAListRow  綜合 ◎應忽略',
      11: '     (9)  NotAListRow  綜合 ◎應忽略',
      12: '│    10   NotAListRow  綜合 ◎框線應忽略',
      13: '★  12/27  mod          □ [公告] 置底列應忽略',
      14: '★  m17 9/25 mod        □ [公告] 置底列應忽略',
      15: '◆ 搜尋關鍵字：測試',
      16: '     -    11 BadRow    綜合 ◎應忽略',
      23: ' 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置      (←)回上層 (h)說明',
    });

    expect(isFavoritesArticleCountMode(screen)).toBe(false);
    const parsed = parseFavoritesScreen(screen);
    expect(parsed.boards).toEqual(['forsale', 'SecretRead', 'Gossiping', 'D']);
    expect(parsed.entries.map((e) => ({
      index: e.index,
      kind: e.kind,
      board: e.board,
      folderTitle: e.folderTitle,
      isCursor: e.isCursor,
      isTagged: e.isTagged,
    }))).toEqual([
      { index: 1, kind: 'folder', board: null, folderTitle: '投資理財', isCursor: true, isTagged: true },
      { index: 2, kind: 'folder', board: null, folderTitle: '閒聊區', isCursor: false, isTagged: true },
      { index: 3, kind: 'board', board: 'forsale', folderTitle: undefined, isCursor: false, isTagged: true },
      { index: 4, kind: 'board', board: 'SecretRead', folderTitle: undefined, isCursor: false, isTagged: true },
      { index: 5, kind: 'board', board: 'Gossiping', folderTitle: undefined, isCursor: false, isTagged: true },
      { index: 6, kind: 'separator', board: null, folderTitle: undefined, isCursor: false, isTagged: true },
      { index: 7, kind: 'board', board: 'D', folderTitle: undefined, isCursor: false, isTagged: undefined },
    ]);

    // Custom cursor glyphs (single-char & 2-char ASCII) at column 0..2
    for (const glyph of ['★', '▶', '►', '→', '➤', '>>', '=>', '»', '*', '＞']) {
      const s = makeScreen({
        2: '   編號   看  板       類別   中   文   敘   述',
        3: `${glyph}    1   Stock        學術 ◎股票`,
        4: '      2   NBA          運動 ◎籃球',
      });
      const p = parseFavoritesScreen(s);
      expect(p.cursorEntry).toMatchObject({ index: 1, board: 'Stock', isCursor: true });
    }

    // Article-count (c) mode: D-tagged folders & custom cursor vs indented unread marker
    const countScreen = makeScreen({
      2: '   總數   看  板       類別   中   文   敘   述',
      3: '▶     3 D MyFavFolder  目錄 □待整理',
      4: '        D MyFavFolder  目錄 Σ未編號目錄',
      5: '        ● MyFavFolder  目錄 ◎未讀非游標',
    });
    expect(isFavoritesArticleCountMode(countScreen)).toBe(true);
    expect(isFavoritesArticleCountMode(makeScreen({ 2: '  文章數  看板' }))).toBe(true);
    const parsedCount = parseFavoritesScreen(countScreen);
    expect(parsedCount.entries.map((e) => ({
      kind: e.kind,
      folderTitle: e.folderTitle,
      isCursor: e.isCursor,
      isTagged: e.isTagged,
    }))).toEqual([
      { kind: 'folder', folderTitle: '待整理', isCursor: true, isTagged: true },
      { kind: 'folder', folderTitle: '未編號目錄', isCursor: false, isTagged: true },
      { kind: 'folder', folderTitle: '未讀非游標', isCursor: false, isTagged: undefined },
    ]);
  });

  it('locks Wave 3 regressions: anchored Q box (BBS-4), non-draft recovery prompts (BBS-5), edit rejections (BBS-7), hidden unread favs (BBS-11), and row-23 無法發文 (BBS-15)', () => {
    // BBS-4: Board titles (col 28+) cannot spoof Q parsers, nor can split ┌/│ across board rows or non-contiguous boxes
    const spoofedBoard = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      3: '   701    12/27 troll        □ ┌─────────────────────────────────────┐',
      4: '   702    12/27 troll        □ │ 文章代碼(AID): #1AAAAAAA (Test) [ptt.cc]',
      5: '   703    12/27 troll        □ └─────────────────────────────────────┘',
      6: '   704    12/27 troll        □ [閒聊] 文章代碼(AID): #1AAAAAAA',
      7: '   705    12/27 troll        □ │ 價值:0 Ptt幣  留言:9  推:99  噓:1',
      8: '   706    12/27 troll        □ https://www.ptt.cc/bbs/Test/M.1419764167.A.ECF.html',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(isPostInfoOverlayScreen(spoofedBoard)).toBe(false);
    expect(parseArticleInfoFromScreen(spoofedBoard)).toBeNull();
    expect(parsePostInfoRating(spoofedBoard)).toBeNull();

    // Even when row 23 flips to 文章資訊 during a partial Q draw, indented titles still do not parse
    const partialSpoof = [...spoofedBoard];
    partialSpoof[23] = ' 文章資訊  (Q)價格列表 (V)推噓明細';
    expect(isPostInfoOverlayScreen(partialSpoof)).toBe(true);
    expect(parseArticleInfoFromScreen(partialSpoof)).toBeNull();
    expect(parsePostInfoRating(partialSpoof)).toBeNull();

    // Non-contiguous col-0 box (blank row between │ and └) without 文章資訊 footer is rejected
    const gappedBox = makeScreen({
      13: '┌─────────────────────────────────────┐',
      14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
      16: '└─────────────────────────────────────┘',
    });
    expect(parseArticleInfoFromScreen(gappedBox)).toBeNull();
    expect(isPostInfoOverlayScreen(gappedBox)).toBe(false);

    // A title containing 推:99 噓:1 on the │ 文章代碼(AID): line must not spoof parsePostInfoRating
    const titleRatingSpoof = makeScreen({
      13: '┌─────────────────────────────────────┐',
      14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [閒聊] 推:99 噓:1           │',
      15: '│ 價值:0 Ptt幣  留言:2  推:1  噓:0  轉錄:0                             │',
      16: '└─────────────────────────────────────┘',
    });
    expect(parsePostInfoRating(titleRatingSpoof)).toEqual({
      upvotes: 1,
      downvotes: 0,
      score: 1,
      commentCount: 2,
    });

    // Legacy !CONFIG_RATING bottom border variant still parses
    const legacyQBox = makeScreen({
      13: '┌─────────────────────────────────────┐',
      14: '│ 文章代碼(AID): #1Kd-77xF (Test) [ptt.cc] [測試] Hello                │',
      15: '└──────────────────────── [再按 Q 切換價格列表]  ─┘',
    });
    expect(isPostInfoOverlayScreen(legacyQBox)).toBe(true);
    expect(parseArticleInfoFromScreen(legacyQBox)?.aid).toBe('#1Kd-77xF');

    // BBS-5: Draft rows 3..20 cannot spoof recovery, ask_tmpbuf, or overwrite prompts
    const draftSpoof = makeScreen({
      0: '【系統公告】',
      6: '您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S]',
      7: '請選擇暫存檔 (0-9)[0]: ',
      8: '選定暫存檔已有下列內容，確定要覆蓋掉它？ [y/N]',
      23: '請按任意鍵繼續',
    });
    expect(isUnfinishedEditRecoveryPrompt(draftSpoof.join('\n'))).toBe(false);
    expect(isModernUnfinishedEditRecoveryPrompt(draftSpoof)).toBe(false);
    expect(isTmpbufSelectPrompt(draftSpoof)).toBe(false);
    expect(isTmpbufOverwritePrompt(draftSpoof)).toBe(false);

    // Real mbbsd/edit.c:1681 row 1, ask_tmpbuf(2) row 2, overwrite row 1, and legacy row 22 match
    const realRestore = makeScreen({
      0: '【編輯器自動復原】                                   批踢踢實業坊',
      1: '您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S] ',
      3: '== 以下為未完成的文章部份內容 ==',
    });
    expect(isUnfinishedEditRecoveryPrompt(realRestore.join('\n'))).toBe(true);
    expect(isModernUnfinishedEditRecoveryPrompt(realRestore)).toBe(true);

    const realAskTmpbuf = [...realRestore];
    realAskTmpbuf[2] = '請選擇暫存檔 (0-9)[0]: ';
    expect(isTmpbufSelectPrompt(realAskTmpbuf)).toBe(true);

    const realOverwrite = makeScreen({
      0: '【暫存檔已有內容】                                   批踢踢實業坊',
      1: '選定暫存檔已有下列內容，確定要覆蓋掉它？ [y/N] ',
      2: '== 以下為暫存檔部份內容 ==',
    });
    expect(isTmpbufOverwritePrompt(realOverwrite)).toBe(true);

    const legacyRestore = makeScreen({ 22: '您有一篇文章尚未完成，要繼續編輯嗎? [Y/n]' });
    expect(isUnfinishedEditRecoveryPrompt(legacyRestore.join('\n'))).toBe(true);
    expect(isModernUnfinishedEditRecoveryPrompt(legacyRestore)).toBe(false);

    // BBS-7: edit_post prepare & concurrent-edit rejections on full screen or pressanykey()
    const raceAfterSave = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      6: '檔案全被其他人修改過，無法寫入。',
      7: '新內容已存入您的暫存檔[0]。 請重新編輯。',
      23: '                                                    請按任意鍵繼續',
    });
    expect(detectEditRejection(raceAfterSave)).toContain('暫存檔');
    expect(
      detectEditRejection(
        makeScreen({ 4: '新內容已存入您的暫存檔[0]。 請重新編輯。', 23: '請按任意鍵繼續' }),
      ),
    ).toContain('暫存檔');
    expect(
      detectEditRejection(
        makeScreen({
          0: '【板主:SYSOP】 測試板                                     看板《Test》',
          23: '系統錯誤，無法準備編輯檔案。請至SYSOP報告   [按任意鍵繼續]',
        }),
      ),
    ).toContain('無法準備編輯檔案');
    // Normal board footer & active vedit quoting the same words must NOT trigger
    const boardQuotingRace = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      10: '   701    12/27 alice        □ [問題] 檔案全被其他人修改過 無法寫入',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(detectEditRejection(boardQuotingRace)).toBeNull();
    const veditQuotingRace = makeScreen({
      4: '檔案全被其他人修改過，無法寫入。',
      23: ' 編輯文章  (^X)存檔  ║插入│aipr║  5:  1',
    });
    expect(detectEditRejection(veditQuotingRace)).toBeNull();

    // BBS-11: Unread hidden boards `3)ˇ` and `3-ˇ` in both numbered and article-count modes
    const hiddenNumbered = makeScreen({
      2: '   編號   看  板       類別   中   文   敘   述',
      3: '     3)ˇ SecretRead   隱藏 ◎可讀隱藏板',
      4: '     4-ˇ SecretFull   隱藏 ◎全隱藏板',
      5: '●    5)ˇ CursorHidden 隱藏 ◎游標隱藏板',
      6: '     6)D TaggedHidden 隱藏 ◎標記隱藏板',
    });
    const parsedHiddenNum = parseFavoritesScreen(hiddenNumbered);
    expect(parsedHiddenNum.boards).toEqual([
      'SecretRead',
      'SecretFull',
      'CursorHidden',
      'TaggedHidden',
    ]);
    expect(parsedHiddenNum.cursorEntry).toMatchObject({ index: 5, board: 'CursorHidden', isCursor: true });
    expect(parsedHiddenNum.entries[3]?.isTagged).toBe(true);
    expect(parsedHiddenNum.entries[0]?.isTagged).toBeUndefined();

    const hiddenCount = makeScreen({
      2: '   總數   看  板       類別   中   文   敘   述',
      3: '   123)ˇ SecretRead   隱藏 ◎可讀隱藏板',
      4: '   456-ˇ SecretFull   隱藏 ◎全隱藏板',
    });
    expect(parseFavoritesScreen(hiddenCount).boards).toEqual(['SecretRead', 'SecretFull']);

    // BBS-15: Row-23 `無法發文:` detected even while board chrome remains on rows 0..2
    const postDeniedBoard = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      10: '●  707    12/27 demo         □ [測試] Hello',
      23: ' 無法發文: 尚未通過身分認證                           [按任意鍵繼續]',
    });
    expect(detectBbsRestriction(postDeniedBoard)).toBe('無法發文：尚未通過身分認證');
    const postDeniedPerm = [...postDeniedBoard];
    postDeniedPerm[23] = ' 無法發文: 未達看板要求權限                           [按任意鍵繼續]';
    expect(detectBbsRestriction(postDeniedPerm)).toContain('權限不足');
    // Board title on rows 3..22 containing `無法發文:` must NOT trigger when board footer is active
    const titlePostDenied = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      10: '   701    12/27 alice        □ [問題] 無法發文: 為什麼',
      22: '    ★  !   1/19 mod          □ [公告] 無法發文: 請看置底',
      23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
    });
    expect(detectBbsRestriction(titlePostDenied)).toBeNull();
  });

  it('detects row-23 mailbox quota prompts (warn vs tidy) and rejects spoofed mail/board rows (#49)', () => {
    const warnScreen = makeScreen({
      23: ' 您保存信件數目 205 超出上限 200, 請整理                [按任意鍵繼續]',
    });
    expect(detectMailboxQuotaPrompt(warnScreen)).toEqual({ kind: 'warn', count: 205, limit: 200 });

    const tidyScreen = makeScreen({
      0: '【郵件選單】                                         批踢踢實業坊',
      23: ' 您保存信件數目 512 遠超出上限 200, 請整理              [按任意鍵繼續]',
    });
    expect(detectMailboxQuotaPrompt(tidyScreen)).toEqual({ kind: 'tidy', count: 512, limit: 200 });
    expect(isMailInboxScreen(tidyScreen)).toBe(true);

    // Mail subjects / board titles on rows 3..22 must NEVER trigger detectMailboxQuotaPrompt
    const spoofedInbox = makeScreen({
      0: '【郵件選單】                                         批踢踢實業坊',
      2: '  編號   日 期 作  者       信  件  標  題                 (容量:205/200篇)',
      5: '   123   12/28 alice        □ Re: 【主功能表】 (F)avorite (M)ail',
      22: '   140   12/28 bob          □ 您保存信件數目 999 遠超出上限 200, 請整理',
      23: ' 郵件選單  (h)說明',
    });
    expect(detectMailboxQuotaPrompt(spoofedInbox)).toBeNull();
    expect(isMailInboxScreen(spoofedInbox)).toBe(true);
    expect(isMainMenuScreen(spoofedInbox)).toBe(false);

    // Mail submenu (【電子郵件】 / 【私人信件區】) is NOT the m_read() inbox
    expect(isMailInboxScreen(makeScreen({ 0: '【電子郵件】', 5: '  (R)ead   讀取信件' }))).toBe(false);
    expect(isMailInboxScreen(makeScreen({ 0: '【私人信件區】', 5: '  (R)ead   我的信箱' }))).toBe(false);
  });

  it('guards mail reader, delete confirmation, and row-22 rejections against spoofed subjects (#18)', () => {
    const mailSubmenu = makeScreen({ 0: '【電子郵件】', 5: '  (R)ead   讀取信件', 23: ' 郵件選單' });
    const pttSubmenu = makeScreen({ 0: '【私人信件區】', 5: '  (R)ead   我的信箱' });
    expect(hasMailListChrome(mailSubmenu)).toBe(false);
    expect(isMailSubmenuScreen(mailSubmenu)).toBe(true);
    expect(hasMailListChrome(pttSubmenu)).toBe(false);
    expect(isMailSubmenuScreen(pttSubmenu)).toBe(true);

    const legacyInbox = makeScreen({
      0: '【私人信件區】',
      2: '  編號    日 期  作 者       信 件 標 題',
      5: '     1   12/28 alice        □ 作者通知 100% 確定要刪除 [y/N]?',
      22: '     2   12/28 bob          □ 無法刪除 禁止推薦 確定[y/N]?',
      23: ' 閱讀信件',
    });
    expect(hasMailListChrome(legacyInbox)).toBe(true);
    expect(isMailSubmenuScreen(legacyInbox)).toBe(false);
    expect(isMailReaderScreen(legacyInbox)).toBe(false);
    expect(isMailDeleteConfirmPrompt(legacyInbox)).toBe(false);
    expect(isDeleteConfirmPrompt(legacyInbox)).toBe(false);
    expect(detectDeleteRejection(legacyInbox)).toBeNull();
    expect(detectBbsRestriction(legacyInbox)).toBeNull();
    expect(isPushConfirmPrompt(legacyInbox)).toBe(false);

    // Real row-23 mail delete prompts match
    expect(isMailDeleteConfirmPrompt(makeScreen({ 23: '請確定刪除(Y/N)?[N]' }))).toBe(true);
    expect(isMailDeleteConfirmPrompt(makeScreen({ 23: '確定要刪除嗎 [y/N]?' }))).toBe(true);
    expect(isMailDeleteConfirmPrompt(makeScreen({ 22: '確定要刪除嗎 [y/N]?' }))).toBe(false);

    // Reader requires row-23 more.c footer OR row-0 作者 without mail list chrome
    expect(
      isMailReaderScreen(makeScreen({ 0: ' 作者  alice', 4: 'hello', 23: ' 瀏覽 第 1/1 頁 (100%)' })),
    ).toBe(true);
    expect(isMailReaderScreen(makeScreen({ 0: ' 作者  alice', 4: 'hello' }))).toBe(true);
    expect(
      isMailReaderScreen(
        makeScreen({
          0: ' 作者  alice',
          2: '  編號    日 期  作 者       信 件 標 題',
        }),
      ),
    ).toBe(false);
  });

  it('anchors vedit save menu and sendMail rejections to top/bottom rows only (#18)', () => {
    const activeEditorWithSpoof = makeScreen({
      0: '【檔案處理】',
      1: '確定要儲存檔案嗎？',
      10: '檔案處理',
      23: '編輯文章  ║插入│aipr║  1:  1',
    });
    expect(isVeditSaveMenuScreen(activeEditorWithSpoof)).toBe(false);
    expect(detectMailSendRejection(activeEditorWithSpoof)).toBeNull();

    const middleRowSpoof = makeScreen({
      10: '【檔案處理】 確定要儲存檔案嗎？ [S/V]儲存',
      11: '對方信箱已滿 拒絕 使用者不可發言',
    });
    expect(isVeditSaveMenuScreen(middleRowSpoof)).toBe(false);
    expect(detectMailSendRejection(middleRowSpoof)).toBeNull();
    expect(getTopBottomPromptText(middleRowSpoof)).not.toContain('檔案處理');

    expect(isVeditSaveMenuScreen(makeScreen({ 0: '【檔案處理】', 1: '[S/V]儲存' }))).toBe(true);
    expect(
      isVeditSaveMenuScreen(makeScreen({ 0: '檔案處理', 23: '確定要儲存檔案嗎 [S]儲存' })),
    ).toBe(true);

    expect(
      detectMailSendRejection(makeScreen({ 23: '對方信箱已滿，無法寄出 [按任意鍵繼續]' })),
    ).toBe('對方信箱已滿，無法寄出');
    expect(
      detectMailSendRejection(makeScreen({ 23: ' 您保存信件數目 205 超出上限 200, 請整理' })),
    ).toContain('超出上限');
    // Real pttbbs `vmsg(err_uid)` row-23 overlay when sendMail targets a non-existent user:
    const errUidScreen = makeScreen({
      0: '【站內寄信】',
      1: '請輸入使用者代號: nosuchuser99',
      23: ' ◆ 這裡沒有這個人啦！                                          [按任意鍵繼續]',
    });
    expect(detectMailSendRejection(errUidScreen)).toBe('找不到收件人，無法寄出');
    expect(isMailComposePrompt(errUidScreen)).toBe(false);
    // Subject row containing the same phrase must NOT trigger a false recipient rejection:
    expect(
      detectMailSendRejection(
        makeScreen({
          0: '【站內寄信】',
          1: '收信人：alice',
          2: '主題：這裡沒有這個人',
        }),
      ),
    ).toBeNull();
  });

  it('detects empty vs non-empty Nest single-line and multiline comment editors (#18)', () => {
    expect(
      isNewCommentSingleLineEditorEmpty(
        makeScreen({ 22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)', 23: 'demo: 舊內容' }),
      ),
    ).toBe(false);
    expect(
      isNewCommentSingleLineEditorEmpty(
        makeScreen({ 22: '請編輯留言內容 (Tab/Ctrl-I 改為多行)', 23: 'demo:   ' }),
      ),
    ).toBe(true);

    expect(
      isNewCommentMultilineEditorEmpty(
        makeScreen({
          18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
          19: '還有一行',
          23: ' 留言 1/15  (^X)送出',
        }),
      ),
    ).toBe(false);
    expect(
      isNewCommentMultilineEditorEmpty(
        makeScreen({
          18: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
          19: '',
          20: '   ',
          23: ' 留言 1/15  (^X)送出',
        }),
      ),
    ).toBe(true);
  });

  it('ignores vtextarea VCLR_TEXTAREA_BLANK underscore rules while keeping typed underscores (#83)', () => {
    const feedRows = (rows: Record<number, string>) => {
      const scr = new AnsiScreen();
      scr.feed('\x1b[2J');
      for (const [r, text] of Object.entries(rows)) {
        scr.feed(`\x1b[${Number(r) + 1};1H${text}`);
      }
      const lines = Array.from({ length: 24 }, (_, i) => scr.getLineText(i));
      return { lines, cells: scr.getRows() };
    };

    // Exact mbbsd/vtuikit.c:1952-1985 empty layout: VCLR_INPUT_FIELD blank + 1;30 '_' rule.
    const empty = feedRows({
      20: '\x1b[1;36m請編輯留言內容\x1b[m (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      21: `  \x1b[0;7m \x1b[m\x1b[0;1;30m${'_'.repeat(60)}\x1b[m`,
      22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
      23: ' 修改留言 1/15  (^X)送出',
    });
    expect(isNewCommentMultilineEditorEmpty(empty.lines, empty.cells)).toBe(true);
    expect(isNewCommentMultilineEditorEmpty(empty.lines)).toBe(true);

    // Optional row-0 line_prefix when posting/editing with prefix.
    const emptyWithPrefix = feedRows({
      20: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      21: `→ tester12char: \x1b[0;7m \x1b[m\x1b[0;1;30m${'_'.repeat(60)}\x1b[m`,
      22: `                \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
      23: ' 修改留言 1/15  (^X)送出',
    });
    expect(isNewCommentMultilineEditorEmpty(emptyWithPrefix.lines, emptyWithPrefix.cells)).toBe(true);
    expect(isNewCommentMultilineEditorEmpty(emptyWithPrefix.lines)).toBe(true);

    // Non-empty text followed by blank rule.
    const nonEmpty = feedRows({
      20: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      21: `  \x1b[0;7m原始第一樓留言\x1b[m \x1b[0;1;30m${'_'.repeat(46)}\x1b[m`,
      22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
      23: ' 修改留言 1/15  (^X)送出',
    });
    expect(isNewCommentMultilineEditorEmpty(nonEmpty.lines, nonEmpty.cells)).toBe(false);
    expect(isNewCommentMultilineEditorEmpty(nonEmpty.lines)).toBe(false);

    // User-typed "___" has a plain blank separator before the trailing rule (vtuikit.c:1977).
    const typedShortUnderscores = feedRows({
      20: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      21: `  \x1b[0;7m___\x1b[m \x1b[0;1;30m${'_'.repeat(57)}\x1b[m`,
      22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
      23: ' 修改留言 1/15  (^X)送出',
    });
    expect(
      isNewCommentMultilineEditorEmpty(typedShortUnderscores.lines, typedShortUnderscores.cells),
    ).toBe(false);
    expect(isNewCommentMultilineEditorEmpty(typedShortUnderscores.lines)).toBe(false);

    // Full 60-col user-typed underscores stay non-empty when ANSI cell styles are inspected.
    const typedFullUnderscores = feedRows({
      20: '請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      21: `  \x1b[0;7m${'_'.repeat(60)}\x1b[m `,
      22: `  \x1b[0;1;30m${'_'.repeat(61)}\x1b[m`,
      23: ' 修改留言 1/15  (^X)送出',
    });
    expect(
      isNewCommentMultilineEditorEmpty(typedFullUnderscores.lines, typedFullUnderscores.cells),
    ).toBe(false);
  });

  it('detects pmore unknown-total-pages, pmore oldstatusbar, and minimore footers without matching board titles (#83)', () => {
    const shortPage = makeScreen({
      23: '  瀏覽 第 2 頁 ( 50%)  目前顯示: 第 23~44 行  (←)離開',
    });
    expect(isArticleReaderScreen(shortPage)).toBe(true);
    expect(parseArticleViewerPageInfo(shortPage)).toEqual({
      currentPage: 2,
      totalPages: 3,
      percent: 50,
      startLine: 23,
      endLine: 44,
    });

    const oldStatus = makeScreen({
      23: '  瀏覽 P.1(100%)    (h)求助  →↓[PgUp][PgDn][Home][End]游標移動  ←[q]結束',
    });
    expect(isArticleReaderScreen(oldStatus)).toBe(true);
    expect(parseArticleViewerPageInfo(oldStatus)).toEqual({
      currentPage: 1,
      totalPages: 1,
      percent: 100,
    });

    const minimore = makeScreen({
      23: '  瀏覽 P.1   (→↓[PgUp][PgDn][Home][End])游標移動  (←/q)結束',
    });
    expect(isArticleReaderScreen(minimore)).toBe(true);
    expect(parseArticleViewerPageInfo(minimore)).toBeNull();

    const boardTitleSpoof = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      5: '●    1   12/31 demo         □ [閒聊] 瀏覽 P.1 游標移動 結束',
      23: ' 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面',
    });
    expect(isArticleReaderScreen(boardTitleSpoof)).toBe(false);
    expect(isBoardListScreen(boardTitleSpoof)).toBe(true);
  });

  it('guards choosePushOptionKey fallback, hasBoardListChrome mail inbox, and reader cooldown fallback', () => {
    expect(choosePushOptionKey('push', '未知提示')).toBe('1');
    expect(choosePushOptionKey('boo', '未知提示')).toBe('2');
    expect(choosePushOptionKey('arrow', '未知提示')).toBe('3');

    const mailInbox = makeScreen({
      0: '【郵件選單】',
      2: '  編號    日 期  作  者       信  件  標  題',
      23: ' 郵件選單  (h)說明',
    });
    expect(hasMailListChrome(mailInbox)).toBe(true);
    expect(hasBoardListChrome(mailInbox)).toBe(false);

    const readerWithCooldownBody = makeScreen({
      0: ' 作者  demo (demo)                                             看板  Gossiping',
      5: '內文提到系統要你再等 300 秒',
      23: ' 瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~23 行',
    });
    expect(extractBbsCooldownSeconds(readerWithCooldownBody)).toBeNull();

    // Board article titles containing 無法寫入 must NOT spoof edit rejection even when row 23 shows 任意鍵
    const boardTitleSpoof = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      5: '  12345   12/30 alice        □ [問題] SSD 無法寫入資料',
      23: '禁止修改文章                                            [請按任意鍵繼續]',
    });
    expect(detectEditRejection(boardTitleSpoof)).toContain('禁止編輯');
    expect(detectEditRejection(boardTitleSpoof)).not.toContain('無法寫入');

    const benignAnyKeyWithSpoofTitle = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      6: '  ★       12/30 mod          □ [公告] 硬碟無法寫入排查',
      23: '                                                    請按任意鍵繼續',
    });
    expect(detectEditRejection(benignAnyKeyWithSpoofTitle)).toBeNull();

    // Tight status flags and custom cursor glyphs must also be filtered as board rows
    const tightAndCustomCursorSpoof = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      4: ' 123456+12/28 alice        □ [測試] 無法寫入',
      5: '●123457m12/28 cmturtle     □ [測試] 無法寫入',
      6: '  12345~ 12/30 alice       □ [測試] 無法寫入',
      7: '▶  1234   12/30 bob        □ [測試] 無法寫入',
      8: '>> 1235   12/30 carol      □ [測試] 無法寫入',
      9: '▶   ★  !  9/10 hank2579    □ [公告] 無法寫入',
      10: '   ★!12/30 mod             □ [公告] 無法寫入',
      23: '                                                    請按任意鍵繼續',
    });
    expect(detectEditRejection(tightAndCustomCursorSpoof)).toBeNull();

    // isMailComposePrompt strictly matches mail-compose chrome & line-start prompts, never lists/overlays/readers
    expect(
      isMailComposePrompt(makeScreen({ 0: '【站內寄信】', 1: '收信人：alice' })),
    ).toBe(true);
    expect(
      isMailComposePrompt(makeScreen({ 0: '【 寫 信 】', 2: '主題：哈囉' })),
    ).toBe(true);
    expect(
      isMailComposePrompt(
        makeScreen({
          0: '【看板列表】 批踢踢實業坊',
          2: '  編號    看  板       類別   中   文   敘   述',
          3: '    1   DSLR         攝影   ◎本月主題：街拍',
          22: '   20   Test         測試   收信人：測試板',
          23: ' 選擇看板  (←)離開  (a)增加看板  我的最愛',
        }),
      ),
    ).toBe(false);
    expect(
      isMailComposePrompt(
        makeScreen({ 0: '【站內寄信】', 1: '收信人：nobody', 23: '無此使用者 [請按任意鍵繼續]' }),
      ),
    ).toBe(false);
    expect(
      isMailComposePrompt(makeScreen({ 0: ' 作者  alice', 3: '主題：測試信件' })),
    ).toBe(false);
    expect(
      isMailComposePrompt(makeScreen({ 0: '看板《Test》', 2: '主題：假標題' })),
    ).toBe(false);

    // Echoed mail-compose subjects containing 編號+看板 / 編號+作者+標題 must NOT spoof list chrome
    const echoedDirSubject = makeScreen({
      0: '【站內寄信】',
      1: '收信人：alice',
      2: '主題：請問看板編號怎麼查',
    });
    expect(hasBoardDirectoryListChrome(echoedDirSubject)).toBe(false);
    expect(isMailComposePrompt(echoedDirSubject)).toBe(true);

    const echoedBoardSubject = makeScreen({
      0: '【站內寄信】',
      1: '收信人：alice',
      2: '主題：編號 作者 標題 格式詢問',
    });
    expect(hasBoardListChrome(echoedBoardSubject)).toBe(false);
    expect(isMailComposePrompt(echoedBoardSubject)).toBe(true);

    const echoedMailSubject = makeScreen({
      0: '【站內寄信】',
      1: '收信人：alice',
      2: '主題：編號 作者 信件標題 詢問',
    });
    expect(hasMailListChrome(echoedMailSubject)).toBe(false);
    expect(isMailComposePrompt(echoedMailSubject)).toBe(true);

    // Reply destination & quote prompts must ignore board article titles (including rows 21..22
    // during transient row-23 overlays) and inspect only the anchored prompt line itself.
    const boardSpoofReply = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      21: '  12345  12/30 alice        □ [問卦] 回應至 (F)看板 請問要引用原文嗎',
      22: '● 12346  12/30 bob          □ [討論] (F)看板 引用原文 教學',
      23: '搜尋文章代碼(AID): #1Kd-77xF',
    });
    expect(findReplyDestPromptLine(boardSpoofReply)).toBeNull();
    expect(isReplyDestPrompt(boardSpoofReply)).toBe(false);
    expect(isReplyQuotePrompt(boardSpoofReply)).toBe(false);

    // Mail-only reply destination on row 23 while a board row on row 21 contains "(F)看板"
    // MUST return only row 23 so replyArticle rejects mail-only posts instead of misreading row 21.
    const mailOnlyDestWithRow21BoardTitle = makeScreen({
      0: '【板主:SYSOP】 測試板                                     看板《Test》',
      2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
      21: '  12345  12/30 alice        □ [問卦] 怎麼設定 (F)看板 回應',
      23: '▲ 回應至 (M)作者信箱 (Q)取消？[M]',
    });
    const destLine = findReplyDestPromptLine(mailOnlyDestWithRow21BoardTitle);
    expect(destLine).toBe('▲ 回應至 (M)作者信箱 (Q)取消？[M]');
    expect(isReplyDestPrompt(mailOnlyDestWithRow21BoardTitle)).toBe(true);
    expect(/\(\s*[Ff]\s*\)\s*看板/.test(destLine ?? '')).toBe(false);

    // Genuine reply quote prompt after leaving board list screen still matches
    const realQuotePrompt = makeScreen({
      0: '發表文章於【 Test 】看板',
      22: '請問要引用原文嗎(Y/N/All/Repost)?[Y] ',
    });
    expect(isReplyQuotePrompt(realQuotePrompt)).toBe(true);
  });

  it('v0.5.15 hardening: custom cursors, comment-editor row-22 immunity, reverse-video TODO:, split-packet ?, and boundary text extraction', () => {
    // 1. Custom PTT cursor glyphs in psb_comment_editor and vote details
    const myComments = makeScreen({
      0: '我的留言',
      1: '  樓層  作者     內容',
      2: '◆  1F   alice    第一則',
      3: '   -2F  alice    <已刪除>',
      4: '=> 3F   alice    第三則',
    });
    const parsedRows = parseMyCommentsScreenRows(myComments);
    expect(parsedRows.map((r) => [r.floor, r.isCursor, Boolean(r.isDeleted)])).toEqual([
      [1, true, false],
      [2, false, true],
      [3, true, false],
    ]);

    const votes = makeScreen({
      0: '文章評分明細 推: 2 噓: 0',
      2: '► [  1] 2026/12/31 12:00:00 推(+1) alice',
      3: '  [  2] 2026/12/31 12:01:00 推(+1) bob',
    });
    expect(parseVoteDetailsScreen(votes).items.map((v) => v.userId)).toEqual(['alice', 'bob']);

    // 2. detectBbsRestriction ignores row-22 and full-screen text inside editMyComment / vtextarea
    const vtaWithRestrictionText = makeScreen({
      0: '修改留言  樓層 1F',
      5: '  使用者不可發言 只是舉例',
      20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
      22: '  不要講太快了，唯讀也不代表禁止留言',
      23: ' 留言 1/15  ^X送出  Enter換行  ^C放棄',
    });
    expect(detectBbsRestriction(vtaWithRestrictionText)).toBeNull();
    // Genuine row-23 restriction banner still triggers
    vtaWithRestrictionText[23] = '系統禁止短時間內大量留言 [請按任意鍵繼續]';
    expect(detectBbsRestriction(vtaWithRestrictionText)).toBe('RATE_LIMIT');

    // 3. Reverse-video `TODO:` in prefix-less vtextarea is NOT empty
    const screen = new AnsiScreen();
    screen.feed('\x1b[2J');
    screen.feed('\x1b[21;1H請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)');
    screen.feed('\x1b[22;1H  \x1b[0;7mTODO:\x1b[0m');
    screen.feed('\x1b[24;1H 留言 1/15  ^X送出  Enter換行  ^C放棄');
    const lines = Array.from({ length: 24 }, (_, r) => screen.getLineText(r));
    expect(isNewCommentMultilineEditorEmpty(lines, screen.getRows())).toBe(false);

    // Non-reverse `alice: ` prefix with blank rules IS empty
    const screenPrefix = new AnsiScreen();
    screenPrefix.feed('\x1b[2J');
    screenPrefix.feed('\x1b[21;1H請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)');
    screenPrefix.feed('\x1b[22;1Halice: \x1b[0;1;30m_____\x1b[0m');
    screenPrefix.feed('\x1b[24;1H 留言 1/15  ^X送出  Enter換行  ^C放棄');
    const pLines = Array.from({ length: 24 }, (_, r) => screenPrefix.getLineText(r));
    expect(isNewCommentMultilineEditorEmpty(pLines, screenPrefix.getRows())).toBe(true);

    // 4. Split-packet push/vote/rating prompts without `?` / `？` do not match prematurely
    const partialPrompt = makeScreen({ 23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 ' });
    expect(isLegacyPushTypePrompt(partialPrompt)).toBe(false);
    expect(isLegacyCompatVotePrompt(partialPrompt)).toBe(false);
    expect(isIndependentRatingPrompt(partialPrompt)).toBe(false);

    const compatPrompt = makeScreen({
      23: '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只留言 [1]? ',
    });
    expect(isLegacyCompatVotePrompt(compatPrompt)).toBe(true);
    expect(isLegacyPushTypePrompt(compatPrompt)).toBe(false);

    // 5. extractVeditOriginBoundariesInBody preserves ordered normalized text
    expect(
      extractVeditOriginBoundariesInBody('hi\n--\n※ 發信站: 舊站\n推 alice: good\nbye'),
    ).toEqual(['--', '※ 發信站: 舊站', '推 alice: good']);
  });

  it('v0.6.0 push/reply/rate permission denials, vans() abort prompts, alert_screen, and row-23 vmsg fallback', () => {
    const boardChrome = {
      0: '【板主:mod】Test                             看板《Test》',
      1: '[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定',
      2: '   編號   日 期 作  者       文  章  標  題                           人氣:10',
    };

    // 1. hasBoardListFooter rejects vmsg `◆` banners and `vans()` `[y/N]` prompts even if they
    // contain board-footer substrings like `發表` or `評分` and omit `[按任意鍵繼續]`.
    expect(
      isBoardListScreen(
        makeScreen({
          ...boardChrome,
          23: ' ◆ 無法推文: 看板限制發表或評分文章請改用其他方式處理',
        }),
      ),
    ).toBe(false);
    expect(
      isBoardListScreen(
        makeScreen({
          ...boardChrome,
          23: '此板目前禁止推文，要以管理身份強制推文嗎？ [y/N]: ',
        }),
      ),
    ).toBe(false);

    // 2. Classic `無法推文:` / `無法推薦:` and `無法修改標題:` preserve exact reason.
    const pushReasons: Array<[string, string]> = [
      [' ◆ 無法推文: 帳號尚未認證                                      [按任意鍵繼續]', '無法推文：帳號尚未認證'],
      [' ◆ 無法推文: 未完成認證                                        [按任意鍵繼續]', '無法推文：未完成認證'],
      [' ◆ 無法推文: 看板限制發文                                      [按任意鍵繼續]', '無法推文：看板限制發文'],
      [' ◆ 無法推文: 罰單未繳                                          [按任意鍵繼續]', '無法推文：罰單未繳'],
      [' ◆ 無法推文: 未達看板要求權限                                  [按任意鍵繼續]', '無法推文：未達看板要求權限'],
      [' ◆ 無法推文: 看板唯讀                                          [按任意鍵繼續]', '無法推文：看板唯讀'],
      [' ◆ 無法推文: 無發文權限                                        [按任意鍵繼續]', '無法推文：無發文權限'],
      [' ◆ 無法推薦: 權限不足                                          [按任意鍵繼續]', '無法推薦：權限不足'],
      [' ◆ 無法修改標題: 看板唯讀                                      [按任意鍵繼續]', '無法修改標題：看板唯讀'],
      [' ◆ 無法推文: 使用者不可發言(尚有3天)                           [按任意鍵繼續]', '你目前無法在此看板發言（尚有3天）'],
    ];
    for (const [row23, expected] of pushReasons) {
      expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: row23 }))).toBe(expected);
    }

    // Split-packet trailing colon without reason or `任意鍵` waits for the next packet.
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文: ' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 未達看板發文限制: ' }))).toBeNull();
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文:   [按任意鍵繼續]' })),
    ).toBe('無法推文');

    // 3. Other real pttbbs comment/reply restrictions (classic & nest).
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 抱歉, 禁止推文 [按任意鍵繼續]' })),
    ).toBe('此看板或文章禁止推文');
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 未達看板發文限制: 登入次數未滿 180 (目前5) [按任意鍵繼續]' })),
    ).toBe('未達看板發文限制：登入次數未滿 180 (目前5)');
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 未達看板推文限制: 退文超過 0 (目前2) [按任意鍵繼續]' })),
    ).toBe('未達看板推文限制：退文超過 0 (目前2)');
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 系統禁止短時間內大量推文 [按任意鍵繼續]' })),
    ).toBe('RATE_LIMIT');
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 本文已過長, 禁止快速連續推文 [按任意鍵繼續]' })),
    ).toBe('RATE_LIMIT');
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 本文已刪除 [按任意鍵繼續]' }))).toBe(
      '此文章已被刪除，無法操作',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 限定管理人員使用 [按任意鍵繼續]' }))).toBe(
      '此功能限定管理人員使用',
    );
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 檔案太大, 無法繼續 [按任意鍵繼續]' })),
    ).toBe('文章檔案過大，無法繼續推文或留言');
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 推文已達上限 [按任意鍵繼續]' }))).toBe(
      '此文章推文／留言已達上限，無法繼續',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 文章已封存，無法留言 [按任意鍵繼續]' }))).toBe(
      '文章已封存，無法留言',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 系統異常，無法推文 [按任意鍵繼續]' }))).toBe(
      '系統異常，無法推文',
    );
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 沒有送出，您的 Ptt幣 不夠 [按任意鍵繼續]' })),
    ).toBe('沒有送出，您的 Ptt幣 不夠');
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 系統暫時無法使用 [按任意鍵繼續]' }))).toBe(
      'PTT 系統暫時無法使用，請稍後再試',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 資料庫連線異常 [按任意鍵繼續]' }))).toBe(
      'PTT 資料庫連線異常，無法寫入，請稍後再試',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 檔案正被它人編輯中 [按任意鍵繼續]' }))).toBe(
      '文章正被他人編輯中，無法寫入，請稍後再試',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 原檔案已被刪除 [按任意鍵繼續]' }))).toBe(
      '原文章已被刪除，無法寫入',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 系統目前唯讀中 [按任意鍵繼續]' }))).toBe(
      'PTT 系統目前唯讀中，無法修改',
    );
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 很抱歉, 此文章已鎖定 [按任意鍵繼續]' })),
    ).toBe('此文章已鎖定，無法回應');
    expect(
      detectBbsRestriction(makeScreen({ 22: '不相關的殘留行', 23: ' ◆ 登入次數未滿 2000 (目前0) [按任意鍵繼續]' })),
    ).toBe('登入次數未滿 2000 (目前0)');
    expect(
      detectBbsRestriction(makeScreen({ 22: '不相關的殘留行', 23: ' ◆ 退文超過 1 篇(目前2篇) [按任意鍵繼續]' })),
    ).toBe('退文超過 1 篇(目前2篇)');
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 帳號尚未認證 [按任意鍵繼續]' }))).toBe(
      '帳號尚未完成認證，無法進行此操作',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 罰單未繳 [按任意鍵繼續]' }))).toBe(
      '帳號尚有罰單未繳，無法進行此操作',
    );
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 沒有推文權限 [按任意鍵繼續]' }))).toBe(
      '目前帳號權限不足，無法進行此操作',
    );
    // Do not cross-match `檔案太大` on row 22 with `無法繼續` on row 23.
    expect(detectBbsRestriction(makeScreen({ 22: '檔案太大', 23: '無法繼續嗎' }))).toBeNull();

    // 4. Full-screen `alert_screen` (`mbbsd/contentcheck.c`).
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '【 使用限制 】',
          3: '有問題的內容如下',
          4: '本帳號目前暫停推文功能',
          23: '請按任意鍵繼續',
        }),
      ),
    ).toBe('使用限制：本帳號目前暫停推文功能');
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '【 內容檢查 】',
          3: '內容包含違規字詞',
          23: '[按任意鍵繼續]',
        }),
      ),
    ).toBe('內容檢查未送出：內容包含違規字詞');

    // 5. `detectPushYesNoAbortPrompt` handles `vans()` `[y/N]` prompts & stays excluded from `detectBbsRestriction`.
    const forceClassic = makeScreen({
      ...boardChrome,
      23: '此板目前禁止推文，要以管理身份強制推文嗎？ [y/N]: ',
    });
    expect(detectPushYesNoAbortPrompt(forceClassic)).toBe('此看板目前禁止推文（未以管理身份強制送出）');
    expect(detectBbsRestriction(forceClassic)).toBeNull();
    expect(extractUnexpectedRow23Vmsg(forceClassic)).toBeNull();

    const forceNest = makeScreen({
      ...boardChrome,
      23: '此板目前禁止留言，要以管理身份強制留言嗎？ [y/N]: ',
    });
    expect(detectPushYesNoAbortPrompt(forceNest)).toBe('此看板目前禁止留言（未以管理身份強制送出）');

    const archivePaid = makeScreen({
      ...boardChrome,
      23: '文章已封存，推文要付 10 Ptt幣，確定嗎？[y/N]: ',
    });
    expect(detectPushYesNoAbortPrompt(archivePaid)).toBe(
      '此文章已封存且需付費，請改用終端機手動確認後再試',
    );
    expect(detectBbsRestriction(archivePaid)).toBeNull();
    expect(extractUnexpectedRow23Vmsg(archivePaid)).toBeNull();

    // 6. `findReplyDestPromptLine` matches `!CheckPostRestriction` (`mbbsd/bbs.c:1429`).
    const cantReplyBoard = '▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q] ';
    expect(findReplyDestPromptLine(makeScreen({ ...boardChrome, 22: cantReplyBoard, 23: '' }))).toBe(
      cantReplyBoard,
    );

    // 7. `extractUnexpectedRow23Vmsg` fallback & partial-frame / title / input-row immunity.
    expect(
      extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: ' ◆ 自訂新限制訊息 [按任意鍵繼續]' })),
    ).toBe('自訂新限制訊息');
    const longDiamondNoAnyKey =
      ' ◆ 此文章因特殊站方規則目前暫停所有外部互動請稍後再試或洽詢看板管理員處理謝謝';
    expect(
      extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: longDiamondNoAnyKey })),
    ).toBe('此文章因特殊站方規則目前暫停所有外部互動請稍後再試或洽詢看板管理員處理謝謝');
    expect(extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文: ' }))).toBeNull();
    expect(extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文: ' }), true)).toBe(
      '無法推文',
    );
    expect(
      extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: '推 alice: ◆ 自訂新限制 [按任意鍵繼續]' })),
    ).toBeNull();
    expect(
      extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: ' ◆ 處理中，請稍候... [按任意鍵繼續]' })),
    ).toBeNull();
    expect(
      extractUnexpectedRow23Vmsg(
        makeScreen({
          ...boardChrome,
          23: ' ◆ 這是一段超過六十個位元組寬度的確認提示訊息請問您確定嗎？[y/N]: ',
        }),
      ),
    ).toBeNull();
    // Normal board list with article title mentioning `無法推文` / `禁止推文` stays immune.
    const normalBoard = makeScreen({
      ...boardChrome,
      10: '   701    12/27 alice        □ [問題] 無法推文: 帳號尚未認證 禁止推文',
      23: ' 文章選讀  (y)回應(X/%)推文(■)轉錄 (=)相關主題(/)搜尋文字 (a)找作者',
    });
    expect(detectBbsRestriction(normalBoard)).toBeNull();
    expect(detectPushYesNoAbortPrompt(normalBoard)).toBeNull();
    expect(extractUnexpectedRow23Vmsg(normalBoard)).toBeNull();

    // 8. R1 P0/P1/P2 hardening: split-frame `vans()`, split-before-colon / mid-reason `◆ `,
    // row-22 echoed `標題：` / mid-stream reader immunity, `detectEditRejection`, 64-col floor, comma sep.
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: '此板目前禁止推文，' }))).toBeNull();
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: '此板目前禁止推文，要以管理身份強制推文嗎？' })),
    ).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: '文章已封存，' }))).toBeNull();
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: '文章已封存，推文要付 10 Ptt幣，' })),
    ).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 未達看板發文限制' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文: 帳號' }))).toBeNull();
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 無法推文: 使用者不可發言(尚有' })),
    ).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 無法發文: 未達' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 登入次數未滿 1' }))).toBeNull();
    expect(detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 退文超過 0' }))).toBeNull();
    expect(
      detectBbsRestriction(makeScreen({ ...boardChrome, 23: ' ◆ 未達看板發文限制，登入次數未滿 100 [按任意鍵繼續]' })),
    ).toBe('未達看板發文限制：登入次數未滿 100');

    // Echoed reply title on row 22 & mid-stream article reader frame before row-23 pager footer
    expect(
      detectBbsRestriction(
        makeScreen({
          19: '發表文章於【 Test 】看板',
          22: '標題：Re: [問題] 帳號尚未認證無法推文',
          23: '請問要引用原文嗎(Y/N/All/Repost)?[Y] ',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: ' 作者  alice (Alice)                                            看板  Test',
          22: '  內文提到本文已刪除、權限不足與無法推文',
          23: '',
        }),
      ),
    ).toBeNull();

    // `detectEditRejection` preserves exact `無法修改標題:` reason & waits on partial `◆ ` frames
    expect(
      detectEditRejection(makeScreen({ ...boardChrome, 23: ' ◆ 無法修改標題: 看板唯讀 [按任意鍵繼續]' })),
    ).toBe('無法修改標題：看板唯讀');
    expect(
      detectEditRejection(makeScreen({ ...boardChrome, 23: ' ◆ 無法修改標題: 罰單未繳 [按任意鍵繼續]' })),
    ).toBe('無法修改標題：罰單未繳');
    expect(detectEditRejection(makeScreen({ ...boardChrome, 23: ' ◆ 無法修改標題' }))).toBeNull();
    expect(detectEditRejection(makeScreen({ ...boardChrome, 23: ' ◆ 無法修改標題: ' }))).toBeNull();
    expect(detectEditRejection(makeScreen({ ...boardChrome, 23: ' ◆ 無法修改標題: 看板' }))).toBeNull();

    // `extractUnexpectedRow23Vmsg` 64-col threshold & `[N/y]` / `(Y/N)` exclusion
    const cols63 = ` ◆ ${'a'.repeat(60)}`; // trimmed length = 2 + 1 + 60 = 63 < 64
    const cols64 = ` ◆ ${'a'.repeat(61)}`; // trimmed length = 2 + 1 + 61 = 64 >= 64
    expect(extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: cols63 }))).toBeNull();
    expect(extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: cols64 }))).toBe('a'.repeat(61));
    expect(
      extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: ` ◆ ${'a'.repeat(62)} [N/y]` })),
    ).toBeNull();
    expect(
      extractUnexpectedRow23Vmsg(makeScreen({ ...boardChrome, 23: ` ◆ ${'a'.repeat(62)} (Y/N)` })),
    ).toBeNull();

    // 9. R2 P1/P2 hardening: `isMyCommentsListScreen`/`isVoteDetailsScreen` reject `◆`,
    // `vedit` / `isPagerScreen` / `※ 引述《` / `post.note` row-22 immunity, split `系統目前唯讀`,
    // and `detectEditRejection` per-line `isIncompleteDiamondVmsg` with non-empty row 22.
    expect(
      isMyCommentsListScreen(
        makeScreen({
          0: '我的留言',
          1: '  樓層  作者     內容',
          23: ' ◆ 無法留言: 權限不足',
        }),
      ),
    ).toBe(false);
    expect(
      isVoteDetailsScreen(
        makeScreen({
          0: '文章評分明細 推: 1 噓: 0',
          23: ' ◆ 無法取得評分資料',
        }),
      ),
    ).toBe(false);
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '※ 引述《alice (Alice)》之銘言：',
          5: ': 使用者不可發言 只是原文引用',
          22: ': 本文已刪除 帳號尚未認證 無法推文',
          23: ' 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│aipr║  1:  1',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '※ 引述《alice (Alice)》之銘言：',
          22: ': 權限不足 無法留言',
          23: '',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '發信人: bob@bbs.example',
          22: '  帳號尚未認證',
          23: '',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '【進板畫面】',
          22: '  若登入次數未滿 180 將無法推文，帳號尚未認證請先驗證',
          23: ' ◆ 請按任意鍵繼續',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          ...boardChrome,
          23: ' ◆ 系統目前唯讀',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          ...boardChrome,
          23: ' ◆ 系統目前唯讀中 [按任意鍵繼續]',
        }),
      ),
    ).toBe('PTT 系統目前唯讀中，無法修改');
    expect(
      detectEditRejection(
        makeScreen({
          22: '原標題：舊標題',
          23: ' ◆ 無法修改標題: 看板',
        }),
      ),
    ).toBeNull();
    expect(
      detectEditRejection(
        makeScreen({
          22: '原標題：舊標題',
          23: ' ◆ 無法修改標題',
        }),
      ),
    ).toBeNull();

    // 10. R3 P2 hardening: `extractUnexpectedRow23Vmsg` catches row-23 `vmsg()` while Nest
    // `vta_line`/`vtextarea` headers stay on rows 16..22, and `禁止短時間內大量推文` stays row-23 only.
    expect(
      extractUnexpectedRow23Vmsg(
        makeScreen({
          20: '請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)',
          23: ' ◆ 留言內容未通過站方檢查 [按任意鍵繼續]',
        }),
      ),
    ).toBe('留言內容未通過站方檢查');
    expect(
      extractUnexpectedRow23Vmsg(
        makeScreen({
          22: '請輸入留言 (Tab/Ctrl-I 改為多行)',
          23: ` ◆ ${'b'.repeat(61)}`,
        }),
      ),
    ).toBe('b'.repeat(61));
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '【進板畫面】',
          22: '  本板禁止短時間內大量推文洗板',
          23: ' ◆ 請按任意鍵繼續',
        }),
      ),
    ).toBeNull();
  });

  it('parses b_config (i screen) push width flags safely across split packets and extracts classic confirm text', () => {
    const mobileCommConfig = makeScreen({
      0: '看板設定與管理                                                [管理權限: 無]',
      1: '名稱: MobileComm  板主: zzz / yyy',
      12: '  12.    推文時記錄來源 IP          不會記錄',
      13: '  13.    推文開頭自動對齊           對齊',
      16: '  16.    冷靜模式                   未設定',
    });
    expect(isBoardConfigScreen(mobileCommConfig, 'mobilecomm')).toBe(true);
    expect(isBoardConfigScreen(mobileCommConfig, 'Gossiping')).toBe(false);
    expect(parseBoardPushAttrs(mobileCommConfig, 'MobileComm')).toEqual({
      showIp: false,
      aligned: true,
    });

    const gossipUnaligned = makeScreen({
      0: '看板設定與管理                                                [管理權限: 無]',
      1: '名稱: TestBoard  板主: (無)',
      12: '  12.    推文時記錄來源 IP          自動記錄',
      13: '  13.    推文開頭自動對齊           不用對齊',
    });
    expect(parseBoardPushAttrs(gossipUnaligned, 'TestBoard')).toEqual({
      showIp: true,
      aligned: false,
    });

    // Rejects board list screen spoofing config header/values in article titles (rows 3..21).
    const spoofedBoard = makeScreen({
      0: '【板主:mod】                 看板設定與管理                     看板《Gossiping》',
      2: '   編號   日 期 作  者       文  章  標  題                           人氣:99',
      4: '      1   1/02 alice        □ 名稱: Gossiping 推文時記錄來源 IP 不會記錄',
      5: '      2   1/02 bob          □ 推文開頭自動對齊 不用對齊',
      23: ' 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ',
    });
    expect(isBoardConfigScreen(spoofedBoard, 'Gossiping')).toBe(false);
    expect(parseBoardPushAttrs(spoofedBoard, 'Gossiping')).toBeNull();

    // Rejects differential-redraw spoof where rows 0..11 hold b_config header (no board chrome),
    // rows 12..13 still hold stale board-list article titles, and row 23 still holds board footer.
    const diffRedrawSpoof = makeScreen({
      0: '看板設定與管理                                                [管理權限: 無]',
      1: '名稱: Gossiping  板主: mod',
      12: '      1   1/02 alice        □ 12. 推文時記錄來源 IP 不會記錄',
      13: '      2   1/02 bob          □ 13. 推文開頭自動對齊 不用對齊',
      16: '      3   1/02 carol        □ 冷靜模式 未設定',
      23: ' 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ',
    });
    expect(isBoardConfigScreen(diffRedrawSpoof, 'Gossiping')).toBe(false);
    expect(parseBoardPushAttrs(diffRedrawSpoof, 'Gossiping')).toBeNull();
    // Even after row 23 footer is cleared, anchored regexes reject stale `<idx> <date> <author>` rows.
    const diffRedrawNoFooter = [...diffRedrawSpoof];
    diffRedrawNoFooter[23] = '';
    expect(parseBoardPushAttrs(diffRedrawNoFooter, 'Gossiping')).toBeNull();
    expect(hasBoardConfigPostCommentMarker(diffRedrawNoFooter, 'Gossiping')).toBe(false);

    // Moderator edit mode prefixes `(i)` / `(a)` directly before the label (`mbbsd/board.c:1607`).
    expect(
      parseBoardPushAttrs(
        makeScreen({
          0: '看板設定與管理                                                [管理權限: 板主]',
          1: '名稱: MobileComm  板主: mod',
          12: '  12. (i)推文時記錄來源 IP          不會記錄',
          13: '  13. (a)推文開頭自動對齊           對齊',
        }),
        'MobileComm',
      ),
    ).toEqual({ showIp: false, aligned: true });

    // Rejects missing `名稱` when expectedBoard is required, and mid-token prefix splits (`Test` vs `TestClassic`).
    expect(
      isBoardConfigScreen(
        makeScreen({
          0: '看板設定與管理',
          1: '板主: mod',
        }),
        'Test',
      ),
    ).toBe(false);
    expect(
      isBoardConfigScreen(
        makeScreen({
          0: '看板設定與管理',
          1: '名稱: Test',
        }),
        'Test',
      ),
    ).toBe(false);

    // `detectBbsRestriction` treats `b_config` as board/reader even while row 23 has an incomplete `◆` banner.
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '看板設定與管理                                                [管理權限: 無]',
          1: '名稱: Test  板主: (無)',
          22: '  22.    看板唯讀                   禁止發表',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '看板設定與管理                                                [管理權限: 無]',
          1: '名稱: Test  板主: (無)',
          22: '  22.    使用者不可發言',
          23: ' ◆ 尚未送完',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '看板設定與管理                                                [管理權限: 無]',
          1: '名稱: Test  板主: (無)',
          22: '  22.    看板唯讀                   禁止發表',
          23: ' ◆ 自訂提示 [按任意鍵繼續]',
        }),
      ),
    ).toBeNull();
    expect(
      detectBbsRestriction(
        makeScreen({
          0: '看板設定與管理                                                [管理權限: 無]',
          1: '名稱: Test  板主: (無)',
          22: '  22.    看板唯讀                   禁止發表',
          23: ' ◆ 無法推文: 權限不足 [按任意鍵繼續]',
        }),
      ),
    ).toBe('無法推文：權限不足');

    // Multi-packet safety: returns null until BOTH values arrive, and does not mistake
    // the `對齊` substring inside the label `推文開頭自動對齊` for the value `對齊`.
    expect(
      parseBoardPushAttrs(
        makeScreen({
          0: '看板設定與管理',
          1: '名稱:   ',
          12: '  12.    推文時記錄來源 IP          不會記錄',
          13: '  13.    推文開頭自動對齊           不用對齊',
        }),
        'TestBoard',
      ),
    ).toBeNull();
    expect(
      parseBoardPushAttrs(
        makeScreen({
          0: '看板設定與管理',
          1: '名稱: TestBoard  板主: (無)',
          12: '  12.    推文時記錄來源 IP          不會記錄',
          13: '  13.    推文開頭自動對齊           ',
        }),
        'TestBoard',
      ),
    ).toBeNull();

    // CONFIG_NEST board config omits IP/align rows and exposes `冷靜模式` value marker.
    const nestConfig = makeScreen({
      0: '看板設定與管理                                                [管理權限: 無]',
      1: '名稱: TestNest  板主: (無)',
      12: '  12.    冷靜模式                   未設定',
    });
    expect(parseBoardPushAttrs(nestConfig, 'TestNest')).toBeNull();
    expect(hasBoardConfigPostCommentMarker(nestConfig, 'TestNest')).toBe(true);
    expect(
      hasBoardConfigPostCommentMarker(
        makeScreen({
          0: '看板設定與管理',
          1: '名稱: TestNest  板主: (無)',
          12: '  12.    冷靜模式                   ',
        }),
        'TestNest',
      ),
    ).toBe(false);

    // Classic confirm text extraction (trailing padding trimmed, leading payload space kept).
    expect(
      extractClassicPushConfirmText(makeScreen({ 23: '推 demo: hello world     確定[y/N]:' })),
    ).toBe('hello world');
    expect(
      extractClassicPushConfirmText(makeScreen({ 23: '推 craft       : aligned msg   確定[y/N]:' })),
    ).toBe('aligned msg');
    expect(
      extractClassicPushConfirmText(makeScreen({ 23: '→ demo:  leading   確定[y/N]:' })),
    ).toBe(' leading');
    expect(
      extractClassicPushConfirmText(
        makeScreen({ 23: '→ demo: literal 確定[y/N] ok   確定[y/N]:' }),
      ),
    ).toBe('literal 確定[y/N] ok');
    expect(
      extractClassicPushConfirmText(makeScreen({ 23: '→ demo: nospace確定[y/N]:' })),
    ).toBe('nospace');
    // Split-packet embedded `確定[y/N]` without trailing prompt punctuation must NOT match prematurely.
    expect(
      extractClassicPushConfirmText(
        makeScreen({ 23: '→ demo: aaaaaaaaaaaaaaaaaaaaaaaaa 確定[y/N] ok' }),
      ),
    ).toBeNull();
    expect(
      extractClassicPushConfirmText(
        makeScreen({ 22: '確定要送出嗎？[y/N]: ', 23: 'demo: nest comment' }),
      ),
    ).toBeNull();
    // `isIncompleteClassicPushConfirm` shares the exact prefix/target contract with `extractClassicPushConfirmText`.
    expect(
      isIncompleteClassicPushConfirm(makeScreen({ 23: '推 a: truncated 確定[y/N]' })),
    ).toBe(true);
    expect(
      isIncompleteClassicPushConfirm(makeScreen({ 23: '→ demo: literal 確定[y/N] ok' })),
    ).toBe(true);
    expect(
      isIncompleteClassicPushConfirm(makeScreen({ 23: '推 a: ok 確定[y/N]:' })),
    ).toBe(false);
    // Complete Nest confirm or non-classic prefix must NOT stall `waitForLines`.
    expect(
      isIncompleteClassicPushConfirm(
        makeScreen({ 22: '確定要送出嗎？[y/N]: ', 23: 'demo: nest comment' }),
      ),
    ).toBe(false);
    expect(
      isIncompleteClassicPushConfirm(makeScreen({ 23: '推demo: nospace 確定[y/N]:' })),
    ).toBe(false);

    // `isClassicPushConfirmTruncated` handles both prefix truncation and `vgetstring_sz` `bell(); continue;`
    // skip-wide-then-accept-ASCII behavior (16 CJK + `中!x` -> `<16 CJK>!` at cap 33).
    const cjk16 = '一二三四五六七八九十甲乙丙丁戊己';
    expect(isClassicPushConfirmTruncated(`${cjk16}中!x`, `${cjk16}!`)).toBe(true);
    expect(isClassicPushConfirmTruncated(`${cjk16}中!x`, cjk16)).toBe(true);
    expect(isClassicPushConfirmTruncated(`${cjk16}中`, cjk16)).toBe(true);
    expect(isClassicPushConfirmTruncated('a'.repeat(40), 'a'.repeat(33))).toBe(true);
    expect(isClassicPushConfirmTruncated('hello', 'hello')).toBe(false);
    // Does not falsely flag an unrelated early-column dropped character (e.g. col-0 emoji).
    expect(isClassicPushConfirmTruncated('😀abcdefghij', 'abcdefghij')).toBe(false);
  });
});

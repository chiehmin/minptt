import type {
  ArticleRatingInfo,
  BoardPushAttrs,
  MyCommentEntry,
  PushType,
  VoteDetailItem,
} from '../../shared/types';
import { aidToArticleId, articleIdToAid, getBig5ByteLength } from '../../shared/aid';
import type { ScreenCell } from './screen';

/**
 * Pure screen-detection helpers for PTT's 24x80 BBS terminal.
 *
 * CRITICAL INVARIANT:
 * Lines 3..21 of a board list contain user-authored article titles (which routinely
 * contain words like "水桶", "確定", "分類", "禁止推薦"). Prompt and error detection
 * MUST inspect only the bottom prompt lines (22..23) or exact official PTT full-screen
 * markers so article titles can NEVER trigger false positives.
 */

export function getBottomPromptText(lines: string[]): string {
  const l22 = lines[22] ?? '';
  const l23 = lines[23] ?? '';
  return `${l22}\n${l23}`;
}

/**
 * Returns only the top (0..2) and bottom (21..23) chrome/prompt rows of a 24x80 terminal screen
 * so user-authored body/draft/subject lines on rows 3..20 can never spoof save or mail prompts.
 */
export function getTopBottomPromptText(lines: readonly string[]): string {
  return [
    lines[0] ?? '',
    lines[1] ?? '',
    lines[2] ?? '',
    lines[21] ?? '',
    lines[22] ?? '',
    lines[23] ?? '',
  ].join('\n');
}

export interface PttLoginBlockInfo {
  kind: 'ddos_bot' | 'rate_limit' | 'overload' | 'maintenance';
  message: string;
  cooldownMs: number;
}

const MIN_DDOS_COOLDOWN_MS = 5 * 60_000;
const DEFAULT_DDOS_COOLDOWN_MS = 15 * 60_000;
const MAX_DDOS_COOLDOWN_MS = 14 * 24 * 60 * 60_000;

/**
 * Detects PTT server-side login blocks / rate limits / anti-bot suspensions (including
 * `[PTT DDoS/BOT 偵測系統]` screens wrapped across 80-column BBS rows) so MinPtt fails
 * fast with a clear explanation and pauses automatic background reconnects instead of
 * timing out after 9s and amplifying the lockout.
 */
export function detectPttLoginBlock(text: string): PttLoginBlockInfo | null {
  if (!text) return null;
  const unwrapped = text.replace(/\r?\n/g, '');
  if (unwrapped.includes('【主功能表】') || unwrapped.includes('(F)avorite')) {
    return null;
  }

  const isDdosBot =
    unwrapped.includes('DDoS/BOT') ||
    unwrapped.includes('疑似不當連續登入') ||
    (unwrapped.includes('暫停連線') &&
      (unwrapped.includes('連續登入') ||
        unwrapped.includes('過度頻繁') ||
        unwrapped.includes('機器人') ||
        unwrapped.includes('自動登入')));

  if (isDdosBot) {
    const recoveryMatch = /約\s*(\d+(?:\.\d+)?)\s*(秒鐘?|分鐘?|小時|天)\s*後恢復/.exec(unwrapped);
    if (recoveryMatch) {
      const value = Number(recoveryMatch[1]);
      const rawUnit = recoveryMatch[2];
      const unitLabel =
        rawUnit === '分' ? '分鐘' : rawUnit === '秒鐘' ? '秒' : rawUnit;
      let parsedMs = DEFAULT_DDOS_COOLDOWN_MS;
      if (Number.isFinite(value) && value > 0) {
        if (rawUnit.startsWith('秒')) parsedMs = value * 1_000;
        else if (rawUnit.startsWith('分')) parsedMs = value * 60_000;
        else if (rawUnit === '小時') parsedMs = value * 3_600_000;
        else if (rawUnit === '天') parsedMs = value * 86_400_000;
      }
      const cooldownMs = Math.max(
        MIN_DDOS_COOLDOWN_MS,
        Math.min(MAX_DDOS_COOLDOWN_MS, parsedMs),
      );
      return {
        kind: 'ddos_bot',
        message: `PTT 防護系統暫停連線（約 ${recoveryMatch[1]} ${unitLabel}後恢復），已暫停自動重連以避免延長限制，請稍後再試`,
        cooldownMs,
      };
    }
    return {
      kind: 'ddos_bot',
      message:
        'PTT 防護系統偵測到頻繁連線而暫停登入，已暫停自動重連以避免延長限制，請稍後再試',
      cooldownMs: DEFAULT_DDOS_COOLDOWN_MS,
    };
  }

  if (unwrapped.includes('登入太頻繁') || unwrapped.includes('請勿頻繁登入')) {
    return {
      kind: 'rate_limit',
      message: '登入太頻繁，請稍候再試',
      cooldownMs: 30_000,
    };
  }

  // Advance maintenance/overload notices inside normal login banners or dismissible MOTDs
  // MUST NOT abort login while PTT is actively offering a login/password or press-any-key prompt.
  const hasInteractiveLoginOrMotd =
    unwrapped.includes('請輸入代號') ||
    unwrapped.includes('請輸入您的密碼') ||
    unwrapped.includes('請按任意鍵繼續') ||
    unwrapped.includes('任意鍵');
  if (hasInteractiveLoginOrMotd) {
    return null;
  }

  if (
    unwrapped.includes('系統過載') ||
    unwrapped.includes('人數已達上限') ||
    unwrapped.includes('由於人數過多') ||
    unwrapped.includes('目前系統忙碌')
  ) {
    return {
      kind: 'overload',
      message: 'PTT 目前系統過載，請稍後再試',
      cooldownMs: 30_000,
    };
  }

  if (
    unwrapped.includes('系統維護') ||
    unwrapped.includes('系統正在維護') ||
    unwrapped.includes('系統目前維護中') ||
    unwrapped.includes('停機維護')
  ) {
    return {
      kind: 'maintenance',
      message: 'PTT 系統維護中，請稍後再試',
      cooldownMs: 60_000,
    };
  }

  return null;
}

const UNFINISHED_RECOVERY_ROWS = [0, 1, 2, 21, 22, 23] as const;

function getNonDraftRecoveryLines(lines: readonly string[]): readonly string[] {
  if (lines.length <= 4) return lines;
  return UNFINISHED_RECOVERY_ROWS.map((r) => lines[r] ?? '');
}

function lineMatchesUnfinishedEditRecovery(line: string): boolean {
  if (!line) return false;
  return (
    (line.includes('尚未完成') || line.includes('編輯暫存檔') || line.includes('文章暫存檔')) &&
    (line.includes('寫入暫存檔') ||
      line.includes('(Q)算了') ||
      line.includes('繼續編輯') ||
      line.includes('[Y/n]') ||
      line.includes('[y/N]') ||
      line.includes('(Y/N)'))
  );
}

/**
 * Matches PTT's post-login unfinished draft / editor temp-file recovery prompt:
 * - Current `mbbsd/edit.c:1681`: `getdata(1, 0, "您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S] ")`
 *   (row 1, above `show_file(bakfile, 4, 15)` on rows 4..18)
 * - Legacy bottom-line prompt on rows 21..23 (e.g. `要繼續編輯嗎? [Y/n]`)
 *
 * On full multi-line terminal screens, strictly ignores draft-preview rows 3..20 so raw
 * `bakfile` / `buf.*` content can never spoof the prompt.
 */
export function isUnfinishedEditRecoveryPrompt(text: string): boolean {
  if (!text) return false;
  const lines = text.split('\n');
  if (lines.length > 4 && ((lines[0] ?? '').includes('【主功能表】') || hasBoardListChrome(lines))) {
    return false;
  }
  return getNonDraftRecoveryLines(lines).some(lineMatchesUnfinishedEditRecovery);
}

/**
 * Matches the modern `(S)寫入暫存檔` recovery prompt variant (`mbbsd/edit.c:1681`) strictly on
 * non-draft rows (0..2, 21..23), distinguishing it from legacy `要繼續編輯嗎? [Y/n]` prompts.
 */
export function isModernUnfinishedEditRecoveryPrompt(lines: string[]): boolean {
  if (lines.length > 4 && ((lines[0] ?? '').includes('【主功能表】') || hasBoardListChrome(lines))) {
    return false;
  }
  return getNonDraftRecoveryLines(lines).some(
    (line) =>
      lineMatchesUnfinishedEditRecovery(line) &&
      (line.includes('寫入暫存檔') || line.includes('(S)')),
  );
}

const TMPBUF_SELECT_RE = /^\s*請選擇暫存檔\s*\(\s*0\s*-\s*9\s*\)/;
const TMPBUF_OVERWRITE_RE = /選定暫存檔已有下列內容.*確定要覆蓋掉它|^\s*確定要覆蓋掉它/;

/**
 * Matches `mbbsd/edit.c:1544` `ask_tmpbuf(2)` prompt (`請選擇暫存檔 (0-9)[0]: `) strictly on
 * non-draft rows (0..2, 21..23) so `show_file()` draft rows 3..20 cannot spoof it.
 */
export function isTmpbufSelectPrompt(lines: string[]): boolean {
  return getNonDraftRecoveryLines(lines).some((line) => TMPBUF_SELECT_RE.test(line));
}

/**
 * Matches `mbbsd/edit.c:1692` overwrite confirmation (`選定暫存檔已有下列內容，確定要覆蓋掉它？ [y/N]`)
 * strictly on non-draft rows (0..2, 21..23) so `show_file(buf, 3, 18)` cannot spoof it.
 */
export function isTmpbufOverwritePrompt(lines: string[]): boolean {
  return getNonDraftRecoveryLines(lines).some((line) => TMPBUF_OVERWRITE_RE.test(line));
}

export interface MailboxQuotaPrompt {
  /** `warn` = `chkmailbox()` (`MAILBOX_LIMIT_WARN` or initial notice before `m_read()`); `tidy` = `chkmailbox_tidy_limit()` (`>= MAILBOX_LIMIT_TIDY`, server refuses exit). */
  kind: 'warn' | 'tidy';
  count: number | null;
  limit: number | null;
}

const MAILBOX_TIDY_LIMIT_RE = /您保存信件數目\s*(\d+)?\s*遠超出上限\s*(\d+)?/;
const MAILBOX_WARN_LIMIT_RE = /您保存信件數目\s*(\d+)?\s*超出上限\s*(\d+)?/;
const MAIL_INBOX_TITLE_COL_RE = /信\s*件\s*標\s*題/;

/**
 * Matches `mbbsd/mail.c:1198` (`chkmailbox`) and `mbbsd/mail.c:1207` (`chkmailbox_tidy_limit`)
 * `vmsgf()` banners strictly on row 23 (`b_lines`) so mail subjects / board rows 3..22 can never
 * spoof a mailbox quota lockout.
 */
export function detectMailboxQuotaPrompt(
  lines: readonly string[],
): MailboxQuotaPrompt | null {
  const row23 = lines[23] ?? '';
  if (!row23 || !row23.includes('您保存信件數目')) return null;
  const tidyMatch = MAILBOX_TIDY_LIMIT_RE.exec(row23);
  if (tidyMatch) {
    return {
      kind: 'tidy',
      count: tidyMatch[1] ? Number(tidyMatch[1]) : null,
      limit: tidyMatch[2] ? Number(tidyMatch[2]) : null,
    };
  }
  const warnMatch = MAILBOX_WARN_LIMIT_RE.exec(row23);
  if (warnMatch) {
    return {
      kind: 'warn',
      count: warnMatch[1] ? Number(warnMatch[1]) : null,
      limit: warnMatch[2] ? Number(warnMatch[2]) : null,
    };
  }
  return null;
}

/**
 * Matches the real `m_read()` mailbox list screen (`mbbsd/mail.c:2160,2169`) anchored strictly to
 * header rows 0 and 2, excluding the `【電子郵件】` / `【私人信件區】` submenu and main/board chrome.
 */
const MAIL_COMPOSE_HEADER_RE = /【\s*(?:站內寄信|寫\s*信|寄信|轉寄信件)\s*】/;
const MAIL_COMPOSE_PROMPT_LINE_RE = /^\s*(?:(?:請輸入)?(?:收信人|使用者代號)|主題)\s*[：:]/;

export function isMailInboxScreen(lines: readonly string[]): boolean {
  const row0 = lines[0] ?? '';
  const row2 = lines[2] ?? '';
  if (
    row0.includes('【電子郵件】') ||
    row0.includes('【私人信件區】') ||
    row0.includes('【主功能表】') ||
    row0.includes('【板主:') ||
    MAIL_COMPOSE_HEADER_RE.test(row0)
  ) {
    return false;
  }
  if (row0.includes('【郵件選單】') || row0.includes('信件列表')) {
    return true;
  }
  return (
    row2.includes('編號') &&
    (row2.includes('作  者') || row2.includes('作者')) &&
    MAIL_INBOX_TITLE_COL_RE.test(row2)
  );
}

/**
 * Returns true when rows 0..2 display mailbox list chrome (`【郵件選單】` / `信件列表`, or the
 * `編號 / 作者 / 信件標題` column header even under a `【私人信件區】` header banner without
 * the `(R)ead` submenu). Used to prevent mail subjects on rows 3..22 from spoofing reader chrome.
 */
export function hasMailListChrome(lines: readonly string[]): boolean {
  if (isMailInboxScreen(lines)) return true;
  const row0 = lines[0] ?? '';
  const row2 = lines[2] ?? '';
  if (
    row0.includes('【主功能表】') ||
    row0.includes('【板主:') ||
    row0.includes('【電子郵件】') ||
    MAIL_COMPOSE_HEADER_RE.test(row0)
  ) {
    return false;
  }
  return row2.includes('編號') && /作\s*者/.test(row2) && MAIL_INBOX_TITLE_COL_RE.test(row2);
}

/**
 * Matches the `【電子郵件】` / `【私人信件區】` mail submenu (distinct from `m_read()` inbox list).
 */
export function isMailSubmenuScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines) || isMailInboxScreen(lines)) {
    return false;
  }
  if (hasMailListChrome(lines)) return false;
  const row0 = lines[0] ?? '';
  if (!row0.includes('【電子郵件】') && !row0.includes('【私人信件區】')) {
    return false;
  }
  const full = lines.join('\n');
  return (
    full.includes('(R)ead') ||
    full.includes('(S)end') ||
    full.includes('讀取信件') ||
    full.includes('站內寄信') ||
    (lines[23] ?? '').includes('郵件選單')
  );
}

/**
 * Matches an active mail reader view (`more.c` footer on row 23, or `作者` header strictly on
 * row 0 without mailbox list chrome on rows 0..2) so subjects containing `作者` or `100%` can
 * never cause `fetchMailDetail` to cache the inbox list as a letter body.
 */
export function isMailReaderScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if (isArticleReaderScreen(lines)) return true;
  return !hasMailListChrome(lines) && (lines[0] ?? '').includes('作者');
}

/**
 * Matches PTT `m_read()` mail deletion confirmation strictly on row 23 (`b_lines`) so a mail
 * subject containing `確定` or `[y/N]` on rows 3..22 can never trigger `y\r` (which replies!).
 */
export function isMailDeleteConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  const row23 = lines[23] ?? '';
  if (!row23) return false;
  return (
    row23.includes('請確定刪除') ||
    row23.includes('確定要刪除') ||
    row23.includes('確定刪除') ||
    (row23.includes('確定') &&
      (row23.includes('[y/N]') || row23.includes('[Y/n]') || row23.includes('(Y/N)')))
  );
}

/**
 * Matches PTT `vedit` save-menu chrome (`【檔案處理】`, `確定要儲存檔案嗎`, `儲存檔案`,
 * `[S/V]儲存`, `(S)儲存`) anchored strictly to top (0..2) and bottom (22..23) rows while
 * excluding active `vedit` editor screens so draft text can never spoof the save menu.
 */
/**
 * Detects `pttbbs` `mbbsd/edit.c:write_header()`'s anonymous-board ID prompt
 * (`getdata_str(3, 0, "請輸入你想用的ID...")`) printed on row 3 beneath `【檔案處理】`
 * (plus rows 0..2 / 21..23 fallback for legacy/mock prompts), excluding list chrome.
 */
export function isAnonymousIdPrompt(lines: readonly string[]): boolean {
  const arr = lines as string[];
  if (
    isMainMenuScreen(arr) ||
    isBoardListScreen(arr) ||
    hasBoardListChrome(arr) ||
    hasMailListChrome(arr) ||
    isArticleReaderScreen(arr) ||
    isEditorScreen(arr)
  ) {
    return false;
  }
  const header = `${lines[0] ?? ''}\n${lines[1] ?? ''}`;
  const inSaveMenuBody =
    header.includes('檔案處理') && (lines[3] ?? '').includes('請輸入你想用的ID');
  return inSaveMenuBody || getTopBottomPromptText(lines).includes('請輸入你想用的ID');
}

/**
 * Detects `pttbbs` `mbbsd/edit.c:write_header()`'s anonymous-board author confirmation
 * (`mvprints(3, 0, "使用名稱: %s")` + `getdata(4, 0, "確定[y/N]? ")`) beneath `【檔案處理】`.
 */
export function isAnonymousConfirmPrompt(lines: readonly string[]): boolean {
  const arr = lines as string[];
  if (
    isMainMenuScreen(arr) ||
    isBoardListScreen(arr) ||
    hasBoardListChrome(arr) ||
    hasMailListChrome(arr) ||
    isArticleReaderScreen(arr) ||
    isEditorScreen(arr)
  ) {
    return false;
  }
  const header = `${lines[0] ?? ''}\n${lines[1] ?? ''}`;
  const row3 = lines[3] ?? '';
  const row4 = lines[4] ?? '';
  return (
    header.includes('檔案處理') &&
    row3.includes('使用名稱') &&
    (row4.includes('確定[y/N]') || row4.includes('確定[Y/n]'))
  );
}

export function isVeditSaveMenuScreen(lines: string[]): boolean {
  if (
    isMainMenuScreen(lines) ||
    isBoardListScreen(lines) ||
    hasBoardListChrome(lines) ||
    hasMailListChrome(lines) ||
    isArticleReaderScreen(lines) ||
    isEditorScreen(lines) ||
    isAnonymousIdPrompt(lines) ||
    isAnonymousConfirmPrompt(lines)
  ) {
    return false;
  }
  const top = `${lines[0] ?? ''}\n${lines[1] ?? ''}\n${lines[2] ?? ''}`;
  const bottom = getBottomPromptText(lines);
  const area = `${top}\n${bottom}`;
  return (
    area.includes('確定要儲存檔案嗎') ||
    area.includes('檔案處理') ||
    area.includes('儲存檔案') ||
    area.includes('[S/V]儲存') ||
    area.includes('(S)儲存') ||
    top.includes('(S)寄出')
  );
}

/**
 * Returns true when rows 0..2 display Favorites / Class / All-boards list chrome
 * (so entries on rows 3..22 can never spoof mail-compose or bottom-line prompts).
 */
export function hasBoardDirectoryListChrome(lines: readonly string[]): boolean {
  const row0 = lines[0] ?? '';
  const row2 = lines[2] ?? '';
  if (
    row0.includes('【主功能表】') ||
    row0.includes('【電子郵件】') ||
    row0.includes('【私人信件區】') ||
    MAIL_COMPOSE_HEADER_RE.test(row0)
  ) {
    return false;
  }
  if (row0.includes('看板列表') || row0.includes('我的最愛') || row0.includes('分類看板')) {
    return true;
  }
  return (
    (row2.includes('編號') || row2.includes('總數') || row2.includes('文章數')) &&
    (row2.includes('看  板') || row2.includes('看板'))
  );
}

/**
 * Matches `pttbbs` `m_send()` (`mbbsd/mail.c:1341` `vs_hdr("站內寄信")` + `usercomplete`) and
 * `mail_ui_send()` (`mbbsd/mail.c:1236` `getdata(2, 0, "主題：", ...)`), anchored strictly to
 * mail-compose header chrome on row 0 and line-start prompts on rows 1..2 or 22..23 (never list
 * rows 3..21, Favorites/board/mail lists, reader views, editors, or `pressanykey()` overlays).
 */
export function isMailComposePrompt(lines: string[]): boolean {
  if (
    isMainMenuScreen(lines) ||
    isBoardListScreen(lines) ||
    hasBoardListChrome(lines) ||
    hasMailListChrome(lines) ||
    hasBoardDirectoryListChrome(lines) ||
    isFavoritesScreen(lines) ||
    isMailSubmenuScreen(lines) ||
    isMailReaderScreen(lines) ||
    isArticleReaderScreen(lines) ||
    isPagerScreen(lines) ||
    isEditorScreen(lines) ||
    isVeditSaveMenuScreen(lines)
  ) {
    return false;
  }
  const row0 = lines[0] ?? '';
  if (row0.includes('看板《') || !MAIL_COMPOSE_HEADER_RE.test(row0)) {
    return false;
  }
  const bottom = getBottomPromptText(lines);
  if (bottom.includes('任意鍵')) {
    return false;
  }
  return [lines[1] ?? '', lines[2] ?? '', lines[22] ?? '', lines[23] ?? ''].some((line) =>
    MAIL_COMPOSE_PROMPT_LINE_RE.test(line),
  );
}

/**
 * Detects `sendMail` recipient/post-save rejection prompts anchored strictly to top (0..2) and
 * bottom (21..23) rows so draft/body lines on rows 3..20 can never trigger false rejections.
 */
export function detectMailSendRejection(lines: string[]): string | null {
  if (
    isMainMenuScreen(lines) ||
    isMailSubmenuScreen(lines) ||
    isMailInboxScreen(lines) ||
    isEditorScreen(lines)
  ) {
    return null;
  }
  const quota = detectMailboxQuotaPrompt(lines);
  if (quota) {
    return quota.kind === 'tidy'
      ? '信箱保存信件數目遠超出上限，無法寄出或留存信件'
      : '信箱保存信件數目超出上限，請先整理信箱';
  }
  const bottom = getBottomPromptText(lines);
  const topBottom = getTopBottomPromptText(lines);
  if (topBottom.includes('信箱已滿') || topBottom.includes('對方信箱已滿')) {
    return '對方信箱已滿，無法寄出';
  }
  if (
    topBottom.includes('無此使用者') ||
    topBottom.includes('查無此人') ||
    bottom.includes('這裡沒有這個人')
  ) {
    return '找不到收件人，無法寄出';
  }
  if (topBottom.includes('拒絕') || topBottom.includes('拒收') || topBottom.includes('壞人名單')) {
    return '對方目前拒收站內信';
  }
  if (
    topBottom.includes('無法寄信') ||
    topBottom.includes('無法寄出') ||
    topBottom.includes('寄信失敗')
  ) {
    return '無法寄出站內信，請稍後再試';
  }
  if (topBottom.includes('字數不足') || topBottom.includes('行數不足')) {
    return '信件內容過短，無法寄出';
  }
  if (
    topBottom.includes('空間不足') ||
    topBottom.includes('寫入失敗') ||
    topBottom.includes('無法寫入')
  ) {
    return '系統空間不足或無法寫入，寄信失敗';
  }
  if (bottom.includes('沒有權限') || bottom.includes('權限不足') || bottom.includes('未達')) {
    return '目前帳號權限不足，無法寄出站內信';
  }
  const masked = Array.from({ length: 24 }, (_, i) => (i <= 2 || i >= 21 ? (lines[i] ?? '') : ''));
  const restriction = detectBbsRestriction(masked);
  if (restriction) {
    return restriction === 'RATE_LIMIT' ? '寄信過於頻繁，請稍後再試' : restriction;
  }
  return null;
}

const VEDIT_CAPTION_RE = /編輯\s*(?:文章|Markdown)/;
const VEDIT_MODE_BOX_RE = /[║│]\s*(?:插入|取代)\s*[│|]/;
const VEDIT_POS_RE = /\d+\s*:\s*\d+\s*$/;

const ARTICLE_VIEWER_PAGE_RE = /瀏覽\s+第\s+(\d+)(?:~(\d+))?\s*\/\s*(\d+)\s*頁/;
const ARTICLE_VIEWER_SHORT_PAGE_RE = /瀏覽\s+第\s+(\d+)\s*頁\s*\(\s*(\d+)\s*%\s*\)/;
const ARTICLE_VIEWER_OLD_PAGE_RE = /瀏覽\s+P\.(\d+)(?:\s*\(\s*(\d+)\s*%\s*\))?/;
const ARTICLE_VIEWER_LINES_RE = /目前顯示\s*[:：]\s*第\s*(\d+)\s*~\s*(\d+)\s*行/;
const ARTICLE_VIEWER_PCT_RE = /\(\s*(\d+)\s*%\s*\)/;

function hasArticleReaderChrome(lines: string[]): boolean {
  const row23 = lines[23] ?? '';
  if (ARTICLE_VIEWER_PAGE_RE.test(row23)) return true;
  if (
    ARTICLE_VIEWER_LINES_RE.test(row23) &&
    (row23.includes('(←)離開') || row23.includes('離開') || row23.includes('瀏覽'))
  ) {
    return true;
  }
  if (
    ARTICLE_VIEWER_SHORT_PAGE_RE.test(row23) &&
    (row23.includes('目前顯示') || row23.includes('離開') || row23.includes('結束'))
  ) {
    return true;
  }
  if (
    ARTICLE_VIEWER_OLD_PAGE_RE.test(row23) &&
    (row23.includes('結束') || row23.includes('游標移動') || row23.includes('離開'))
  ) {
    return true;
  }
  return false;
}

function hasVeditStatusBar(lines: string[]): boolean {
  const row23 = lines[23] ?? '';
  if (!row23) return false;
  if (VEDIT_MODE_BOX_RE.test(row23)) return true;
  if (
    VEDIT_CAPTION_RE.test(row23) &&
    (row23.includes('║') ||
      row23.includes('│') ||
      row23.includes('^X') ||
      row23.includes('Ctrl-X') ||
      row23.includes('輔助說明') ||
      row23.includes('游標移動') ||
      row23.includes('插入') ||
      row23.includes('取代'))
  ) {
    return true;
  }
  if (row23.includes('輔助說明') && row23.includes('游標移動')) return true;
  if (
    (row23.includes('^X') || row23.includes('Ctrl-X')) &&
    (VEDIT_POS_RE.test(row23) || row23.includes('插入') || row23.includes('取代'))
  ) {
    return true;
  }
  return false;
}

export function isMainMenuScreen(lines: string[]): boolean {
  if (
    hasBoardListChrome(lines) ||
    hasArticleReaderChrome(lines) ||
    hasVeditStatusBar(lines) ||
    isMailInboxScreen(lines)
  ) {
    return false;
  }
  const line0 = lines[0] ?? '';
  if (/^\s*作者\s*[:：]/.test(line0)) {
    return false;
  }
  const footer = lines[23] ?? '';
  const full = lines.join('\n');
  const hasFav = full.includes('(F)avorite');
  const hasMail = full.includes('(M)ail');
  const hasGoodbye = full.includes('離開，再見') || full.includes('(G)oodbye');
  const hasMainFooter =
    footer.includes('主選單') ||
    footer.includes('主功能表') ||
    footer.includes('呼叫器') ||
    /線上\s*\d+\s*人/.test(footer);
  if (line0.includes('【主功能表】')) {
    return hasMainFooter || hasFav || hasMail || hasGoodbye;
  }
  return hasFav && (hasMail || hasGoodbye);
}

/**
 * Returns true when rows 0..2 display PTT's board list chrome (column header or board-bar),
 * meaning rows 3..22 contain user article titles even if row 23 is overwritten by `vmsg()`
 * or an interactive prompt like `搜尋文章代碼(AID):`.
 */
export function hasBoardListChrome(lines: string[]): boolean {
  const line0 = lines[0] ?? '';
  const line1 = lines[1] ?? '';
  const line2 = lines[2] ?? '';
  if (
    line0.includes('【郵件選單】') ||
    MAIL_INBOX_TITLE_COL_RE.test(line2) ||
    MAIL_COMPOSE_HEADER_RE.test(line0)
  ) {
    return false;
  }
  const hasColHeader =
    line2.includes('編號') &&
    (line2.includes('作  者') || line2.includes('作者')) &&
    (line2.includes('標  題') || line2.includes('標題'));
  return (
    hasColHeader ||
    line0.includes('【板主:') ||
    line1.includes('看板資訊/設定') ||
    line1.includes('看板設定')
  );
}

export function hasBoardListFooter(lines: string[]): boolean {
  const footer = lines[23] ?? '';
  if (
    footer.trimStart().startsWith('◆') ||
    /\[[yY]\/[nN]\]/.test(footer) ||
    /(?:^|\s)留言\s+\d+\/\d+\b/.test(footer) ||
    footer.includes('文章資訊') ||
    footer.includes('您覺得這篇') ||
    footer.includes('取消評分') ||
    footer.includes('評分明細') ||
    footer.includes('此文章尚無評分紀錄') ||
    footer.includes('禁止評分') ||
    footer.includes('未開放評分') ||
    footer.includes('無法評分') ||
    footer.includes('評分失敗') ||
    footer.includes('單獨評分') ||
    footer.includes('已評分過') ||
    footer.includes('確定[y/N]') ||
    footer.includes('確定[Y/n]') ||
    footer.includes('確定要送出嗎') ||
    footer.includes('任意鍵') ||
    EDIT_CHOICE_PROMPT_RE.test(footer) ||
    PUSH_OR_COMMENT_INPUT_ROW_RE.test(footer)
  ) {
    return false;
  }
  return (
    footer.includes('文章選讀') ||
    footer.includes('文章列表') ||
    footer.includes('系列文章') ||
    footer.includes('相關主題') ||
    footer.includes('進板') ||
    footer.includes('評分') ||
    footer.includes('找作者') ||
    footer.includes('發表')
  );
}

/**
 * Matches both classic and 2026 ptt/pttbbs board list screens using header (0..2) and footer (23).
 * Excludes interactive row-22 overlays (such as `T` edit-title input/confirm prompts) that draw
 * over row 22 while leaving row 23's board footer visible.
 */
export function isBoardListScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines)) return false;
  if (isArticleReaderScreen(lines)) return false;
  if (isEditTitlePrompt(lines) || isEditTitleConfirmPrompt(lines)) return false;
  const line0 = lines[0] ?? '';
  const line1 = lines[1] ?? '';
  const line2 = lines[2] ?? '';
  const header = `${line0}\n${line1}\n${line2}`;
  const footer = lines[23] ?? '';

  // Exclude PSB / form screens whose title bar also contains `看板《...》`
  if (
    line0.includes('文章評分明細') ||
    line0.includes('我的留言') ||
    line0.includes('修改留言') ||
    line0.includes('刪除文章') ||
    line0.includes('移除文章')
  ) {
    return false;
  }

  // Exclude Nest comment/confirm/discard prompt overlays drawn above or over row 23
  if (
    lines.slice(16, 24).some((l) => NEW_COMMENT_SINGLE_LINE_RE.test(l)) ||
    lines.some((l) => NEW_COMMENT_MULTILINE_RE.test(l)) ||
    lines
      .slice(20, 24)
      .some(
        (l) =>
          NEW_COMMENT_SINGLE_LINE_SUBMIT_CONFIRM_RE.test(l) ||
          NEW_COMMENT_DISCARD_CONFIRM_RE.test(l),
      ) ||
    NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE.test(footer) ||
    NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE.test(lines[22] ?? '')
  ) {
    return false;
  }

  const hasHeader = hasBoardListChrome(lines) || header.includes('看板《');
  return hasHeader && hasBoardListFooter(lines);
}

export interface ArticleViewerPageInfo {
  currentPage: number;
  totalPages: number;
  percent: number;
  startLine?: number;
  endLine?: number;
}

/**
 * Matches PTT `more.c` article viewer status bar strictly on row 23
 * (e.g. `瀏覽 第 3/3 頁 (100%) 目前顯示: 第 33~55 行 (y)回應(X%)推文(h)說明(←)離開`).
 * Inspects only row 23 so article titles on rows 3..22 can never false-match.
 */
export function isArticleReaderScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines)) return false;
  return hasArticleReaderChrome(lines);
}

/**
 * Parses page/percent/line-range info from row 23 of PTT's `more.c` article viewer
 * (e.g. `瀏覽 第 3/3 頁 (100%) 目前顯示: 第 33~55 行`).
 */
export function parseArticleViewerPageInfo(lines: string[]): ArticleViewerPageInfo | null {
  if (isMainMenuScreen(lines)) return null;
  const row23 = lines[23] ?? '';
  const pageMatch = ARTICLE_VIEWER_PAGE_RE.exec(row23);
  const shortPageMatch = pageMatch ? null : ARTICLE_VIEWER_SHORT_PAGE_RE.exec(row23);
  const oldPageMatch = pageMatch || shortPageMatch ? null : ARTICLE_VIEWER_OLD_PAGE_RE.exec(row23);
  const linesMatch = ARTICLE_VIEWER_LINES_RE.exec(row23);
  if (!pageMatch && !shortPageMatch && !(oldPageMatch && oldPageMatch[2]) && !linesMatch) {
    return null;
  }

  const pctMatch = ARTICLE_VIEWER_PCT_RE.exec(row23);
  const startLine = linesMatch ? parseInt(linesMatch[1], 10) : undefined;
  const endLine = linesMatch ? parseInt(linesMatch[2], 10) : undefined;

  let currentPage: number;
  let totalPages: number;
  if (pageMatch) {
    currentPage = parseInt(pageMatch[2] ?? pageMatch[1], 10);
    totalPages = parseInt(pageMatch[3], 10);
  } else if (shortPageMatch) {
    currentPage = parseInt(shortPageMatch[1], 10);
    const shortPct = parseInt(shortPageMatch[2], 10);
    totalPages = shortPct >= 100 ? currentPage : currentPage + 1;
  } else if (oldPageMatch && oldPageMatch[2]) {
    currentPage = parseInt(oldPageMatch[1], 10);
    const oldPct = parseInt(oldPageMatch[2], 10);
    totalPages = oldPct >= 100 ? currentPage : currentPage + 1;
  } else {
    currentPage = endLine !== undefined && startLine !== undefined && startLine > 1
      ? Math.max(2, Math.ceil(endLine / 23))
      : 1;
    totalPages = currentPage;
  }

  if (!Number.isFinite(currentPage) || !Number.isFinite(totalPages) || totalPages <= 0) {
    return null;
  }

  const percent = pctMatch
    ? parseInt(pctMatch[1], 10)
    : Math.min(100, Math.round((currentPage / totalPages) * 100));

  return {
    currentPage,
    totalPages,
    percent: Number.isFinite(percent) ? percent : 0,
    ...(startLine !== undefined && Number.isFinite(startLine) ? { startLine } : {}),
    ...(endLine !== undefined && Number.isFinite(endLine) ? { endLine } : {}),
  };
}

/** Matches multi-page pttbbs `more_doc()` pagers strictly on row 23 (never board titles). */
export function isPagerScreen(lines: string[]): boolean {
  if (hasBoardListChrome(lines) || hasMailListChrome(lines)) return false;
  const row23 = lines[23] ?? '';
  return row23.includes('瀏覽') && row23.includes('頁');
}

/** Matches the `發表文章於【 ... 】` header inside post/reply form screens (rows 18..21). */
export function isPostFormScreen(lines: string[]): boolean {
  if (isBoardListScreen(lines) || isMainMenuScreen(lines)) return false;
  return lines.slice(18, 22).join('\n').includes('發表文章於【');
}

/** Matches the post category line (`種類：1.閒聊 ...`) strictly on bottom rows 19..22. */
export function isPostCategoryPrompt(lines: string[]): boolean {
  const area = lines.slice(19, 23).join('\n');
  return area.includes('種類：') || area.includes('種類:') || area.includes('或不選)');
}

/** Matches the post/reply title input prompt strictly on rows 19..23 (never `原標題:` or board rules). */
export function isPostTitlePrompt(lines: string[]): boolean {
  return lines.slice(19, 24).some((line) => /^\s*(?:新)?標\s*題\s*[:：]/.test(line));
}

/**
 * Returns the anchored reply destination prompt line on rows 21..23:
 * - `▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F]`
 * - `▲ 回應至 (M)作者信箱 (Q)取消？[M]`
 * - `▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q]` (`mbbsd/bbs.c:1429` when `!CheckPostRestriction`)
 * Ignores board list rows & main menu.
 */
export function findReplyDestPromptLine(lines: string[]): string | null {
  if (hasMailListChrome(lines) || isMainMenuScreen(lines)) return null;
  for (const line of lines.slice(21, 24)) {
    if (BOARD_LIST_ROW_PREFIX_RE.test(line)) continue;
    if (/^\s*(?:[▲◆►]\s*)?(?:無法回應至看板[。.\s]*(?:改)?)?回應至\s*\(/.test(line)) {
      return line;
    }
  }
  return null;
}

/** Matches reply destination prompt (`回應至 (F)看板 ...`) on bottom rows 21..23. */
export function isReplyDestPrompt(lines: string[]): boolean {
  return findReplyDestPromptLine(lines) !== null;
}

/** Matches `採用原標題[Y/n]?` on reply form rows 19..23 (never board article titles). */
export function isReplyAdoptTitlePrompt(lines: string[]): boolean {
  if (!isPostFormScreen(lines)) return false;
  return lines.slice(19, 24).join('\n').includes('採用原標題');
}

/** Matches `請問要引用原文嗎` on reply form rows 19..23 (never board article titles). */
export function isReplyQuotePrompt(lines: string[]): boolean {
  if (isBoardListScreen(lines) || hasBoardListChrome(lines) || isMainMenuScreen(lines)) {
    return false;
  }
  return lines
    .slice(19, 24)
    .some((line) => /^\s*(?:[▲◆►]\s*)?(?:請問要)?引用原文/.test(line));
}

export function isEditorScreen(lines: string[]): boolean {
  if (
    isMainMenuScreen(lines) ||
    hasBoardListChrome(lines) ||
    hasArticleReaderChrome(lines) ||
    isFavoritesScreen(lines)
  ) {
    return false;
  }
  const row22 = lines[22] ?? '';
  const row23 = lines[23] ?? '';
  // Never false-match Nest comment vtextarea (`^X送出`), edit-choice, my-comments, or vote-details screens
  if (
    /(?:^|\s)留言\s+\d+\/\d+\b/.test(row23) ||
    lines.slice(16, 24).some((l) => NEW_COMMENT_SINGLE_LINE_RE.test(l)) ||
    NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE.test(row23) ||
    NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE.test(row22) ||
    lines.slice(20, 24).some((l) => NEW_COMMENT_SINGLE_LINE_SUBMIT_CONFIRM_RE.test(l)) ||
    EDIT_CHOICE_PROMPT_RE.test(row23)
  ) {
    return false;
  }
  const topHeader = `${lines[0] ?? ''}\n${lines[1] ?? ''}`;
  const colBar = `${lines[1] ?? ''}\n${lines[2] ?? ''}\n${lines[3] ?? ''}`;
  if (
    topHeader.includes('文章評分明細') ||
    ((topHeader.includes('我的留言') ||
      topHeader.includes('修改留言') ||
      topHeader.includes('我的推文') ||
      topHeader.includes('修改推文')) &&
      (colBar.includes('樓 層') || colBar.includes('樓層')))
  ) {
    return false;
  }
  // Match strictly on vedit's row-23 status bar (never row 22 or row 0, which hold user content)
  return hasVeditStatusBar(lines);
}

const NEW_COMMENT_SINGLE_LINE_RE =
  /^\s*(?:◆\s*)?(?:請輸入(?:留言|推文)\s*\(Tab\/Ctrl-I\s*改為多行\)|請編輯(?:留言|推文)內容\s*\(Tab\/Ctrl-I)/;

const NEW_COMMENT_MULTILINE_RE =
  /^\s*(?:◆\s*)?請(?:輸入|編輯)(?:留言|推文)(?:內容)?\s*\(Enter換行/;

const NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE =
  /^\s*(?:◆\s*)?確定要送出嗎[?？]\s*\(Y\/S\)送出/;

const NEW_COMMENT_SINGLE_LINE_SUBMIT_CONFIRM_RE =
  /^\s*(?:◆\s*)?確定要送出嗎[？?]\s*\[y\/N\]/;

const NEW_COMMENT_DISCARD_CONFIRM_RE =
  /^\s*(?:◆\s*)?確定要放棄嗎[？?]\s*\[y\/N\]/;

const EDIT_CHOICE_PROMPT_RE =
  /編輯\s*[:：]\s*\[1\]\s*文章內文\s*\[2\]\s*我的(?:留言|推文)/;

const PUSH_OR_COMMENT_INPUT_ROW_RE =
  /^\s*(?:[推噓→]\s*)?[A-Za-z0-9_]{2,16}\s*[:：]/;

/**
 * Matches an echoed classic push or Nest single-line comment input/confirm row
 * (e.g. `推 user: ...` or `user: ...`) so user-typed `任意鍵` or `留言已修改`
 * echoed on row 23 is never mistaken for a server `vmsg()` banner.
 */
export function isPushOrCommentInputRow(line: string): boolean {
  return PUSH_OR_COMMENT_INPUT_ROW_RE.test(line);
}

const DELETE_MY_COMMENT_CONFIRM_RE =
  /確定要刪除此(?:留言|推文)嗎/;

/**
 * Matches pttbbs `CONFIG_NEST` single-line entry prompt (`vta_line`):
 * `請輸入留言 (Tab/Ctrl-I 改為多行)` or `請編輯留言內容 (Tab/Ctrl-I 改為多行)`.
 * Strictly anchored at line start on bottom rows (16..23) so article titles can never false-match.
 */
export function isNewCommentSingleLinePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  return lines.slice(16, 24).some((line) => NEW_COMMENT_SINGLE_LINE_RE.test(line));
}

/**
 * Matches pttbbs `CONFIG_NEST` multiline editor prompt (`vtextarea`):
 * `請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)` or `請編輯留言內容 (Enter換行...)`.
 * Strictly anchored at line start so board list article titles can never false-match.
 */
export function isNewCommentMultilinePrompt(lines: string[]): boolean {
  if (
    isMainMenuScreen(lines) ||
    hasArticleReaderChrome(lines) ||
    hasVeditStatusBar(lines) ||
    isBoardListScreen(lines) ||
    (hasBoardListChrome(lines) && hasBoardListFooter(lines))
  ) {
    return false;
  }
  return lines.some((line) => NEW_COMMENT_MULTILINE_RE.test(line));
}

/** Returns true when a `CONFIG_NEST` single-line comment input prompt has an empty editable value. */
export function isNewCommentSingleLineEditorEmpty(lines: readonly string[]): boolean {
  const headerOffset = lines
    .slice(16, 23)
    .findIndex((line) => NEW_COMMENT_SINGLE_LINE_RE.test(line));
  if (headerOffset < 0) return false;
  const inputRow = lines[16 + headerOffset + 1] ?? '';
  const m = /^\s*(?:[推噓→]\s*)?[A-Za-z0-9_]{2,16}\s*[:：](.*)$/.exec(inputRow);
  if (m) {
    return m[1].trim() === '';
  }
  return inputRow.trim() === '';
}

function isVtextareaBlankRuleCell(cell: ScreenCell): boolean {
  // mbbsd/vtuikit.c:1758,1981-1984 renders unused vtextarea columns as '_' using
  // VCLR_TEXTAREA_BLANK = ANSI_COLOR(0;1;30) (fg=0, bg=0, bold=true, reverse=false),
  // distinct from user text inside VCLR_INPUT_FIELD = ANSI_COLOR(0;7).
  return cell.char === '_' && cell.fg === 0 && cell.bg === 0 && cell.bold && !cell.reverse;
}

/**
 * Returns true when a `CONFIG_NEST` `vtextarea` multiline comment editor currently displays no
 * user-entered text on any editable line strictly between its header row and row 23 footer.
 * Ignores optional row-0 `line_prefix` and `vta_draw`'s `VCLR_TEXTAREA_BLANK` underscore rules.
 */
export function isNewCommentMultilineEditorEmpty(
  lines: readonly string[],
  rows?: readonly (readonly ScreenCell[])[],
): boolean {
  const headerIdx = lines.findIndex((line) => NEW_COMMENT_MULTILINE_RE.test(line));
  if (headerIdx < 0) return false;
  for (let r = headerIdx + 1; r <= 22; r++) {
    const line = lines[r] ?? '';
    const prefixMatch = r === headerIdx + 1 ? PUSH_OR_COMMENT_INPUT_ROW_RE.exec(line) : null;
    const cellRow = rows?.[r];
    if (cellRow) {
      const visible = cellRow.filter((cell) => cell.width !== 0);
      let startIdx = 0;
      if (prefixMatch) {
        // Only treat leading `word:` as a `line_prefix` when none of its non-space cells are
        // drawn in reverse video (`VCLR_INPUT_FIELD`), so user-typed `TODO:`/`Re:` in
        // prefix-less `editMyComment` is never mistaken for an empty editor.
        const prefixLen = prefixMatch[0].length;
        const hasReverseCell = visible
          .slice(0, prefixLen)
          .some((cell) => cell.char !== ' ' && cell.char !== '\0' && cell.char !== '' && cell.reverse);
        if (!hasReverseCell) {
          startIdx = prefixLen;
        }
      }
      for (let i = startIdx; i < visible.length; i++) {
        const cell = visible[i];
        if (cell.char === ' ' || cell.char === '\0' || cell.char === '') continue;
        if (isVtextareaBlankRuleCell(cell)) continue;
        return false;
      }
      continue;
    }
    const rest = (prefixMatch ? line.slice(prefixMatch[0].length) : line).trim();
    if (rest !== '' && !/^_+$/.test(rest)) {
      return false;
    }
  }
  return true;
}

/**
 * Matches pttbbs `vtextarea` Ctrl-X multiline submit confirmation (`vans`):
 * `確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: `.
 */
export function isNewCommentMultilineSubmitConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  const row22 = lines[22] ?? '';
  const row23 = lines[23] ?? '';
  return (
    NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE.test(row23) ||
    NEW_COMMENT_MULTILINE_SUBMIT_CONFIRM_RE.test(row22)
  );
}

/**
 * Matches pttbbs `vta_line` single-line submit confirmation (`vta_ask`):
 * `確定要送出嗎？[y/N]: `.
 */
export function isNewCommentSingleLineSubmitConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  return lines.slice(20, 24).some((line) => NEW_COMMENT_SINGLE_LINE_SUBMIT_CONFIRM_RE.test(line));
}

/** Matches either single-line (`確定要送出嗎？[y/N]`) or multiline (`確定要送出嗎? (Y/S)送出`) submit confirm. */
export function isNewCommentSubmitConfirmPrompt(lines: string[]): boolean {
  return (
    isNewCommentMultilineSubmitConfirmPrompt(lines) ||
    isNewCommentSingleLineSubmitConfirmPrompt(lines)
  );
}

/** Matches `vtextarea` Ctrl-C / Esc discard confirmation (`確定要放棄嗎？[y/N]: `). */
export function isNewCommentDiscardConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  return lines.slice(20, 24).some((line) => NEW_COMMENT_DISCARD_CONFIRM_RE.test(line));
}

/**
 * Matches pttbbs `UF_LEGACY_RECOMMEND` + `BRD_SCORE` prompt on `X`:
 * `您覺得這篇文章 1.值得推薦 [2.給它噓聲 ]3.只留言 [1]? `
 * Strictly excludes legacy `只加→註解` and independent `%` rating (`0.取消評分`).
 */
function hasPromptQuestionMark(text: string): boolean {
  return text.includes('?') || text.includes('？');
}

export function isLegacyCompatVotePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  const target = hasBoardListChrome(lines) ? (lines[23] ?? '') : getBottomPromptText(lines);
  return (
    hasPromptQuestionMark(target) &&
    target.includes('您覺得這篇文章') &&
    target.includes('3.只留言') &&
    !target.includes('只加→註解') &&
    !target.includes('0.取消評分')
  );
}

/**
 * Matches pttbbs independent `%` rating prompt (`vote_post_prompt`):
 * `您覺得這篇文章 1.值得推薦(推) [2.不喜歡(噓) ]0.取消評分 [V.評分明細 ][1]? `
 */
export function isIndependentRatingPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  const target = hasBoardListChrome(lines) ? (lines[23] ?? '') : getBottomPromptText(lines);
  return (
    hasPromptQuestionMark(target) &&
    target.includes('您覺得這篇文章') &&
    (target.includes('0.取消評分') || target.includes('值得推薦(推)'))
  );
}

/**
 * Matches classic PTT1 (`!CONFIG_RATING`) push-type prompt on `X`:
 * `您覺得這篇文章 1.值得推薦 [2.給它噓聲 ]3.只加→註解 [1]?`
 */
export function isLegacyPushTypePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if (isLegacyCompatVotePrompt(lines) || isIndependentRatingPrompt(lines)) return false;
  const target = hasBoardListChrome(lines) ? (lines[23] ?? '') : getBottomPromptText(lines);
  return (
    hasPromptQuestionMark(target) &&
    target.includes('您覺得這篇') &&
    (target.includes('只加→註解') ||
      target.includes('給它噓聲') ||
      target.includes('值得推薦'))
  );
}

/**
 * Matches pttbbs `edit_post()` disambiguation prompt when article author also has own comments:
 * `編輯: [1] 文章內文 [2] 我的留言 [q] 取消: `
 */
export function isEditChoicePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  const target = hasBoardListChrome(lines) ? (lines[23] ?? '') : getBottomPromptText(lines);
  return EDIT_CHOICE_PROMPT_RE.test(target);
}

/** Matches `確定要刪除此留言嗎？[y/N]` inside `psb_comment_editor` (`我的留言`). */
export function isDeleteMyCommentConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  const target = hasBoardListChrome(lines) ? (lines[23] ?? '') : getBottomPromptText(lines);
  return DELETE_MY_COMMENT_CONFIRM_RE.test(target);
}

/**
 * Matches pttbbs `psb_comment_editor` (`我的留言` / `修改留言`) screen:
 * header contains `我的留言` / `修改留言` (or `推文` variant) AND column bar contains `樓 層` / `樓層`.
 */
export function isMyCommentsListScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if ((lines[23] ?? '').trimStart().startsWith('◆')) return false;
  if (
    isNewCommentSingleLinePrompt(lines) ||
    isNewCommentMultilinePrompt(lines) ||
    isNewCommentSubmitConfirmPrompt(lines) ||
    isDeleteMyCommentConfirmPrompt(lines)
  ) {
    return false;
  }
  const topHeader = `${lines[0] ?? ''}\n${lines[1] ?? ''}`;
  const colBar = `${lines[1] ?? ''}\n${lines[2] ?? ''}\n${lines[3] ?? ''}`;
  const hasHeader =
    topHeader.includes('我的留言') ||
    topHeader.includes('修改留言') ||
    topHeader.includes('我的推文') ||
    topHeader.includes('修改推文');
  const hasColBar = colBar.includes('樓 層') || colBar.includes('樓層');
  return hasHeader && hasColBar;
}

/**
 * Matches pttbbs `view_post_votes` PSB screen (`文章評分明細`).
 */
export function isVoteDetailsScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if ((lines[23] ?? '').trimStart().startsWith('◆')) return false;
  const topHeader = `${lines[0] ?? ''}\n${lines[1] ?? ''}\n${lines[2] ?? ''}`;
  return topHeader.includes('文章評分明細');
}

const BOARD_CONFIG_NAME_DELIMITED_RE = /名稱\s*[:：]\s*([A-Za-z0-9._-]+)[^\S\r\n]+\S/;
const BOARD_CONFIG_SHOW_IP_RE =
  /^\s*(?:\d{1,2}\.\s+)?(?:\([A-Za-z]\)\s*)?推文時記錄來源\s*IP\s+(不會記錄|自動記錄)(?:\s|$)/;
const BOARD_CONFIG_ALIGN_RE =
  /^\s*(?:\d{1,2}\.\s+)?(?:\([A-Za-z]\)\s*)?推文開頭自動對齊\s+(不用對齊|對齊)(?:\s|$)/;
const BOARD_CONFIG_POST_COMMENT_RE =
  /^\s*(?:\d{1,2}\.\s+)?(?:\([A-Za-z]\)\s*)?冷靜模式\s+(未設定|已設為冷靜模式)(?:\s|$)/;

function hasBoardConfigHeader(lines: string[]): boolean {
  if (
    isMainMenuScreen(lines) ||
    isBoardListScreen(lines) ||
    isMailInboxScreen(lines) ||
    hasBoardListChrome(lines) ||
    hasBoardListFooter(lines) ||
    hasMailListChrome(lines) ||
    hasArticleReaderChrome(lines) ||
    isPagerScreen(lines) ||
    isEditorScreen(lines)
  ) {
    return false;
  }
  const topHeader = `${lines[0] ?? ''}\n${lines[1] ?? ''}\n${lines[2] ?? ''}`;
  return (
    (topHeader.includes('看板設定') || topHeader.includes('看板資訊')) &&
    (topHeader.includes('名稱') || topHeader.includes('板主'))
  );
}

/**
 * Matches `ptt/pttbbs` `b_config` (`i` key in board list: `看板設定與管理` / `看板資訊`),
 * readable by both moderators and regular users in read-only mode.
 */
export function isBoardConfigScreen(lines: string[], expectedBoard?: string): boolean {
  if (!hasBoardConfigHeader(lines)) return false;
  if ((lines[23] ?? '').trimStart().startsWith('◆')) return false;
  const want = expectedBoard?.trim().toLowerCase();
  if (want) {
    // Require `名稱: <board>` followed by same-line trailing content (e.g. `板主:`) so
    // a missing header or mid-token TCP split (`名稱: Test` before `Classic`) never matches.
    let matchedBoard: string | null = null;
    for (let r = 0; r <= 2; r++) {
      const match = BOARD_CONFIG_NAME_DELIMITED_RE.exec(lines[r] ?? '');
      if (match) {
        matchedBoard = match[1].toLowerCase();
        break;
      }
    }
    if (matchedBoard !== want) {
      return false;
    }
  }
  return true;
}

/**
 * Parses `BRD_COMMENT_SHOWIP` (`推文時記錄來源 IP`) and `BRD_ALIGNEDCMT` (`推文開頭自動對齊`)
 * from `b_config` (`mbbsd/board.c:1238-1239, 1607`). Uses start-anchored patterns so stale
 * board-list article titles during differential redraws cannot spoof flags, and returns `null`
 * until BOTH values appear so split TCP packets never cache partial flags.
 */
export function parseBoardPushAttrs(
  lines: string[],
  expectedBoard?: string,
): BoardPushAttrs | null {
  if (!isBoardConfigScreen(lines, expectedBoard)) return null;
  let showIp: boolean | null = null;
  let aligned: boolean | null = null;
  for (let r = 2; r <= 22; r++) {
    const row = lines[r] ?? '';
    if (!row) continue;
    if (showIp === null) {
      const ipMatch = BOARD_CONFIG_SHOW_IP_RE.exec(row);
      if (ipMatch) {
        showIp = ipMatch[1] === '自動記錄';
      }
    }
    if (aligned === null) {
      const alignMatch = BOARD_CONFIG_ALIGN_RE.exec(row);
      if (alignMatch) {
        aligned = alignMatch[1] === '對齊';
      }
    }
    if (showIp !== null && aligned !== null) {
      return { showIp, aligned };
    }
  }
  return null;
}

/**
 * Returns true once `b_config` has rendered an item strictly after `BRD_COMMENT_SHOWIP` /
 * `BRD_ALIGNEDCMT` (`mbbsd/board.c:1247`, e.g. `冷靜模式`), allowing `CONFIG_NEST` boards
 * that omit the legacy push-width flags to exit the probe immediately without timing out.
 */
export function hasBoardConfigPostCommentMarker(lines: string[], expectedBoard?: string): boolean {
  if (!isBoardConfigScreen(lines, expectedBoard)) return false;
  for (let r = 2; r <= 22; r++) {
    if (BOARD_CONFIG_POST_COMMENT_RE.test(lines[r] ?? '')) {
      return true;
    }
  }
  return false;
}

const CLASSIC_PUSH_CONFIRM_PREFIX_RE = /^\s*[推噓→]\s+[A-Za-z0-9_]+\s*[:：] /;
const CLASSIC_PUSH_CONFIRM_TEXT_RE =
  /^\s*[推噓→]\s+[A-Za-z0-9_]+\s*[:：] ([^\r\n]*)\s*確定\[[yY]\/[nN]\][:：?？]\s*$/;

function getClassicPushConfirmTarget(lines: string[]): string {
  const line23 = lines[23] ?? '';
  return hasBoardListChrome(lines) || hasMailListChrome(lines) || line23.includes('確定')
    ? line23
    : (lines[22] ?? '');
}

/**
 * Extracts the echoed classic push payload (with trailing `%-*s` reverse-video padding removed,
 * leading payload spaces preserved) from `mbbsd/bbs.c:3202`'s confirmation row before sending `y`.
 * Requires trailing prompt punctuation (`:` / `?`) at EOL so split-packet literal `確定[y/N]`
 * inside user text cannot match prematurely. Returns `null` for non-classic/unrecognized prompts.
 */
export function extractClassicPushConfirmText(lines: string[]): string | null {
  if (!isPushConfirmPrompt(lines) || isNewCommentSubmitConfirmPrompt(lines)) return null;
  const target = getClassicPushConfirmTarget(lines);
  const match = CLASSIC_PUSH_CONFIRM_TEXT_RE.exec(target);
  if (!match) return null;
  return match[1].trimEnd();
}

/**
 * Returns true when `lines` looks like a classic push confirm row (`[推噓→] <id>: ...`) that
 * matched `isPushConfirmPrompt` (e.g. split before trailing `:`/`?` or containing literal
 * `確定[y/N]` inside user text) but has not yet received the EOL `確定[y/N]:`/`?` terminator
 * required by `extractClassicPushConfirmText`. Shares the exact prefix and target-row contract
 * with `extractClassicPushConfirmText` so complete non-matching rows never stall waiting.
 */
export function isIncompleteClassicPushConfirm(lines: string[]): boolean {
  if (!isPushConfirmPrompt(lines) || isNewCommentSubmitConfirmPrompt(lines)) return false;
  const target = getClassicPushConfirmTarget(lines);
  if (!CLASSIC_PUSH_CONFIRM_PREFIX_RE.test(target)) return false;
  return extractClassicPushConfirmText(lines) === null;
}

function clipLikeVgetstring(text: string, capCols: number): string {
  let out = '';
  let cols = 0;
  for (const ch of text) {
    const w = (ch.codePointAt(0) ?? 0) <= 0x7f ? 1 : 2;
    if (cols + w > capCols) continue;
    out += ch;
    cols += w;
  }
  return out.trimEnd();
}

/**
 * Detects whether `mbbsd` `getdata()` -> `vgetstring_sz()` truncated `expectedRaw` down to
 * `echoed`. Handles both strict tail prefix truncation and `vgetstring_sz`'s `bell(); continue;`
 * skip-wide-then-accept-ASCII behavior (e.g. 16 CJK + `中!x` at cap 33 echoes `<16 CJK>!`),
 * without flagging unrelated early-column dropped characters.
 */
export function isClassicPushConfirmTruncated(expectedRaw: string, echoed: string): boolean {
  const expected = expectedRaw.trimEnd();
  if (!expected || echoed.length >= expected.length) return false;
  const expectedCols = getBig5ByteLength(expected);
  const echoedCols = getBig5ByteLength(echoed);
  if (echoedCols >= expectedCols) return false;
  if (expected.startsWith(echoed)) return true;
  return clipLikeVgetstring(expected, echoedCols) === echoed;
}

export function isPushConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if (isNewCommentSubmitConfirmPrompt(lines)) return true;
  const target =
    hasBoardListChrome(lines) || hasMailListChrome(lines)
      ? (lines[23] ?? '')
      : getBottomPromptText(lines);
  return (
    target.includes('確定[y/N]') ||
    target.includes('確定[Y/n]') ||
    target.includes('確定要送出嗎')
  );
}

export function isPushTextInputPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if (
    isNewCommentSingleLinePrompt(lines) ||
    isNewCommentMultilinePrompt(lines) ||
    isNewCommentSubmitConfirmPrompt(lines) ||
    isLegacyCompatVotePrompt(lines) ||
    isIndependentRatingPrompt(lines) ||
    isLegacyPushTypePrompt(lines) ||
    isPushConfirmPrompt(lines) ||
    Boolean(detectBbsRestriction(lines))
  ) {
    return false;
  }
  const line23 = lines[23] ?? '';
  const line22 = lines[22] ?? '';
  const check = hasBoardListChrome(lines) ? line23 : `${line22}\n${line23}`;
  if (check.includes('您覺得這篇')) return false;
  // Require the actual `getdata()` prompt (`推/噓/→ <id>:`) rather than row-22 `時間太近, 使用 →`
  // alone, which `mbbsd/bbs.c` writes before `getdata()` draws row 23 and can arrive in an earlier
  // packet or linger during partial redraws.
  return /[推噓→]\s*[A-Za-z0-9_]+\s*[:：]/.test(check);
}

const MIN_COOLDOWN_SECONDS = 1;
const MAX_COOLDOWN_SECONDS = 600;

const COOLDOWN_SECONDS_PATTERNS: readonly RegExp[] = [
  /請再等\s*(\d+)\s*秒/,
  /再等\s*(\d+)\s*秒/,
  /冷卻[^\n]{0,16}?(\d+)\s*秒/,
  /間隔\s*(\d+)\s*秒/,
  /請(?:稍候|等待?)\s*(\d+)\s*秒/,
  /每\s*(\d+)\s*秒(?:只能|僅能|可)(?:推文|留言)/,
];

function matchCooldownSecondsInText(text: string): number | null {
  if (!text) return null;
  for (const re of COOLDOWN_SECONDS_PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const raw = parseInt(m[1], 10);
    if (Number.isFinite(raw)) {
      return Math.max(MIN_COOLDOWN_SECONDS, Math.min(MAX_COOLDOWN_SECONDS, raw));
    }
  }
  return null;
}

/**
 * Extracts PTT rate-limit cooldown countdown seconds from bottom prompt lines (rows 20..23)
 * or full-screen notice banners (ignoring article titles when board-list chrome is present).
 * Returns positive integer seconds clamped to `1..600`, or `null` if not specified.
 */
export function extractBbsCooldownSeconds(lines: string[]): number | null {
  if (!lines || lines.length === 0) return null;
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return null;

  const row23 = lines[23] ?? '';
  const row23Match = matchCooldownSecondsInText(row23);
  if (row23Match !== null) return row23Match;

  if (hasBoardListChrome(lines)) {
    // On board-list screens, rows 3..22 hold article titles (including pinned row 22);
    // only check row 22 when it is clearly not an article list row.
    const row22 = lines[22] ?? '';
    const looksLikeBoardArticleRow = BOARD_ROW_COOLDOWN_GUARD_RE.test(row22);
    if (!looksLikeBoardArticleRow) {
      return matchCooldownSecondsInText(row22);
    }
    return null;
  }

  const bottomArea = lines.slice(20, 24).join('\n');
  const bottomMatch = matchCooldownSecondsInText(bottomArea);
  if (bottomMatch !== null) return bottomMatch;

  if (hasArticleReaderChrome(lines) || hasVeditStatusBar(lines)) {
    return null;
  }

  return matchCooldownSecondsInText(lines.join('\n'));
}

/** `mbbsd/vtuikit.c:327-335` omits ` [按任意鍵繼續]` (15 cols) once `vgetx() > 64` (64 after trimming leading space). */
const VMSG_DIAMOND_NO_ANYKEY_MIN_COLS = 64;
const YES_NO_PROMPT_RE = /\[(?:[yY]\/[nN]|[nN]\/[yY])\]|\((?:[yY]\/[nN]|[nN]\/[yY])\)/;

function stripVmsgTrailingPrompt(text: string): string {
  return text
    .replace(/\[?\s*請?按?任意鍵.*$/, '')
    .trim()
    .replace(/^◆\s*/, '')
    .trim();
}

export function isIncompleteDiamondVmsg(line: string): boolean {
  const t = line.trim();
  return (
    (t === '◆' || t.startsWith('◆ ')) &&
    !t.includes('任意鍵') &&
    getBig5ByteLength(t) < VMSG_DIAMOND_NO_ANYKEY_MIN_COLS
  );
}

function extractColonReason(
  lines: readonly string[],
  pattern: RegExp,
): { label: string; reason: string } | 'INCOMPLETE' | null {
  for (const line of lines) {
    const m = pattern.exec(line);
    if (!m) continue;
    if (isIncompleteDiamondVmsg(line)) return 'INCOMPLETE';
    const label = m[1];
    const reason = m[2] ? stripVmsgTrailingPrompt(m[2]) : '';
    if (!reason && !line.includes('任意鍵')) return 'INCOMPLETE';
    return { label, reason };
  }
  return null;
}

/**
 * Matches interactive `vans()` `[y/N]` confirmation prompts inside `mbbsd/bbs.c` `comment()` and
 * `archive_agree()` that MinPtt must explicitly decline with `'n\r'` (NOT `' '`, which `vgets`
 * leaves stuck waiting for Enter) instead of silently force-posting or spending PttCoin.
 */
export function detectPushYesNoAbortPrompt(lines: string[]): string | null {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return null;
  const row23 = (lines[23] ?? '').trim();
  if (!row23 || isPushOrCommentInputRow(row23)) return null;
  if (!/\[[yY]\/[nN]\]/.test(row23)) return null;
  if (/要以管理身份強制(?:推文|留言|推薦)/.test(row23)) {
    const verb = row23.includes('留言') ? '留言' : '推文';
    return `此看板目前禁止${verb}（未以管理身份強制送出）`;
  }
  if (row23.includes('文章已封存') && row23.includes('要付') && row23.includes('確定嗎')) {
    return '此文章已封存且需付費，請改用終端機手動確認後再試';
  }
  return null;
}

/**
 * Detects real PTT posting/pushing/comment/rating restrictions without false-matching article titles.
 * Returns `'RATE_LIMIT'` for fast-push/comment cooldowns, a user-facing Traditional Chinese message
 * for permission/board restrictions, or `null` if no restriction is shown.
 */
export function detectBbsRestriction(lines: string[]): 'RATE_LIMIT' | string | null {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines) || hasVeditStatusBar(lines)) return null;
  // Interactive `vans()` prompts require `'n\r'`, not `' '` — handle via `detectPushYesNoAbortPrompt`,
  // and wait for `[y/N]` if a `vans()` prompt arrives split across TCP frames.
  if (detectPushYesNoAbortPrompt(lines)) return null;
  const rawRow23 = (lines[23] ?? '').trim();
  if (
    rawRow23 &&
    !isPushOrCommentInputRow(rawRow23) &&
    !rawRow23.startsWith('◆ ') &&
    !rawRow23.includes('任意鍵') &&
    (rawRow23.includes('要以管理身份強制') ||
      (rawRow23.includes('文章已封存') && rawRow23.includes('要付')))
  ) {
    return null;
  }
  const topHeader = `${lines[0] ?? ''}\n${lines[1] ?? ''}`;
  const colBar = `${lines[1] ?? ''}\n${lines[2] ?? ''}\n${lines[3] ?? ''}`;
  const hasMyCommentsChrome =
    (topHeader.includes('我的留言') ||
      topHeader.includes('修改留言') ||
      topHeader.includes('我的推文') ||
      topHeader.includes('修改推文')) &&
    (colBar.includes('樓 層') || colBar.includes('樓層'));
  const hasActiveCommentEditor =
    isNewCommentSingleLinePrompt(lines) || isNewCommentMultilinePrompt(lines);
  const isBoardOrReader =
    hasBoardListChrome(lines) ||
    hasBoardConfigHeader(lines) ||
    hasMailListChrome(lines) ||
    hasArticleReaderChrome(lines) ||
    isPagerScreen(lines) ||
    /^\s*(?:作者\s*(?:[:：]|\s+\S)|※\s*引述《|發信人\s*[:：])/.test(
      stripVeditAnsiEscapes(lines[0] ?? ''),
    ) ||
    isPostFormScreen(lines) ||
    hasMyCommentsChrome ||
    hasActiveCommentEditor;
  const rawBottomLines = isBoardOrReader
    ? [lines[23] ?? '']
    : [lines[22] ?? '', lines[23] ?? ''];
  // Skip echoed user push/comment input lines (`推 user: 太快了吧`, `→ user: 唯讀`) and echoed
  // post/reply title lines (`標題：...`) before ANY keyword checks so user-typed content never
  // triggers false restriction or rate-limit errors.
  const bottomLines = rawBottomLines.filter(
    (line) =>
      !PUSH_OR_COMMENT_INPUT_ROW_RE.test(line) &&
      !/^\s*(?:原|新)?標\s*題\s*[:：]/.test(line),
  );
  const bottom = bottomLines.join('\n');
  const full = lines.join('\n');

  // Exact official PTT full-screen `alert_screen` banners (`mbbsd/contentcheck.c:43,82,96`)
  const row0 = lines[0] ?? '';
  const row23 = lines[23] ?? '';
  if (
    !isBoardOrReader &&
    row23.includes('任意鍵') &&
    (row0.includes('【 內容檢查 】') || row0.includes('【 使用限制 】'))
  ) {
    const label = row0.includes('【 內容檢查 】') ? '內容檢查未送出' : '使用限制';
    const detail = lines
      .slice(2, 10)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('有問題的內容'));
    return detail ? `${label}：${detail}` : label;
  }

  // Exact official PTT error banners (never scan board-list titles or article-reader bodies)
  if (!isBoardOrReader && full.includes('無法發文: 未達看板要求權限')) {
    return '權限不足，尚未達本板發文門檻';
  }
  const mutedBottomLine = bottomLines.find((l) => l.includes('使用者不可發言'));
  if (mutedBottomLine && isIncompleteDiamondVmsg(mutedBottomLine)) return null;
  const mutedSource = mutedBottomLine ?? (!isBoardOrReader && full.includes('使用者不可發言') ? full : null);
  if (mutedSource) {
    const daysMatch = /使用者不可發言\s*[（(]\s*(尚有\s*\d+\s*天)\s*[)）]/.exec(mutedSource);
    return daysMatch
      ? `你目前無法在此看板發言（${daysMatch[1]}）`
      : '你目前無法在此看板發言（可能水桶中或未達發文資格）';
  }

  // All `pttbbs` `vmsg()` / `vmsgf()` banners write strictly to row 23 (`b_lines`); keep unanchored
  // `vmsg()` patterns scoped to row 23 so single-page `post.note` `pressanykey()` row-22 prose
  // cannot false-positive.
  const row23Ready =
    !PUSH_OR_COMMENT_INPUT_ROW_RE.test(row23) && !/^\s*(?:原|新)?標\s*題\s*[:：]/.test(row23)
      ? row23
      : '';
  const row23ReadyLines = row23Ready ? [row23Ready] : [];

  // Bottom prompt line (row 23 when board/reader/post-form chrome is visible, else 22..23) — never scan article titles!
  if (
    bottom.includes('禁止快速連續推文') ||
    row23Ready.includes('禁止短時間內大量推文') ||
    bottom.includes('系統禁止短時間內大量留言') ||
    bottom.includes('本文已過長, 禁止快速連續留言') ||
    bottom.includes('禁止快速連續留言') ||
    bottom.includes('太快了') ||
    (!isPushConfirmPrompt(lines) && matchCooldownSecondsInText(bottom) !== null)
  ) {
    return 'RATE_LIMIT';
  }
  // Defer all non-RATE_LIMIT checks while row 23 holds an incomplete `< 64`-col `◆ ` `vmsg()`
  // frame so mid-packet TCP splits never emit truncated text or wrong-precedence fallbacks
  // (e.g. ` ◆ 系統目前唯讀` matching generic `唯讀`, or row-22 text bleeding through).
  if (isIncompleteDiamondVmsg(row23)) return null;

  if (bottom.includes('抱歉, 禁止留言') || bottom.includes('抱歉，禁止留言')) {
    return '抱歉, 禁止留言';
  }
  const commentDenied = extractColonReason(bottomLines, /(無法留言)\s*[:：]\s*([^\r\n]*)/);
  if (commentDenied === 'INCOMPLETE') return null;
  if (commentDenied) {
    return commentDenied.reason ? `${commentDenied.label}：${commentDenied.reason}` : commentDenied.label;
  }
  // pttbbs mbbsd/bbs.c:2871 (`may_comment`) prints `vmsgf("無法" COMMENT_STR ": %s", reason)` where
  // `COMMENT_STR` is `"推文"` when `CONFIG_RATING` is off (classic PTT1), and 2025 `recommend()`
  // prints `無法推文: %s` (older builds may also use `無法推薦: %s`).
  const pushDenied = extractColonReason(row23ReadyLines, /(無法(?:推文|推薦))\s*[:：]\s*([^\r\n]*)/);
  if (pushDenied === 'INCOMPLETE') return null;
  if (pushDenied) {
    return pushDenied.reason ? `${pushDenied.label}：${pushDenied.reason}` : pushDenied.label;
  }
  // pttbbs mbbsd/bbs.c:1077 calls vmsgf("無法發文: %s", reason) on row 23 before clear(),
  // leaving board chrome visible on rows 0..2; `bottomLines` is strictly row 23 in that case.
  const postDenied = extractColonReason(bottomLines, /(無法發文)\s*[:：]\s*([^\r\n]*)/);
  if (postDenied === 'INCOMPLETE') return null;
  if (postDenied) {
    if (postDenied.reason === '未達看板要求權限') {
      return '權限不足，尚未達本板發文門檻';
    }
    return postDenied.reason ? `${postDenied.label}：${postDenied.reason}` : postDenied.label;
  }
  const titleDenied = extractColonReason(row23ReadyLines, /(無法修改標題)\s*[:：]\s*([^\r\n]*)/);
  if (titleDenied === 'INCOMPLETE') return null;
  if (titleDenied) {
    return titleDenied.reason ? `${titleDenied.label}：${titleDenied.reason}` : titleDenied.label;
  }
  for (const line of row23ReadyLines) {
    const limitMatch = /(未達看板(?:發文|推文|留言|回應)?限制)\s*([:：,，])?\s*([^\r\n]*)/.exec(line);
    if (!limitMatch) continue;
    const heading = limitMatch[1];
    const reason = limitMatch[3] ? stripVmsgTrailingPrompt(limitMatch[3]) : '';
    if (!reason && limitMatch[2] && !line.includes('任意鍵')) return null;
    return reason ? `${heading}：${reason}` : heading;
  }
  if (bottom.includes('抱歉, 禁止評分') || bottom.includes('抱歉，禁止評分')) {
    return '抱歉, 禁止評分';
  }
  const rateDenied = extractColonReason(bottomLines, /(無法評分)\s*[:：]\s*([^\r\n]*)/);
  if (rateDenied === 'INCOMPLETE') return null;
  if (rateDenied) {
    return rateDenied.reason ? `${rateDenied.label}：${rateDenied.reason}` : rateDenied.label;
  }
  if (bottom.includes('本板未開放評分')) {
    return '本板未開放評分';
  }
  if (bottom.includes('本板不開放噓文')) {
    return '本板不開放噓文';
  }
  if (bottom.includes('本站尚不支援單獨評分')) {
    return '本站尚不支援單獨評分';
  }
  if (bottom.includes('評分失敗')) {
    return '評分失敗';
  }
  if (bottom.includes('本看板禁止修改或刪除留言')) {
    return '本看板禁止修改或刪除留言';
  }
  if (bottom.includes('已刪除或移除的留言無法修改')) {
    return '已刪除或移除的留言無法修改';
  }
  if (bottom.includes('這則留言太長，無法在這裡修改') || bottom.includes('這則留言太長, 無法在這裡修改')) {
    return '這則留言太長，無法在這裡修改';
  }
  if (bottom.includes('您在此文章沒有留言')) {
    return '您在此文章沒有留言';
  }
  if (
    row23Ready &&
    (row23Ready.includes('禁止推薦') || row23Ready.includes('禁止推文')) &&
    !row23Ready.includes('強制') &&
    (row23Ready.includes('抱歉') ||
      row23Ready.trimStart().startsWith('◆') ||
      row23Ready.includes('任意鍵'))
  ) {
    return '此看板或文章禁止推文';
  }
  if (row23Ready.includes('本文已刪除')) {
    return '此文章已被刪除，無法操作';
  }
  if (row23Ready.includes('限定管理人員使用')) {
    return '此功能限定管理人員使用';
  }
  if (row23Ready.includes('檔案太大') && row23Ready.includes('無法繼續')) {
    return '文章檔案過大，無法繼續推文或留言';
  }
  if (row23Ready.includes('推文已達上限') || row23Ready.includes('留言已達上限')) {
    return '此文章推文／留言已達上限，無法繼續';
  }
  if (
    row23Ready.includes('文章已封存') &&
    !row23Ready.includes('要付') &&
    !row23Ready.includes('確定') &&
    (row23Ready.trimStart().startsWith('◆') ||
      row23Ready.includes('任意鍵') ||
      row23Ready.includes('無法') ||
      row23Ready.includes('禁止'))
  ) {
    return stripVmsgTrailingPrompt(row23Ready) || '文章已封存，無法操作';
  }
  if (row23Ready.includes('沒有送出') && row23Ready.includes('不夠')) {
    return stripVmsgTrailingPrompt(row23Ready) || '餘額不足，沒有送出';
  }
  if (row23Ready.includes('系統暫時無法使用')) {
    return 'PTT 系統暫時無法使用，請稍後再試';
  }
  if (row23Ready.includes('資料庫連線異常')) {
    return 'PTT 資料庫連線異常，無法寫入，請稍後再試';
  }
  if (row23Ready.includes('檔案正被它人編輯中') || row23Ready.includes('檔案正被他人編輯中')) {
    return '文章正被他人編輯中，無法寫入，請稍後再試';
  }
  if (row23Ready.includes('原檔案已被刪除')) {
    return '原文章已被刪除，無法寫入';
  }
  if (row23Ready.includes('系統目前唯讀中')) {
    return 'PTT 系統目前唯讀中，無法修改';
  }
  if (row23Ready.includes('很抱歉, 此文章已鎖定') || row23Ready.includes('此文章已鎖定，停止回應')) {
    return '此文章已鎖定，無法回應';
  }
  if (row23Ready.includes('登入次數未滿')) {
    return stripVmsgTrailingPrompt(row23Ready) || '登入次數尚未達本板權限門檻';
  }
  if (bottom.includes('登入次數不足')) {
    return '登入次數尚未達本板權限門檻';
  }
  if (bottom.includes('發文數不足')) {
    return '有效文章篇數尚未達本板權限門檻';
  }
  if (row23Ready.includes('退文超過')) {
    return stripVmsgTrailingPrompt(row23Ready) || '退文篇數超過本板限制';
  }
  if (bottom.includes('退文篇數過多') || bottom.includes('劣文')) {
    return '退文篇數超過本板限制';
  }
  if (row23Ready.includes('帳號尚未認證') || row23Ready.includes('未完成認證')) {
    return '帳號尚未完成認證，無法進行此操作';
  }
  if (row23Ready.includes('罰單未繳')) {
    return '帳號尚有罰單未繳，無法進行此操作';
  }
  if (
    row23Ready.includes('無發文權限') ||
    row23Ready.includes('無推文權限') ||
    row23Ready.includes('沒有推文權限') ||
    row23Ready.includes('沒有權限') ||
    row23Ready.includes('權限不足')
  ) {
    return '目前帳號權限不足，無法進行此操作';
  }
  if (
    bottom.includes('禁止發表') ||
    bottom.includes('禁止回應') ||
    bottom.includes('不開放發文') ||
    bottom.includes('唯讀')
  ) {
    return '此看板目前不開放發表或回覆文章';
  }
  if (/無法(?:留言|推文|推薦|評分)/.test(row23Ready)) {
    return stripVmsgTrailingPrompt(row23Ready) || '目前無法執行此操作';
  }

  return null;
}

/**
 * Fallback detector for any unrecognized `pttbbs` `vmsg()` / `vmsgf()` banner on row 23 during
 * push/comment/rating waits so new or long server rejection messages fail fast with the actual
 * PTT message instead of timing out after 4–6 seconds.
 *
 * Matches when row 23 contains `任意鍵`, OR starts with `VMSG_MSG_PREFIX` (`◆ `) and is at least
 * 64 Big5 display columns wide (because `mbbsd/vtuikit.c:327-335` omits ` [按任意鍵繼續]` when
 * `vgetx() > 79 - 15 = 64`, while the width floor prevents premature matches on partial TCP frames).
 */
export function extractUnexpectedRow23Vmsg(lines: string[], allowShortDiamond = false): string | null {
  const row23 = (lines[23] ?? '').trim();
  if (!row23 || isPushOrCommentInputRow(row23) || YES_NO_PROMPT_RE.test(row23)) return null;
  if (
    isMainMenuScreen(lines) ||
    isBoardListScreen(lines) ||
    isArticleReaderScreen(lines) ||
    isEditorScreen(lines) ||
    isPagerScreen(lines) ||
    Boolean(detectPushYesNoAbortPrompt(lines))
  ) {
    return null;
  }
  // Evaluate multi-row inline prompt guards strictly against row 23: `vmsg()` overwrites only
  // `b_lines`, leaving `vta_line`/`vtextarea` headers or `確定要送出嗎？` on rows 16..22.
  const row23Only = Array.from({ length: 24 }, (_, i) => (i === 23 ? (lines[23] ?? '') : ''));
  if (
    isPushConfirmPrompt(row23Only) ||
    isLegacyPushTypePrompt(row23Only) ||
    isLegacyCompatVotePrompt(row23Only) ||
    isIndependentRatingPrompt(row23Only) ||
    isNewCommentSingleLinePrompt(row23Only) ||
    isNewCommentMultilinePrompt(row23Only) ||
    isNewCommentSubmitConfirmPrompt(row23Only) ||
    isNewCommentDiscardConfirmPrompt(row23Only) ||
    isPushTextInputPrompt(row23Only) ||
    isEditChoicePrompt(row23Only) ||
    isDeleteMyCommentConfirmPrompt(row23Only) ||
    isReplyDestPrompt(row23Only)
  ) {
    return null;
  }
  const hasAnyKey = row23.includes('任意鍵');
  const isDiamond =
    row23.startsWith('◆ ') &&
    (allowShortDiamond || getBig5ByteLength(row23) >= VMSG_DIAMOND_NO_ANYKEY_MIN_COLS);
  if (!hasAnyKey && !isDiamond) return null;
  if (
    row23.includes('處理中') ||
    row23.includes('檢查內容中') ||
    row23.includes('這篇文章來自匿名板或外站轉信板')
  ) {
    return null;
  }
  const cleaned = stripVmsgTrailingPrompt(row23)
    .replace(/^[▄▀─═\s]+|[▄▀─═\s]+$/g, '')
    .replace(allowShortDiamond ? /[:：]\s*$/ : /$^/, '')
    .trim();
  return cleaned || null;
}

/**
 * Selects the exact single-character option key ('1' | '2' | '3') supported by the
 * current board's push prompt line (mirrors PyPtt `_choose_comment_type`).
 */
export function choosePushOptionKey(pushType: PushType, promptLine: string): string {
  const available: Partial<Record<PushType, string>> = {};
  let firstAvailable: string | undefined;

  if (promptLine.includes('值得推薦')) {
    available.push = '1';
    if (!firstAvailable) firstAvailable = '1';
  }
  if (promptLine.includes('給它噓聲')) {
    available.boo = '2';
    if (!firstAvailable) firstAvailable = '2';
  }
  if (promptLine.includes('只加→註解') || promptLine.includes('只留言')) {
    available.arrow = '3';
    if (!firstAvailable) firstAvailable = '3';
  }

  return available[pushType] ?? firstAvailable ?? (pushType === 'push' ? '1' : pushType === 'boo' ? '2' : '3');
}

/**
 * Matches PTT's article deletion confirmation prompt:
 * - Classic bottom-line prompt on row 23 (`b_lines`, overwriting the board footer)
 * - 2026 pttbbs full-screen `刪除文章` form (`!hasBoardListChrome && !isMainMenuScreen`),
 *   where `MSG_DEL_NY` (`請確定刪除(Y/N)?[N]`) renders on rows 4..8.
 * Never matches user article titles on board list rows 3..22 (including row 22 pinned notices).
 */
export function isDeleteConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines)) return false;
  if (isDeleteMyCommentConfirmPrompt(lines)) return false;
  if (hasBoardListChrome(lines) || hasMailListChrome(lines)) {
    // Board/mail lists occupy rows 3..22; classic `getdata(b_lines, ...)` writes strictly to row 23.
    const row23 = lines[23] ?? '';
    return (
      row23.includes('請確定刪除') ||
      row23.includes('確定刪除') ||
      row23.includes('確定要刪除')
    );
  }
  const bottom = getBottomPromptText(lines);
  if (
    bottom.includes('請確定刪除') ||
    bottom.includes('確定刪除') ||
    bottom.includes('確定要刪除')
  ) {
    return true;
  }
  const formArea = lines.slice(0, 16).join('\n');
  return (
    formArea.includes('請確定刪除') ||
    formArea.includes('確定刪除(Y/N)') ||
    formArea.includes('確定要刪除')
  );
}

/**
 * Matches PTT 2026 moderator removal form (`移除文章` + reason selection) when a BM presses
 * `d` on someone else's post. MinPtt only supports self-deletion and aborts moderator forms.
 */
export function isModRemovalFormScreen(lines: string[]): boolean {
  if (
    isBoardListScreen(lines) ||
    isMainMenuScreen(lines) ||
    hasBoardListChrome(lines) ||
    hasMailListChrome(lines)
  ) {
    return false;
  }
  const full = lines.join('\n');
  return full.includes('移除文章') && (full.includes('原因') || full.includes('請確定移除') || full.includes('惡退'));
}

/**
 * Detects PTT `del_post` / `post_failed` rejection messages on row 23 (`vmsg`/`vmsgf`).
 * Never scans article titles on board list rows 3..22 (including row 22 pinned notices).
 */
export function detectDeleteRejection(lines: string[]): string | null {
  if (isBoardListScreen(lines) || isMainMenuScreen(lines)) return null;
  // On board/mail screens where row 23 was overwritten by `vmsg()`, rows 3..22 still contain
  // article/mail titles — inspect strictly row 23 (`b_lines`).
  const promptLine =
    hasBoardListChrome(lines) || hasMailListChrome(lines)
      ? (lines[23] ?? '')
      : getBottomPromptText(lines);

  if (promptLine.includes('禁止自刪')) {
    return '此看板禁止自行刪除文章';
  }
  if (
    promptLine.includes('文章被標記') ||
    promptLine.includes('已被標記') ||
    promptLine.includes('標記(m)') ||
    promptLine.includes('標記保留') ||
    promptLine.includes('被保留') ||
    promptLine.includes('已保留')
  ) {
    return '此文章已被標記保留（m），無法刪除';
  }
  if (promptLine.includes('文章被置底') || promptLine.includes('已被置底') || promptLine.includes('置底(_)')) {
    return '此文章已被置底，無法刪除';
  }
  if (promptLine.includes('隱藏的文章不能刪除')) {
    return '此文章已被隱藏，無法刪除';
  }
  if (promptLine.includes('已鎖定') || promptLine.includes('已被鎖定')) {
    return '此文章已被鎖定，無法刪除';
  }
  if (promptLine.includes('無權刪除') || promptLine.includes('這不是您的文章')) {
    return '無權刪除此文章（僅能刪除本人發表的文章）';
  }
  if (promptLine.includes('文章已不存在')) {
    return '文章已不存在或已被刪除';
  }
  if (promptLine.includes('不夠') && (promptLine.includes('幣') || promptLine.includes('刪'))) {
    return 'Ptt 幣餘額不足，無法刪除此文章';
  }
  if (promptLine.includes('無法刪除')) {
    return '無法刪除此文章';
  }
  if (promptLine.includes('請回到一般模式再刪除文章')) {
    return '目前狀態無法刪除文章，請稍後重試';
  }
  return null;
}

const EDIT_TITLE_PROMPT_RE = /^\s*(?:請輸入)?(?:新)?標\s*題\s*[:：]/;
const EDIT_TITLE_CONFIRM_ANCHORED_RE =
  /^\s*(?:◆\s*)?(?:確定\s*\(\s*Y\s*\/\s*N\s*\)\s*\??\s*(?:\[[yYnN]\])?|確定要?修改標題|確定\s*\[[yY]\/[nN]\])/;

/**
 * Matches PTT's `T` (edit_title) bottom-line title input prompt (`標題：...` / `新標題：...`)
 * strictly on bottom rows 22..23 (never scanning article rows 3..21, and anchoring at line start
 * so a pinned notice on row 22 whose title contains `標題：` can NEVER false-match).
 */
export function isEditTitlePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isEditorScreen(lines)) return false;
  if (lines.slice(18, 22).join('\n').includes('發表文章於【')) return false;
  const row22 = lines[22] ?? '';
  const row23 = lines[23] ?? '';
  return EDIT_TITLE_PROMPT_RE.test(row22) || EDIT_TITLE_PROMPT_RE.test(row23);
}

/**
 * Matches PTT's `T` (edit_title) confirmation prompt (`確定(Y/N)?[n]` on row 22 in 2026 pttbbs,
 * or `確定要修改標題嗎` / `確定[y/N]` on row 22..23). Strictly anchored on row 22 so article titles
 * on rows 3..22 can NEVER trigger false confirmations.
 */
export function isEditTitleConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || isEditorScreen(lines)) return false;
  const row22 = lines[22] ?? '';
  const row23 = lines[23] ?? '';
  if (EDIT_TITLE_CONFIRM_ANCHORED_RE.test(row22)) return true;
  if (EDIT_TITLE_CONFIRM_ANCHORED_RE.test(row23)) return true;
  return (
    row23.includes('確定要修改標題') ||
    row23.includes('確定修改標題') ||
    row23.includes('確定(Y/N)') ||
    row23.includes('確定[y/N]') ||
    row23.includes('確定[Y/n]')
  );
}

/**
 * Detects PTT edit-title / edit-body rejection banners strictly on row 23 when board chrome
 * is present (or rows 22..23 otherwise), plus full-screen `edit_post` prepare/save-race
 * messages (`mbbsd/bbs.c:1671-1675, 1700-1714, 1746-1761`) when `!isBoardOrReader` or row 23
 * holds `任意鍵` (`pressanykey()`). Never scans article titles when the board footer is active.
 */
export function detectEditRejection(lines: string[]): string | null {
  if (isMainMenuScreen(lines) || isBoardListScreen(lines) || hasVeditStatusBar(lines)) return null;
  const hasBoardChrome = hasBoardListChrome(lines);
  const isBoardOrReader = hasBoardChrome || hasArticleReaderChrome(lines);
  const row23 = lines[23] ?? '';
  const promptLines = hasBoardChrome ? [row23] : [lines[22] ?? '', row23];
  const promptLine = promptLines.join('\n');
  const inspectText =
    !isBoardOrReader || row23.includes('任意鍵')
      ? hasBoardChrome
        ? [
            ...lines
              .slice(3, 23)
              .filter((line) => !BOARD_LIST_ROW_PREFIX_RE.test(line)),
            row23,
          ].join('\n')
        : lines.join('\n')
      : promptLine;

  if (inspectText.includes('系統錯誤，無法準備編輯檔案')) {
    return '系統錯誤，無法準備編輯檔案，請稍後再試';
  }
  if (
    inspectText.includes('檔案全被其他人修改過') ||
    inspectText.includes('新內容已存入您的暫存檔') ||
    inspectText.includes('無法寫入')
  ) {
    return '文章已被其他人修改或無法寫入，新內容已存入您的暫存檔，請重新編輯';
  }

  if (isIncompleteDiamondVmsg(row23)) return null;

  const titleDenied = extractColonReason(promptLines, /(無法修改標題)\s*[:：]\s*([^\r\n]*)/);
  if (titleDenied === 'INCOMPLETE') return null;
  if (titleDenied) {
    return titleDenied.reason ? `${titleDenied.label}：${titleDenied.reason}` : titleDenied.label;
  }
  if (
    promptLine.includes('禁止修改') ||
    promptLine.includes('禁止編輯') ||
    promptLine.includes('不可修改') ||
    promptLine.includes('不可編輯')
  ) {
    return '此看板或文章禁止編輯';
  }
  if (promptLine.includes('已鎖定') || promptLine.includes('已被鎖定')) {
    return '此文章已被鎖定，無法編輯';
  }
  if (
    promptLine.includes('無權修改') ||
    promptLine.includes('無權編輯') ||
    promptLine.includes('這不是您的文章') ||
    promptLine.includes('非本人')
  ) {
    return '無權編輯此文章，請確認您為該篇文章作者';
  }
  if (promptLine.includes('文章已不存在')) {
    return '文章已不存在或已被刪除';
  }
  if (promptLine.includes('唯讀')) {
    return '此看板目前為唯讀狀態，無法編輯';
  }
  const editDeniedLine = promptLines.find(
    (l) => l.includes('無法修改') || l.includes('無法編輯'),
  );
  if (editDeniedLine) {
    if (isIncompleteDiamondVmsg(editDeniedLine)) return null;
    return '無法編輯此文章，請確認您為該篇文章作者';
  }
  return null;
}

/**
 * Strips visible `*[...m` ANSI escape markers rendered inside PTT's `vedit` editor
 * (e.g. `*[1;31m→ *[33muser*[m: comment` -> `→ user: comment`).
 */
export function stripVeditAnsiEscapes(line: string): string {
  return line.replace(/\*\[[0-9;]*[A-Za-z]/g, '');
}

const VEDIT_ORIGIN_PREFIXES = [
  '※ 發信站:',
  '※ 發信站：',
  '※ 文章網址:',
  '※ 文章網址：',
  '※ 編輯:',
  '※ 編輯：',
  '※ 轉錄者:',
  '※ 轉錄者：',
];

const VEDIT_PUSH_LINE_RE = /^(?:推|噓|→)\s+[A-Za-z0-9_]{2,16}\s*[:：]/;
const VEDIT_CROSSPOST_META_RE = /^※\s*[A-Za-z0-9_]+[:：]轉錄至看板\s/;

function isOriginMetadataText(trimmed: string): boolean {
  return (
    VEDIT_ORIGIN_PREFIXES.some((prefix) => trimmed.startsWith(prefix)) ||
    VEDIT_CROSSPOST_META_RE.test(trimmed)
  );
}

/**
 * Returns true when `row` (0..22) inside `vedit` is at or past the protected origin/footer/push
 * boundary (`--` followed immediately by `※ 發信站:` / origin metadata, or fallback `※ 發信站:` /
 * `※ 文章網址:` / `※ 編輯:` / `※ 轉錄者:` / crosspost line / push line `^(?:推|噓|→)\s+<id>:`).
 *
 * ABSOLUTE SAFETY INVARIANT: `editArticleBody` must NEVER delete this row or anything below it
 * (except for explicitly counted in-body occurrences derived from `originalBody`).
 */
export function isVeditOriginBoundary(lines: string[], row: number): boolean {
  if (row < 0 || row > 22) return false;
  const trimmed = stripVeditAnsiEscapes(lines[row] ?? '').trim();

  if (trimmed === '--') {
    if (row + 1 <= 22) {
      const nextTrimmed = stripVeditAnsiEscapes(lines[row + 1] ?? '').trim();
      if (isOriginMetadataText(nextTrimmed)) {
        return true;
      }
    }
    return false;
  }

  if (isOriginMetadataText(trimmed)) {
    return true;
  }

  if (VEDIT_PUSH_LINE_RE.test(trimmed)) {
    return true;
  }

  return false;
}

/**
 * Counts how many lines in an editable body string (with the trailing PTT origin footer already
 * stripped) match `isVeditOriginBoundary`, reusing the exact same line predicate (including
 * `--` immediately followed by origin metadata) so `editArticleBody` skips known quoted
 * origin/push lines instead of stopping early and duplicating the lower half of the article.
 */
/**
 * Extracts normalized (ANSI-stripped, trimmed) lines from an editable body string that match
 * `isVeditOriginBoundary` in order, so `editArticleBody` skips only quoted origin/push lines
 * whose text matches `originalBody` instead of blindly skipping by integer count.
 */
export function extractVeditOriginBoundariesInBody(body: string): string[] {
  if (!body) return [];
  const bodyLines = body.replace(/\r\n?/g, '\n').split('\n');
  const boundaries: string[] = [];
  for (let i = 0; i < bodyLines.length; i++) {
    if (isVeditOriginBoundary([bodyLines[i], bodyLines[i + 1] ?? ''], 0)) {
      boundaries.push(stripVeditAnsiEscapes(bodyLines[i]).trim());
    }
  }
  return boundaries;
}

export function countVeditOriginBoundariesInBody(body: string): number {
  return extractVeditOriginBoundariesInBody(body).length;
}

/**
 * Returns true when `row` (0..22) is part of `vedit`'s trailing end-of-file `~` filler rows
 * (every visible row from `row` through row 22 is `~`).
 */
export function isVeditEofTilde(lines: string[], row: number): boolean {
  if (row < 0 || row > 22) return false;
  if ((lines[row] ?? '').trim() !== '~') return false;
  for (let r = row + 1; r <= 22; r++) {
    if ((lines[r] ?? '').trim() !== '~') return false;
  }
  return true;
}

/**
 * Detects the 0-based row where the editable article body begins on the initial `vedit` screen,
 * stepping strictly past contiguous PTT header lines (`作者:`, `標題:`, `時間:`) plus at most
 * one immediately following blank separator line. Never steps past a protected origin boundary.
 */
export function detectVeditBodyStartRow(lines: string[]): number {
  let row = 0;
  let matchedHeader = false;

  if (/^作者\s*[:：]/.test(stripVeditAnsiEscapes(lines[row] ?? '').trim())) {
    matchedHeader = true;
    row++;
  }
  if (row <= 2 && /^標題\s*[:：]/.test(stripVeditAnsiEscapes(lines[row] ?? '').trim())) {
    matchedHeader = true;
    row++;
  }
  if (row <= 3 && /^時間\s*[:：]/.test(stripVeditAnsiEscapes(lines[row] ?? '').trim())) {
    matchedHeader = true;
    row++;
  }
  if (
    matchedHeader &&
    row <= 4 &&
    (lines[row] ?? '').trim() === '' &&
    !isVeditOriginBoundary(lines, row) &&
    !isVeditEofTilde(lines, row)
  ) {
    row++;
  }

  return row;
}

/**
 * Parses 1-based `{ line, col }` from `vedit`'s row-23 status bar (e.g. `║插入│aipr║  5:  1`).
 */
export function parseVeditStatusPosition(lines: string[]): { line: number; col: number } | null {
  const row23 = lines[23] ?? '';
  const match = /(\d+)\s*:\s*(\d+)\s*$/.exec(row23);
  if (!match) return null;
  const line = parseInt(match[1], 10);
  const col = parseInt(match[2], 10);
  if (!Number.isFinite(line) || !Number.isFinite(col)) return null;
  return { line, col };
}

/** Parsed regular (non-pinned) numbered article row on a board list screen. */
export interface RegularBoardArticleRow {
  articleNum: number;
  row: number;
  isCursor: boolean;
  author: string | null;
}

// Match selection cursors anchored at col 0..1 for `★` (so pinned rows with `   ★` at col 4+
// never false-match) and col 0..2 for other glyphs; when no cursor glyph is present, allow
// arbitrary leading spaces before right-aligned article numbers (e.g. `      1`, `   708`).
const CUSTOM_CURSOR_NON_STAR_SRC =
  '(?:>>|=>|->|[●>＞》◆◇☆◎■□▲△▼▽►▶▸▹▷→⇒➔➜➤➢➣»❯›※♠♥♣♦•‣⁃◉○◈❖*])';
const CUSTOM_CURSOR_ALL_SRC =
  '(?:>>|=>|->|[●>＞》◆◇★☆◎■□▲△▼▽►▶▸▹▷→⇒➔➜➤➢➣»❯›※♠♥♣♦•‣⁃◉○◈❖*])';
const BOARD_CURSOR_LINE_RE = new RegExp(
  `^(?:\\s{0,1}★|\\s{0,2}${CUSTOM_CURSOR_NON_STAR_SRC})`,
);
const BOARD_ROW_COOLDOWN_GUARD_RE = new RegExp(
  `^(?:(?:\\s{0,1}★|\\s{0,2}${CUSTOM_CURSOR_NON_STAR_SRC})\\s*|\\s*)(?:\\d+|★)`,
);
const BOARD_REGULAR_ROW_RE = new RegExp(
  `^(?:(?:\\s{0,1}(★)|\\s{0,2}(${CUSTOM_CURSOR_NON_STAR_SRC}))\\s*|\\s*)(\\d{1,7})(?:\\s+|(?=[+~=\\-!msXSD*]))(.*)$`,
);
const BOARD_LIST_ROW_PREFIX_RE = new RegExp(
  `^(?:(?:\\s{0,1}★|\\s{0,2}${CUSTOM_CURSOR_NON_STAR_SRC})\\s*|\\s*)(?:\\d{1,7}|★)(?:\\s|(?=[+~=\\-!msSMXSDgGLr*]))`,
);

/**
 * Lists all regular (non-pinned `★`) numbered article rows on a board list screen (rows 3..22)
 * along with the detected selection cursor row (which may sit on a pinned row).
 */
export function listRegularBoardArticles(lines: string[]): {
  cursorRow: number | null;
  rows: RegularBoardArticleRow[];
} {
  let cursorRow: number | null = null;
  const rows: RegularBoardArticleRow[] = [];

  for (let r = 3; r <= 22; r++) {
    const line = lines[r] ?? '';
    if (!line.trim()) continue;
    if (BOARD_CURSOR_LINE_RE.test(line)) {
      cursorRow = r;
    }
    const numMatch = BOARD_REGULAR_ROW_RE.exec(line);
    if (!numMatch) continue;
    const articleNum = parseInt(numMatch[3], 10);
    if (!Number.isFinite(articleNum) || articleNum <= 0) continue;
    const rest = numMatch[4];
    // Extract author right after MM/DD date column (allows tight flag like `+12/28` or `m12/28`)
    const authorMatch = /(?:^|[^0-9])\d{1,2}\/\d{2}\s+([A-Za-z0-9_-]{2,16})\b/.exec(rest);
    rows.push({
      articleNum,
      row: r,
      isCursor: Boolean(numMatch[1] || numMatch[2]),
      author: authorMatch ? authorMatch[1] : null,
    });
  }

  return { cursorRow, rows };
}

/**
 * Inspects a board list screen (rows 3..22) and finds the newest regular (non-pinned `★`)
 * article row so post/reply metadata lookup (`Q`) never lands on pinned notices.
 * Prefers the newest regular row authored by `preferredAuthor` when visible in the bottom 5 rows.
 */
export function findLatestRegularBoardArticle(
  lines: string[],
  preferredAuthor?: string | null,
): { articleNum: number; row: number; cursorRow: number | null; isCursorOnTarget: boolean } | null {
  const { cursorRow, rows: regularRows } = listRegularBoardArticles(lines);
  if (regularRows.length === 0) return null;

  const targetAuthor = preferredAuthor?.trim().toLowerCase() || '';
  if (targetAuthor) {
    const tail = regularRows.slice(-5);
    for (let i = tail.length - 1; i >= 0; i--) {
      if (tail[i].author && tail[i].author!.toLowerCase() === targetAuthor) {
        return {
          articleNum: tail[i].articleNum,
          row: tail[i].row,
          cursorRow,
          isCursorOnTarget: tail[i].isCursor,
        };
      }
    }
    return null;
  }

  const last = regularRows[regularRows.length - 1];
  return {
    articleNum: last.articleNum,
    row: last.row,
    cursorRow,
    isCursorOnTarget: last.isCursor,
  };
}

const POST_INFO_TOP_RE = /^┌─+/;
const POST_INFO_BODY_RE = /^│/;
const POST_INFO_BOTTOM_RE = /^└─+/;
const POST_INFO_AID_LINE_RE =
  /^│\s*文章代碼\s*\(AID\)\s*[:：]\s*(#[0-9A-Za-z\-_]{8})(?=$|[^0-9A-Za-z\-_])/;
const POST_INFO_URL_LINE_RE =
  /^│\s*(?:文章網址\s*[:：]\s*)?https?:\/\/www\.ptt2?\.cc\/bbs\/[A-Za-z0-9_.-]+\/([MG]\.\d+\.A(?:\.[0-9A-Fa-f]{1,3})?)\.html(?=$|[\s│])/i;
const POST_INFO_NON_RATING_LINE_RE = /^│\s*(?:文章代碼|文章網址)/;

/**
 * Extracts column-0 `│ ...` interior rows from PTT's `Q` (`view_postinfo`) dialog
 * (`mbbsd/bbs.c:4194-4297`), accepting either a contiguous column-0 `┌─...` / `│...` / `└─...`
 * block or column-0 `│...` rows when row 23 displays the official `文章資訊` footer.
 * Board article titles start around column 28+ and can never forge column-0 box borders.
 */
function getPostInfoBoxBodyLines(lines: string[]): string[] {
  if (isMainMenuScreen(lines) || hasArticleReaderChrome(lines) || hasVeditStatusBar(lines)) {
    return [];
  }
  const limit = Math.min(lines.length, 23);
  for (let r = 0; r < limit; r++) {
    if (!POST_INFO_TOP_RE.test(lines[r] ?? '')) continue;
    const body: string[] = [];
    let end = r + 1;
    while (end < limit && POST_INFO_BODY_RE.test(lines[end] ?? '')) {
      body.push(lines[end] ?? '');
      end++;
    }
    if (body.length > 0 && end < limit && POST_INFO_BOTTOM_RE.test(lines[end] ?? '')) {
      return body;
    }
    r = end - 1;
  }
  if ((lines[23] ?? '').includes('文章資訊')) {
    const body: string[] = [];
    for (let r = 0; r < limit; r++) {
      const line = lines[r] ?? '';
      if (POST_INFO_BODY_RE.test(line)) {
        body.push(line);
      }
    }
    return body;
  }
  return [];
}

/**
 * Parses `#AID` and `M./G.` articleId strictly from PTT's `Q` (`view_postinfo`) overlay box.
 */
export function parseArticleInfoFromScreen(
  lines: string[],
): { aid: string; articleId: string } | null {
  const boxLines = getPostInfoBoxBodyLines(lines);
  if (boxLines.length === 0) return null;

  for (const line of boxLines) {
    const aidMatch = POST_INFO_AID_LINE_RE.exec(line);
    if (aidMatch) {
      const aid = aidMatch[1];
      const articleId = aidToArticleId(aid);
      if (articleId) {
        return { aid, articleId };
      }
    }
  }

  for (const line of boxLines) {
    const urlMatch = POST_INFO_URL_LINE_RE.exec(line);
    if (urlMatch) {
      const articleId = urlMatch[1].toUpperCase();
      const aid = articleIdToAid(articleId);
      if (aid) {
        return { aid, articleId };
      }
    }
  }

  return null;
}

/**
 * Matches PTT's `Q` (`view_postinfo`) overlay box without false-matching board article titles
 * that contain `文章代碼`, `┌`, or `│`.
 */
export function isPostInfoOverlayScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines) || hasArticleReaderChrome(lines) || hasVeditStatusBar(lines)) {
    return false;
  }
  const row23 = lines[23] ?? '';
  if (row23.includes('文章資訊')) return true;
  return getPostInfoBoxBodyLines(lines).some(
    (line) => line.includes('文章代碼') || line.includes('文章網址'),
  );
}

/**
 * Parses `Q` (`view_postinfo`) rating/comment counts:
 * e.g. `│ 價值:0 Ptt幣  留言:12  推:5  噓:2  轉錄:0`
 * Strictly scans column-0 `│` interior rows of a real `view_postinfo` box (skipping `文章代碼`
 * title lines and `文章網址` lines) so article titles can never false-match.
 */
export function parsePostInfoRating(lines: string[]): ArticleRatingInfo | null {
  const boxLines = getPostInfoBoxBodyLines(lines);
  for (const line of boxLines) {
    if (POST_INFO_NON_RATING_LINE_RE.test(line)) continue;
    if (!line.includes('推') || !line.includes('噓')) continue;
    const upMatch = /推\s*[:：]\s*(\d+)/.exec(line);
    const downMatch = /噓\s*[:：]\s*(\d+)/.exec(line);
    if (!upMatch || !downMatch) continue;
    const upvotes = parseInt(upMatch[1], 10);
    const downvotes = parseInt(downMatch[1], 10);
    if (!Number.isFinite(upvotes) || !Number.isFinite(downvotes)) continue;
    const commentMatch = /留言\s*[:：]\s*(\d+)/.exec(line);
    const commentCount = commentMatch ? parseInt(commentMatch[1], 10) : undefined;
    return {
      upvotes,
      downvotes,
      score: upvotes - downvotes,
      ...(commentCount !== undefined && Number.isFinite(commentCount) ? { commentCount } : {}),
    };
  }
  return null;
}

const VOTE_DETAIL_SUMMARY_RE =
  /推\s*[:：]\s*(\d+)\s+噓\s*[:：]\s*(\d+)(?:\s+淨分\s*[:：]\s*([+-]?\d+))?/;

const VOTE_DETAIL_ROW_RE = new RegExp(
  `^(?:\\s{0,2}${CUSTOM_CURSOR_ALL_SRC}\\s*|\\s*)\\[\\s*(\\d+)\\]\\s+(\\d{4}\\/\\d{2}\\/\\d{2}\\s+\\d{2}:\\d{2}:\\d{2})\\s+(?:推|噓|取消)\\s*\\(\\s*([+-]?\\d+)\\s*\\)\\s+([A-Za-z0-9_.-]+)(?:\\s+(\\S+))?`,
);

/**
 * Parses pttbbs `view_post_votes` (`文章評分明細`) PSB screen into summary + vote rows.
 */
export function parseVoteDetailsScreen(lines: string[]): {
  summary: ArticleRatingInfo | null;
  items: VoteDetailItem[];
} {
  let summary: ArticleRatingInfo | null = null;
  for (let r = 0; r <= 3; r++) {
    const line = lines[r] ?? '';
    const m = VOTE_DETAIL_SUMMARY_RE.exec(line);
    if (m) {
      const upvotes = parseInt(m[1], 10);
      const downvotes = parseInt(m[2], 10);
      const parsedScore = m[3] !== undefined ? parseInt(m[3], 10) : upvotes - downvotes;
      summary = {
        enabled: true,
        upvotes,
        downvotes,
        score: Number.isFinite(parsedScore) ? parsedScore : upvotes - downvotes,
      };
      break;
    }
  }

  const items: VoteDetailItem[] = [];
  for (let r = 2; r <= 22; r++) {
    const line = lines[r] ?? '';
    const m = VOTE_DETAIL_ROW_RE.exec(line);
    if (!m) continue;
    const index = parseInt(m[1], 10);
    const timestamp = m[2];
    const rawScore = parseInt(m[3], 10);
    const score: 1 | -1 | 0 = rawScore > 0 ? 1 : rawScore < 0 ? -1 : 0;
    const userId = m[4];
    const ip = m[5] ?? '';
    if (!Number.isFinite(index)) continue;
    items.push({ index, timestamp, score, userId, ip });
  }

  return { summary, items };
}

export interface MyCommentScreenRow extends MyCommentEntry {
  row: number;
  isCursor: boolean;
}

const MY_COMMENT_ROW_RE = new RegExp(
  `^(?:\\s{0,2}(${CUSTOM_CURSOR_ALL_SRC})\\s*|\\s*)([-!~])?\\s*(\\d+)(?:F|樓)?\\s*(?:\\|\\s*)?([A-Za-z0-9_.-]{2,20})(?:\\s*\\|\\s*|\\s+)?(.*)$`,
);

// pttbbs mbbsd/psb.c:psb_comment_gone() renders angle-bracket `<已刪除>` / `<已移除>`.
const DELETED_PREVIEW_RE = /^(?:\(已刪除\)|（已刪除）|\[已刪除\]|<已刪除>|此留言已(?:由作者)?刪除)/;
const REMOVED_PREVIEW_RE = /^(?:\(已移除\)|（已移除）|\[已移除\]|<已移除>|此留言已被(?:板主)?移除)/;

/**
 * Parses visible rows (2..21) of pttbbs `psb_comment_editor` (`我的留言`, `.header_lines = 2, .footer_lines = 2`)
 * with terminal row + cursor metadata.
 */
export function parseMyCommentsScreenRows(lines: string[]): MyCommentScreenRow[] {
  const rows: MyCommentScreenRow[] = [];
  for (let r = 2; r <= 21; r++) {
    const line = lines[r] ?? '';
    if (!line.trim()) continue;
    const m = MY_COMMENT_ROW_RE.exec(line);
    if (!m) continue;
    const isCursor = Boolean(m[1]);
    const flag = m[2] ?? '';
    const floor = parseInt(m[3], 10);
    const userId = m[4];
    const preview = (m[5] ?? '').trim();
    if (!Number.isFinite(floor) || floor <= 0) continue;
    const isDeleted = flag === '-' || DELETED_PREVIEW_RE.test(preview);
    const isRemoved = flag === '!' || REMOVED_PREVIEW_RE.test(preview);
    rows.push({
      row: r,
      isCursor,
      floor,
      userId,
      preview,
      ...(isDeleted ? { isDeleted: true } : {}),
      ...(isRemoved ? { isRemoved: true } : {}),
    });
  }
  return rows;
}

/**
 * Parses pttbbs `psb_comment_editor` (`我的留言`) screen into `MyCommentEntry[]`.
 */
export function parseMyCommentsScreen(lines: string[]): MyCommentEntry[] {
  return parseMyCommentsScreenRows(lines).map(({ floor, userId, preview, isDeleted, isRemoved }) => ({
    floor,
    userId,
    preview,
    ...(isDeleted ? { isDeleted: true } : {}),
    ...(isRemoved ? { isRemoved: true } : {}),
  }));
}

/** Compact non-PII snippet of top/bottom BBS chrome lines for troubleshooting unexpected screens. */
export function formatScreenDebugSnippet(lines: string[]): string {
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 28);
  const top = clean(lines[0] ?? '') || clean(lines[1] ?? '') || '(空)';
  const bot = clean(lines[23] ?? '') || clean(lines[22] ?? '') || '(空)';
  return `頂:${top} / 底:${bot}`;
}

/**
 * Extracts up to the last 2 non-empty, non-sensitive visible PTT lines for login-timeout
 * diagnostics (excluding password/userid/2FA input lines, pure box-drawing/punctuation lines,
 * and masking IPv4 addresses and optional login username).
 */
export function formatSanitizedLoginSnippet(
  lines: readonly string[],
  username?: string | null,
): string {
  const userLower = (username || '').trim().toLowerCase();
  const kept: string[] = [];
  for (let r = lines.length - 1; r >= 0 && kept.length < 2; r--) {
    const raw = (lines[r] ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    if (/^[\s─━│┃┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬\-_=~.*•·]+$/.test(raw)) continue;
    if (
      raw.includes('請輸入您的密碼') ||
      raw.includes('請輸入代號') ||
      raw.includes('兩步驟驗證碼') ||
      raw.includes('救援碼') ||
      /密碼\s*[:：]/.test(raw)
    ) {
      continue;
    }
    let sanitized = raw.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP]');
    if (userLower.length >= 2) {
      const escaped = userLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      sanitized = sanitized.replace(new RegExp(escaped, 'gi'), '[ID]');
    }
    if (sanitized.length > 0) {
      kept.unshift(sanitized.slice(0, 36));
    }
  }
  return kept.join(' / ');
}

export interface FavoriteScreenEntry {
  /** 1-based PTT row number (e.g. 1..55), or null when in article-count (`c`) mode or unnumbered separator */
  index: number | null;
  /** Terminal row index (3..22) */
  row: number;
  /** Whether PTT's selection cursor (`●`, `>`, or custom glyph) highlights this row */
  isCursor: boolean;
  /** Row classification */
  kind: 'board' | 'folder' | 'separator';
  /** Canonical PTT board ID when `kind === 'board'`, otherwise `null` */
  board: string | null;
  /** Clean folder display title when `kind === 'folder'` */
  folderTitle?: string;
  /** True when the row carries PTT's `D` (`NBRD_TAG`) batch-tag/delete marker (omitted otherwise) */
  isTagged?: boolean;
}

export interface ParsedFavoritesScreen {
  entries: FavoriteScreenEntry[];
  boards: string[];
  cursorEntry: FavoriteScreenEntry | null;
  minIndex: number | null;
  maxIndex: number | null;
  /** True when the last list slot (row 22) is populated, meaning more pages may follow */
  isFullPage: boolean;
}

/**
 * Matches PTT `brdlist_empty_renderer` (`mbbsd/board.c`) placeholder banners printed on row 3
 * when a favorites root or custom subfolder contains zero entries.
 */
const EMPTY_FAVORITES_LINE_RE =
  /^\s*-{2,}\s*(?:空目錄(?:[，,。!！\s]|$)|本目錄目前尚無看板|通過認證的使用者才能新增看板)/;

/** Returns true when rows 3..22 contain PTT's explicit empty-favorites/empty-folder marker line. */
export function hasEmptyFavoritesMarker(lines: string[]): boolean {
  for (let r = 3; r <= 22; r++) {
    if (EMPTY_FAVORITES_LINE_RE.test(lines[r] ?? '')) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when row 2 shows PTT's article-count (`c` / `newflag`) column header
 * (`總數` / `文章數`) instead of sequential 1-based row indices (`編號`).
 */
export function isFavoritesArticleCountMode(lines: string[]): boolean {
  const line2 = lines[2] ?? '';
  return (line2.includes('總數') || line2.includes('文章數')) && !line2.includes('編號');
}

/**
 * Matches PTT's `【我的最愛】` list screen strictly — requiring BOTH the board-list header
 * (rows 0..2) AND the Favorites-specific footer on row 23 (`我的最愛` + action keys).
 *
 * Why strict footer matching matters:
 * - PTT's real Favorites screen renders `【看板列表】` on row 0 (NOT `【我的最愛】`) and
 *   transmits row 23 (`我的最愛  (a)增加看板 (d)刪除 ...`) LAST after rows 3..22.
 * - Rejects partial first chunks where row 0 changed while row 23 is still `主選單`.
 * - Rejects overlays (`【 增加我的最愛 】`, `操作說明`, `你確定刪除嗎`, `/` Chinese keyword search)
 *   and non-favorites Class/All-boards lists.
 */
export function isFavoritesScreen(lines: string[]): boolean {
  if (isMainMenuScreen(lines)) return false;

  const line0 = lines[0] ?? '';
  const line1 = lines[1] ?? '';
  const line2 = lines[2] ?? '';
  const line22 = lines[22] ?? '';
  const footer = lines[23] ?? '';

  // Exclude overlays & prompts drawn over the Favorites list
  if (
    line0.includes('增加我的最愛') ||
    line0.includes('操作說明') ||
    line1.includes('請輸入欲加入的看板名稱') ||
    line22.includes('請輸入看板中文關鍵字') ||
    /^\s*請輸入新次序\s*[:：]/.test(line22) ||
    /^\s*請輸入新次序\s*[:：]/.test(footer) ||
    footer.includes('操作說明') ||
    footer.includes('你確定刪除嗎') ||
    footer.includes('請確定刪除') ||
    footer.includes('確定刪除') ||
    footer.includes('輸入範圍有誤') ||
    footer.includes('任意鍵')
  ) {
    return false;
  }

  const hasHeader =
    line0.includes('看板列表') ||
    line0.includes('我的最愛') ||
    ((line2.includes('編號') || line2.includes('總數') || line2.includes('文章數')) &&
      (line2.includes('看  板') || line2.includes('看板')));

  const hasFavoritesFooter =
    (footer.includes('我的最愛') &&
      (footer.includes('增加看板') ||
        footer.includes('刪除') ||
        footer.includes('新增目錄') ||
        footer.includes('移動位置') ||
        footer.includes('回上層') ||
        footer.includes('離開') ||
        footer.includes('(←)') ||
        footer.includes('(a)') ||
        footer.includes('(d)') ||
        footer.includes('(g)'))) ||
    (line0.includes('【我的最愛】') &&
      (footer.includes('我的最愛') ||
        footer.includes('增加看板') ||
        footer.includes('回上層') ||
        footer.includes('離開')));

  return hasHeader && hasFavoritesFooter;
}

/** Matches PTT's `a` (`【 增加我的最愛 】` / `CompleteBoard`) prompt inside Favorites. */
export function isAddFavoritePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines)) return false;
  const line0 = lines[0] ?? '';
  const line1 = lines[1] ?? '';
  return (
    line0.includes('增加我的最愛') ||
    line1.includes('請輸入欲加入的看板名稱') ||
    line1.includes('欲加入的看板')
  );
}

/** Extracts the echoed board input currently shown on row 1 of `【 增加我的最愛 】`. */
export function parseAddFavoriteEcho(lines: string[]): string | null {
  const line1 = lines[1] ?? '';
  const match =
    /(?:請輸入欲加入的看板名稱(?:\([^)]*\))?|欲加入的看板名稱?)\s*[:：]\s*(.*)$/.exec(line1);
  if (!match) return null;
  return match[1].trim();
}

/** Matches PTT's bottom-line confirmation (`你確定刪除嗎? [N/y]`) when pressing `d` in Favorites. */
export function isFavoriteDeleteConfirmPrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines)) return false;
  const row23 = lines[23] ?? '';
  return (
    row23.includes('你確定刪除嗎') ||
    row23.includes('請確定刪除') ||
    row23.includes('確定刪除') ||
    row23.includes('確定要刪除')
  );
}

/**
 * Matches PTT's `(M)移動位置` prompt (`請輸入新次序:` rendered on row 22 inside `【我的最愛】`).
 * Returns `false` once PTT replaces row 23 with an error/press-any-key banner (e.g. `輸入範圍有誤! [按任意鍵繼續]`).
 */
export function isMoveFavoritePrompt(lines: string[]): boolean {
  if (isMainMenuScreen(lines)) return false;
  const line22 = lines[22] ?? '';
  const line23 = lines[23] ?? '';
  if (line23.includes('輸入範圍有誤') || line23.includes('任意鍵')) {
    return false;
  }
  return (
    /^\s*請輸入新次序\s*[:：]/.test(line22) ||
    /^\s*請輸入新次序\s*[:：]/.test(line23)
  );
}

// Column 0..2 selection cursor glyphs (`●`, `>`, legacy/custom PTT cursor symbols; excludes ASCII
// letters, digits, hyphens, brackets, and box-drawing borders so non-list lines cannot match).
const FAV_CURSOR_SRC =
  '(?:>>|=>|->|[●>＞》◆◇★☆◎■□▲△▼▽►▶▸▹▷→⇒➔➜➤➢➣»❯›※♠♥♣♦•‣⁃◉○◈❖*])';
const FAV_GLYPH_SRC = '[ˇ●☆◎★◆◇‧·!+*]';
const FAV_TAG_FOLLOW_SRC =
  '(?=(?:[A-Za-z0-9_.-]{2,}|MyFavFolder|我的最愛目錄|\\[目錄\\]|目錄|\\[分隔線\\]|分隔線|[-_=─━═]{3,})(?:\\s|$))';
// Matches optional tight flags attached to index/count (`3X`, `3XD`, `3)D`, `3-D`, `3)ˇ`, `3-ˇ`,
// `3ˇ`) and/or spaced unread markers, hidden `X`, and `D` (`NBRD_TAG` in pttbbs `mbbsd/board.c`).
// Captures: (1) tight 'D', (2) spaced 'D'.
const FAV_GAP_SRC =
  `(?:(?:[Xx)\\-](?:(D)|${FAV_GLYPH_SRC}+)?|${FAV_GLYPH_SRC}+)\\s+(?:${FAV_GLYPH_SRC}\\s+)*` +
  `|\\s+(?:${FAV_GLYPH_SRC}\\s+)*(?:(?:[Xx]?(D)|[Xx])\\s+${FAV_TAG_FOLLOW_SRC})?)`;

// Groups: (1) cursor, (2) 1-based index, (3) tight 'D', (4) spaced 'D', (5) token, (6) rest
const NUMBERED_FAV_ROW_RE = new RegExp(
  `^(?:\\s{0,2}(${FAV_CURSOR_SRC}))?\\s*(\\d{1,5})${FAV_GAP_SRC}(\\S+)(?:\\s+(.*))?$`,
);

// Groups: (1) cursor, (2) tight 'D', (3) spaced 'D', (4) token, (5) rest
const COUNT_FAV_ROW_RE = new RegExp(
  `^(?:\\s{0,2}(${FAV_CURSOR_SRC}))?\\s*(?:HOT|爆!?|\\d{1,6}|-)${FAV_GAP_SRC}(\\S+)(?:\\s+(.*))?$`,
);

// Groups: (1) cursor, (2) spaced 'D', (3) folder label token, (4) rest
const COUNT_FAV_FOLDER_ROW_RE = new RegExp(
  `^(?:\\s{0,2}(${FAV_CURSOR_SRC}))?\\s+(?:${FAV_GLYPH_SRC}\\s+)*(?:(D)\\s+)?(MyFavFolder|我的最愛目錄|\\[目錄\\]|目錄)(?:\\s+(.*))?$`,
  'i',
);

const UNNUMBERED_SEPARATOR_RE = new RegExp(
  `^(?:\\s{0,2}(${FAV_CURSOR_SRC}))?\\s*(?:[-_=─━═]{3,}|分隔線)(?:\\s|$)`,
);

const DEFAULT_FAV_FOLDER_TITLE = '我的最愛目錄';
const FOLDER_COL_LABEL_RE =
  /^(?:MyFavFolder|我的最愛目錄|我的最愛|\[目錄\]|目錄)(?=\s|$|[Σ◆◇◎●□■▽▼])\s*/i;
const FOLDER_GLYPH_MARKER_RE = /^[Σ◆◇◎●□■▽▼]\s*/;

function extractFavoriteFolderTitle(token: string, rest: string): string {
  let title = rest.trim();
  const tokenIsColumnLabel =
    token === '目錄' || token === '[目錄]' || token === '我的最愛目錄';
  if (!tokenIsColumnLabel) {
    // Strip at most ONE leading PTT folder column label so literal names like `目錄 1` or `我的最愛 投資` stay intact.
    title = title.replace(FOLDER_COL_LABEL_RE, '').trim();
  }
  // Strip at most ONE leading PTT folder glyph marker (Σ / ◆ / ◇ / ◎ / ● / □ / ■ / ▽ / ▼).
  title = title.replace(FOLDER_GLYPH_MARKER_RE, '').trim();
  return title || DEFAULT_FAV_FOLDER_TITLE;
}

function classifyFavoriteToken(
  token: string,
  rest: string,
): { kind: 'board' | 'folder' | 'separator'; board: string | null; folderTitle?: string } {
  const trimmedRest = rest.trim();
  const firstRestToken = trimmedRest.split(/\s+/)[0] ?? '';

  if (
    /^[-_=─━═·.]+$/.test(token) ||
    token === '分隔線' ||
    token === '[分隔線]' ||
    firstRestToken === '分隔線'
  ) {
    return { kind: 'separator', board: null };
  }

  if (
    token.toLowerCase() === 'myfavfolder' ||
    token === '目錄' ||
    token === '[目錄]' ||
    token === '我的最愛目錄' ||
    firstRestToken === '目錄' ||
    firstRestToken === '[目錄]' ||
    firstRestToken === '我的最愛' ||
    firstRestToken.startsWith('Σ') ||
    trimmedRest.startsWith('Σ')
  ) {
    return {
      kind: 'folder',
      board: null,
      folderTitle: extractFavoriteFolderTitle(token, trimmedRest),
    };
  }

  if (/^[A-Za-z0-9_.-]{1,24}$/.test(token) && /[A-Za-z0-9]/.test(token)) {
    return { kind: 'board', board: token };
  }

  return { kind: 'separator', board: null };
}

/**
 * Parses rows 3..22 of a PTT `【我的最愛】` screen into structured entries, preserving exact order
 * and board IDs while handling all real PTT markers (`●`, `ˇ`, `☆`, `◎`, `★`, `>`, `◆`, `◇`,
 * custom cursors, `D` `NBRD_TAG` rows, tight hidden-board `7X`/`7XD` `forsale`, hot/explode indicators),
 * ignoring explicit empty-folder placeholder lines, and classifying folders (`MyFavFolder` / `目錄`)
 * and separators (`------------` / `分隔線`).
 */
export function parseFavoritesScreen(lines: string[]): ParsedFavoritesScreen {
  const isArticleCountMode = isFavoritesArticleCountMode(lines);

  const entries: FavoriteScreenEntry[] = [];
  const boards: string[] = [];
  let cursorEntry: FavoriteScreenEntry | null = null;
  let minIndex: number | null = null;
  let maxIndex: number | null = null;

  for (let r = 3; r <= 22; r++) {
    const line = lines[r] ?? '';
    if (!line.trim()) continue;
    if (EMPTY_FAVORITES_LINE_RE.test(line)) continue;

    const sepMatch = UNNUMBERED_SEPARATOR_RE.exec(line);
    if (sepMatch) {
      const entry: FavoriteScreenEntry = {
        index: null,
        row: r,
        isCursor: Boolean(sepMatch[1]),
        kind: 'separator',
        board: null,
      };
      entries.push(entry);
      if (entry.isCursor) cursorEntry = entry;
      continue;
    }

    let isCursor = false;
    let isTagged = false;
    let index: number | null = null;
    let token = '';
    let rest = '';

    if (!isArticleCountMode) {
      const m = NUMBERED_FAV_ROW_RE.exec(line);
      if (!m) continue;
      isCursor = Boolean(m[1]);
      const parsedNum = parseInt(m[2], 10);
      index = Number.isFinite(parsedNum) && parsedNum > 0 ? parsedNum : null;
      isTagged = Boolean(m[3] || m[4]);
      token = m[5];
      rest = m[6] ?? '';
    } else {
      const countMatch = COUNT_FAV_ROW_RE.exec(line);
      if (countMatch) {
        isCursor = Boolean(countMatch[1]);
        isTagged = Boolean(countMatch[2] || countMatch[3]);
        token = countMatch[4];
        rest = countMatch[5] ?? '';
      } else {
        const folderMatch = COUNT_FAV_FOLDER_ROW_RE.exec(line);
        if (!folderMatch) continue;
        isCursor = Boolean(folderMatch[1]);
        isTagged = folderMatch[2] === 'D';
        token = folderMatch[3];
        rest = folderMatch[4] ?? '';
      }
    }

    const { kind, board, folderTitle } = classifyFavoriteToken(token, rest);
    const entry: FavoriteScreenEntry = {
      index,
      row: r,
      isCursor,
      kind,
      board,
      ...(folderTitle !== undefined ? { folderTitle } : {}),
      ...(isTagged ? { isTagged: true } : {}),
    };
    entries.push(entry);
    if (entry.isCursor) cursorEntry = entry;
    if (kind === 'board' && board) {
      boards.push(board);
    }
    if (index !== null) {
      if (minIndex === null || index < minIndex) minIndex = index;
      if (maxIndex === null || index > maxIndex) maxIndex = index;
    }
  }

  const row22 = lines[22] ?? '';
  const isFullPage =
    entries.length >= 20 || (Boolean(row22.trim()) && !EMPTY_FAVORITES_LINE_RE.test(row22));

  return {
    entries,
    boards,
    cursorEntry,
    minIndex,
    maxIndex,
    isFullPage,
  };
}

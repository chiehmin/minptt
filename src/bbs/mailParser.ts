import {
  buildMailRichLines,
  hasNonBlackAnsiBackground,
  type AnsiTextRun,
} from '../../shared/mailLines';
import type { ArticleLine, MailSummary } from '../../shared/types';

// Column 0..2 selection cursor glyphs (matches pttbbs standard `●`/`>` and custom cursors).
const MAIL_CURSOR_SRC =
  '(?:>>|=>|->|[●>＞》◆◇★☆◎■□▲△▼▽►▶▸▹▷→⇒➔➜➤➢➣»❯›※♠♥♣♦•‣⁃◉○◈❖*])';

// Standard pttbbs mail list row (rows 3..22):
// e.g. "●  125 + 12/26 cmturtle     □ [通知] 測試標題"
//      "●  125+ 12/26 cmturtle      □ 緊鄰未讀旗標"
//      "   124    1/05 SYSOP        ◇ 歡迎光臨批踢踢"
//      "   123 M 12/24 alice(nick)  R: 未讀標記回覆"
// Requires whitespace between index and date when no status flag is present.
const MAIL_ROW_RE = new RegExp(
  `^(?:\\s{0,2}(${MAIL_CURSOR_SRC}))?\\s*(\\d{1,6})(?:\\s*([+MmRrDd*!s])\\s*|\\s+)(\\d{1,2}\\/\\d{2})\\s+(\\S+)\\s+(.*)$`,
);

export interface MailListScreenRow extends MailSummary {
  /** Terminal row index (3..22). */
  row: number;
  /** True when PTT's selection cursor glyph highlights this row. */
  isCursor: boolean;
  /** Raw single-character status flag (e.g. '+', 'm', 'M', 'r', 'R', 'D', or ''). */
  flag: string;
  /** True when marked for deletion (`D` or `d`). */
  isDeleted: boolean;
}

export interface ParsedMailListScreen {
  rows: MailListScreenRow[];
  cursorEntry: MailListScreenRow | null;
  /** Highest parsed mail index visible on rows 3..22, including `D`-marked rows. */
  maxSeenIndex: number;
}

/**
 * Extracts the bare PTT/mail user ID from strings like `"alice (愛麗絲)"` or `"alice(nick)"`.
 */
export function stripMailAuthorNickname(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutNick = trimmed.replace(/\(.*$/, '').trim();
  return (withoutNick || trimmed).split(/\s+/)[0] || '';
}

function parseMailRow(raw: string, row: number): MailListScreenRow | null {
  const line = raw.replace(/\s+$/, '');
  if (!line.trim()) return null;
  const m = MAIL_ROW_RE.exec(line);
  if (!m) return null;

  const index = parseInt(m[2], 10);
  if (!Number.isFinite(index) || index <= 0) return null;

  const isCursor = Boolean(m[1]);
  const flag = (m[3] || '').trim();
  const isDeleted = flag === 'D' || flag === 'd';
  const date = m[4].trim();
  const rawAuthor = m[5].trim();
  const author = stripMailAuthorNickname(rawAuthor) || rawAuthor;
  const rawTitle = m[6].trim();
  const isReply = /^(?:R:|Re:)/i.test(rawTitle);
  const title = rawTitle.replace(/^[□◇●]\s*/, '').replace(/^R:\s*/, 'Re: ').trim();

  return {
    row,
    isCursor,
    flag,
    isDeleted,
    index,
    date,
    author,
    title: title || '(無標題)',
    isUnread: flag === '+' || flag === 'M' || flag === 'R',
    isReplied: flag === 'r' || flag === 'R',
    isMarked: flag === 'm' || flag === 'M',
    isReply,
  };
}

/**
 * Parse a full 24x80 pttbbs mail list screen (rows 3..22) including cursor and deleted-row
 * metadata so callers can strictly verify cursor positioning before opening or deleting a letter.
 */
export function parseMailListScreen(lines: readonly string[]): ParsedMailListScreen {
  const rows: MailListScreenRow[] = [];
  let cursorEntry: MailListScreenRow | null = null;
  let maxSeenIndex = 0;
  for (let r = 3; r <= 22; r++) {
    const parsed = parseMailRow(lines[r] ?? '', r);
    if (!parsed) continue;
    if (parsed.index > maxSeenIndex) {
      maxSeenIndex = parsed.index;
    }
    if (parsed.isCursor) {
      cursorEntry = parsed;
    }
    if (!parsed.isDeleted) {
      rows.push(parsed);
    }
  }
  return { rows, cursorEntry, maxSeenIndex };
}

/**
 * Parse visible mail rows from a pttbbs 80x24 screen (rows 3..22).
 */
export function parseMailListLines(lines: string[]): MailSummary[] {
  const mails: MailSummary[] = [];

  for (let i = 0; i < lines.length; i++) {
    const parsed = parseMailRow(lines[i] ?? '', i);
    if (!parsed || parsed.isDeleted) continue;

    mails.push({
      index: parsed.index,
      date: parsed.date,
      author: parsed.author,
      title: parsed.title,
      isUnread: parsed.isUnread,
      isReplied: parsed.isReplied,
      isMarked: parsed.isMarked,
      isReply: parsed.isReply,
    });
  }

  return mails;
}

export interface MailPagerStatus {
  startLine: number | null;
  endLine: number | null;
  percent: number | null;
  isEnd: boolean;
}

/**
 * Parse pttbbs article/mail pager footer line (row 23):
 * e.g. "  瀏覽 第 1/2 頁 ( 52%)  目前顯示: 第 01~23 行  (y)回應..."
 */
export function parseMailPagerFooter(footerLine: string): MailPagerStatus {
  const rangeMatch = /第\s*(\d+)\s*~\s*(\d+)\s*行/.exec(footerLine);
  const pctMatch = /\(\s*(\d+)%\s*\)/.exec(footerLine);
  const pageMatch = /第\s*(\d+)(?:~(\d+))?\s*\/\s*(\d+)\s*頁/.exec(footerLine);
  const startLine = rangeMatch ? parseInt(rangeMatch[1], 10) : null;
  const endLine = rangeMatch ? parseInt(rangeMatch[2], 10) : null;
  const percent = pctMatch ? parseInt(pctMatch[1], 10) : null;
  const hasUnclosedParen = /\([^)]*$/.test(footerLine.trimEnd());
  const atLastPageWithoutPct =
    percent === null &&
    !hasUnclosedParen &&
    pageMatch !== null &&
    parseInt(pageMatch[2] ?? pageMatch[1], 10) >= parseInt(pageMatch[3], 10);
  const isEnd =
    percent === 100 ||
    atLastPageWithoutPct ||
    footerLine.includes('100%') ||
    footerLine.includes('文章已結束');

  return { startLine, endLine, percent, isEnd };
}

export interface RawMailScreenLine {
  text: string;
  runs?: AnsiTextRun[];
}

/**
 * Merge newly scrolled pager screen items into accumulated items using pttbbs's
 * exact displayed line range to eliminate overlaps without dropping lines.
 */
export function mergePagerPageEntries<T>(
  accumulated: T[],
  pageItems: T[],
  prevEndLine: number | null,
  nextStartLine: number | null,
  getText: (item: T) => string,
): T[] {
  if (accumulated.length === 0) {
    return [...pageItems];
  }
  if (prevEndLine !== null && nextStartLine !== null) {
    const overlap = prevEndLine - nextStartLine + 1;
    if (overlap >= 0 && overlap < pageItems.length) {
      return [...accumulated, ...pageItems.slice(overlap)];
    }
    if (overlap >= pageItems.length) {
      return accumulated;
    }
  }
  // Fallback when line range is absent: find suffix/prefix overlap
  const maxOverlap = Math.min(accumulated.length, pageItems.length);
  for (let k = maxOverlap; k > 0; k--) {
    let matches = true;
    for (let i = 0; i < k; i++) {
      if (getText(accumulated[accumulated.length - k + i]) !== getText(pageItems[i])) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return [...accumulated, ...pageItems.slice(k)];
    }
  }
  return [...accumulated, ...pageItems];
}

/**
 * Merge newly scrolled pager screen lines into accumulated lines using pttbbs's
 * exact displayed line range to eliminate overlaps without dropping lines.
 */
export function mergePagerPageLines(
  accumulated: string[],
  pageLines: string[],
  prevEndLine: number | null,
  nextStartLine: number | null,
): string[] {
  return mergePagerPageEntries(accumulated, pageLines, prevEndLine, nextStartLine, (l) => l);
}

/**
 * Extract mail metadata (author, title, date) and clean body lines (plus
 * ANSI-styled `richLines`) from raw accumulated pttbbs mail lines.
 */
export function parseMailContent(
  rawLines: string[],
  fallback: { author?: string; title?: string; date?: string } = {},
  rawRuns?: readonly (readonly AnsiTextRun[] | undefined)[],
): {
  author: string;
  authorId: string;
  title: string;
  date: string;
  bodyLines: string[];
  richLines: ArticleLine[];
} {
  let author = fallback.author || '';
  let title = fallback.title || '';
  let date = fallback.date || '';

  let seenAuthor = false;
  let seenTitle = false;
  let seenDate = false;
  let bodyStart = 0;
  const headerScanLimit = Math.min(6, rawLines.length);
  for (let i = 0; i < headerScanLimit; i++) {
    const trimmed = rawLines[i].trim();
    if (!seenAuthor && trimmed.startsWith('作者')) {
      const m = /^作者\s*[:：]?\s*(.+?)(?:\s+看板\s*[:：].*)?$/.exec(trimmed);
      if (m) author = m[1].trim();
      seenAuthor = true;
      bodyStart = i + 1;
    } else if (!seenTitle && trimmed.startsWith('標題')) {
      const m = /^標題\s*[:：]?\s*(.+)$/.exec(trimmed);
      if (m) title = m[1].trim();
      seenTitle = true;
      bodyStart = i + 1;
    } else if (!seenDate && trimmed.startsWith('時間')) {
      const m = /^時間\s*[:：]?\s*(.+)$/.exec(trimmed);
      if (m) date = m[1].trim();
      seenDate = true;
      bodyStart = i + 1;
    } else if (bodyStart > 0 && /^─{6,}$/.test(trimmed)) {
      bodyStart = i + 1;
      break;
    } else if (bodyStart > 0) {
      break;
    }
  }

  const rawBodyLines = rawLines.slice(bodyStart).map((l) => l.replace(/\s+$/, ''));
  const rawBodyRuns = rawRuns ? rawRuns.slice(bodyStart) : undefined;
  let start = 0;
  let end = rawBodyLines.length;
  const isBlankRow = (idx: number) =>
    rawBodyLines[idx].trim() === '' && !hasNonBlackAnsiBackground(rawBodyRuns?.[idx]);
  while (start < end && isBlankRow(start)) start++;
  while (end > start && isBlankRow(end - 1)) end--;

  const bodyLines = rawBodyLines.slice(start, end);
  const bodyRuns = rawBodyRuns?.slice(start, end);
  const richLines = buildMailRichLines(bodyLines, bodyRuns);

  const authorId =
    stripMailAuthorNickname(author) || stripMailAuthorNickname(fallback.author || '');
  return {
    author: author.replace(/\s*\(\s*\)$/, '').trim() || authorId,
    authorId,
    title: title || fallback.title || '(無標題)',
    date: date || fallback.date || '',
    bodyLines,
    richLines,
  };
}

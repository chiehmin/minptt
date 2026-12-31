const PTT_CTIME_MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

const PTT_CTIME_RE =
  /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(\d{4})$/i;

const NAIVE_YMD_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

const PTT_AUTHOR_RE = /^([^()\s]+)\s*\((.*)\)$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export interface FormattedArticleDate {
  /** Compact display string without English weekday/month (e.g. `2026/12/29 00:47`). */
  short: string;
  /** Full display string preserving seconds when available (e.g. `2026/12/29 00:47:39`). */
  full: string;
}

/**
 * Formats PTT POSIX `ctime` timestamps (e.g. `Tue Dec 29 00:47:39 2026`) and naive
 * `YYYY/MM/DD HH:MM(:SS)` strings into localized `YYYY/MM/DD HH:MM` without weekday.
 * Preserves unrecognized or timezone-qualified strings unchanged.
 */
export function formatPttArticleDate(raw?: string | null): FormattedArticleDate {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { short: '', full: '' };

  const ctime = PTT_CTIME_RE.exec(trimmed);
  if (ctime) {
    const monthStr = PTT_CTIME_MONTHS[ctime[1].toLowerCase()];
    const month = Number(monthStr);
    const day = Number(ctime[2]);
    const hour = Number(ctime[3]);
    const minute = Number(ctime[4]);
    const second = ctime[5] !== undefined ? Number(ctime[5]) : 0;
    const year = Number(ctime[6]);
    if (monthStr && isValidCalendarTime(year, month, day, hour, minute, second)) {
      const short = `${year}/${monthStr}/${pad2(day)} ${pad2(hour)}:${pad2(minute)}`;
      const full = ctime[5] !== undefined ? `${short}:${pad2(second)}` : short;
      return { short, full };
    }
    return { short: trimmed, full: trimmed };
  }

  const ymd = NAIVE_YMD_RE.exec(trimmed);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    const hour = Number(ymd[4]);
    const minute = Number(ymd[5]);
    const second = ymd[6] !== undefined ? Number(ymd[6]) : 0;
    if (isValidCalendarTime(year, month, day, hour, minute, second)) {
      const short = `${year}/${pad2(month)}/${pad2(day)} ${pad2(hour)}:${pad2(minute)}`;
      const full = ymd[6] !== undefined ? `${short}:${pad2(second)}` : short;
      return { short, full };
    }
  }

  return { short: trimmed, full: trimmed };
}

const SHORT_DATE_WITH_TIME_RE = /^(\d{4}\/\d{2}\/\d{2})\s+\d{2}:\d{2}$/;
const ISO_OR_SLASH_DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/;
const MD_WITH_TIME_RE = /^(\d{1,2}\/\d{1,2})\s+\d{2}:\d{2}(?::\d{2})?$/;

/**
 * Formats a PTT article timestamp down to date-only (e.g. `Sun Dec 27 20:01:24 2026` → `2026/12/27`,
 * `12/27` → `12/27`) so compact saved-article metadata rows never squeeze the author ID.
 */
export function formatPttArticleDateOnly(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';

  const formatted = formatPttArticleDate(trimmed).short;
  const fromShort = SHORT_DATE_WITH_TIME_RE.exec(formatted);
  if (fromShort) return fromShort[1];

  const ymd = ISO_OR_SLASH_DATE_RE.exec(trimmed);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (isValidCalendarTime(year, month, day, 0, 0, 0)) {
      return `${year}/${pad2(month)}/${pad2(day)}`;
    }
  }

  const md = MD_WITH_TIME_RE.exec(trimmed);
  if (md) return md[1];

  return formatted;
}

export interface ParsedAuthorDisplay {
  id: string;
  nickname: string | null;
}

/**
 * Splits a PTT `id (nickname)` author string into `id` and `nickname`, dropping empty
 * nicknames or nicknames that duplicate the user ID (case-insensitive).
 */
export function parsePttAuthorDisplay(
  author?: string | null,
  authorId?: string | null,
): ParsedAuthorDisplay {
  const rawAuthor = (author ?? '').trim();
  const rawId = (authorId ?? '').trim();

  if (rawAuthor) {
    const match = PTT_AUTHOR_RE.exec(rawAuthor);
    if (match) {
      const id = rawId || match[1].trim();
      const nick = match[2].trim();
      const nickname = nick && nick.toLowerCase() !== id.toLowerCase() ? nick : null;
      return { id, nickname };
    }
    return { id: rawAuthor, nickname: null };
  }

  return { id: rawId, nickname: null };
}

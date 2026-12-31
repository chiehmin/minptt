import type {
  ArticleDetail,
  ArticleLine,
  MediaItem,
  PushItem,
  PushTag,
  RichSegment,
} from './types.js';
import {
  appendPushesToArticleDetail,
  dedupeNestPushesByFloor,
  isNestCommentArticle,
} from './polling.js';
import { getDisplayColumns, tokenizeCommentText } from './pttParserCore.js';

/**
 * Header of an 80-column PTT BBS push row (`推/噓/→ userid : ...`).
 */
const BBS_PUSH_HEADER_RE = /^(推|噓|→)\s+([A-Za-z][A-Za-z0-9_]{1,15})\s*[:：](.*)$/;

/**
 * Trailing push timestamp (`MM/DD HH:MM`) at the end of a BBS push row.
 * Negative lookbehind avoids splitting digits (e.g. `112/27`) when content abuts the timestamp with 0 spaces.
 */
const BBS_TRAILING_DATETIME_RE = /(?<!\d)(\d{1,2}\/\d{2}\s+\d{2}:\d{2})\s*$/;

const IPV4_OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_SRC = `(?:${IPV4_OCTET}\\.){3}(?:${IPV4_OCTET}|\\*)`;
// IPv6: either compressed (`::`) or 4+ hextets (`a:b:c:d`), avoiding false positives on `HH:MM:SS`
const IPV6_SRC =
  '(?:(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F*]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F:*]{0,19}|::[0-9a-fA-F:*]{1,19})';
const COUNTRY_LABEL_SRC = '(?:\\([\\u4e00-\\u9fffA-Za-z][^\\s()]{0,11}\\)|[\\u4e00-\\u9fff]{2,6})';

// IPv4/IPv6 before MM/DD HH:MM, allowing 0 spaces between content and IP (while not stripping URL hosts like http://1.2.3.4)
const TRAILING_IPV4_META_RE = new RegExp(
  `^(.*?)(?:\\s+|(?<![0-9/:.@]))(${IPV4_SRC}(?:[ \\t]+${COUNTRY_LABEL_SRC})?)$`,
);
const TRAILING_IPV6_META_RE = new RegExp(
  `^(.*?)(?:\\s+|(?<![A-Za-z0-9/:.@]))(${IPV6_SRC}(?:[ \\t]+${COUNTRY_LABEL_SRC})?)$`,
);
// Standalone country label (without IP) separated from preceding content (or colon) by 2+ spaces
const TRAILING_COUNTRY_ONLY_RE = new RegExp(`^(.*?)\\s{2,}(${COUNTRY_LABEL_SRC})$`);

const ENDS_MID_URL_RE = /https?:\/\/[^\s]+$/i;
const URL_CONTINUATION_LINE_RE = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;

const BBS_META_LINE_RE =
  /^(?:※\s*(?:編輯|發信站|文章網址|轉錄者)\s*[:：]|※\s*[A-Za-z0-9_]+:轉錄至看板\s)/;

const BBS_STATUS_BAR_RE =
  /(?:瀏覽\s+第\s+\d+(?:~\d+)?\s*\/\s*\d+\s*頁|目前顯示\s*[:：]\s*第\s*\d+\s*~\s*\d+\s*行)/;

const PUSH_DATETIME_RE = /(\d{1,2})\/(\d{1,2})(?:\/\d{4})?\s+(\d{2}):(\d{2})/;

interface ParsedBbsPushLine {
  tag: PushTag;
  userId: string;
  content: string;
  ipDatetime: string;
  endedMidUrl: boolean;
}

function parseBbsPushLine(line: string): ParsedBbsPushLine | null {
  const headerMatch = BBS_PUSH_HEADER_RE.exec(line);
  if (!headerMatch) return null;

  const tag = headerMatch[1] as PushTag;
  const userId = headerMatch[2];
  const rest = headerMatch[3];

  const dtMatch = BBS_TRAILING_DATETIME_RE.exec(rest);
  if (!dtMatch || dtMatch.index === undefined) return null;

  const rawDt = dtMatch[1].replace(/\s+/g, ' ').trim();
  if (!parseMonthDayTime(rawDt)) return null;

  const beforeDt = rest.slice(0, dtMatch.index);
  const trailingSpacesBeforeDt = beforeDt.length - beforeDt.trimEnd().length;
  const rawBody = beforeDt.trimEnd();
  let content = rawBody.trimStart();
  let ipOrCountry = '';

  // Extract optional IPv4 / IPv6 / country metadata immediately preceding MM/DD HH:MM.
  // Match strictly against the trailing window so very long lines never trigger O(N^2) backtracking.
  if (content.length > 0 && trailingSpacesBeforeDt >= 1 && trailingSpacesBeforeDt <= 2) {
    const TAIL_WINDOW = 96;
    const contentSliceStart = Math.max(0, content.length - TAIL_WINDOW);
    const contentPrefix = contentSliceStart > 0 ? content.slice(0, contentSliceStart) : '';
    const contentTail = contentSliceStart > 0 ? content.slice(contentSliceStart) : content;
    const ipv4Match = TRAILING_IPV4_META_RE.exec(contentTail);
    if (ipv4Match) {
      content = (contentPrefix + ipv4Match[1]).trimEnd();
      ipOrCountry = ipv4Match[2].replace(/\s+/g, ' ').trim();
    } else {
      const ipv6Match = TRAILING_IPV6_META_RE.exec(contentTail);
      if (ipv6Match) {
        content = (contentPrefix + ipv6Match[1]).trimEnd();
        ipOrCountry = ipv6Match[2].replace(/\s+/g, ' ').trim();
      } else {
        const rawSliceStart = Math.max(0, rawBody.length - TAIL_WINDOW);
        const rawPrefix = rawSliceStart > 0 ? rawBody.slice(0, rawSliceStart) : '';
        const rawTail = rawSliceStart > 0 ? rawBody.slice(rawSliceStart) : rawBody;
        const countryMatch = TRAILING_COUNTRY_ONLY_RE.exec(rawTail);
        if (countryMatch) {
          content = (rawPrefix + countryMatch[1]).trim();
          ipOrCountry = countryMatch[2].trim();
        }
      }
    }
  }

  const ipDatetime = ipOrCountry ? `${ipOrCountry} ${rawDt}` : rawDt;
  const endedMidUrl = trailingSpacesBeforeDt === 0 && ENDS_MID_URL_RE.test(content);
  return { tag, userId, content, ipDatetime, endedMidUrl };
}

function isSkippableBbsFooterOrStatus(trimmed: string): boolean {
  if (!trimmed) return false;
  if (trimmed === '--') return true;
  if (BBS_META_LINE_RE.test(trimmed)) return true;
  if (BBS_STATUS_BAR_RE.test(trimmed)) return true;
  return false;
}

function buildArticleLine(rawText: string): ArticleLine {
  const segments = tokenizeCommentText(rawText);
  const isQuote =
    rawText.startsWith('※ 引述') || rawText.startsWith(': ') || rawText.startsWith('> ');
  return {
    segments,
    ...(isQuote ? { isQuote: true } : {}),
  };
}

function extractMediaFromSegments(
  segments: RichSegment[],
  seenUrls: Set<string>,
  floor: number,
  author: string | undefined,
  out: MediaItem[],
): void {
  for (const seg of segments) {
    if (seg.type === 'image' && !seenUrls.has(seg.url)) {
      seenUrls.add(seg.url);
      out.push({
        id: `push-${floor}-${out.length}`,
        url: seg.url,
        originalUrl: seg.originalUrl,
        source: 'push',
        floor,
        ...(author ? { author } : {}),
      });
    }
  }
}

/**
 * Parses 80-column PTT BBS article screen lines captured from the bottom of an article
 * into structured `PushItem[]` (including URL/image/YouTube/`>>N` floorRef tokenization,
 * image `MediaItem[]` extraction, and OP inline replies placed between pushes).
 */
export function parseBbsTailLines(screenLines: string[], authorId?: string): PushItem[] {
  const normalizedAuthor = authorId?.trim().toLowerCase() || '';
  const pushes: PushItem[] = [];
  let pendingInline: string[] = [];

  const flushPendingInline = () => {
    if (pushes.length === 0 || pendingInline.length === 0) {
      pendingInline = [];
      return;
    }

    let start = 0;
    let end = pendingInline.length - 1;
    while (start <= end && pendingInline[start].trim() === '') start++;
    while (end >= start && pendingInline[end].trim() === '') end--;

    if (start <= end) {
      const target = pushes[pushes.length - 1];
      const replyLines: ArticleLine[] = [];
      const seenUrls = new Set(target.media.map((m) => m.url));

      for (let i = start; i <= end; i++) {
        const line = buildArticleLine(pendingInline[i]);
        replyLines.push(line);
        extractMediaFromSegments(
          line.segments,
          seenUrls,
          target.floor,
          authorId?.trim() || undefined,
          target.media,
        );
      }

      target.inlineReplies = target.inlineReplies
        ? [...target.inlineReplies, ...replyLines]
        : replyLines;
    }

    pendingInline = [];
  };

  let prevLineEndedMidUrl = false;

  for (let i = 0; i < screenLines.length; i++) {
    const line = screenLines[i].replace(/\r$/, '').trimEnd();
    const trimmed = line.trim();

    if (isSkippableBbsFooterOrStatus(trimmed)) {
      prevLineEndedMidUrl = false;
      continue;
    }

    let parsed = parseBbsPushLine(line);
    if (!parsed && BBS_PUSH_HEADER_RE.test(line)) {
      // Handle 80-column wrapped push row (e.g. long URL pushing timestamp onto next row)
      if (i + 1 < screenLines.length) {
        const nextLine = screenLines[i + 1].replace(/\r$/, '').trimEnd();
        const nextTrimmed = nextLine.trim();
        if (
          nextTrimmed &&
          !isSkippableBbsFooterOrStatus(nextTrimmed) &&
          !BBS_PUSH_HEADER_RE.test(nextLine)
        ) {
          const joined =
            ENDS_MID_URL_RE.test(line) && !/^\s/.test(nextLine)
              ? `${line}${nextLine}`
              : `${line} ${nextLine.trimStart()}`;
          const joinedParsed = parseBbsPushLine(joined);
          if (joinedParsed) {
            parsed = joinedParsed;
            i++;
          }
        }
      }
      if (!parsed) {
        // Clipped/wrapped push row without timestamp: never misclassify as an OP inline reply
        prevLineEndedMidUrl = ENDS_MID_URL_RE.test(line);
        continue;
      }
    }

    if (parsed) {
      flushPendingInline();

      const { tag, userId, content, ipDatetime, endedMidUrl } = parsed;
      const floor = pushes.length + 1;
      const segments = tokenizeCommentText(content);
      const media: MediaItem[] = [];
      extractMediaFromSegments(segments, new Set<string>(), floor, userId, media);

      pushes.push({
        floor,
        tag,
        userId,
        content,
        segments,
        ipDatetime,
        isOp: Boolean(normalizedAuthor && userId.toLowerCase() === normalizedAuthor),
        media,
      });
      prevLineEndedMidUrl = endedMidUrl;
      continue;
    }

    // Ignore article headers, body, and blank padding prior to the first visible push
    if (pushes.length === 0) {
      prevLineEndedMidUrl = ENDS_MID_URL_RE.test(line);
      continue;
    }

    // Avoid misclassifying wrapped long-URL continuation lines as OP inline replies
    if (
      prevLineEndedMidUrl &&
      line.length > 0 &&
      !/^\s/.test(line) &&
      URL_CONTINUATION_LINE_RE.test(line)
    ) {
      if (
        pendingInline.length > 0 &&
        ENDS_MID_URL_RE.test(pendingInline[pendingInline.length - 1])
      ) {
        pendingInline[pendingInline.length - 1] += line;
      }
      prevLineEndedMidUrl = true;
      continue;
    }

    pendingInline.push(line);
    prevLineEndedMidUrl = ENDS_MID_URL_RE.test(line);
  }

  flushPendingInline();
  return pushes;
}

interface ParsedMonthDayTime {
  month: number;
  day: number;
  hour: number;
  minute: number;
  key: string;
}

function parseMonthDayTime(ipDatetime: string): ParsedMonthDayTime | null {
  const m = PUSH_DATETIME_RE.exec(ipDatetime);
  if (!m) return null;
  const month = parseInt(m[1], 10);
  const day = parseInt(m[2], 10);
  const hour = parseInt(m[3], 10);
  const minute = parseInt(m[4], 10);
  if (
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(minute) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  const key = `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { month, day, hour, minute, key };
}

/**
 * Compares two `MM/DD HH:MM` timestamps chronologically, accounting for
 * year rollover between December (`12/xx`) and January (`01/xx`).
 * Returns `-1` if `candidate < reference`, `0` if same minute, `1` if `candidate > reference`.
 */
function compareTimestamps(
  candidate: ParsedMonthDayTime,
  reference: ParsedMonthDayTime,
): -1 | 0 | 1 {
  if (candidate.key === reference.key) return 0;
  if (reference.month === 12 && candidate.month === 1) return 1;
  if (reference.month === 1 && candidate.month === 12) return -1;
  const candVal = ((candidate.month * 32 + candidate.day) * 24 + candidate.hour) * 60 + candidate.minute;
  const refVal = ((reference.month * 32 + reference.day) * 24 + reference.hour) * 60 + reference.minute;
  return candVal > refVal ? 1 : -1;
}

function toUtcMinutes(year: number, ts: ParsedMonthDayTime): number | null {
  const d = new Date(Date.UTC(year, ts.month - 1, ts.day, ts.hour, ts.minute));
  if (d.getUTCMonth() !== ts.month - 1 || d.getUTCDate() !== ts.day) return null;
  return Math.floor(d.getTime() / 60_000);
}

/**
 * Checks whether two `MM/DD HH:MM` timestamps are within `maxMinutes` of each other,
 * handling midnight, month-end (including leap-year Feb 29), and Dec->Jan rollover cleanly.
 */
function isTimestampWithinMinutes(
  a: ParsedMonthDayTime | null,
  b: ParsedMonthDayTime | null,
  maxMinutes: number,
): boolean {
  if (!a || !b) return false;
  const yearPairs: Array<[number, number]> = [
    [2025, 2025],
    [2024, 2024],
  ];
  if (a.month === 12 && b.month === 1) {
    yearPairs.push([2025, 2026]);
  } else if (a.month === 1 && b.month === 12) {
    yearPairs.push([2026, 2025]);
  }

  for (const [ya, yb] of yearPairs) {
    const ma = toUtcMinutes(ya, a);
    const mb = toUtcMinutes(yb, b);
    if (ma !== null && mb !== null && Math.abs(ma - mb) <= maxMinutes) {
      return true;
    }
  }
  return false;
}

function hasNonAsciiChar(text: string): boolean {
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) > 0x7f) return true;
  }
  return false;
}

/**
 * Matches PTT Big5 `?` substitution where non-Big5 characters (e.g. emoji / rare CJK)
 * in `targetNorm` were replaced by `?` or `??` in `realNorm`.
 * Anchors `parts[0]` at index 0 and `parts[last]` at the end of `targetNorm`, requiring
 * every `?+` gap to replace a non-empty substring containing at least one non-ASCII character.
 */
function matchesBig5QuestionMarkSubstitution(realNorm: string, targetNorm: string): boolean {
  if (!realNorm.includes('?') || targetNorm.length < 4) return false;

  const parts = realNorm.split(/\?+/);
  const qRuns = realNorm.match(/\?+/g);
  if (parts.length < 2 || !qRuns) return false;

  let nonWildLen = 0;
  for (const part of parts) nonWildLen += part.length;
  if (nonWildLen < 4) return false;

  const firstPart = parts[0];
  let cursor = 0;
  if (firstPart.length > 0) {
    if (!targetNorm.startsWith(firstPart)) return false;
    cursor = firstPart.length;
  }

  const lastIdx = parts.length - 1;
  const lastPart = parts[lastIdx];
  let endLimit = targetNorm.length;
  if (lastPart.length > 0) {
    if (!targetNorm.endsWith(lastPart)) return false;
    endLimit = targetNorm.length - lastPart.length;
    if (endLimit < cursor) return false;
  }

  let hasNonAsciiSub = false;
  const isValidGap = (gap: string, expectedQs: string): boolean => {
    if (gap.length === 0) return false;
    if (hasNonAsciiChar(gap)) {
      hasNonAsciiSub = true;
      return true;
    }
    return gap === expectedQs;
  };

  for (let i = 1; i < lastIdx; i++) {
    const part = parts[i];
    const expectedQs = qRuns[i - 1] ?? '?';
    let searchFrom = cursor;
    let matchedPos = -1;
    while (searchFrom <= endLimit - part.length) {
      const pos = targetNorm.indexOf(part, searchFrom);
      if (pos < 0 || pos + part.length > endLimit) break;
      const gap = targetNorm.slice(cursor, pos);
      if (isValidGap(gap, expectedQs)) {
        matchedPos = pos;
        break;
      }
      searchFrom = pos + 1;
    }
    if (matchedPos < 0) return false;
    cursor = matchedPos + part.length;
  }

  const finalGap = targetNorm.slice(cursor, endLimit);
  return isValidGap(finalGap, qRuns[qRuns.length - 1] ?? '?') && hasNonAsciiSub;
}

export interface OptimisticPushCandidate {
  userId: string;
  content: string;
  ipDatetime: string;
  baseCount: number;
}

function optimisticMatchesRealPush(
  real: PushItem,
  opt: OptimisticPushCandidate,
  targetNorm: string,
  isPlaceholderUser: boolean,
): boolean {
  if (!isPlaceholderUser && real.userId.toLowerCase() !== opt.userId.toLowerCase()) {
    return false;
  }
  if (isPlaceholderUser && targetNorm.length === 0) {
    return false;
  }
  const realNorm = normalizePushContent(real.content);
  if (realNorm === targetNorm) return true;
  const minLen = Math.min(realNorm.length, targetNorm.length);
  if (minLen >= 4 && (realNorm.includes(targetNorm) || targetNorm.includes(realNorm))) {
    return true;
  }
  if (matchesBig5QuestionMarkSubstitution(realNorm, targetNorm)) {
    return true;
  }
  return false;
}

/**
 * Shared optimistic-to-real push matcher used by both `App.tsx` (`applyRecentlyPushedArticle`)
 * and `ArticleReader.tsx` (`reconcileOptimisticPushes`):
 * - Pass 1: searches forward from `max(minMatchIdx, min(opt.baseCount, realPushes.length))`
 * - Pass 2: searches backward up to 5 pushes before `primaryStart` (for OP deleting earlier pushes),
 *   strictly requiring `±2 minute` timestamp proximity so stale refreshes never false-match older pushes
 */
export function findMatchingRealPushIndex(
  realPushes: PushItem[],
  opt: OptimisticPushCandidate,
  usedRealIndices: ReadonlySet<number>,
  minMatchIdx = 0,
): number {
  const floorIdx = Math.max(0, minMatchIdx);
  const primaryStart = Math.max(floorIdx, Math.min(opt.baseCount, realPushes.length));
  const targetNorm = normalizePushContent(opt.content);
  const isPlaceholderUser = !opt.userId || opt.userId === '你';

  for (let i = primaryStart; i < realPushes.length; i++) {
    if (usedRealIndices.has(i)) continue;
    if (optimisticMatchesRealPush(realPushes[i], opt, targetNorm, isPlaceholderUser)) {
      return i;
    }
  }

  const lookbackFloor = Math.max(floorIdx, primaryStart - 5);
  if (lookbackFloor < primaryStart) {
    const optTs = parseMonthDayTime(opt.ipDatetime);
    if (optTs) {
      for (let i = primaryStart - 1; i >= lookbackFloor; i--) {
        if (usedRealIndices.has(i)) continue;
        const real = realPushes[i];
        if (!optimisticMatchesRealPush(real, opt, targetNorm, isPlaceholderUser)) {
          continue;
        }
        const realTs = parseMonthDayTime(real.ipDatetime);
        if (isTimestampWithinMinutes(realTs, optTs, 2)) {
          return i;
        }
      }
    }
  }

  return -1;
}

function stripOptimisticPushItems(pushes: readonly PushItem[]): PushItem[] {
  if (!pushes.some((p) => p.isOptimistic)) return pushes as PushItem[];
  return pushes.filter((p) => !p.isOptimistic);
}

function normalizePushContent(content: string): string {
  return content.replace(/\s+/g, ' ').trim();
}

function pushContentsMatch(existingContent: string, tailContent: string): boolean {
  const a = normalizePushContent(existingContent);
  const b = normalizePushContent(tailContent);
  if (a === b) return true;
  if (!a || !b) return false;

  // Allow prefix match when 80-column BBS rendering wraps or truncates a long URL or long line
  if (a.length > b.length && a.startsWith(b)) {
    return b.includes('http://') || b.includes('https://') || getDisplayColumns(b) >= 24;
  }
  if (b.length > a.length && b.startsWith(a)) {
    return a.includes('http://') || a.includes('https://') || getDisplayColumns(a) >= 24;
  }
  return false;
}

function pushesMatch(existingPush: PushItem, tailPush: PushItem): boolean {
  if (existingPush.tag !== tailPush.tag) return false;
  if (existingPush.userId.trim().toLowerCase() !== tailPush.userId.trim().toLowerCase()) {
    return false;
  }

  const tsA = parseMonthDayTime(existingPush.ipDatetime);
  const tsB = parseMonthDayTime(tailPush.ipDatetime);
  if (tsA && tsB) {
    if (tsA.key !== tsB.key) return false;
  } else if (existingPush.ipDatetime.trim() !== tailPush.ipDatetime.trim()) {
    return false;
  }

  return pushContentsMatch(existingPush.content, tailPush.content);
}

export interface MergeBbsTailPushesResult {
  detail: ArticleDetail;
  addedCount: number;
  updatedInlineReplies: number;
}

function applyOverlapInlineReplies(
  existing: ArticleDetail,
  overlapPairs: Array<{ existingIdx: number; tailIdx: number }>,
  sourcePushes: readonly PushItem[],
): { detail: ArticleDetail; updatedInlineReplies: number } {
  if (overlapPairs.length === 0) {
    return { detail: existing, updatedInlineReplies: 0 };
  }

  let updatedInlineReplies = 0;
  let nextPushes: PushItem[] | null = null;
  let nextMedia: MediaItem[] | null = null;
  const seenMediaUrls = new Set(existing.media.map((item) => item.url));

  for (const { existingIdx, tailIdx } of overlapPairs) {
    const existingPush = (nextPushes ?? existing.pushes)[existingIdx];
    const tailPush = sourcePushes[tailIdx];
    const incomingReplies = tailPush?.inlineReplies;
    if (!existingPush || !incomingReplies || incomingReplies.length === 0) continue;

    const existingReplyCount = existingPush.inlineReplies?.length ?? 0;
    if (existingReplyCount === 0 || incomingReplies.length > existingReplyCount) {
      if (!nextPushes) nextPushes = [...existing.pushes];
      const pushMedia = [...existingPush.media];
      const seenPushMedia = new Set(pushMedia.map((item) => item.url));

      for (const replyLine of incomingReplies) {
        for (const seg of replyLine.segments) {
          if (seg.type !== 'image') continue;
          if (!seenMediaUrls.has(seg.url)) {
            if (!nextMedia) nextMedia = [...existing.media];
            const mediaItem: MediaItem = {
              id: `push-${nextMedia.length}`,
              url: seg.url,
              originalUrl: seg.originalUrl,
              source: 'push',
              floor: existingPush.floor,
              ...(existing.authorId ? { author: existing.authorId } : {}),
            };
            seenMediaUrls.add(seg.url);
            nextMedia.push(mediaItem);
            if (!seenPushMedia.has(seg.url)) {
              seenPushMedia.add(seg.url);
              pushMedia.push(mediaItem);
            }
          } else if (!seenPushMedia.has(seg.url)) {
            const found = (nextMedia ?? existing.media).find((item) => item.url === seg.url);
            if (found) {
              seenPushMedia.add(seg.url);
              pushMedia.push(found);
            }
          }
        }
      }

      nextPushes[existingIdx] = {
        ...existingPush,
        inlineReplies: incomingReplies,
        media: pushMedia,
      };
      updatedInlineReplies++;
    }
  }

  if (!nextPushes) {
    return { detail: existing, updatedInlineReplies: 0 };
  }

  return {
    detail: {
      ...existing,
      pushes: nextPushes,
      ...(nextMedia ? { media: nextMedia } : {}),
    },
    updatedInlineReplies,
  };
}

/**
 * Copies missing (or newly lengthened) OP `inlineReplies` from `sourcePushes` onto matching
 * pushes in `target` WITHOUT ever appending any pushes. Used when `prev.pushes.length <= fetched.pushes.length`.
 */
export function copyMissingInlineReplies(
  target: ArticleDetail,
  sourcePushes: readonly PushItem[],
): { detail: ArticleDetail; updatedInlineReplies: number } {
  const realSource = stripOptimisticPushItems(sourcePushes);
  if (
    target.pushes.length === 0 ||
    realSource.length === 0 ||
    !realSource.some((p) => Boolean(p.inlineReplies?.length))
  ) {
    return { detail: target, updatedInlineReplies: 0 };
  }

  const overlapPairs: Array<{ existingIdx: number; tailIdx: number }> = [];
  const usedTargetIndices = new Set<number>();

  for (let srcIdx = 0; srcIdx < realSource.length; srcIdx++) {
    const srcPush = realSource[srcIdx];
    if (!srcPush.inlineReplies || srcPush.inlineReplies.length === 0) continue;

    let matchedTargetIdx = -1;
    if (
      srcIdx < target.pushes.length &&
      !usedTargetIndices.has(srcIdx) &&
      pushesMatch(target.pushes[srcIdx], srcPush)
    ) {
      matchedTargetIdx = srcIdx;
    } else {
      for (let delta = 1; delta <= 20; delta++) {
        const right = srcIdx + delta;
        if (
          right < target.pushes.length &&
          !usedTargetIndices.has(right) &&
          pushesMatch(target.pushes[right], srcPush)
        ) {
          matchedTargetIdx = right;
          break;
        }
        const left = srcIdx - delta;
        if (
          left >= 0 &&
          left < target.pushes.length &&
          !usedTargetIndices.has(left) &&
          pushesMatch(target.pushes[left], srcPush)
        ) {
          matchedTargetIdx = left;
          break;
        }
      }
    }

    if (matchedTargetIdx >= 0) {
      usedTargetIndices.add(matchedTargetIdx);
      overlapPairs.push({ existingIdx: matchedTargetIdx, tailIdx: srcIdx });
    }
  }

  return applyOverlapInlineReplies(target, overlapPairs, realSource);
}

/**
 * Merges BBS tail pushes onto an existing `ArticleDetail` with zero duplication:
 * - Defensively ignores any `isOptimistic` entries in `tailPushes`
 * - Step 1: Exact suffix-prefix overlap
 * - Step 2: Whole containment near the tail
 * - Step 2.5: Tail-anchor recovery (2-push pair preferred, then unique single match) when an earlier push differs
 * - Step 3: True zero-overlap fallback with strict `>` timestamp inclusion & same-minute multiset deduplication
 * - Attaches newly added OP `inlineReplies` on overlapping tail pushes
 * - Appends only genuinely new trailing pushes via `appendPushesToArticleDetail`
 */
export function mergeBbsTailPushes(
  existing: ArticleDetail,
  tailPushes: PushItem[],
): MergeBbsTailPushesResult {
  const realTailPushes = stripOptimisticPushItems(tailPushes);
  if (realTailPushes.length === 0) {
    return { detail: existing, addedCount: 0, updatedInlineReplies: 0 };
  }

  if (isNestCommentArticle(existing, realTailPushes)) {
    const deduped = dedupeNestPushesByFloor(
      existing.pushes,
      realTailPushes,
      realTailPushes.flatMap((p) => p.media),
      existing.commentMode === 'nest',
    );
    if (deduped.pushes.length === 0) {
      return { detail: existing, addedCount: 0, updatedInlineReplies: 0 };
    }
    const appended = appendPushesToArticleDetail(existing, deduped.pushes, deduped.media);
    return {
      detail: appended,
      addedCount: deduped.pushes.length,
      updatedInlineReplies: 0,
    };
  }

  if (existing.pushes.length === 0) {
    const newMedia = realTailPushes.flatMap((p) => p.media);
    const appended = appendPushesToArticleDetail(existing, realTailPushes, newMedia);
    return {
      detail: appended,
      addedCount: realTailPushes.length,
      updatedInlineReplies: 0,
    };
  }

  const m = existing.pushes.length;
  const n = realTailPushes.length;
  const overlapPairs: Array<{ existingIdx: number; tailIdx: number }> = [];
  let newPushes: PushItem[] = [];
  let matched = false;

  // 1. Exact suffix of `existing.pushes` matching prefix of `realTailPushes` (largest k first)
  const maxK = Math.min(m, n);
  for (let k = maxK; k >= 1; k--) {
    let allMatch = true;
    for (let i = 0; i < k; i++) {
      if (!pushesMatch(existing.pushes[m - k + i], realTailPushes[i])) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      for (let i = 0; i < k; i++) {
        overlapPairs.push({ existingIdx: m - k + i, tailIdx: i });
      }
      newPushes = realTailPushes.slice(k);
      matched = true;
      break;
    }
  }

  // 2. If not a suffix-prefix overlap, check if `realTailPushes` is already wholly contained near the tail
  if (!matched && n <= m) {
    const searchFloor = Math.max(0, m - n - 30);
    for (let start = m - n; start >= searchFloor; start--) {
      let allMatch = true;
      for (let i = 0; i < n; i++) {
        if (!pushesMatch(existing.pushes[start + i], realTailPushes[i])) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        for (let i = 0; i < n; i++) {
          overlapPairs.push({ existingIdx: start + i, tailIdx: i });
        }
        newPushes = [];
        matched = true;
        break;
      }
    }
  }

  // 2.5 Tail-anchor recovery when an earlier push in `realTailPushes` was edited, dropped, or wrapped:
  // Search backward from the end of `realTailPushes` for the last push matching near the tail of `existing.pushes`
  // (within last ~40 pushes), preferring a 2-push consecutive pair, otherwise a unique single match.
  if (!matched) {
    const windowStart = Math.max(0, m - 40);
    let existingAnchorIdx = -1;
    let tailAnchorIdx = -1;

    // Pass A: prefer matching 2-push consecutive pair near the tail that is unique in BOTH
    // `existing.pushes[windowStart..m-1]` AND `realTailPushes[0..n-1]`
    if (n >= 2 && m >= 2) {
      for (let ti = n - 1; ti >= 1; ti--) {
        let tailPairCount = 0;
        for (let tj = n - 1; tj >= 1; tj--) {
          if (
            pushesMatch(realTailPushes[tj], realTailPushes[ti]) &&
            pushesMatch(realTailPushes[tj - 1], realTailPushes[ti - 1])
          ) {
            tailPairCount++;
            if (tailPairCount > 1) break;
          }
        }
        if (tailPairCount !== 1) continue;

        let singleExistingPairIdx = -1;
        let existingPairCount = 0;
        for (let ei = m - 1; ei >= windowStart + 1; ei--) {
          if (
            pushesMatch(existing.pushes[ei], realTailPushes[ti]) &&
            pushesMatch(existing.pushes[ei - 1], realTailPushes[ti - 1])
          ) {
            singleExistingPairIdx = ei;
            existingPairCount++;
            if (existingPairCount > 1) break;
          }
        }
        if (existingPairCount === 1) {
          existingAnchorIdx = singleExistingPairIdx;
          tailAnchorIdx = ti;
          break;
        }
      }
    }

    // Pass B: fallback to single match that is unique in BOTH `existing.pushes[windowStart..m-1]`
    // AND `realTailPushes[0..n-1]` (so repeated identical pushes fall through to Step 3 multiset dedup)
    if (existingAnchorIdx < 0) {
      for (let ti = n - 1; ti >= 0; ti--) {
        let tailMatchCount = 0;
        for (let tj = n - 1; tj >= 0; tj--) {
          if (pushesMatch(realTailPushes[tj], realTailPushes[ti])) {
            tailMatchCount++;
            if (tailMatchCount > 1) break;
          }
        }
        if (tailMatchCount !== 1) continue;

        let singleMatchIdx = -1;
        let existingMatchCount = 0;
        for (let ei = m - 1; ei >= windowStart; ei--) {
          if (pushesMatch(existing.pushes[ei], realTailPushes[ti])) {
            singleMatchIdx = ei;
            existingMatchCount++;
            if (existingMatchCount > 1) break;
          }
        }
        if (existingMatchCount === 1) {
          existingAnchorIdx = singleMatchIdx;
          tailAnchorIdx = ti;
          break;
        }
      }
    }

    if (existingAnchorIdx >= 0 && tailAnchorIdx >= 0) {
      // Collect overlapping pairs up to the anchor (for OP inlineReplies sync)
      const beforeAnchorPairs: Array<{ existingIdx: number; tailIdx: number }> = [
        { existingIdx: existingAnchorIdx, tailIdx: tailAnchorIdx },
      ];
      let eiSearchEnd = existingAnchorIdx - 1;
      for (let ti = tailAnchorIdx - 1; ti >= 0 && eiSearchEnd >= 0; ti--) {
        const floorIdx = Math.max(0, eiSearchEnd - 15);
        for (let ei = eiSearchEnd; ei >= floorIdx; ei--) {
          if (pushesMatch(existing.pushes[ei], realTailPushes[ti])) {
            beforeAnchorPairs.push({ existingIdx: ei, tailIdx: ti });
            eiSearchEnd = ei - 1;
            break;
          }
        }
      }
      beforeAnchorPairs.reverse();
      overlapPairs.push(...beforeAnchorPairs);

      // Only consider pushes strictly after `tailAnchorIdx` as candidates, filtering out any push
      // that already matches an existing push at `> existingAnchorIdx`
      const usedAfterAnchor = new Set<number>();
      const lastExistingTs =
        existingAnchorIdx < m - 1
          ? parseMonthDayTime(existing.pushes[m - 1].ipDatetime)
          : null;

      for (let ti = tailAnchorIdx + 1; ti < n; ti++) {
        const candidate = realTailPushes[ti];
        let matchedAfterIdx = -1;
        for (let ei = existingAnchorIdx + 1; ei < m; ei++) {
          if (!usedAfterAnchor.has(ei) && pushesMatch(existing.pushes[ei], candidate)) {
            matchedAfterIdx = ei;
            break;
          }
        }
        if (matchedAfterIdx >= 0) {
          usedAfterAnchor.add(matchedAfterIdx);
          overlapPairs.push({ existingIdx: matchedAfterIdx, tailIdx: ti });
          continue;
        }
        if (lastExistingTs) {
          const candTs = parseMonthDayTime(candidate.ipDatetime);
          if (candTs !== null && compareTimestamps(candTs, lastExistingTs) < 0) {
            continue;
          }
        }
        newPushes.push(candidate);
      }
      matched = true;
    }
  }

  // 3. True zero-overlap fallback:
  // - Timestamp strictly `>` lastExistingTs -> include as new
  // - Timestamp `===` lastExistingTs (same minute) -> multiset-deduplicate against existing pushes
  //   with the same timestamp so an already-present push is NEVER appended a second time
  if (!matched) {
    const lastExistingTs = parseMonthDayTime(existing.pushes[m - 1].ipDatetime);
    if (lastExistingTs) {
      const sameMinuteExistingIndices: number[] = [];
      for (let ei = 0; ei < m; ei++) {
        const ts = parseMonthDayTime(existing.pushes[ei].ipDatetime);
        if (ts && ts.key === lastExistingTs.key) {
          sameMinuteExistingIndices.push(ei);
        }
      }
      const usedSameMinute = new Set<number>();

      for (let ti = 0; ti < n; ti++) {
        const candidate = realTailPushes[ti];
        const ts = parseMonthDayTime(candidate.ipDatetime);
        if (!ts) continue;
        const cmp = compareTimestamps(ts, lastExistingTs);
        if (cmp > 0) {
          newPushes.push(candidate);
        } else if (cmp === 0) {
          let dupExistingIdx = -1;
          for (const ei of sameMinuteExistingIndices) {
            if (!usedSameMinute.has(ei) && pushesMatch(existing.pushes[ei], candidate)) {
              dupExistingIdx = ei;
              break;
            }
          }
          if (dupExistingIdx >= 0) {
            usedSameMinute.add(dupExistingIdx);
            overlapPairs.push({ existingIdx: dupExistingIdx, tailIdx: ti });
          } else {
            newPushes.push(candidate);
          }
        }
      }
    } else {
      newPushes = [];
    }
  }

  // Update inlineReplies on overlapping existing pushes if BBS captured newly edited OP replies
  const { detail: inlineUpdatedDetail, updatedInlineReplies } = applyOverlapInlineReplies(
    existing,
    overlapPairs,
    realTailPushes,
  );
  let workingDetail = inlineUpdatedDetail;

  if (newPushes.length > 0) {
    const newMedia = newPushes.flatMap((p) => p.media);
    workingDetail = appendPushesToArticleDetail(workingDetail, newPushes, newMedia);
  }

  return {
    detail: workingDetail,
    addedCount: newPushes.length,
    updatedInlineReplies,
  };
}

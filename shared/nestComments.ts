import type { ArticleLine, MediaItem, PushItem, RichSegment } from './types.js';

export const NEST_COMMENT_LINE_COLS = 60;
export const NEST_COMMENT_MAX_ROWS = 15;
export const NEST_COMMENT_MAX_BYTES = 1000;
export const FLOOR_REF_REGEX = />>([1-9]\d*)(?![A-Za-z_])/g;
export const NEST_RS_CHAR = '\x1e';

export interface NestCommentWrapResult {
  paragraphs: string[];
  rows: string[];
  rowCount: number;
  byteLength: number;
  truncated: boolean;
}

const NEST_RS_CONTINUATION_REGEX = /^\x1e(\*)?([+\\])([^|\r\n]+)\|(.*)$/;
const NEST_RS_HEADER_REGEX =
  /^\x1e(\*)?([-!])?([^|+\\!\-\r\n][^|\r\n]*)\|(~)?([1-9]\d*)\|([^|\r\n]*)\|([^|\r\n]*)\|(.*)$/;

function getCharDisplayCols(cp: number): number {
  return cp <= 0x7f ? 1 : 2;
}

/**
 * UTF-8 byte length for a Unicode code point.
 * Because UTF-8 byte length is always >= Big5 byte length for every character
 * (ASCII = 1, CJK = 3 in UTF-8 vs 2 in Big5), capping by UTF-8 bytes is safe
 * for both UTF-8 (`bof/service/nest`) and Big5 (`mbbsd/vtuikit`) buffers.
 */
function getUtf8CodePointBytes(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/**
 * Computes the UTF-8 byte length of a string after normalizing `\r\n` / `\r` to `\n`,
 * matching the byte accounting used by `wrapCommentForNest`.
 */
export function getUtf8ByteLength(text: string): number {
  if (!text) return 0;
  const normalized = text.replace(/\r\n?/g, '\n');
  let bytes = 0;
  for (const ch of normalized) {
    bytes += getUtf8CodePointBytes(ch.codePointAt(0) ?? 0);
  }
  return bytes;
}

export function isNestRsLine(line: string): boolean {
  return line.startsWith(NEST_RS_CHAR);
}

/**
 * Mirrors upstream `pttbbs` `WrapComment` (`COMMENT_LINE_LEN = 60`, `COMMENT_MAX_LINES = 15`,
 * `BOF_COMMENT_CONTENT_SIZE` safety cap of 1000 bytes).
 *
 * - Normalizes `\r\n` and `\r` to `\n`.
 * - Counts ASCII (`<= 0x7f`) as 1 display column and non-ASCII as 2 display columns.
 * - Never splits a 2-column character across the row boundary or a multi-byte character across `maxBytes`.
 * - Enforces both `maxRows` and `maxBytes`, returning `truncated: true` if any content was dropped.
 */
export function wrapCommentForNest(
  text: string,
  width = NEST_COMMENT_LINE_COLS,
  maxRows = NEST_COMMENT_MAX_ROWS,
  maxBytes = NEST_COMMENT_MAX_BYTES,
): NestCommentWrapResult {
  if (!text) {
    return { paragraphs: [], rows: [], rowCount: 0, byteLength: 0, truncated: false };
  }

  const normalized = text.replace(/\r\n?/g, '\n');
  const safeWidth = Math.max(2, Math.floor(width));
  const safeMaxRows = Math.max(1, Math.floor(maxRows));
  const safeMaxBytes = Math.max(0, Math.floor(maxBytes));

  const rawParagraphs = normalized.split('\n');
  const paragraphs: string[] = [];
  const rows: string[] = [];
  let byteLength = 0;
  let truncated = false;

  for (let pIdx = 0; pIdx < rawParagraphs.length; pIdx++) {
    const rawPara = rawParagraphs[pIdx];
    const sepBytes = paragraphs.length > 0 ? 1 : 0;

    if (rows.length >= safeMaxRows || byteLength + sepBytes > safeMaxBytes) {
      truncated = true;
      break;
    }

    if (rawPara.length === 0) {
      byteLength += sepBytes;
      paragraphs.push('');
      rows.push('');
      continue;
    }

    let nextByteLength = byteLength + sepBytes;
    let paraText = '';
    let currentRow = '';
    let currentRowCols = 0;
    const paraRows: string[] = [];

    for (const ch of rawPara) {
      const cp = ch.codePointAt(0) ?? 0;
      const chCols = getCharDisplayCols(cp);
      const chBytes = getUtf8CodePointBytes(cp);

      if (nextByteLength + chBytes > safeMaxBytes) {
        truncated = true;
        break;
      }

      if (currentRowCols + chCols > safeWidth && currentRowCols > 0) {
        if (rows.length + paraRows.length + 1 >= safeMaxRows) {
          truncated = true;
          break;
        }
        paraRows.push(currentRow);
        currentRow = ch;
        currentRowCols = chCols;
      } else {
        currentRow += ch;
        currentRowCols += chCols;
      }

      paraText += ch;
      nextByteLength += chBytes;
    }

    if (paraText.length === 0) {
      // Could not fit even the first character of this non-empty paragraph
      truncated = true;
      break;
    }

    paraRows.push(currentRow);
    paragraphs.push(paraText);
    rows.push(...paraRows);
    byteLength = nextByteLength;

    if (truncated) {
      break;
    }
  }

  return {
    paragraphs,
    rows,
    rowCount: rows.length,
    byteLength,
    truncated,
  };
}

/**
 * Splits `>>N` floor references inside `type: 'text'` segments into `{ type: 'floorRef', floor, raw }`
 * segments while preserving non-text segments (URLs, images, YouTube) and ANSI `colorClass` on
 * surrounding text untouched.
 */
const MAX_SAFE_FLOOR = 1_000_000;

export function tokenizeFloorRefs(segments: RichSegment[]): RichSegment[] {
  if (segments.length === 0) return segments;
  let hasFloorRef = false;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.type === 'text' && seg.text.includes('>>')) {
      hasFloorRef = true;
      break;
    }
  }
  if (!hasFloorRef) return segments;

  const out: RichSegment[] = [];
  const floorRe = new RegExp(FLOOR_REF_REGEX.source, 'g');

  for (const seg of segments) {
    if (seg.type !== 'text' || !seg.text.includes('>>')) {
      out.push(seg);
      continue;
    }

    floorRe.lastIndex = 0;
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = floorRe.exec(seg.text)) !== null) {
      if (match.index > lastIdx) {
        out.push({
          type: 'text',
          text: seg.text.slice(lastIdx, match.index),
          ...(seg.colorClass ? { colorClass: seg.colorClass } : {}),
        });
      }
      const floor = parseInt(match[1], 10);
      if (Number.isSafeInteger(floor) && floor > 0 && floor <= MAX_SAFE_FLOOR) {
        out.push({
          type: 'floorRef',
          floor,
          raw: match[0],
        });
      } else {
        out.push({
          type: 'text',
          text: match[0],
          ...(seg.colorClass ? { colorClass: seg.colorClass } : {}),
        });
      }
      lastIdx = match.index + match[0].length;
    }

    if (lastIdx === 0) {
      out.push(seg);
    } else if (lastIdx < seg.text.length) {
      out.push({
        type: 'text',
        text: seg.text.slice(lastIdx),
        ...(seg.colorClass ? { colorClass: seg.colorClass } : {}),
      });
    }
  }

  return out;
}

/**
 * Flattens per-line `ArticleLine[]` into a single `RichSegment[]` list,
 * inserting a `'\n'` text segment between consecutive lines.
 */
export function flattenArticleLinesToSegments(lines: ArticleLine[]): RichSegment[] {
  if (lines.length === 0) return [];
  if (lines.length === 1) return [...lines[0].segments];
  const out: RichSegment[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      out.push({ type: 'text', text: '\n' });
    }
    for (const seg of lines[i].segments) {
      out.push(seg);
    }
  }
  return out;
}

/**
 * Parses upstream `mbbsd/comments.c` `\x1e` (ASCII RS `0x1e`) pure-text comment lines into `PushItem[]`.
 *
 * Format:
 * - Header:       `\x1e[*][-|!]userid|[~]No|MM/DD/YYYY HH:MM|[ip]|text`
 *                 (`*` = OP, `-` = self-deleted, `!` = mod-removed, `~` = edited)
 * - Hard newline: `\x1e[*]+userid|text` (new paragraph line)
 * - Soft wrap:    `\x1e[*]\userid|text` (rejoined seamlessly onto previous line)
 */
export function parseNestRsComments(
  rawLines: string[],
  authorId: string,
  tokenize: (text: string, colorClass?: string) => RichSegment[],
): PushItem[] {
  interface DraftComment {
    floor: number;
    userId: string;
    ipDatetime: string;
    isOp: boolean;
    isEdited: boolean;
    isDeleted: boolean;
    isRemoved: boolean;
    logicalLines: string[];
  }

  const drafts: DraftComment[] = [];
  let skipCurrent = false;

  for (const rawLine of rawLines) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.startsWith(NEST_RS_CHAR)) continue;

    const contMatch = NEST_RS_CONTINUATION_REGEX.exec(line);
    if (contMatch) {
      if (skipCurrent) continue;
      const current = drafts[drafts.length - 1];
      if (!current) continue;
      const kind = contMatch[2];
      const text = contMatch[4];
      if (kind === '+') {
        current.logicalLines.push(text);
      } else {
        // Soft wrap (`\`) rejoins directly onto the previous logical line
        if (current.logicalLines.length === 0) {
          current.logicalLines.push(text);
        } else {
          current.logicalLines[current.logicalLines.length - 1] += text;
        }
      }
      continue;
    }

    const headerMatch = NEST_RS_HEADER_REGEX.exec(line);
    if (!headerMatch) {
      skipCurrent = true;
      continue;
    }

    const opStar = Boolean(headerMatch[1]);
    const statusFlag = headerMatch[2];
    const userId = headerMatch[3].trim();
    const isEdited = Boolean(headerMatch[4]);
    const floor = parseInt(headerMatch[5], 10);
    if (!Number.isSafeInteger(floor) || floor <= 0 || floor > MAX_SAFE_FLOOR) {
      skipCurrent = true;
      continue;
    }
    skipCurrent = false;
    const datetime = headerMatch[6].trim();
    const ip = headerMatch[7].trim();
    const text = headerMatch[8];

    const ipDatetime = ip && datetime ? `${ip} ${datetime}` : datetime || ip;

    drafts.push({
      floor,
      userId,
      ipDatetime,
      isOp: opStar || Boolean(authorId && userId.toLowerCase() === authorId.toLowerCase()),
      isEdited,
      isDeleted: statusFlag === '-',
      isRemoved: statusFlag === '!',
      logicalLines: [text],
    });
  }

  return drafts.map((draft) => {
    const content = draft.logicalLines.join('\n');
    const commentLines: ArticleLine[] | undefined =
      draft.isDeleted || draft.isRemoved
        ? undefined
        : draft.logicalLines.map((lineText) => ({
            segments: tokenizeFloorRefs(tokenize(lineText)),
          }));
    const segments = commentLines ? flattenArticleLinesToSegments(commentLines) : [];

    const media: MediaItem[] = [];
    const seenUrls = new Set<string>();
    for (const seg of segments) {
      if (seg.type === 'image' && !seenUrls.has(seg.url)) {
        seenUrls.add(seg.url);
        media.push({
          id: `push-${draft.floor}-${media.length}`,
          url: seg.url,
          originalUrl: seg.originalUrl,
          source: 'push',
          floor: draft.floor,
          ...(draft.userId ? { author: draft.userId } : {}),
        });
      }
    }

    const removalReason = draft.isRemoved && content.trim() ? content.trim() : undefined;

    return {
      floor: draft.floor,
      tag: '→',
      userId: draft.userId,
      content: draft.isDeleted || draft.isRemoved ? '' : content,
      segments,
      ipDatetime: draft.ipDatetime,
      isOp: draft.isOp,
      media,
      mode: 'nest',
      ...(commentLines ? { commentLines } : {}),
      ...(draft.isEdited ? { isEdited: true } : {}),
      ...(draft.isDeleted ? { isDeleted: true } : {}),
      ...(draft.isRemoved ? { isRemoved: true } : {}),
      ...(removalReason ? { removalReason } : {}),
    };
  });
}

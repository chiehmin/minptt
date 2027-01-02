import type { BoardPushAttrs } from './types.js';

const AID_TABLE = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

const ARTICLE_ID_REGEX = /^([MG])\.(\d+)\.A(?:\.([0-9A-Fa-f]{1,3}))?$/;
const AID_REGEX = /^#?([0-9A-Za-z\-_]{8})$/;

/**
 * Convert PTT web article ID (e.g. "M.1419434423.A.DF0") into PTT #AID (e.g. "#1Kd-77xF").
 * Matches pttbbs `mbbsd/aids.c` 48-bit layout:
 *   bits 47..44: type (0 for M., 1 for G.)
 *   bits 43..12: 32-bit unix timestamp
 *   bits 11..0 : 12-bit hex random
 */
export function articleIdToAid(articleId: string): string | null {
  const cleaned = articleId.replace(/\.html$/i, '').trim();
  const match = ARTICLE_ID_REGEX.exec(cleaned);
  if (!match) return null;

  const typeBit = match[1] === 'M' ? 0n : 1n;
  const timestamp = BigInt(match[2]);
  const randomHex = match[3] ? BigInt(parseInt(match[3], 16)) : 0n;

  const aidu = (typeBit << 44n) | ((timestamp & 0xffffffffn) << 12n) | (randomHex & 0xfffn);

  let out = '';
  for (let shift = 42; shift >= 0; shift -= 6) {
    const idx = Number((aidu >> BigInt(shift)) & 63n);
    out += AID_TABLE[idx];
  }
  return `#${out}`;
}

/**
 * Convert PTT #AID (e.g. "#1Kd-77xF" or "1Kd-77xF") back into PTT article ID ("M.1419434423.A.DF0").
 */
export function aidToArticleId(aid: string): string | null {
  const match = AID_REGEX.exec(aid.trim());
  if (!match) return null;

  const code = match[1];
  let aidu = 0n;
  for (let i = 0; i < 8; i++) {
    const idx = AID_TABLE.indexOf(code[i]);
    if (idx < 0) return null;
    aidu = (aidu << 6n) | BigInt(idx);
  }

  const typeBit = Number((aidu >> 44n) & 0xfn);
  const prefix = typeBit === 0 ? 'M' : typeBit === 1 ? 'G' : null;
  if (!prefix) return null;

  const timestamp = Number((aidu >> 12n) & 0xffffffffn);
  const randomHex = Number(aidu & 0xfffn)
    .toString(16)
    .toUpperCase()
    .padStart(3, '0');

  return `${prefix}.${timestamp}.A.${randomHex}`;
}

/**
 * Approximate Big5 byte length for PTT single-line push budgeting.
 * ASCII characters occupy 1 column/byte; full-width CJK & symbols occupy 2 columns/bytes.
 */
export function getBig5ByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp <= 0x7f ? 1 : 2;
  }
  return bytes;
}

const PUSH_URL_TOKEN_RE =
  /https?:\/\/[^\s<>"'\u3000-\u303f\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]+/gi;

/**
 * Maximum classic PTT1 push line width (columns / Big5 bytes) safe on `BRD_COMMENT_SHOWIP`
 * boards for max-length 12-char user IDs (and all users on `BRD_ALIGNEDCMT` + IP boards):
 * `bof_bbs_comment_width(12, 1) = 78 - 3 - 6 - 1 - 6 - 15 - 12 - 1 = 34`, and `mbbsd/bbs.c`
 * passes `34` directly to `getdata()` -> `vgetstring_sz()` (`max_col = len - 1 = 33`),
 * fitting up to 16 full-width CJK chars (32 cols) or 33 ASCII/mixed cols without silent drops.
 */
export const CLASSIC_PUSH_MAX_BYTES = 33;

/** Maximum PTT user ID length (`IDLEN` in `ptt/pttbbs`), also used when `BRD_ALIGNEDCMT` is enabled. */
export const CLASSIC_PUSH_ID_MAX_LEN = 12;

/**
 * Compute the exact usable classic PTT1 push line width (columns / Big5 bytes) for a board
 * and user ID, matching `bof_bbs_comment_width(author_shown, show_from) - 1` (`getdata()`
 * reserves 1 byte for NUL in `mbbsd/bbs.c`).
 *
 * Defaults conservatively to `{ showIp: true, aligned: true }` (33 cols) whenever attributes
 * or an unaligned user ID are unknown so IP-logging boards never silently truncate text.
 */
export function calcClassicPushMaxBytes(
  attrs: Partial<BoardPushAttrs> | null | undefined,
  userId?: string | null,
): number {
  const showIp = attrs?.showIp ?? true;
  const aligned = attrs?.aligned ?? true;
  const cleanId = (userId ?? '').trim().replace(/,$/, '');
  const measuredIdLen = cleanId.length > 0 ? getBig5ByteLength(cleanId) : CLASSIC_PUSH_ID_MAX_LEN;
  const idLen = aligned
    ? CLASSIC_PUSH_ID_MAX_LEN
    : Math.max(1, Math.min(CLASSIC_PUSH_ID_MAX_LEN, measuredIdLen));
  const base = showIp ? 46 : 61; // 78 - 3 (mark) - 6 (date) - 1 - 6 (time) - (showIp ? 15 : 0) - 1 (space)
  return Math.max(CLASSIC_PUSH_MAX_BYTES, base - idLen - 1);
}

/**
 * Returns true when at least one explicit line in `text` exceeds `maxBytes` display columns
 * after trimming surrounding whitespace (matching `splitPushText` paragraph handling).
 */
export function hasPushLineExceeding(text: string, maxBytes: number): boolean {
  if (!text) return false;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed && getBig5ByteLength(trimmed) > maxBytes) {
      return true;
    }
  }
  return false;
}

/**
 * Split a long comment cleanly into PTT-safe push lines within maxBytes per line.
 * - Preserves explicit newlines (`\r?\n`) as clean push line boundaries (skipping blank lines).
 * - Keeps `http(s)://` URLs intact on their own line whenever `getBig5ByteLength(url) <= maxBytes`
 *   instead of chopping URLs mid-path.
 * - Wraps plain text without URLs cleanly at `maxBytes` without splitting multi-byte characters.
 */
export function splitPushText(text: string, maxBytes = 46): string[] {
  if (!text) return [];
  const lines: string[] = [];

  for (const rawParagraph of text.split(/\r?\n/)) {
    const paragraph = rawParagraph.trim();
    if (!paragraph) continue;

    if (getBig5ByteLength(paragraph) <= maxBytes) {
      lines.push(paragraph);
      continue;
    }

    const tokens: Array<{ kind: 'text' | 'url'; value: string }> = [];
    PUSH_URL_TOKEN_RE.lastIndex = 0;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PUSH_URL_TOKEN_RE.exec(paragraph)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({ kind: 'text', value: paragraph.slice(lastIndex, match.index) });
      }
      tokens.push({ kind: 'url', value: match[0] });
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < paragraph.length) {
      tokens.push({ kind: 'text', value: paragraph.slice(lastIndex) });
    }

    let current = '';
    let currentBytes = 0;
    let currentEndsWithUrl = false;

    const flushCurrent = () => {
      const trimmed = current.trimEnd();
      if (trimmed) {
        lines.push(trimmed);
      }
      current = '';
      currentBytes = 0;
      currentEndsWithUrl = false;
    };

    const appendChars = (segment: string) => {
      for (const ch of segment) {
        const w = (ch.codePointAt(0) ?? 0) <= 0x7f ? 1 : 2;
        if (currentBytes + w > maxBytes && current.length > 0) {
          lines.push(current);
          current = ch;
          currentBytes = w;
        } else {
          current += ch;
          currentBytes += w;
        }
      }
      if (segment.length > 0) {
        currentEndsWithUrl = false;
      }
    };

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.kind === 'url') {
        const url = token.value;
        const urlBytes = getBig5ByteLength(url);
        if (urlBytes <= maxBytes) {
          if (current.length > 0 && currentBytes + urlBytes > maxBytes) {
            flushCurrent();
          }
          current += url;
          currentBytes += urlBytes;
          currentEndsWithUrl = true;
        } else {
          if (current.trimEnd().length > 0) {
            flushCurrent();
          } else {
            current = '';
            currentBytes = 0;
            currentEndsWithUrl = false;
          }
          appendChars(url);
        }
      } else {
        let segment = token.value;
        if (currentEndsWithUrl) {
          const isLastToken = i === tokens.length - 1;
          const checkSegment = isLastToken ? segment.trimEnd() : segment;
          if (currentBytes + getBig5ByteLength(checkSegment) > maxBytes) {
            flushCurrent();
            segment = segment.trimStart();
          }
        }
        if (segment) {
          appendChars(segment);
        }
      }
    }

    flushCurrent();
  }

  return lines;
}

/**
 * Extract category, reply status, and clean thread title from a PTT article title.
 */
export function extractTitleParts(rawTitle: string): {
  category: string | null;
  cleanTitle: string;
  isReply: boolean;
} {
  const trimmed = rawTitle.trim();
  const isReply = /^(?:Re|R):/i.test(trimmed);
  const withoutPrefix = trimmed.replace(/^(?:(?:Re|Fw|R):\s*)+/i, '').trim();
  const catMatch = /^\[([^\]]{1,12})\]\s*(.*)$/.exec(withoutPrefix);

  return {
    category: catMatch ? catMatch[1].trim() : null,
    cleanTitle: withoutPrefix,
    isReply,
  };
}

export function isValidBoardName(board: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(board) && !board.includes('..');
}

export function parseArticleTimestamp(articleId: string): number | null {
  const cleaned = articleId.replace(/\.html$/i, '').trim();
  const match = ARTICLE_ID_REGEX.exec(cleaned);
  if (!match) return null;
  const ts = Number.parseInt(match[2], 10);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

export function isValidArticleId(articleId: string): boolean {
  return ARTICLE_ID_REGEX.test(articleId.replace(/\.html$/i, '').trim());
}

export interface ParsedArticleJump {
  board: string | null;
  articleId: string;
  aid: string;
}

const PTT_URL_JUMP_RE =
  /(?:https?:\/\/)?(?:www\.)?ptt\.cc\/bbs\/([A-Za-z0-9_.-]{1,32})\/([MG]\.\d+\.A(?:\.[0-9A-Fa-f]{1,3})?)(?:\.html)?/i;
const AID_WITH_PAREN_BOARD_RE =
  /#([0-9A-Za-z\-_]{8})\s*(?:\(([A-Za-z0-9_.-]{1,32})\)|\[([A-Za-z0-9_.-]{1,32})\])/;
const AID_THEN_BOARD_RE = /^#([0-9A-Za-z\-_]{8})\s+([A-Za-z0-9_.-]{2,32})$/;
const BOARD_THEN_AID_RE = /^([A-Za-z0-9_.-]{2,32})[\s/]+#([0-9A-Za-z\-_]{8})$/;
const BARE_HASH_AID_RE = /^#([0-9A-Za-z\-_]{8})$/;
const BOARD_SLASH_ID_RE =
  /^([A-Za-z0-9_.-]{1,32})\/([MG]\.\d+\.A(?:\.[0-9A-Fa-f]{1,3})?)(?:\.html)?$/i;

/**
 * Parses user-pasted PTT article links or #AID codes for 1-tap direct jumping:
 * - Full URL: https://www.ptt.cc/bbs/Baseball/M.1766752674.A.9C6.html
 * - PTT Q-copy format: #1Kcjcttm (Gossiping) or #1Kcjcttm [Gossiping]
 * - Space/slash pairs: #1Kcjcttm Gossiping | Gossiping #1Kcjcttm | Gossiping/#1Kcjcttm
 * - Bare #AID (requires fallbackBoard if outside a regular board): #1Kcjcttm
 * - Direct Board/ArticleId: Gossiping/M.1419434423.A.DF0
 */
export function parseArticleJumpTarget(
  rawInput: string,
  fallbackBoard?: string | null,
): ParsedArticleJump | null {
  const input = rawInput.trim();
  if (!input) return null;

  const cleanFallback =
    fallbackBoard && fallbackBoard !== '__HOT__' && isValidBoardName(fallbackBoard)
      ? fallbackBoard
      : null;

  // 1. Full PTT web URL
  const urlMatch = PTT_URL_JUMP_RE.exec(input);
  if (urlMatch) {
    const board = urlMatch[1];
    const articleId = urlMatch[2].toUpperCase();
    const aid = articleIdToAid(articleId);
    if (aid && isValidBoardName(board)) {
      return { board, articleId, aid };
    }
  }

  // 2. #AID (Board) or #AID [Board] (may appear inside pasted PTT metadata text)
  const parenMatch = AID_WITH_PAREN_BOARD_RE.exec(input);
  if (parenMatch) {
    const code = `#${parenMatch[1]}`;
    const board = parenMatch[2] || parenMatch[3];
    const articleId = aidToArticleId(code);
    if (articleId && board && isValidBoardName(board)) {
      return { board, articleId, aid: code };
    }
  }

  // 3. "#AID Board"
  const aidBoardMatch = AID_THEN_BOARD_RE.exec(input);
  if (aidBoardMatch) {
    const code = `#${aidBoardMatch[1]}`;
    const board = aidBoardMatch[2];
    const articleId = aidToArticleId(code);
    if (articleId && isValidBoardName(board)) {
      return { board, articleId, aid: code };
    }
  }

  // 4. "Board #AID" or "Board/#AID"
  const boardAidMatch = BOARD_THEN_AID_RE.exec(input);
  if (boardAidMatch) {
    const board = boardAidMatch[1];
    const code = `#${boardAidMatch[2]}`;
    const articleId = aidToArticleId(code);
    if (articleId && isValidBoardName(board)) {
      return { board, articleId, aid: code };
    }
  }

  // 5. Bare "#AID"
  const bareMatch = BARE_HASH_AID_RE.exec(input);
  if (bareMatch) {
    const code = `#${bareMatch[1]}`;
    const articleId = aidToArticleId(code);
    if (articleId) {
      return { board: cleanFallback, articleId, aid: code };
    }
  }

  // 6. "Board/M.xxx.A.xxx"
  const slashMatch = BOARD_SLASH_ID_RE.exec(input);
  if (slashMatch) {
    const board = slashMatch[1];
    const articleId = slashMatch[2].toUpperCase();
    const aid = articleIdToAid(articleId);
    if (aid && isValidBoardName(board)) {
      return { board, articleId, aid };
    }
  }

  // 7. Bare "M.xxx.A.xxx" when inside a board
  const cleanId = input.replace(/\.html$/i, '');
  if (isValidArticleId(cleanId)) {
    const articleId = cleanId.toUpperCase();
    const aid = articleIdToAid(articleId);
    if (aid) {
      return { board: cleanFallback, articleId, aid };
    }
  }

  return null;
}

import type {
  ArticleDetail,
  ArticleLine,
  ArticleRatingInfo,
  ArticleSummary,
  BoardClassEntry,
  BoardClassResponse,
  BoardInfo,
  BoardPageResponse,
  MediaItem,
  PushItem,
  PushTag,
  RichSegment,
} from './types.js';
import { articleIdToAid, extractTitleParts } from './aid.js';
import {
  flattenArticleLinesToSegments,
  isNestRsLine,
  parseNestRsComments,
} from './nestComments.js';
import {
  cleanFallbackTitle,
  classifyUrl,
  createOriginLineScanner,
  detectHasAnsiArt,
  ensureSpaceBeforeInlineToken,
  extractPageNumberFromHref,
  filterAnsiClass,
  formatPttTimestamp,
  getLinePlainText,
  getLineRawText,
  isFooterMetaLine,
  isLineBlank,
  isOver18Html,
  isSameUserId,
  mergeAnsiClass,
  parseBoardClassRow,
  parseBoardNuser,
  parseIntAttr,
  parsePositiveIntAttr,
  parsePushScore,
  SKIP_BODY_TAGS,
  tokenizeCommentText,
  tokenizeTextWithUrls,
} from './pttParserCore.js';

/**
 * Minimal DOM query/traversal adapter implemented by browser/Capacitor `DOMParser`
 * (`src/lib/pttHtmlParser.ts`) and Node `cheerio` (`server/pttParser.ts`).
 *
 * Implementations MUST return stable underlying element identity for `TEl`
 * (not fresh wrapper objects) so `Set<TEl>` lookup preserves node identity.
 */
export interface HtmlDocAdapter<TNode, TEl extends TNode> {
  queryAll(scope: TEl | null, selector: string): TEl[];
  queryOne(scope: TEl | null, selector: string): TEl | null;
  elementChildren(el: TEl): TEl[];
  forEachChildNode(el: TEl, visitor: (node: TNode) => void): void;
  isTextNode(node: TNode): boolean;
  isElementNode(node: TNode): node is TEl;
  textNodeValue(node: TNode): string;
  tagName(el: TEl): string;
  attr(el: TEl, name: string): string | null;
  hasAttr(el: TEl, name: string): boolean;
  hasClass(el: TEl, className: string): boolean;
  id(el: TEl): string;
  text(el: TEl): string;
  /** Optional fast-path extracting direct legacy `.push` child fields without CSS selectors. */
  extractLegacyPush?(
    el: TEl,
  ): { rawTag: string; userId: string; content: string; ipDatetime: string } | null;
}

export interface PttHtmlParser {
  parseHotBoards(html: string): BoardInfo[];
  parseBoardClass(html: string, classId: number): BoardClassResponse;
  parseBoardPage(
    html: string,
    board: string,
    query?: string | null,
    currentPage?: number | null,
    over18Confirmed?: boolean,
  ): BoardPageResponse;
  parseArticle(
    html: string,
    board: string,
    articleId: string,
    over18Confirmed?: boolean,
  ): ArticleDetail;
  parsePushDelta(
    contentHtml: string,
    authorId: string,
    startFloor: number,
    existingMediaUrls?: ReadonlySet<string>,
    existingMediaCount?: number,
  ): { pushes: PushItem[]; media: MediaItem[] };
}

const SKIP_BODY_CLASSES = [
  'article-metaline',
  'article-metaline-right',
  'article-rating',
  'push',
  'comment',
  'richcontent',
] as const;

interface RawCommentDraft {
  tag: PushTag;
  userId: string;
  content: string;
  segments: RichSegment[];
  ipDatetime: string;
  inlineReplies?: ArticleLine[];
  mode?: 'legacy' | 'nest';
  explicitFloor?: number;
  explicitOp?: boolean;
  commentLines?: ArticleLine[];
  isEdited?: boolean;
  isDeleted?: boolean;
  isRemoved?: boolean;
  removalReason?: string;
}

const HARD_OVER18_CLASS_RE = /\bclass\s*=\s*["'][^"']*\bover18-notice\b/i;
const HARD_OVER18_YES_RE = /\bname\s*=\s*["']yes["']\s+value\s*=\s*["']yes["']/i;

export function isHardOver18Html(html: string): boolean {
  if (
    html.includes('class="over18-notice"') ||
    html.includes('name="yes" value="yes"') ||
    HARD_OVER18_CLASS_RE.test(html) ||
    HARD_OVER18_YES_RE.test(html)
  ) {
    return true;
  }
  return !html.includes('main-content') && !html.includes('r-list-container') && isOver18Html(html);
}

function queryText<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  scope: TEl | null,
  selector: string,
): string {
  const el = doc.queryOne(scope, selector);
  return el ? doc.text(el) : '';
}

function shouldSkipBodyElement<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  el: TEl,
  tag: string,
): boolean {
  if (SKIP_BODY_TAGS.has(tag)) return true;
  const id = doc.id(el);
  if (id === 'article-polling' || id === 'article-rating') return true;
  if (doc.hasAttr(el, 'data-comment-floor')) return true;
  for (const cls of SKIP_BODY_CLASSES) {
    if (doc.hasClass(el, cls)) return true;
  }
  return false;
}

function isHtmlNestCommentElement<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  el: TEl,
): boolean {
  return doc.hasClass(el, 'comment') || doc.hasAttr(el, 'data-comment-floor');
}

function appendTextLines(
  targetLines: ArticleLine[],
  parseFloorRefs: boolean,
  text: string,
  colorClass?: string,
): void {
  const normalized = text.replace(/\r/g, '');
  const parts = normalized.split('\n');
  for (let idx = 0; idx < parts.length; idx++) {
    if (idx > 0) targetLines.push({ segments: [] });
    const part = parts[idx];
    if (part.length > 0) {
      const segs = parseFloorRefs
        ? tokenizeCommentText(part, colorClass)
        : tokenizeTextWithUrls(part, colorClass);
      const current = targetLines[targetLines.length - 1].segments;
      for (const seg of segs) {
        current.push(seg);
      }
    }
  }
}

function tryAppendAnchorSegment<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  el: TEl,
  targetLine: ArticleLine,
  inheritedColor?: string,
): boolean {
  const href = (doc.attr(el, 'href') || '').trim();
  if (!href || !/^https?:\/\//i.test(href)) return false;
  const label = doc.text(el).trim() || href;
  const seg = classifyUrl(href);
  if (seg.type === 'image' || seg.type === 'youtube') {
    targetLine.segments.push(seg);
  } else if (seg.type === 'link') {
    targetLine.segments.push({ type: 'link', url: seg.url, label });
  } else {
    targetLine.segments.push({
      type: 'text',
      text: label,
      ...(inheritedColor ? { colorClass: inheritedColor } : {}),
    });
  }
  return true;
}

function splitPostPushLines(
  postPushBuffer: ArticleLine[],
  postPushMetaLines?: ArticleLine[],
): ArticleLine[] {
  const replyLines: ArticleLine[] = [];
  for (const line of postPushBuffer) {
    const trimmed = getLinePlainText(line).trim();
    if (trimmed && isFooterMetaLine(trimmed)) {
      if (postPushMetaLines) {
        line.isMeta = true;
        postPushMetaLines.push(line);
      }
      continue;
    }
    replyLines.push(line);
  }
  while (replyLines.length > 0 && isLineBlank(replyLines[0])) replyLines.shift();
  while (replyLines.length > 0 && isLineBlank(replyLines[replyLines.length - 1])) replyLines.pop();
  return replyLines;
}

function findPreOriginPushElements<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  main: TEl | null,
  articleId: string,
): Set<TEl> | undefined {
  if (!main || !doc.queryOne(main, '.push')) return undefined;
  const scanner = createOriginLineScanner(articleId);
  const pushRefs: Array<{ tokenIndex: number; node: TEl }> = [];

  const scan = (node: TNode, inheritedColor?: string) => {
    if (doc.isTextNode(node)) {
      scanner.pushText(doc.textNodeValue(node), inheritedColor);
      return;
    }
    if (doc.isElementNode(node)) {
      const tag = doc.tagName(node);
      if (doc.hasClass(node, 'push')) {
        const tokenIndex = scanner.pushMarker('push');
        pushRefs.push({ tokenIndex, node });
        return;
      }
      if (isHtmlNestCommentElement(doc, node)) {
        scanner.pushMarker('other');
        return;
      }
      if (shouldSkipBodyElement(doc, node, tag)) {
        if (tag === 'div' || tag === 'p') scanner.flush();
        return;
      }
      if (tag === 'br') {
        scanner.flush();
        return;
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(doc.attr(node, 'class')));
      doc.forEachChildNode(node, (child) => scan(child, nextColor));
    }
  };

  doc.forEachChildNode(main, (child) => scan(child));
  const boundaryIdx = scanner.finish();
  if (boundaryIdx < 0) return undefined;

  let preOrigin: Set<TEl> | undefined;
  for (const ref of pushRefs) {
    if (ref.tokenIndex < boundaryIdx) {
      if (!preOrigin) preOrigin = new Set();
      preOrigin.add(ref.node);
    }
  }
  return preOrigin;
}

function extractElementCommentLines<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  container: TEl,
  stripLeadingColon = true,
): ArticleLine[] {
  const outLines: ArticleLine[] = [{ segments: [] }];

  const walkContent = (node: TNode, inheritedColor?: string) => {
    if (doc.isTextNode(node)) {
      appendTextLines(outLines, true, doc.textNodeValue(node), inheritedColor);
      return;
    }
    if (doc.isElementNode(node)) {
      const tag = doc.tagName(node);
      if (SKIP_BODY_TAGS.has(tag)) return;
      if (tag === 'br') {
        outLines.push({ segments: [] });
        return;
      }
      if (tag === 'a' && tryAppendAnchorSegment(doc, node, outLines[outLines.length - 1], inheritedColor)) {
        return;
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(doc.attr(node, 'class')));
      doc.forEachChildNode(node, (child) => walkContent(child, nextColor));
    }
  };

  doc.forEachChildNode(container, (child) => walkContent(child));

  while (outLines.length > 1 && isLineBlank(outLines[0])) outLines.shift();
  while (outLines.length > 1 && isLineBlank(outLines[outLines.length - 1])) outLines.pop();

  if (stripLeadingColon && outLines.length > 0 && outLines[0].segments.length > 0) {
    const first = outLines[0].segments[0];
    if (first.type === 'text' && /^:\s?/.test(first.text)) {
      const stripped = first.text.replace(/^:\s?/, '');
      if (stripped) {
        outLines[0].segments[0] = { ...first, text: stripped };
      } else {
        outLines[0].segments.shift();
      }
    }
  }

  return outLines;
}

function extractHtmlNestComment<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  el: TEl,
): RawCommentDraft | null {
  const floorElText = queryText(doc, el, '.comment-floor').trim();
  const explicitFloor =
    parsePositiveIntAttr(doc.attr(el, 'data-comment-floor')) ?? parsePositiveIntAttr(floorElText);

  const userId = (
    doc.attr(el, 'data-comment-userid') ||
    doc.attr(el, 'data-userid') ||
    queryText(doc, el, '.comment-userid, .push-userid')
  ).trim();

  const isDeleted =
    doc.attr(el, 'data-comment-deleted') === 'true' ||
    doc.attr(el, 'data-deleted') === 'true' ||
    doc.hasClass(el, 'comment-deleted') ||
    doc.queryOne(el, '.comment-deleted') !== null;

  const isRemoved =
    doc.attr(el, 'data-comment-removed') === 'true' ||
    doc.attr(el, 'data-removed') === 'true' ||
    doc.hasClass(el, 'comment-removed') ||
    doc.queryOne(el, '.comment-removed') !== null;

  if (!userId && !isDeleted && !isRemoved) return null;

  const removalReason =
    (
      doc.attr(el, 'data-removal-reason') ||
      queryText(doc, el, '.comment-removal-reason')
    ).trim() || undefined;

  const isEdited =
    doc.attr(el, 'data-comment-edited') === 'true' ||
    doc.attr(el, 'data-edited') === 'true' ||
    doc.hasClass(el, 'comment-edited') ||
    doc.queryOne(el, '.comment-edited') !== null ||
    floorElText.startsWith('~');

  const explicitOp =
    doc.attr(el, 'data-comment-op') === 'true' ||
    doc.attr(el, 'data-is-op') === 'true' ||
    doc.hasClass(el, 'comment-op');

  const ipDatetime = (
    doc.attr(el, 'data-comment-datetime') ||
    queryText(doc, el, '.comment-ipdatetime, .comment-datetime, .push-ipdatetime')
  ).trim();

  const rawTag = queryText(doc, el, '.comment-tag, .push-tag').trim();
  const tag: PushTag = rawTag === '推' ? '推' : rawTag === '噓' ? '噓' : '→';

  let commentLines: ArticleLine[] | undefined;
  let content = '';
  let segments: RichSegment[] = [];

  if (!isDeleted && !isRemoved) {
    const lineEls = doc.queryAll(el, '.comment-line');
    if (lineEls.length > 0) {
      commentLines = [];
      for (let idx = 0; idx < lineEls.length; idx++) {
        commentLines.push(...extractElementCommentLines(doc, lineEls[idx], idx === 0));
      }
    } else {
      const contentEl = doc.queryOne(el, '.comment-content, .push-content');
      commentLines = contentEl
        ? extractElementCommentLines(doc, contentEl)
        : [{ segments: [] }];
    }
    content = commentLines.map(getLinePlainText).join('\n');
    segments = flattenArticleLinesToSegments(commentLines);
  }

  return {
    tag,
    userId,
    content,
    segments,
    ipDatetime,
    mode: 'nest',
    ...(explicitFloor !== undefined ? { explicitFloor } : {}),
    ...(explicitOp ? { explicitOp: true } : {}),
    ...(commentLines ? { commentLines } : {}),
    ...(isEdited ? { isEdited: true } : {}),
    ...(isDeleted ? { isDeleted: true } : {}),
    ...(isRemoved ? { isRemoved: true } : {}),
    ...(removalReason ? { removalReason } : {}),
  };
}

function extractArticleRating<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  root: TEl,
): ArticleRatingInfo | undefined {
  const el = doc.queryOne(
    root,
    '#article-rating, .article-rating, [data-rating-upvotes], [data-rating-downvotes]',
  );
  if (!el) return undefined;
  const up = parseIntAttr(doc.attr(el, 'data-rating-upvotes') ?? doc.attr(el, 'data-upvotes'));
  const down = parseIntAttr(
    doc.attr(el, 'data-rating-downvotes') ?? doc.attr(el, 'data-downvotes'),
  );
  if (up === undefined && down === undefined) return undefined;
  const upvotes = up ?? 0;
  const downvotes = down ?? 0;
  const score =
    parseIntAttr(doc.attr(el, 'data-rating-score') ?? doc.attr(el, 'data-score')) ??
    upvotes - downvotes;
  const parsedCommentCount = parseIntAttr(doc.attr(el, 'data-comment-count'));
  const commentCount =
    parsedCommentCount !== undefined && parsedCommentCount >= 0 ? parsedCommentCount : undefined;
  const enabledAttr = doc.attr(el, 'data-rating-enabled');
  return {
    enabled: enabledAttr !== 'false',
    upvotes,
    downvotes,
    score,
    ...(commentCount !== undefined ? { commentCount } : {}),
  };
}

function extractLegacyPushFields<TNode, TEl extends TNode>(
  doc: HtmlDocAdapter<TNode, TEl>,
  el: TEl,
): { tag: PushTag; userId: string; content: string; ipDatetime: string } | null {
  if (doc.extractLegacyPush) {
    const fast = doc.extractLegacyPush(el);
    if (fast) {
      const userId = fast.userId.trim();
      if (!userId) return null;
      const rawTag = fast.rawTag.trim();
      const tag: PushTag = rawTag === '推' ? '推' : rawTag === '噓' ? '噓' : '→';
      return {
        tag,
        userId,
        content: fast.content.replace(/^:\s?/, ''),
        ipDatetime: fast.ipDatetime.trim(),
      };
    }
  }
  const rawTag = queryText(doc, el, '.push-tag').trim();
  const userId = queryText(doc, el, '.push-userid').trim();
  if (!userId) return null;
  const tag: PushTag = rawTag === '推' ? '推' : rawTag === '噓' ? '噓' : '→';
  const content = queryText(doc, el, '.push-content').replace(/^:\s?/, '');
  const ipDatetime = queryText(doc, el, '.push-ipdatetime').trim();
  return { tag, userId, content, ipDatetime };
}

/**
 * Shared post-processing for parsed article lines, fallback metadata recovery
 * (for metaline-stripped PTT posts), media extraction, and push/comment finalization.
 */
function finalizeArticleDetail<TNode, TEl extends TNode>(params: {
  doc: HtmlDocAdapter<TNode, TEl>;
  cleanId: string;
  aid: string | null;
  url: string;
  author: string;
  title: string;
  date: string;
  parsedBoard: string;
  warningText: string | undefined;
  rating: ArticleRatingInfo | undefined;
  lines: ArticleLine[];
  postPushMetaLines: ArticleLine[];
  rawPushes: RawCommentDraft[];
  hasNestComments: boolean;
}): ArticleDetail {
  const {
    doc,
    cleanId,
    aid,
    url,
    warningText,
    rating,
    lines,
    postPushMetaLines,
    rawPushes,
  } = params;
  let { author, title, date, parsedBoard, hasNestComments } = params;

  const media: MediaItem[] = [];
  const mediaByUrl = new Map<string, MediaItem>();
  const addMedia = (
    itemUrl: string,
    originalUrl: string,
    source: 'body' | 'push',
    floor?: number,
    itemAuthor?: string,
  ): MediaItem => {
    const existing = mediaByUrl.get(itemUrl);
    if (existing) return existing;
    const item: MediaItem = {
      id: `${source}-${media.length}`,
      url: itemUrl,
      originalUrl,
      source,
      ...(floor !== undefined ? { floor } : {}),
      ...(itemAuthor ? { author: itemAuthor } : {}),
    };
    mediaByUrl.set(itemUrl, item);
    media.push(item);
    return item;
  };

  // Extract raw `\x1e`-prefixed Nest RS comment lines before trimming/annotating body lines
  const rawRsLines: string[] = [];
  if (lines.some((line) => isNestRsLine(getLineRawText(line)))) {
    const keptBodyLines: ArticleLine[] = [];
    for (const line of lines) {
      const rawText = getLineRawText(line);
      if (isNestRsLine(rawText)) {
        rawRsLines.push(rawText);
      } else {
        keptBodyLines.push(line);
      }
    }
    lines.length = 0;
    lines.push(...keptBodyLines);
    if (rawRsLines.length > 0) {
      hasNestComments = true;
    }
  }

  // Trim leading and trailing empty lines
  while (lines.length > 0 && lines[0].segments.length === 0) lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].segments.length === 0) lines.pop();

  // Annotate quotes, signature block, and PTT footer metadata
  let inSignature = false;
  const plainLines: string[] = [];
  for (const line of lines) {
    const plain = getLinePlainText(line);
    plainLines.push(plain);
    const trimmed = plain.trim();
    if (trimmed === '--') {
      inSignature = true;
      line.isSignature = true;
      continue;
    }
    if (isFooterMetaLine(trimmed)) {
      line.isMeta = true;
      continue;
    }
    if (inSignature) {
      line.isSignature = true;
    } else if (plain.startsWith('※ 引述') || plain.startsWith(': ') || plain.startsWith('> ')) {
      line.isQuote = true;
    }
  }

  // Append post-push PTT footer metadata lines (e.g. `※ 編輯:`, crosspost notices) so footer recovery & display still include them
  for (const metaLine of postPushMetaLines) {
    lines.push(metaLine);
    plainLines.push(getLinePlainText(metaLine));
  }

  // Fallback metadata recovery for metaline-stripped PTT posts
  if (!title) {
    const ogMeta = doc.queryOne(null, 'meta[property="og:title"]');
    title = cleanFallbackTitle(ogMeta ? doc.attr(ogMeta, 'content') : null, parsedBoard);
  }
  if (!title) {
    const docTitleEl = doc.queryOne(null, 'title');
    title = cleanFallbackTitle(docTitleEl ? doc.text(docTitleEl) : null, parsedBoard);
  }

  // Inspect leading plain-text header fallback lines (first 6 non-empty body lines before signature/meta)
  if (!title || !author || !date) {
    let checked = 0;
    for (let i = 0; i < lines.length && checked < 6; i++) {
      if (lines[i].isSignature || lines[i].isMeta || lines[i].isQuote) break;
      const t = plainLines[i].trim();
      if (!t) continue;
      checked++;
      if (!author) {
        const m =
          /^作者\s*[:：]\s*([A-Za-z][A-Za-z0-9_]{1,15}(?:\s*\([^)]*\))?)(?:\s+看板\s*[:：]\s*([A-Za-z0-9_.-]+))?\s*$/.exec(
            t,
          );
        if (m) {
          author = m[1].replace(/\s*\(\s*\)$/, '').trim();
          if (!parsedBoard && m[2]) parsedBoard = m[2];
          continue;
        }
      }
      if (!title) {
        const m = /^標題\s*[:：]\s*(.+)$/.exec(t);
        if (m) {
          title = cleanFallbackTitle(m[1], parsedBoard);
          continue;
        }
      }
      if (!date) {
        const m = /^時間\s*[:：]\s*(.+)$/.exec(t);
        if (m) {
          date = m[1].trim();
          continue;
        }
      }
    }
  }

  // Footer recovery for author (`※ 編輯:` -> `※ 發信站:... 作者:` -> `※ 轉錄者:`) and fallback footer timestamp
  let footerTimestamp = '';
  let forwardAuthor = '';
  let stationAuthor = '';
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].isMeta) continue;
    const t = plainLines[i].trim();
    if (!author) {
      const editMatch = /^※\s*編輯\s*[:：]\s*([A-Za-z][A-Za-z0-9_]{1,15})\b/.exec(t);
      if (editMatch) {
        author = editMatch[1];
      } else if (!stationAuthor) {
        const stMatch = /^※\s*發信站:.*作者\s*[:：]\s*([A-Za-z][A-Za-z0-9_]{1,15})\b/.exec(t);
        if (stMatch) stationAuthor = stMatch[1];
      }
      if (!author && !forwardAuthor) {
        const fwdMatch = /^※\s*轉錄者\s*[:：]\s*([A-Za-z][A-Za-z0-9_]{1,15})\b/.exec(t);
        if (fwdMatch) forwardAuthor = fwdMatch[1];
      }
    }
    if (!footerTimestamp) {
      const tsMatch =
        /^※\s*(?:編輯|轉錄者)\s*[:：].*?,\s*(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}:\d{2})\b/.exec(t) ||
        /^※\s*(?:編輯|轉錄者)\s*[:：].*?\((\d{2}\/\d{2}(?:\/\d{4})?\s+\d{2}:\d{2}(?::\d{2})?)\)/.exec(t);
      if (tsMatch) footerTimestamp = tsMatch[1].trim();
    }
  }
  if (!author) {
    author = stationAuthor || forwardAuthor || '';
  }
  if (!date) {
    date = formatPttTimestamp(cleanId) || footerTimestamp;
  }

  const authorId = author.split(/\s+/)[0] || '';
  for (const line of lines) {
    for (const seg of line.segments) {
      if (seg.type === 'image') {
        addMedia(seg.url, seg.originalUrl, 'body', undefined, authorId);
      }
    }
  }
  const { category, cleanTitle } = extractTitleParts(title);

  // Finalize pushes, Nest HTML comments, and inline-reply media after body & authorId recovery
  // so push images follow body images and OP badge works.
  const pushes: PushItem[] = [];
  const usedFloors = new Set<number>();
  let maxFloor = 0;
  let pushCount = 0;
  let booCount = 0;
  let arrowCount = 0;

  for (const rawPush of rawPushes) {
    if (rawPush.tag === '推') pushCount++;
    else if (rawPush.tag === '噓') booCount++;
    else arrowCount++;

    let floor: number;
    if (rawPush.explicitFloor !== undefined && !usedFloors.has(rawPush.explicitFloor)) {
      floor = rawPush.explicitFloor;
    } else {
      floor = Math.max(pushes.length + 1, maxFloor + 1);
      while (usedFloors.has(floor)) floor++;
    }
    usedFloors.add(floor);
    if (floor > maxFloor) maxFloor = floor;
    const pushMedia: MediaItem[] = [];

    for (const seg of rawPush.segments) {
      if (seg.type === 'image') {
        const m = addMedia(seg.url, seg.originalUrl, 'push', floor, rawPush.userId);
        if (!pushMedia.some((existing) => existing.url === m.url)) {
          pushMedia.push(m);
        }
      }
    }

    if (rawPush.inlineReplies) {
      for (const replyLine of rawPush.inlineReplies) {
        for (const seg of replyLine.segments) {
          if (seg.type === 'image') {
            const m = addMedia(seg.url, seg.originalUrl, 'push', floor, authorId || undefined);
            if (!pushMedia.some((existing) => existing.url === m.url)) {
              pushMedia.push(m);
            }
          }
        }
      }
    }

    pushes.push({
      floor,
      tag: rawPush.tag,
      userId: rawPush.userId,
      content: rawPush.content,
      segments: rawPush.segments,
      ipDatetime: rawPush.ipDatetime,
      isOp: Boolean(rawPush.explicitOp || isSameUserId(rawPush.userId, authorId)),
      media: pushMedia,
      ...(rawPush.inlineReplies && rawPush.inlineReplies.length > 0
        ? { inlineReplies: rawPush.inlineReplies }
        : {}),
      ...(rawPush.mode ? { mode: rawPush.mode } : {}),
      ...(rawPush.commentLines ? { commentLines: rawPush.commentLines } : {}),
      ...(rawPush.isEdited ? { isEdited: true } : {}),
      ...(rawPush.isDeleted ? { isDeleted: true } : {}),
      ...(rawPush.isRemoved ? { isRemoved: true } : {}),
      ...(rawPush.removalReason ? { removalReason: rawPush.removalReason } : {}),
    });
  }

  if (rawRsLines.length > 0) {
    const rsComments = parseNestRsComments(rawRsLines, authorId, tokenizeTextWithUrls);
    for (const comment of rsComments) {
      if (usedFloors.has(comment.floor)) continue;
      usedFloors.add(comment.floor);
      if (comment.floor > maxFloor) maxFloor = comment.floor;
      if (comment.tag === '推') pushCount++;
      else if (comment.tag === '噓') booCount++;
      else arrowCount++;

      const commentMedia: MediaItem[] = [];
      for (const seg of comment.segments) {
        if (seg.type === 'image') {
          const m = addMedia(seg.url, seg.originalUrl, 'push', comment.floor, comment.userId);
          if (!commentMedia.some((existing) => existing.url === m.url)) {
            commentMedia.push(m);
          }
        }
      }

      pushes.push({
        ...comment,
        media: commentMedia,
      });
    }
  }

  const hasAnsiArt = detectHasAnsiArt(lines);

  return {
    id: cleanId,
    board: parsedBoard,
    aid,
    author,
    authorId,
    title,
    category,
    cleanTitle,
    date,
    url,
    lines,
    pushes,
    media,
    stats: {
      total: pushes.length,
      push: pushCount,
      boo: booCount,
      arrow: arrowCount,
      score: pushCount - booCount,
    },
    hasAnsiArt,
    ...(hasNestComments || rating ? { commentMode: 'nest' as const } : {}),
    ...(rating ? { rating } : {}),
    ...(warningText ? { truncatedWarning: warningText } : {}),
  };
}

/**
 * Builds the canonical PTT HTML parser suite backed by a thin `HtmlDocAdapter`.
 * Shared verbatim by native/browser (`DOMParser`) and Node relay (`cheerio`) so
 * `www.ptt.cc` markup updates only ever need to be maintained in one place.
 */
export function createPttHtmlParser<TNode, TEl extends TNode>(
  parseHtml: (html: string) => HtmlDocAdapter<TNode, TEl>,
): PttHtmlParser {
  const parseHotBoards = (html: string): BoardInfo[] => {
    const doc = parseHtml(html);
    const boards: BoardInfo[] = [];

    for (const el of doc.queryAll(null, '.b-ent')) {
      const name = queryText(doc, el, '.board-name').trim();
      if (!name) continue;
      const nuserRaw = queryText(doc, el, '.board-nuser').trim();
      const className = queryText(doc, el, '.board-class').trim();
      const title = queryText(doc, el, '.board-title').trim();
      boards.push({ name, nuser: parseBoardNuser(nuserRaw), nuserRaw, className, title });
    }

    return boards;
  };

  const parseBoardClass = (html: string, classId: number): BoardClassResponse => {
    const doc = parseHtml(html);
    const entries: BoardClassEntry[] = [];
    const seen = new Set<string>();

    for (const el of doc.queryAll(null, '.b-ent')) {
      const anchor = doc.queryOne(el, 'a.board') ?? doc.queryOne(el, 'a[href]');
      const entry = parseBoardClassRow({
        href: anchor ? doc.attr(anchor, 'href') : null,
        name: queryText(doc, el, '.board-name'),
        nuserRaw: queryText(doc, el, '.board-nuser'),
        className: queryText(doc, el, '.board-class'),
        title: queryText(doc, el, '.board-title'),
      });
      if (!entry) continue;
      const dedupeKey =
        entry.kind === 'class' ? `c:${entry.classId}` : `b:${entry.name.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      entries.push(entry);
    }

    return { classId, entries };
  };

  const parseBoardPage = (
    html: string,
    board: string,
    query: string | null = null,
    currentPage: number | null = null,
    over18Confirmed = true,
  ): BoardPageResponse => {
    if (isHardOver18Html(html) || (!over18Confirmed && isOver18Html(html))) {
      return {
        board,
        page: currentPage,
        prevPage: null,
        nextPage: null,
        query,
        articles: [],
        pinnedArticles: [],
        requiresOver18: true,
      };
    }

    const doc = parseHtml(html);
    const isSearch = Boolean(query && query.trim().length > 0);

    let prevPage: number | null = null;
    let nextPage: number | null = null;
    let oldestPage: number | null = null;

    for (const a of doc.queryAll(null, '.btn-group-paging a')) {
      const text = doc.text(a).trim();
      const href = doc.attr(a, 'href');
      if (text.includes('上頁')) {
        prevPage = extractPageNumberFromHref(href, isSearch);
      } else if (text.includes('下頁')) {
        nextPage = extractPageNumberFromHref(href, isSearch);
      } else if (text.includes('最舊')) {
        oldestPage = extractPageNumberFromHref(href, isSearch);
      }
    }

    const resolvedPage =
      currentPage ??
      (isSearch
        ? nextPage !== null
          ? nextPage + 1
          : prevPage !== null
            ? Math.max(1, prevPage - 1)
            : null
        : prevPage !== null
          ? prevPage + 1
          : nextPage !== null
            ? Math.max(1, nextPage - 1)
            : null);
    const deletedPageTag =
      resolvedPage !== null ? `p${resolvedPage}` : prevPage !== null ? `prev${prevPage}` : 'latest';

    const articles: ArticleSummary[] = [];
    const pinnedArticles: ArticleSummary[] = [];
    let inPinnedSection = false;

    const container = doc.queryOne(null, '.r-list-container');
    if (container) {
      for (const child of doc.elementChildren(container)) {
        if (doc.hasClass(child, 'r-list-sep')) {
          inPinnedSection = true;
          continue;
        }
        if (!doc.hasClass(child, 'r-ent')) continue;

        const pushRaw = queryText(doc, child, '.nrec').trim();
        const titleLink = doc.queryOne(child, '.title a');
        const titleText = (
          (titleLink ? doc.text(titleLink) : '') || queryText(doc, child, '.title')
        ).trim();
        const href = titleLink ? doc.attr(titleLink, 'href') || '' : '';
        const author = queryText(doc, child, '.meta .author').trim();
        const date = queryText(doc, child, '.meta .date').trim();

        const idMatch = /^\/bbs\/[^/]+\/([^/]+)\.html/.exec(href);
        const id = idMatch
          ? idMatch[1]
          : `deleted-${deletedPageTag}-${articles.length}-${pinnedArticles.length}`;
        const isDeleted = !idMatch || author === '-';
        const aid = isDeleted ? null : articleIdToAid(id);
        const { category, cleanTitle, isReply } = extractTitleParts(titleText);

        const summary: ArticleSummary = {
          id,
          board,
          title: titleText,
          category,
          cleanTitle,
          isReply,
          author,
          date,
          pushRaw,
          pushScore: parsePushScore(pushRaw),
          url: idMatch ? `https://www.ptt.cc${href}` : '',
          aid,
          isPinned: inPinnedSection,
          isDeleted,
        };

        if (inPinnedSection) {
          pinnedArticles.push(summary);
        } else {
          articles.push(summary);
        }
      }
    }

    // Reverse regular articles so newest appear first (unless search already sorted newest-first)
    if (!isSearch) {
      articles.reverse();
    }

    return {
      board,
      page: resolvedPage,
      prevPage,
      nextPage,
      ...(oldestPage !== null ? { oldestPage } : {}),
      query,
      articles,
      pinnedArticles,
    };
  };

  const parseArticle = (
    html: string,
    board: string,
    articleId: string,
    over18Confirmed = true,
  ): ArticleDetail => {
    const cleanId = articleId.replace(/\.html$/i, '');
    const aid = articleIdToAid(cleanId);
    const url = `https://www.ptt.cc/bbs/${board}/${cleanId}.html`;

    if (isHardOver18Html(html) || (!over18Confirmed && isOver18Html(html))) {
      return {
        id: cleanId,
        board,
        aid,
        author: '',
        authorId: '',
        title: '',
        category: null,
        cleanTitle: '',
        date: '',
        url,
        lines: [],
        pushes: [],
        media: [],
        stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
        requiresOver18: true,
      };
    }

    const doc = parseHtml(html);
    const main = doc.queryOne(null, '#main-content');

    let author = '';
    let title = '';
    let date = '';
    let parsedBoard = board;

    if (main && html.includes('article-metaline')) {
      const applyMetaline = (el: TEl, isRight: boolean) => {
        const tag = queryText(doc, el, '.article-meta-tag').trim();
        const val = queryText(doc, el, '.article-meta-value').trim();
        if (isRight) {
          if (tag === '看板' && val) parsedBoard = val;
        } else {
          if (tag === '作者') author = val.replace(/\s*\(\s*\)$/, '').trim();
          else if (tag === '標題') title = val;
          else if (tag === '時間') date = val;
        }
      };
      let foundDirect = false;
      doc.forEachChildNode(main, (child) => {
        if (!doc.isElementNode(child)) return;
        if (doc.hasClass(child, 'article-metaline')) {
          foundDirect = true;
          applyMetaline(child, false);
        } else if (doc.hasClass(child, 'article-metaline-right')) {
          foundDirect = true;
          applyMetaline(child, true);
        }
      });
      if (!foundDirect) {
        for (const el of doc.queryAll(main, '.article-metaline')) {
          applyMetaline(el, false);
        }
        for (const el of doc.queryAll(main, '.article-metaline-right')) {
          applyMetaline(el, true);
        }
      }
    }

    if (!parsedBoard) {
      const topbarBoard = queryText(doc, null, '#topbar a.board')
        .replace(/^\s*看板\s*/, '')
        .trim();
      if (topbarBoard) parsedBoard = topbarBoard;
    }

    const warningText =
      main && html.includes('warning-box')
        ? queryText(doc, main, '.richcontent .warning-box, .warning-box').trim() || undefined
        : undefined;
    const rating =
      main &&
      (html.includes('data-rating-') ||
        html.includes('data-upvotes') ||
        html.includes('data-downvotes'))
        ? extractArticleRating(doc, main)
        : undefined;

    // Single structural pass over #main-content in exact DOM order:
    // - Before first .push / .comment -> article body lines (lines[])
    // - On each .push or .comment -> push/comment entry
    // - After a .push / .comment -> either PTT footer meta lines (isMeta -> lines[]) or inline OP replies (attached to previous push)
    const lines: ArticleLine[] = [{ segments: [] }];
    const postPushMetaLines: ArticleLine[] = [];

    const rawPushes: RawCommentDraft[] = [];
    let hasSeenPush = false;
    let hasNestComments = false;
    let postPushBuffer: ArticleLine[] = [{ segments: [] }];

    const flushPostPushBuffer = () => {
      if (postPushBuffer.length === 1 && postPushBuffer[0].segments.length === 0) {
        return;
      }
      if (rawPushes.length === 0) {
        postPushBuffer = [{ segments: [] }];
        return;
      }
      const replyLines = splitPostPushLines(postPushBuffer, postPushMetaLines);
      if (replyLines.length > 0) {
        const targetPush = rawPushes[rawPushes.length - 1];
        targetPush.inlineReplies = targetPush.inlineReplies
          ? [...targetPush.inlineReplies, ...replyLines]
          : replyLines;
      }
      postPushBuffer = [{ segments: [] }];
    };

    const preOriginPushes = html.includes('push')
      ? findPreOriginPushElements(doc, main, cleanId)
      : undefined;

    const appendPreOriginPushAsBodyLine = (
      el: TEl,
      targetLines: ArticleLine[],
      inheritedColor?: string,
    ) => {
      if (targetLines[targetLines.length - 1].segments.length > 0) {
        targetLines.push({ segments: [] });
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(doc.attr(el, 'class')));
      doc.forEachChildNode(el, (child) => {
        if (doc.isElementNode(child) && doc.hasClass(child, 'push-ipdatetime')) {
          ensureSpaceBeforeInlineToken(targetLines[targetLines.length - 1], doc.text(child));
        }
        walk(child, nextColor, true);
      });
      if (targetLines[targetLines.length - 1].segments.length > 0) {
        targetLines.push({ segments: [] });
      }
    };

    const walk = (node: TNode, inheritedColor?: string, inPreOriginPush = false) => {
      const targetLines = hasSeenPush ? postPushBuffer : lines;

      if (doc.isTextNode(node)) {
        const textVal = doc.textNodeValue(node);
        if (
          hasSeenPush &&
          postPushBuffer.length === 1 &&
          postPushBuffer[0].segments.length === 0 &&
          (textVal === '\n' || textVal === '\r\n' || textVal.trim() === '')
        ) {
          return;
        }
        appendTextLines(targetLines, hasSeenPush, textVal, inheritedColor);
        return;
      }
      if (doc.isElementNode(node)) {
        const tag = doc.tagName(node);
        if (doc.hasClass(node, 'push')) {
          if (inPreOriginPush || preOriginPushes?.has(node)) {
            appendPreOriginPushAsBodyLine(node, targetLines, inheritedColor);
            return;
          }
          const parsedPush = extractLegacyPushFields(doc, node);
          if (!parsedPush) return;
          if (hasSeenPush) {
            flushPostPushBuffer();
          } else {
            hasSeenPush = true;
            postPushBuffer = [{ segments: [] }];
          }
          rawPushes.push({
            tag: parsedPush.tag,
            userId: parsedPush.userId,
            content: parsedPush.content,
            segments: tokenizeCommentText(parsedPush.content),
            ipDatetime: parsedPush.ipDatetime,
          });
          return;
        }
        if (isHtmlNestCommentElement(doc, node)) {
          const draft = extractHtmlNestComment(doc, node);
          if (!draft) return;
          if (hasSeenPush) {
            flushPostPushBuffer();
          } else {
            hasSeenPush = true;
            postPushBuffer = [{ segments: [] }];
          }
          hasNestComments = true;
          rawPushes.push(draft);
          return;
        }
        if (shouldSkipBodyElement(doc, node, tag)) return;
        if (tag === 'br') {
          targetLines.push({ segments: [] });
          return;
        }
        if (
          tag === 'a' &&
          tryAppendAnchorSegment(doc, node, targetLines[targetLines.length - 1], inheritedColor)
        ) {
          return;
        }
        const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(doc.attr(node, 'class')));
        doc.forEachChildNode(node, (child) => walk(child, nextColor, inPreOriginPush));
      }
    };

    if (main) {
      doc.forEachChildNode(main, (child) => walk(child));
      if (hasSeenPush) {
        flushPostPushBuffer();
      }
    }

    return finalizeArticleDetail({
      doc,
      cleanId,
      aid,
      url,
      author,
      title,
      date,
      parsedBoard,
      warningText,
      rating,
      lines,
      postPushMetaLines,
      rawPushes,
      hasNestComments,
    });
  };

  /**
   * Parses an incremental `contentHtml` snippet returned by PTT's `/poll/...` endpoint
   * into `PushItem[]` and `MediaItem[]` without re-parsing the full article body.
   */
  const parsePushDelta = (
    contentHtml: string,
    authorId: string,
    startFloor: number,
    existingMediaUrls?: ReadonlySet<string>,
    existingMediaCount = 0,
  ): { pushes: PushItem[]; media: MediaItem[] } => {
    if (!contentHtml.trim()) return { pushes: [], media: [] };
    const doc = parseHtml(contentHtml);
    const root = doc.queryOne(null, 'body');
    if (!root) return { pushes: [], media: [] };

    const pushes: PushItem[] = [];
    const media: MediaItem[] = [];
    const seenUrls = new Set<string>(existingMediaUrls ?? []);
    const mediaByUrl = new Map<string, MediaItem>();
    let nextFloor = Number.isFinite(startFloor) ? Math.max(0, startFloor) : 0;
    const usedDeltaFloors = new Set<number>();
    const allocateDeltaFloor = (explicitFloor?: number): number => {
      if (explicitFloor !== undefined && Number.isInteger(explicitFloor) && explicitFloor > 0) {
        // Preserve duplicate explicit floors so downstream `dedupeNestPushesByFloor` drops them
        // instead of turning a duplicated delta node into a phantom new floor.
        usedDeltaFloors.add(explicitFloor);
        if (explicitFloor > nextFloor) nextFloor = explicitFloor;
        return explicitFloor;
      }
      nextFloor += 1;
      while (usedDeltaFloors.has(nextFloor)) nextFloor += 1;
      usedDeltaFloors.add(nextFloor);
      return nextFloor;
    };

    const registerDeltaMedia = (
      itemUrl: string,
      originalUrl: string,
      floor: number,
      itemAuthor: string,
      targetPushMedia: MediaItem[],
    ) => {
      const existing = mediaByUrl.get(itemUrl);
      if (existing) {
        if (!targetPushMedia.some((m) => m.url === itemUrl)) {
          targetPushMedia.push(existing);
        }
        return;
      }
      const item: MediaItem = {
        id: `push-${existingMediaCount + media.length}`,
        url: itemUrl,
        originalUrl,
        source: 'push',
        floor,
        ...(itemAuthor ? { author: itemAuthor } : {}),
      };
      mediaByUrl.set(itemUrl, item);
      if (!seenUrls.has(itemUrl)) {
        seenUrls.add(itemUrl);
        media.push(item);
      }
      if (!targetPushMedia.some((m) => m.url === itemUrl)) {
        targetPushMedia.push(item);
      }
    };

    let hasSeenPush = false;
    let postPushBuffer: ArticleLine[] = [{ segments: [] }];

    const flushDeltaPostPushBuffer = () => {
      if (pushes.length === 0) {
        postPushBuffer = [{ segments: [] }];
        return;
      }
      const replyLines = splitPostPushLines(postPushBuffer);
      if (replyLines.length > 0) {
        const targetPush = pushes[pushes.length - 1];
        targetPush.inlineReplies = targetPush.inlineReplies
          ? [...targetPush.inlineReplies, ...replyLines]
          : replyLines;
        for (const replyLine of replyLines) {
          for (const seg of replyLine.segments) {
            if (seg.type === 'image') {
              registerDeltaMedia(seg.url, seg.originalUrl, targetPush.floor, authorId, targetPush.media);
            }
          }
        }
      }
      postPushBuffer = [{ segments: [] }];
    };

    const walkDelta = (node: TNode, inheritedColor?: string) => {
      if (doc.isTextNode(node)) {
        if (!hasSeenPush) return;
        appendTextLines(postPushBuffer, true, doc.textNodeValue(node), inheritedColor);
        return;
      }
      if (doc.isElementNode(node)) {
        const tag = doc.tagName(node);
        if (doc.hasClass(node, 'push')) {
          const parsedPush = extractLegacyPushFields(doc, node);
          if (!parsedPush) return;
          if (hasSeenPush) {
            flushDeltaPostPushBuffer();
          } else {
            hasSeenPush = true;
            postPushBuffer = [{ segments: [] }];
          }

          const floor = allocateDeltaFloor();
          const segments = tokenizeCommentText(parsedPush.content);
          const pushMedia: MediaItem[] = [];

          for (const seg of segments) {
            if (seg.type === 'image') {
              registerDeltaMedia(seg.url, seg.originalUrl, floor, parsedPush.userId, pushMedia);
            }
          }

          pushes.push({
            floor,
            tag: parsedPush.tag,
            userId: parsedPush.userId,
            content: parsedPush.content,
            segments,
            ipDatetime: parsedPush.ipDatetime,
            isOp: isSameUserId(parsedPush.userId, authorId),
            media: pushMedia,
          });
          return;
        }
        if (isHtmlNestCommentElement(doc, node)) {
          const draft = extractHtmlNestComment(doc, node);
          if (!draft) return;
          if (hasSeenPush) {
            flushDeltaPostPushBuffer();
          } else {
            hasSeenPush = true;
            postPushBuffer = [{ segments: [] }];
          }

          const floor = allocateDeltaFloor(draft.explicitFloor);
          const pushMedia: MediaItem[] = [];
          for (const seg of draft.segments) {
            if (seg.type === 'image') {
              registerDeltaMedia(seg.url, seg.originalUrl, floor, draft.userId, pushMedia);
            }
          }

          pushes.push({
            floor,
            tag: draft.tag,
            userId: draft.userId,
            content: draft.content,
            segments: draft.segments,
            ipDatetime: draft.ipDatetime,
            isOp: Boolean(draft.explicitOp || isSameUserId(draft.userId, authorId)),
            media: pushMedia,
            mode: 'nest',
            ...(draft.commentLines ? { commentLines: draft.commentLines } : {}),
            ...(draft.isEdited ? { isEdited: true } : {}),
            ...(draft.isDeleted ? { isDeleted: true } : {}),
            ...(draft.isRemoved ? { isRemoved: true } : {}),
            ...(draft.removalReason ? { removalReason: draft.removalReason } : {}),
          });
          return;
        }
        if (shouldSkipBodyElement(doc, node, tag)) return;
        if (hasSeenPush) {
          if (tag === 'br') {
            postPushBuffer.push({ segments: [] });
            return;
          }
          if (
            tag === 'a' &&
            tryAppendAnchorSegment(doc, node, postPushBuffer[postPushBuffer.length - 1], inheritedColor)
          ) {
            return;
          }
        }
        const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(doc.attr(node, 'class')));
        doc.forEachChildNode(node, (child) => walkDelta(child, nextColor));
      }
    };

    doc.forEachChildNode(root, (child) => walkDelta(child));
    if (hasSeenPush) {
      flushDeltaPostPushBuffer();
    }

    if (pushes.length === 0 && contentHtml.includes('\x1e')) {
      const rawRsLines = doc
        .text(root)
        .replace(/\r/g, '')
        .split('\n')
        .filter((line) => isNestRsLine(line));
      if (rawRsLines.length > 0) {
        const rsComments = parseNestRsComments(rawRsLines, authorId, tokenizeTextWithUrls);
        for (const comment of rsComments) {
          const pushMedia: MediaItem[] = [];
          for (const seg of comment.segments) {
            if (seg.type === 'image') {
              registerDeltaMedia(seg.url, seg.originalUrl, comment.floor, comment.userId, pushMedia);
            }
          }
          pushes.push({
            ...comment,
            media: pushMedia,
          });
        }
      }
    }

    return { pushes, media };
  };

  return {
    parseHotBoards,
    parseBoardClass,
    parseBoardPage,
    parseArticle,
    parsePushDelta,
  };
}

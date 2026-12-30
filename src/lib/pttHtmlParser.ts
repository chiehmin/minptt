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
} from '../../shared/types';
import { articleIdToAid, extractTitleParts } from '../../shared/aid';
import {
  flattenArticleLinesToSegments,
  isNestRsLine,
  parseNestRsComments,
} from '../../shared/nestComments';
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
} from '../../shared/pttParserCore';

export { tokenizeCommentText };

function shouldSkipBodyElement(el: HTMLElement, tag: string): boolean {
  if (SKIP_BODY_TAGS.has(tag)) return true;
  if (el.id === 'article-polling' || el.id === 'article-rating') return true;
  const cl = el.classList;
  return (
    cl.contains('article-metaline') ||
    cl.contains('article-metaline-right') ||
    cl.contains('article-rating') ||
    cl.contains('push') ||
    cl.contains('comment') ||
    cl.contains('richcontent') ||
    el.hasAttribute('data-comment-floor')
  );
}

function isHtmlNestCommentElement(el: HTMLElement): boolean {
  return el.classList.contains('comment') || el.hasAttribute('data-comment-floor');
}

function findPreOriginPushElementsDom(
  main: Element | null,
  articleId: string,
): Set<HTMLElement> | undefined {
  if (!main || !main.querySelector('.push')) return undefined;
  const scanner = createOriginLineScanner(articleId);
  const pushRefs: Array<{ tokenIndex: number; node: HTMLElement }> = [];

  const scan = (node: Node, inheritedColor?: string) => {
    if (node.nodeType === 3) {
      scanner.pushText(node.textContent || '', inheritedColor);
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (el.classList.contains('push')) {
        const tokenIndex = scanner.pushMarker('push');
        pushRefs.push({ tokenIndex, node: el });
        return;
      }
      if (isHtmlNestCommentElement(el)) {
        scanner.pushMarker('other');
        return;
      }
      if (shouldSkipBodyElement(el, tag)) {
        if (tag === 'div' || tag === 'p') scanner.flush();
        return;
      }
      if (tag === 'br') {
        scanner.flush();
        return;
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(el.getAttribute('class')));
      el.childNodes.forEach((child) => scan(child, nextColor));
    }
  };

  main.childNodes.forEach((child) => scan(child));
  const boundaryIdx = scanner.finish();
  if (boundaryIdx < 0) return undefined;

  let preOrigin: Set<HTMLElement> | undefined;
  for (const ref of pushRefs) {
    if (ref.tokenIndex < boundaryIdx) {
      if (!preOrigin) preOrigin = new Set();
      preOrigin.add(ref.node);
    }
  }
  return preOrigin;
}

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

function extractElementCommentLinesDom(
  container: HTMLElement,
  stripLeadingColon = true,
): ArticleLine[] {
  const outLines: ArticleLine[] = [{ segments: [] }];

  const appendText = (text: string, colorClass?: string) => {
    const normalized = text.replace(/\r/g, '');
    const parts = normalized.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) outLines.push({ segments: [] });
      if (part.length > 0) {
        const segs = tokenizeCommentText(part, colorClass);
        for (const seg of segs) {
          outLines[outLines.length - 1].segments.push(seg);
        }
      }
    });
  };

  const walkContent = (node: Node, inheritedColor?: string) => {
    if (node.nodeType === 3) {
      appendText(node.textContent || '', inheritedColor);
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (SKIP_BODY_TAGS.has(tag)) return;
      if (tag === 'br') {
        outLines.push({ segments: [] });
        return;
      }
      if (tag === 'a') {
        const href = (el.getAttribute('href') || '').trim();
        const label = el.textContent?.trim() || href;
        if (href && /^https?:\/\//i.test(href)) {
          const seg = classifyUrl(href);
          if (seg.type === 'image' || seg.type === 'youtube') {
            outLines[outLines.length - 1].segments.push(seg);
          } else if (seg.type === 'link') {
            outLines[outLines.length - 1].segments.push({ type: 'link', url: seg.url, label });
          } else {
            outLines[outLines.length - 1].segments.push({
              type: 'text',
              text: label,
              ...(inheritedColor ? { colorClass: inheritedColor } : {}),
            });
          }
          return;
        }
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(el.getAttribute('class')));
      el.childNodes.forEach((child) => walkContent(child, nextColor));
    }
  };

  container.childNodes.forEach((child) => walkContent(child));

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

function extractHtmlNestCommentDom(el: HTMLElement): RawCommentDraft | null {
  const floorElText = el.querySelector('.comment-floor')?.textContent?.trim() || '';
  const explicitFloor =
    parsePositiveIntAttr(el.getAttribute('data-comment-floor')) ??
    parsePositiveIntAttr(floorElText);

  const userId = (
    el.getAttribute('data-comment-userid') ||
    el.getAttribute('data-userid') ||
    el.querySelector('.comment-userid, .push-userid')?.textContent ||
    ''
  ).trim();

  const isDeleted =
    el.getAttribute('data-comment-deleted') === 'true' ||
    el.getAttribute('data-deleted') === 'true' ||
    el.classList.contains('comment-deleted') ||
    Boolean(el.querySelector('.comment-deleted'));

  const isRemoved =
    el.getAttribute('data-comment-removed') === 'true' ||
    el.getAttribute('data-removed') === 'true' ||
    el.classList.contains('comment-removed') ||
    Boolean(el.querySelector('.comment-removed'));

  if (!userId && !isDeleted && !isRemoved) return null;

  const removalReason =
    (
      el.getAttribute('data-removal-reason') ||
      el.querySelector('.comment-removal-reason')?.textContent ||
      ''
    ).trim() || undefined;

  const isEdited =
    el.getAttribute('data-comment-edited') === 'true' ||
    el.getAttribute('data-edited') === 'true' ||
    el.classList.contains('comment-edited') ||
    Boolean(el.querySelector('.comment-edited')) ||
    floorElText.startsWith('~');

  const explicitOp =
    el.getAttribute('data-comment-op') === 'true' ||
    el.getAttribute('data-is-op') === 'true' ||
    el.classList.contains('comment-op');

  const ipDatetime = (
    el.getAttribute('data-comment-datetime') ||
    el.querySelector('.comment-ipdatetime, .comment-datetime, .push-ipdatetime')?.textContent ||
    ''
  ).trim();

  const rawTag = el.querySelector('.comment-tag, .push-tag')?.textContent?.trim() || '';
  const tag: PushTag = rawTag === '推' ? '推' : rawTag === '噓' ? '噓' : '→';

  let commentLines: ArticleLine[] | undefined;
  let content = '';
  let segments: RichSegment[] = [];

  if (!isDeleted && !isRemoved) {
    const lineEls = el.querySelectorAll('.comment-line');
    if (lineEls.length > 0) {
      commentLines = Array.from(lineEls).flatMap((lineEl, idx) =>
        extractElementCommentLinesDom(lineEl as HTMLElement, idx === 0),
      );
    } else {
      const contentEl = el.querySelector('.comment-content, .push-content') as HTMLElement | null;
      if (contentEl) {
        commentLines = extractElementCommentLinesDom(contentEl);
      } else {
        commentLines = [{ segments: [] }];
      }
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

function extractArticleRatingDom(root: ParentNode): ArticleRatingInfo | undefined {
  const el = root.querySelector(
    '#article-rating, .article-rating, [data-rating-upvotes], [data-rating-downvotes]',
  );
  if (!el) return undefined;
  const up = parseIntAttr(el.getAttribute('data-rating-upvotes') ?? el.getAttribute('data-upvotes'));
  const down = parseIntAttr(
    el.getAttribute('data-rating-downvotes') ?? el.getAttribute('data-downvotes'),
  );
  if (up === undefined && down === undefined) return undefined;
  const upvotes = up ?? 0;
  const downvotes = down ?? 0;
  const score =
    parseIntAttr(el.getAttribute('data-rating-score') ?? el.getAttribute('data-score')) ??
    upvotes - downvotes;
  const parsedCommentCount = parseIntAttr(el.getAttribute('data-comment-count'));
  const commentCount =
    parsedCommentCount !== undefined && parsedCommentCount >= 0 ? parsedCommentCount : undefined;
  const enabledAttr = el.getAttribute('data-rating-enabled');
  return {
    enabled: enabledAttr !== 'false',
    upvotes,
    downvotes,
    score,
    ...(commentCount !== undefined ? { commentCount } : {}),
  };
}

function parseDom(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

export function parseHotBoardsDom(html: string): BoardInfo[] {
  const doc = parseDom(html);
  const boards: BoardInfo[] = [];

  doc.querySelectorAll('.b-ent').forEach((el) => {
    const name = el.querySelector('.board-name')?.textContent?.trim() || '';
    if (!name) return;
    const nuserRaw = el.querySelector('.board-nuser')?.textContent?.trim() || '';
    const className = el.querySelector('.board-class')?.textContent?.trim() || '';
    const title = el.querySelector('.board-title')?.textContent?.trim() || '';
    const nuser = parseBoardNuser(nuserRaw);

    boards.push({ name, nuser, nuserRaw, className, title });
  });

  return boards;
}

export function parseBoardClassDom(html: string, classId: number): BoardClassResponse {
  const doc = parseDom(html);
  const entries: BoardClassEntry[] = [];

  doc.querySelectorAll('.b-ent').forEach((el) => {
    const anchor = el.querySelector('a.board') ?? el.querySelector('a[href]');
    const entry = parseBoardClassRow({
      href: anchor?.getAttribute('href'),
      name: el.querySelector('.board-name')?.textContent || '',
      nuserRaw: el.querySelector('.board-nuser')?.textContent || '',
      className: el.querySelector('.board-class')?.textContent || '',
      title: el.querySelector('.board-title')?.textContent || '',
    });
    if (entry) entries.push(entry);
  });

  return { classId, entries };
}

export function parseBoardPageDom(
  html: string,
  board: string,
  query: string | null = null,
  currentPage: number | null = null,
  over18Confirmed = true,
): BoardPageResponse {
  const hardOver18 =
    html.includes('class="over18-notice"') || html.includes('name="yes" value="yes"');
  if (hardOver18 || (!over18Confirmed && isOver18Html(html))) {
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

  const doc = parseDom(html);
  const isSearch = Boolean(query && query.trim().length > 0);

  let prevPage: number | null = null;
  let nextPage: number | null = null;

  doc.querySelectorAll('.btn-group-paging a').forEach((a) => {
    const text = a.textContent?.trim() || '';
    const href = a.getAttribute('href');
    if (text.includes('上頁')) {
      prevPage = extractPageNumberFromHref(href, isSearch);
    } else if (text.includes('下頁')) {
      nextPage = extractPageNumberFromHref(href, isSearch);
    }
  });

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
        : null);
  const deletedPageTag =
    resolvedPage !== null ? `p${resolvedPage}` : prevPage !== null ? `prev${prevPage}` : 'latest';

  const articles: ArticleSummary[] = [];
  const pinnedArticles: ArticleSummary[] = [];
  let inPinnedSection = false;

  const container = doc.querySelector('.r-list-container');
  if (container) {
    Array.from(container.children).forEach((child) => {
      if (child.classList.contains('r-list-sep')) {
        inPinnedSection = true;
        return;
      }
      if (!child.classList.contains('r-ent')) return;

      const pushRaw = child.querySelector('.nrec')?.textContent?.trim() || '';
      const titleLink = child.querySelector('.title a');
      const titleText = (titleLink?.textContent || child.querySelector('.title')?.textContent || '').trim();
      const href = titleLink?.getAttribute('href') || '';
      const author = child.querySelector('.meta .author')?.textContent?.trim() || '';
      const date = child.querySelector('.meta .date')?.textContent?.trim() || '';

      const idMatch = /\/bbs\/[^/]+\/([^/]+)\.html/.exec(href);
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
        url: href ? `https://www.ptt.cc${href}` : '',
        aid,
        isPinned: inPinnedSection,
        isDeleted,
      };

      if (inPinnedSection) {
        pinnedArticles.push(summary);
      } else {
        articles.push(summary);
      }
    });
  }

  if (!isSearch) {
    articles.reverse();
  }

  return {
    board,
    page: resolvedPage,
    prevPage,
    nextPage,
    query,
    articles,
    pinnedArticles,
  };
}

export function parseArticleDom(
  html: string,
  board: string,
  articleId: string,
  over18Confirmed = true,
): ArticleDetail {
  const cleanId = articleId.replace(/\.html$/i, '');
  const aid = articleIdToAid(cleanId);
  const url = `https://www.ptt.cc/bbs/${board}/${cleanId}.html`;

  const hardOver18 =
    html.includes('class="over18-notice"') || html.includes('name="yes" value="yes"');
  if (hardOver18 || (!over18Confirmed && isOver18Html(html))) {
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

  const doc = parseDom(html);
  const main = doc.querySelector('#main-content');

  let author = '';
  let title = '';
  let date = '';
  let parsedBoard = board;

  if (main) {
    main.querySelectorAll('.article-metaline').forEach((el) => {
      const tag = el.querySelector('.article-meta-tag')?.textContent?.trim() || '';
      const val = el.querySelector('.article-meta-value')?.textContent?.trim() || '';
      if (tag === '作者') author = val.replace(/\s*\(\s*\)$/, '').trim();
      else if (tag === '標題') title = val;
      else if (tag === '時間') date = val;
    });

    main.querySelectorAll('.article-metaline-right').forEach((el) => {
      const tag = el.querySelector('.article-meta-tag')?.textContent?.trim() || '';
      const val = el.querySelector('.article-meta-value')?.textContent?.trim() || '';
      if (tag === '看板' && val) parsedBoard = val;
    });
  }

  if (!parsedBoard) {
    const topbarBoard = (doc.querySelector('#topbar a.board')?.textContent || '')
      .replace(/^\s*看板\s*/, '')
      .trim();
    if (topbarBoard) parsedBoard = topbarBoard;
  }

  let authorId = author.split(/\s+/)[0] || '';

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
    if (existing) {
      return existing;
    }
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

  const warningText =
    main?.querySelector('.richcontent .warning-box, .warning-box')?.textContent?.trim() ||
    undefined;

  const rating = main ? extractArticleRatingDom(main) : undefined;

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
    if (rawPushes.length === 0) {
      postPushBuffer = [{ segments: [] }];
      return;
    }
    const replyLines: ArticleLine[] = [];
    for (const line of postPushBuffer) {
      const trimmed = getLinePlainText(line).trim();
      if (trimmed && isFooterMetaLine(trimmed)) {
        line.isMeta = true;
        postPushMetaLines.push(line);
      } else {
        replyLines.push(line);
      }
    }
    while (replyLines.length > 0 && isLineBlank(replyLines[0])) replyLines.shift();
    while (replyLines.length > 0 && isLineBlank(replyLines[replyLines.length - 1])) replyLines.pop();
    if (replyLines.length > 0) {
      const targetPush = rawPushes[rawPushes.length - 1];
      targetPush.inlineReplies = targetPush.inlineReplies
        ? [...targetPush.inlineReplies, ...replyLines]
        : replyLines;
    }
    postPushBuffer = [{ segments: [] }];
  };

  const appendTextToken = (
    targetLines: ArticleLine[],
    parseFloorRefs: boolean,
    text: string,
    colorClass?: string,
  ) => {
    const normalized = text.replace(/\r/g, '');
    const parts = normalized.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) targetLines.push({ segments: [] });
      if (part.length > 0) {
        const segs = parseFloorRefs
          ? tokenizeCommentText(part, colorClass)
          : tokenizeTextWithUrls(part, colorClass);
        for (const seg of segs) {
          targetLines[targetLines.length - 1].segments.push(seg);
        }
      }
    });
  };

  const preOriginPushes = findPreOriginPushElementsDom(main, cleanId);

  const appendPreOriginPushAsBodyLine = (
    el: HTMLElement,
    targetLines: ArticleLine[],
    inheritedColor?: string,
  ) => {
    if (targetLines[targetLines.length - 1].segments.length > 0) {
      targetLines.push({ segments: [] });
    }
    const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(el.getAttribute('class')));
    el.childNodes.forEach((child) => {
      if (child.nodeType === 1 && (child as HTMLElement).classList.contains('push-ipdatetime')) {
        ensureSpaceBeforeInlineToken(targetLines[targetLines.length - 1], child.textContent || '');
      }
      walk(child, nextColor);
    });
    if (targetLines[targetLines.length - 1].segments.length > 0) {
      targetLines.push({ segments: [] });
    }
  };

  const walk = (node: Node, inheritedColor?: string) => {
    const targetLines = hasSeenPush ? postPushBuffer : lines;

    if (node.nodeType === 3) {
      appendTextToken(targetLines, hasSeenPush, node.textContent || '', inheritedColor);
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (el.classList.contains('push')) {
        const rawTag = el.querySelector('.push-tag')?.textContent?.trim() || '';
        const userId = el.querySelector('.push-userid')?.textContent?.trim() || '';
        if (!userId) return;
        if (preOriginPushes?.has(el)) {
          appendPreOriginPushAsBodyLine(el, targetLines, inheritedColor);
          return;
        }
        if (hasSeenPush) {
          flushPostPushBuffer();
        } else {
          hasSeenPush = true;
          postPushBuffer = [{ segments: [] }];
        }
        const pushTag: PushTag = rawTag === '推' ? '推' : rawTag === '噓' ? '噓' : '→';
        const rawContent = el.querySelector('.push-content')?.textContent || '';
        const content = rawContent.replace(/^:\s?/, '');
        const ipDatetime = el.querySelector('.push-ipdatetime')?.textContent?.trim() || '';
        rawPushes.push({
          tag: pushTag,
          userId,
          content,
          segments: tokenizeCommentText(content),
          ipDatetime,
        });
        return;
      }
      if (isHtmlNestCommentElement(el)) {
        const draft = extractHtmlNestCommentDom(el);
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
      if (shouldSkipBodyElement(el, tag)) return;
      if (tag === 'br') {
        targetLines.push({ segments: [] });
        return;
      }
      if (tag === 'a') {
        const href = (el.getAttribute('href') || '').trim();
        const label = el.textContent?.trim() || href;
        if (href && /^https?:\/\//i.test(href)) {
          const seg = classifyUrl(href);
          if (seg.type === 'image' || seg.type === 'youtube') {
            targetLines[targetLines.length - 1].segments.push(seg);
          } else if (seg.type === 'link') {
            targetLines[targetLines.length - 1].segments.push({ type: 'link', url: seg.url, label });
          } else {
            targetLines[targetLines.length - 1].segments.push({
              type: 'text',
              text: label,
              ...(inheritedColor ? { colorClass: inheritedColor } : {}),
            });
          }
          return;
        }
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(el.getAttribute('class')));
      el.childNodes.forEach((child) => walk(child, nextColor));
    }
  };

  if (main) {
    main.childNodes.forEach((child) => walk(child));
    if (hasSeenPush) {
      flushPostPushBuffer();
    }
  }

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

  while (lines.length > 0 && lines[0].segments.length === 0) lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].segments.length === 0) lines.pop();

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
    const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content');
    title = cleanFallbackTitle(ogTitle, parsedBoard);
  }
  if (!title) {
    const docTitle = doc.querySelector('title')?.textContent;
    title = cleanFallbackTitle(docTitle, parsedBoard);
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
        const m = /^作者\s*[:：]\s*([A-Za-z][A-Za-z0-9_]{1,15}(?:\s*\([^)]*\))?)(?:\s+看板\s*[:：]\s*([A-Za-z0-9_.-]+))?\s*$/.exec(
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

  authorId = author.split(/\s+/)[0] || '';
  for (const line of lines) {
    for (const seg of line.segments) {
      if (seg.type === 'image') {
        addMedia(seg.url, seg.originalUrl, 'body', undefined, authorId);
      }
    }
  }
  const { category, cleanTitle } = extractTitleParts(title);

  // Finalize pushes, Nest HTML comments, and inline-reply media after body & authorId recovery
  const pushes: PushItem[] = [];
  let pushCount = 0;
  let booCount = 0;
  let arrowCount = 0;

  for (const rawPush of rawPushes) {
    if (rawPush.tag === '推') pushCount++;
    else if (rawPush.tag === '噓') booCount++;
    else arrowCount++;

    const floor = rawPush.explicitFloor ?? pushes.length + 1;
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
    ...(hasNestComments ? { commentMode: 'nest' as const } : {}),
    ...(rating ? { rating } : {}),
    ...(warningText ? { truncatedWarning: warningText } : {}),
  };
}

/**
 * Parses an incremental `contentHtml` snippet returned by PTT's `/poll/...` endpoint
 * into `PushItem[]` and `MediaItem[]` without re-parsing the full article body.
 */
export function parsePushDeltaDom(
  contentHtml: string,
  authorId: string,
  startFloor: number,
  existingMediaUrls?: ReadonlySet<string>,
  existingMediaCount = 0,
): { pushes: PushItem[]; media: MediaItem[] } {
  if (!contentHtml.trim()) return { pushes: [], media: [] };
  const doc = new DOMParser().parseFromString(`<div id="delta-root">${contentHtml}</div>`, 'text/html');
  const root = doc.getElementById('delta-root');
  if (!root) return { pushes: [], media: [] };

  const pushes: PushItem[] = [];
  const media: MediaItem[] = [];
  const seenUrls = new Set<string>(existingMediaUrls ?? []);
  const mediaByUrl = new Map<string, MediaItem>();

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
    const replyLines: ArticleLine[] = [];
    for (const line of postPushBuffer) {
      const trimmed = getLinePlainText(line).trim();
      if (trimmed && isFooterMetaLine(trimmed)) continue;
      replyLines.push(line);
    }
    while (replyLines.length > 0 && isLineBlank(replyLines[0])) replyLines.shift();
    while (replyLines.length > 0 && isLineBlank(replyLines[replyLines.length - 1])) replyLines.pop();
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

  const appendDeltaText = (text: string, colorClass?: string) => {
    const normalized = text.replace(/\r/g, '');
    const parts = normalized.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) postPushBuffer.push({ segments: [] });
      if (part.length > 0) {
        const segs = tokenizeCommentText(part, colorClass);
        for (const seg of segs) {
          postPushBuffer[postPushBuffer.length - 1].segments.push(seg);
        }
      }
    });
  };

  const walkDelta = (node: Node, inheritedColor?: string) => {
    if (node.nodeType === 3) {
      if (!hasSeenPush) return;
      appendDeltaText(node.textContent || '', inheritedColor);
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (el.classList.contains('push')) {
        const rawTag = el.querySelector('.push-tag')?.textContent?.trim() || '';
        const userId = el.querySelector('.push-userid')?.textContent?.trim() || '';
        if (!userId) return;
        if (hasSeenPush) {
          flushDeltaPostPushBuffer();
        } else {
          hasSeenPush = true;
          postPushBuffer = [{ segments: [] }];
        }

        const pushTag: PushTag = rawTag === '推' ? '推' : rawTag === '噓' ? '噓' : '→';
        const rawContent = el.querySelector('.push-content')?.textContent || '';
        const content = rawContent.replace(/^:\s?/, '');
        const ipDatetime = el.querySelector('.push-ipdatetime')?.textContent?.trim() || '';
        const floor = startFloor + pushes.length + 1;
        const segments = tokenizeCommentText(content);
        const pushMedia: MediaItem[] = [];

        for (const seg of segments) {
          if (seg.type === 'image') {
            registerDeltaMedia(seg.url, seg.originalUrl, floor, userId, pushMedia);
          }
        }

        pushes.push({
          floor,
          tag: pushTag,
          userId,
          content,
          segments,
          ipDatetime,
          isOp: isSameUserId(userId, authorId),
          media: pushMedia,
        });
        return;
      }
      if (isHtmlNestCommentElement(el)) {
        const draft = extractHtmlNestCommentDom(el);
        if (!draft) return;
        if (hasSeenPush) {
          flushDeltaPostPushBuffer();
        } else {
          hasSeenPush = true;
          postPushBuffer = [{ segments: [] }];
        }

        const floor = draft.explicitFloor ?? startFloor + pushes.length + 1;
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
      if (!hasSeenPush) return;
      if (shouldSkipBodyElement(el, tag)) return;
      if (tag === 'br') {
        postPushBuffer.push({ segments: [] });
        return;
      }
      if (tag === 'a') {
        const href = (el.getAttribute('href') || '').trim();
        const label = el.textContent?.trim() || href;
        if (href && /^https?:\/\//i.test(href)) {
          const seg = classifyUrl(href);
          if (seg.type === 'image' || seg.type === 'youtube') {
            postPushBuffer[postPushBuffer.length - 1].segments.push(seg);
          } else if (seg.type === 'link') {
            postPushBuffer[postPushBuffer.length - 1].segments.push({ type: 'link', url: seg.url, label });
          } else {
            postPushBuffer[postPushBuffer.length - 1].segments.push({
              type: 'text',
              text: label,
              ...(inheritedColor ? { colorClass: inheritedColor } : {}),
            });
          }
          return;
        }
      }
      const nextColor = mergeAnsiClass(inheritedColor, filterAnsiClass(el.getAttribute('class')));
      el.childNodes.forEach((child) => walkDelta(child, nextColor));
    }
  };

  root.childNodes.forEach((child) => walkDelta(child));
  if (hasSeenPush) {
    flushDeltaPostPushBuffer();
  }

  if (pushes.length === 0 && contentHtml.includes('\x1e')) {
    const rawRsLines = (root.textContent || '')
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
}

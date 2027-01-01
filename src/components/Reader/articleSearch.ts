import type { ArticleLine, PushItem, RichSegment } from '../../../shared/types';

export const MAX_ARTICLE_SEARCH_MATCHES = 2000;

export interface TextRange {
  start: number;
  end: number;
}

export interface ArticleSearchMatch {
  kind: 'body' | 'push' | 'inlineReply';
  lineIndex?: number;
  floor?: number;
  filteredIdx?: number;
  /** 0-based occurrence index within the rendered unit (body line or PushRow). */
  unitOccurrence: number;
}

export interface ArticleSearchIndex {
  queryLower: string;
  matches: readonly ArticleSearchMatch[];
  truncated: boolean;
  matchedBodyLines: ReadonlySet<number>;
  matchedFloors: ReadonlySet<number>;
}

const EMPTY_SET: ReadonlySet<number> = new Set();

export const EMPTY_ARTICLE_SEARCH_INDEX: ArticleSearchIndex = {
  queryLower: '',
  matches: [],
  truncated: false,
  matchedBodyLines: EMPTY_SET,
  matchedFloors: EMPTY_SET,
};

export function getSegmentSearchableText(seg: RichSegment): string {
  if (seg.type === 'text') return seg.text;
  if (seg.type === 'link') return seg.label;
  if (seg.type === 'floorRef') return seg.raw;
  return '';
}

/**
 * Finds all non-overlapping case-insensitive occurrences of `queryLower` inside `text`.
 * Uses a zero-overhead `indexOf` fast path when `.toLowerCase()` preserves UTF-16 length,
 * and falls back to per-code-unit mapping when a character expands on lowercasing (e.g. `İ`).
 */
export function findCaseInsensitiveRanges(text: string, queryLower: string): TextRange[] {
  if (!text || !queryLower) return [];
  const lower = text.toLowerCase();
  const qLen = queryLower.length;
  const first = lower.indexOf(queryLower);
  if (first === -1) return [];

  if (lower.length === text.length) {
    const ranges: TextRange[] = [];
    let pos = first;
    while (pos !== -1) {
      ranges.push({ start: pos, end: pos + qLen });
      pos = lower.indexOf(queryLower, pos + qLen);
    }
    return ranges;
  }

  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const mapped = text.slice(i, i + step).toLowerCase();
    for (let j = 0; j < mapped.length; j++) {
      starts.push(i);
      ends.push(i + step);
    }
    i += step;
  }

  const ranges: TextRange[] = [];
  let pos = first;
  while (pos !== -1) {
    const endIdx = pos + qLen - 1;
    if (pos < starts.length && endIdx < ends.length) {
      ranges.push({ start: starts[pos], end: ends[endIdx] });
    }
    pos = lower.indexOf(queryLower, pos + qLen);
  }
  return ranges;
}

export function countCaseInsensitiveOccurrences(text: string, queryLower: string): number {
  if (!text || !queryLower) return 0;
  const lower = text.toLowerCase();
  const qLen = queryLower.length;
  let count = 0;
  let pos = lower.indexOf(queryLower);
  while (pos !== -1) {
    count += 1;
    pos = lower.indexOf(queryLower, pos + qLen);
  }
  return count;
}

function countSegments(segments: readonly RichSegment[], queryLower: string): number {
  let total = 0;
  for (let i = 0; i < segments.length; i++) {
    const txt = getSegmentSearchableText(segments[i]);
    if (txt) total += countCaseInsensitiveOccurrences(txt, queryLower);
  }
  return total;
}

/**
 * Indexes all in-article content matches across `lines` and already-visible `visiblePushes`
 * (blocked/hidden pushes should already be excluded by the caller; tombstones are skipped here).
 * Supports classic pushes, merged pushes, CONFIG_NEST multiline `commentLines`, and OP `inlineReplies`.
 */
export function buildArticleSearchIndex(
  lines: readonly ArticleLine[],
  visiblePushes: readonly PushItem[],
  rawQuery: string,
): ArticleSearchIndex {
  const queryLower = rawQuery.trim().toLowerCase();
  if (!queryLower) return EMPTY_ARTICLE_SEARCH_INDEX;

  const matches: ArticleSearchMatch[] = [];
  const matchedBodyLines = new Set<number>();
  const matchedFloors = new Set<number>();
  let truncated = false;

  const pushMatch = (m: ArticleSearchMatch): boolean => {
    if (matches.length >= MAX_ARTICLE_SEARCH_MATCHES) {
      truncated = true;
      return false;
    }
    matches.push(m);
    return true;
  };

  for (let lineIdx = 0; lineIdx < lines.length && !truncated; lineIdx++) {
    const line = lines[lineIdx];
    if (line.segments.length === 0) continue;
    const hits = countSegments(line.segments, queryLower);
    if (hits === 0) continue;
    matchedBodyLines.add(lineIdx);
    for (let occ = 0; occ < hits; occ++) {
      if (!pushMatch({ kind: 'body', lineIndex: lineIdx, unitOccurrence: occ })) break;
    }
  }

  for (let fIdx = 0; fIdx < visiblePushes.length && !truncated; fIdx++) {
    const p = visiblePushes[fIdx];
    if (p.isDeleted || p.isRemoved) continue;
    let unitOcc = 0;
    let hasRowHit = false;

    if (p.commentLines && p.commentLines.length > 0) {
      for (let li = 0; li < p.commentLines.length && !truncated; li++) {
        const hits = countSegments(p.commentLines[li].segments, queryLower);
        for (let h = 0; h < hits; h++) {
          hasRowHit = true;
          if (!pushMatch({ kind: 'push', floor: p.floor, filteredIdx: fIdx, unitOccurrence: unitOcc++ })) {
            break;
          }
        }
      }
    } else {
      const hits = countSegments(p.segments, queryLower);
      for (let h = 0; h < hits; h++) {
        hasRowHit = true;
        if (!pushMatch({ kind: 'push', floor: p.floor, filteredIdx: fIdx, unitOccurrence: unitOcc++ })) {
          break;
        }
      }
    }

    if (p.inlineReplies && p.inlineReplies.length > 0 && !truncated) {
      for (let li = 0; li < p.inlineReplies.length && !truncated; li++) {
        const hits = countSegments(p.inlineReplies[li].segments, queryLower);
        for (let h = 0; h < hits; h++) {
          hasRowHit = true;
          if (
            !pushMatch({
              kind: 'inlineReply',
              floor: p.floor,
              filteredIdx: fIdx,
              unitOccurrence: unitOcc++,
            })
          ) {
            break;
          }
        }
      }
    }

    if (hasRowHit) matchedFloors.add(p.floor);
  }

  if (matches.length === 0) {
    return {
      queryLower,
      matches,
      truncated: false,
      matchedBodyLines: EMPTY_SET,
      matchedFloors: EMPTY_SET,
    };
  }

  return { queryLower, matches, truncated, matchedBodyLines, matchedFloors };
}

/**
 * Returns up to `limit` unique push author IDs matching `rawQuery` (case-insensitive),
 * ranking exact/prefix matches ahead of substring matches.
 */
export function collectMatchingPushUserIds(
  pushes: readonly PushItem[],
  rawQuery: string,
  limit = 6,
): string[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q || limit <= 0) return [];
  const seen = new Set<string>();
  const prefixMatches: string[] = [];
  const substringMatches: string[] = [];

  for (let i = 0; i < pushes.length; i++) {
    const p = pushes[i];
    if (p.isDeleted || p.isRemoved) continue;
    const uid = p.userId?.trim();
    if (!uid || uid === '-') continue;
    const lower = uid.toLowerCase();
    if (seen.has(lower)) continue;
    if (lower.startsWith(q)) {
      seen.add(lower);
      prefixMatches.push(uid);
    } else if (lower.includes(q)) {
      seen.add(lower);
      substringMatches.push(uid);
    }
  }

  prefixMatches.sort((a, b) => {
    const aExact = a.toLowerCase() === q ? 0 : 1;
    const bExact = b.toLowerCase() === q ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return a.length - b.length;
  });

  return [...prefixMatches, ...substringMatches].slice(0, limit);
}

export function resolveCanonicalPushUserId(
  pushes: readonly PushItem[],
  authorId: string,
  rawQuery: string,
): string | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return null;
  for (let i = 0; i < pushes.length; i++) {
    const p = pushes[i];
    if (p.isDeleted || p.isRemoved) continue;
    const uid = p.userId?.trim();
    if (uid && uid !== '-' && uid.toLowerCase() === q) return uid;
  }
  const trimmedAuthor = authorId.trim();
  if (trimmedAuthor && trimmedAuthor !== '-' && trimmedAuthor.toLowerCase() === q) {
    return trimmedAuthor;
  }
  return null;
}

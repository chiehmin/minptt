import {
  replaceUrlsInText,
  stripTrailingUrlPunctuation,
  URL_CANDIDATE_RE,
} from '../../shared/mediaTools';

/**
 * Trims trailing sentence punctuation and unmatched closing `)` / `]` brackets
 * from a URL token while preserving balanced parentheses/brackets (e.g. Wikipedia links).
 */
export const stripTrailingUrlPunct = stripTrailingUrlPunctuation;

/**
 * Given original text and a shortened-URL version of that text, derives the exact
 * `originalUrl -> shortenedUrl` replacement map when all surrounding non-URL text
 * matches verbatim. Returns an empty map if the text diverged structurally.
 */
export function deriveUrlReplacements(
  sourceText: string,
  shortenedText: string,
): Map<string, string> {
  const replacements = new Map<string, string>();
  if (!sourceText || !shortenedText || sourceText === shortenedText) {
    return replacements;
  }
  const srcMatches: Array<{ start: number; end: number; clean: string }> = [];
  URL_CANDIDATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_CANDIDATE_RE.exec(sourceText)) !== null) {
    const clean = stripTrailingUrlPunctuation(m[0]);
    if (!clean) continue;
    srcMatches.push({ start: m.index, end: m.index + clean.length, clean });
  }
  if (srcMatches.length === 0) return replacements;

  let srcPos = 0;
  let resPos = 0;
  for (const item of srcMatches) {
    const gap = sourceText.slice(srcPos, item.start);
    if (!shortenedText.startsWith(gap, resPos)) {
      return new Map();
    }
    resPos += gap.length;
    URL_CANDIDATE_RE.lastIndex = resPos;
    const resMatch = URL_CANDIDATE_RE.exec(shortenedText);
    if (!resMatch || resMatch.index !== resPos) {
      return new Map();
    }
    const resClean = stripTrailingUrlPunctuation(resMatch[0]);
    if (!resClean) {
      return new Map();
    }
    if (resClean !== item.clean) {
      replacements.set(item.clean, resClean);
    }
    srcPos = item.end;
    resPos += resClean.length;
  }
  const tail = sourceText.slice(srcPos);
  if (shortenedText.slice(resPos) !== tail) {
    return new Map();
  }
  return replacements;
}

/**
 * Merges URL shortenings computed against `sourceText` into `liveText` when the
 * user kept typing while the request was in flight, without clobbering edits.
 */
export function mergeShortenedUrlsIntoLiveText(
  sourceText: string,
  shortenedText: string,
  liveText: string,
): { text: string; changed: boolean; appliedCount: number } {
  const replacements = deriveUrlReplacements(sourceText, shortenedText);
  if (replacements.size === 0) {
    return { text: liveText, changed: false, appliedCount: 0 };
  }
  const mergedText = replaceUrlsInText(liveText, replacements);
  if (mergedText === liveText) {
    return { text: liveText, changed: false, appliedCount: 0 };
  }
  let appliedCount = 0;
  for (const [origUrl, shortUrl] of replacements) {
    if (replaceUrlsInText(liveText, new Map([[origUrl, shortUrl]])) !== liveText) {
      appliedCount += 1;
    }
  }
  return { text: mergedText, changed: true, appliedCount };
}

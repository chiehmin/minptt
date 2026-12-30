import { stripTrailingUrlPunctuation, URL_CANDIDATE_RE } from './mediaTools.js';
import { ALLOWED_ANSI_CLASSES, isFooterMetaLine } from './pttParserCore.js';
import type { ArticleLine, RichSegment } from './types.js';

export interface AnsiTextRun {
  text: string;
  /** Space-separated PTT ANSI tokens (`f0`..`f7`, `b0`..`b7`, `hl`), e.g. `'f2'` or `'f3 b4 hl'`. */
  colorClass?: string;
}

const URL_SPLIT_RE = new RegExp(`(${URL_CANDIDATE_RE.source})`, 'gi');
const NON_BLACK_BG_RE = /\bb[1-7]\b/;

export function sanitizeAnsiColorClass(raw?: string): string | undefined {
  if (!raw) return undefined;
  const tokens = raw
    .trim()
    .split(/\s+/)
    .filter((token) => ALLOWED_ANSI_CLASSES.has(token));
  return tokens.length > 0 ? tokens.join(' ') : undefined;
}

export function mailAnsiClassToCss(colorClass?: string): string {
  const safe = sanitizeAnsiColorClass(colorClass);
  if (!safe) return '';
  return safe
    .split(/\s+/)
    .map((c) => `ptt-ansi-${c}`)
    .join(' ');
}

export function hasNonBlackAnsiBackground(runs?: readonly AnsiTextRun[]): boolean {
  if (!runs || runs.length === 0) return false;
  return runs.some((run) => Boolean(run.colorClass && NON_BLACK_BG_RE.test(run.colorClass)));
}

function appendTextWithLinks(
  out: RichSegment[],
  text: string,
  colorClass?: string,
): void {
  if (!text) return;
  const safeColor = sanitizeAnsiColorClass(colorClass);
  const parts = text.split(URL_SPLIT_RE);
  for (const part of parts) {
    if (!part) continue;
    if (/^https?:\/\//i.test(part)) {
      const clean = stripTrailingUrlPunctuation(part);
      const trail = part.slice(clean.length);
      if (clean) {
        out.push({ type: 'link', url: clean, label: clean });
      }
      if (trail) {
        out.push({
          type: 'text',
          text: trail,
          ...(safeColor ? { colorClass: safeColor } : {}),
        });
      }
      continue;
    }
    const prev = out[out.length - 1];
    if (prev && prev.type === 'text' && (prev.colorClass ?? undefined) === safeColor) {
      prev.text += part;
    } else {
      out.push({
        type: 'text',
        text: part,
        ...(safeColor ? { colorClass: safeColor } : {}),
      });
    }
  }
}

/**
 * Converts plain PTT mail body lines plus optional ANSI runs captured from the
 * 24x80 terminal screen into `ArticleLine[]` with full ANSI color classes,
 * clickable URLs, and semantic quote / signature / PTT footer annotations
 * matching `ArticleBody` in `ArticleReader`.
 */
export function buildMailRichLines(
  plainLines: readonly string[],
  rawRuns?: readonly (readonly AnsiTextRun[] | undefined)[],
): ArticleLine[] {
  const result: ArticleLine[] = [];
  let inSignature = false;

  for (let i = 0; i < plainLines.length; i++) {
    const plain = (plainLines[i] ?? '').replace(/\s+$/, '');
    const runs = rawRuns?.[i];
    const segments: RichSegment[] = [];

    if (runs && runs.length > 0) {
      for (const run of runs) {
        if (!run.text) continue;
        appendTextWithLinks(segments, run.text, run.colorClass);
      }
    } else if (plain.length > 0) {
      appendTextWithLinks(segments, plain);
    }

    const effectivePlain =
      plain.length > 0
        ? plain
        : segments
            .map((seg) => (seg.type === 'text' ? seg.text : seg.type === 'link' ? seg.label : ''))
            .join('');
    const trimmed = effectivePlain.trim();
    const line: ArticleLine = { segments };

    if (trimmed === '--') {
      inSignature = true;
      line.isSignature = true;
    } else if (trimmed.length > 0 && isFooterMetaLine(trimmed)) {
      line.isMeta = true;
    } else if (inSignature && segments.length > 0) {
      line.isSignature = true;
    } else if (
      effectivePlain.startsWith('※ 引述') ||
      effectivePlain.startsWith(': ') ||
      effectivePlain.startsWith('> ')
    ) {
      line.isQuote = true;
    }

    result.push(line);
  }

  return result;
}

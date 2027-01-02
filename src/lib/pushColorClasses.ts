import type { PushColorStyle, ReaderDockSide, ReaderWidth } from '../store/useAppStore';

export const LIST_TITLE_FONT_CLASS =
  'text-[length:calc(0.90625rem*var(--list-font-scale,1))]';

export const LIST_META_FONT_CLASS =
  'text-[length:calc(0.71875rem*var(--list-font-scale,1))]';

export const ARTICLE_TITLE_FONT_CLASS =
  'text-[length:clamp(1.125rem,calc(1.25rem*var(--article-font-scale,1)),2rem)] font-bold leading-snug tracking-tight text-[var(--text-primary)] sm:text-[length:clamp(1.25rem,calc(1.5rem*var(--article-font-scale,1)),2.25rem)]';

export const ARTICLE_BODY_FONT_CLASS =
  'text-[length:calc(0.96875rem*var(--article-font-scale,1))] leading-[1.72]';

export const PUSH_TEXT_FONT_CLASS =
  'text-[length:calc(0.875rem*var(--article-font-scale,1))]';

export function getReaderWidthClass(width: ReaderWidth): string {
  if (width === 'wide') return 'max-w-5xl';
  if (width === 'full') return 'max-w-none';
  return 'max-w-3xl';
}

export const PUSH_OP_BADGE_CLASS =
  'shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-bold text-[var(--accent-strong)]';

export const PUSH_SELF_BADGE_CLASS =
  'shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[0.625rem] font-bold text-sky-300';

/** High-contrast sky badge for reply (`Re:`) article titles across Dark, OLED, and Light themes. */
export const ARTICLE_RE_BADGE_CLASS =
  'inline-block rounded border border-sky-500/35 bg-sky-500/15 align-middle font-bold leading-tight text-sky-300';

/** Soft emerald micro-pill showing new pushes (`+N` / `新推`) on already-read article rows. */
export const ARTICLE_NEW_PUSH_BADGE_CLASS =
  'font-mono-num inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-[var(--new-push-border)] bg-[var(--new-push-bg)] px-[0.34375rem] py-[0.15625rem] text-[length:calc(0.65625rem*var(--list-font-scale,1))] font-semibold leading-none tracking-tight text-[var(--new-push-fg)]';

const SAME_IP_BADGE_TONES = [
  'bg-amber-500/15 text-amber-300',
  'bg-fuchsia-500/15 text-fuchsia-300',
  'bg-rose-500/12 text-rose-300',
  'bg-slate-500/15 text-slate-300',
] as const;

export function getSameIpBadgeToneClass(groupIndex: number): string {
  const safeIdx = Math.max(0, groupIndex - 1) % SAME_IP_BADGE_TONES.length;
  return SAME_IP_BADGE_TONES[safeIdx];
}

/**
 * Shared flex ordering classes for the mobile reader idle bottom action cluster
 * (`ArticleReader` `QuickPushBar` and `SettingsPanel` non-interactive preview)
 * so left/right-handed button layout stays strictly in sync.
 */
export function getReaderMobileDockClusterClass(side: ReaderDockSide): string {
  return side === 'left' ? 'order-first flex-row-reverse' : 'order-last flex-row';
}

/**
 * Shared push tag (`推` / `噓` / `→`) color classes used by both `PushRow` in `ArticleReader`
 * and the live previews in `SettingsPanel` so preview and reader styling never drift apart.
 */
export function getPushTagColorClass(
  tag: string,
  style: PushColorStyle,
  isTombstone = false,
): string {
  if (isTombstone) {
    return 'text-[var(--text-muted)] bg-[var(--bg-elevated)] opacity-60';
  }
  if (style === 'classic') {
    return tag === '推'
      ? 'text-[var(--ansi-hl)] bg-[var(--bg-elevated)]'
      : 'text-[var(--ansi-f1-hl)] bg-[var(--bg-elevated)]';
  }
  if (tag === '推') return 'text-emerald-400 bg-emerald-500/12';
  if (tag === '噓') return 'text-rose-400 bg-rose-500/12';
  return 'text-[var(--text-secondary)] bg-[var(--bg-elevated)]';
}

/**
 * Shared push author ID color classes used by both `PushRow` and `SettingsPanel` previews.
 */
export function getPushUserIdColorClass(
  style: PushColorStyle,
  opts: { isOp?: boolean; isTombstone?: boolean; interactive?: boolean } = {},
): string {
  const { isOp = false, isTombstone = false, interactive = false } = opts;
  if (isTombstone) return 'text-[var(--text-muted)]';
  if (style === 'classic') {
    return interactive ? 'text-[var(--ansi-f3-hl)] hover:underline' : 'text-[var(--ansi-f3-hl)]';
  }
  if (isOp) {
    return interactive
      ? 'text-[var(--accent-strong)] hover:underline'
      : 'text-[var(--accent-strong)]';
  }
  return interactive
    ? 'text-[var(--text-push-author)] hover:text-[var(--accent-strong)] hover:underline'
    : 'text-[var(--text-push-author)]';
}

/**
 * Shared push body text color class used by both `PushRow` and `SettingsPanel` previews.
 */
export function getPushContentColorClass(style: PushColorStyle): string {
  return style === 'classic' ? 'text-[var(--ansi-f3)]' : 'text-[var(--text-primary)]';
}

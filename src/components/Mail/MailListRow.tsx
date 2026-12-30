import React, { useCallback } from 'react';
import { Check } from 'lucide-react';
import type { MailSummary } from '../../../shared/types';
import { stripTrailingUrlPunctuation, URL_CANDIDATE_RE } from '../../../shared/mediaTools';
import {
  DEFAULT_LONG_PRESS_DELAY_MS,
  DEFAULT_LONG_PRESS_GHOST_CLICK_MS,
  DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX,
  useLongPress,
} from '../../hooks/useLongPress';
import { LIST_TITLE_FONT_CLASS } from '../../lib/pushColorClasses';
import { safeHttpUrl } from '../../lib/safeUrl';
import { openExternalUrl } from '../../native/pttNative';

const URL_SPLIT_RE = new RegExp(`(${URL_CANDIDATE_RE.source})`, 'gi');
export const MAIL_LONG_PRESS_DELAY_MS = DEFAULT_LONG_PRESS_DELAY_MS;
const MAIL_LONG_PRESS_MOVE_THRESHOLD_PX = DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX;
const MAIL_LONG_PRESS_GHOST_CLICK_MS = DEFAULT_LONG_PRESS_GHOST_CLICK_MS;

export interface MailListRowProps {
  mail: MailSummary;
  selectionMode: boolean;
  isSelected: boolean;
  disabled: boolean;
  onOpen: (mail: MailSummary) => void;
  onToggleSelect: (index: number) => void;
  onEnterSelect: (index: number) => void;
  onLongPressTouchEnd: () => void;
  isGhostClickSuppressed: () => boolean;
}

export const MailListRow = React.memo(function MailListRow({
  mail,
  selectionMode,
  isSelected,
  disabled,
  onOpen,
  onToggleSelect,
  onEnterSelect,
  onLongPressTouchEnd,
  isGhostClickSuppressed,
}: MailListRowProps) {
  const {
    onTouchStart: handleTouchStart,
    onTouchMove: handleTouchMove,
    onTouchEnd: handleTouchEndOrCancel,
    onContextMenu: handleContextMenu,
    consumeSuppressedClick,
  } = useLongPress({
    disabled,
    touchDisabled: selectionMode,
    delayMs: MAIL_LONG_PRESS_DELAY_MS,
    moveThresholdPx: MAIL_LONG_PRESS_MOVE_THRESHOLD_PX,
    ghostClickMs: MAIL_LONG_PRESS_GHOST_CLICK_MS,
    resetSuppressOnTouchStart: true,
    onOpen: () => {
      if (selectionMode) {
        onToggleSelect(mail.index);
      } else {
        onEnterSelect(mail.index);
      }
    },
    onLongPressTouchEnd,
  });

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (consumeSuppressedClick() || disabled || isGhostClickSuppressed()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (selectionMode) {
        onToggleSelect(mail.index);
      } else {
        onOpen(mail);
      }
    },
    [consumeSuppressedClick, disabled, isGhostClickSuppressed, selectionMode, onToggleSelect, onOpen, mail],
  );

  return (
    <button
      type="button"
      data-testid={`mail-row-${mail.index}`}
      data-selected={selectionMode && isSelected ? 'true' : undefined}
      aria-pressed={selectionMode ? isSelected : undefined}
      disabled={disabled}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEndOrCancel}
      onTouchCancel={handleTouchEndOrCancel}
      onContextMenu={handleContextMenu}
      onClick={handleClick}
      className={`no-touch-callout flex w-full select-none items-start gap-3 px-4 py-3 text-left transition-[background-color,opacity] active:bg-[var(--bg-active)] disabled:opacity-60 ${
        selectionMode && isSelected
          ? 'bg-[var(--accent-soft)]/55 hover:bg-[var(--accent-soft)]/70'
          : 'hover:bg-[var(--bg-hover)]'
      }`}
    >
      {selectionMode ? (
        <span
          aria-hidden="true"
          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
            isSelected
              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
              : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
          }`}
        >
          {isSelected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
        </span>
      ) : (
        <div className="mt-1.5 flex w-2.5 shrink-0 justify-center">
          {mail.isUnread && (
            <span className="h-2 w-2 rounded-full bg-[var(--accent-strong)]" />
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div
          className={`truncate ${LIST_TITLE_FONT_CLASS} leading-snug ${
            mail.isUnread
              ? 'font-bold text-[var(--text-primary)]'
              : 'font-medium text-[var(--text-secondary)]'
          }`}
        >
          {mail.title}
        </div>
        <div className="mt-1 flex items-center gap-2 text-[0.6875rem] text-[var(--text-muted)]">
          <span className="truncate font-medium text-[var(--text-secondary)]">
            {mail.author}
          </span>
          <span className="font-mono-num shrink-0">{mail.date}</span>
          {mail.isReplied && (
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.625rem] text-sky-400">
              已回
            </span>
          )}
          {mail.isMarked && (
            <span
              title="已標記保護 (m)"
              className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] font-semibold text-amber-400"
            >
              m
            </span>
          )}
          <span className="font-mono-num ml-auto opacity-60">#{mail.index}</span>
        </div>
      </div>
    </button>
  );
});

export function renderMailLine(line: string) {
  if (!line.trim()) return <div className="h-3" />;
  const parts = line.split(URL_SPLIT_RE);
  return (
    <div className="min-h-[1.35em] break-words">
      {parts.map((part, i) => {
        if (/^https?:\/\//i.test(part)) {
          const clean = stripTrailingUrlPunctuation(part);
          const trail = part.slice(clean.length);
          const safeUrl = safeHttpUrl(clean);
          if (!safeUrl) {
            return <React.Fragment key={i}>{part}</React.Fragment>;
          }
          return (
            <React.Fragment key={i}>
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void openExternalUrl(safeUrl);
                }}
                className="break-all text-sky-400 underline-offset-2 hover:underline"
              >
                {clean}
              </a>
              {trail}
            </React.Fragment>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </div>
  );
}

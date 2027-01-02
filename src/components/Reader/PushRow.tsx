import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, MessageSquare, Pencil, Trash2, X } from 'lucide-react';
import type { PushItem } from '../../../shared/types';
import {
  getUtf8ByteLength,
  NEST_COMMENT_MAX_BYTES,
  NEST_COMMENT_MAX_ROWS,
  wrapCommentForNest,
} from '../../../shared/nestComments';
import {
  getPushContentColorClass,
  getPushTagColorClass,
  getPushUserIdColorClass,
  getSameIpBadgeToneClass,
  PUSH_OP_BADGE_CLASS,
  PUSH_SELF_BADGE_CLASS,
  PUSH_TEXT_FONT_CLASS,
} from '../../lib/pushColorClasses';
import { splitPushIpAndTime } from '../../lib/pushSameIp';
import { renderRichSegments, type SegmentHighlightContext } from './ArticleBody';
import { LinkPreviewCard } from './MediaWidgets';
import {
  extractCommentPlainText,
  formatPushFloorLabel,
  type PushColorStyle,
  type PushSheetOpenSource,
  type PushUserSheetTarget,
} from './readerUtils';
import { usePushRowLongPress } from './usePushRowLongPress';

export interface FloorRefPreviewCardProps {
  target: PushItem;
  fromFloor: number;
  pushColorStyle: PushColorStyle;
  className?: string;
  onJump?: (targetFloor: number, fromFloor: number) => void;
  onClose?: () => void;
}

export function FloorRefPreviewCard({
  target,
  fromFloor,
  pushColorStyle,
  className = '',
  onJump,
  onClose,
}: FloorRefPreviewCardProps) {
  const previewDeleted = Boolean(target.isDeleted);
  const previewRemoved = Boolean(target.isRemoved);
  const previewTombstone = previewDeleted || previewRemoved;
  return (
    <div
      data-testid="floor-ref-preview"
      data-no-long-press="true"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className={`minptt-preview-in rounded-xl border border-[var(--accent)]/30 bg-[var(--bg-elevated)] px-3 py-2 text-xs shadow-xs ${className}`.trim()}
    >
      <div className="flex items-center gap-1.5">
        <span
          className={`inline-flex h-4 min-w-[1rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.625rem] font-bold leading-none ${getPushTagColorClass(
            target.tag,
            pushColorStyle,
            previewTombstone,
          )}`}
        >
          {target.mode === 'nest' && target.tag === '→' ? (
            <MessageSquare className="h-2.5 w-2.5" />
          ) : (
            target.tag
          )}
        </span>
        <span
          className={`min-w-0 truncate font-semibold ${getPushUserIdColorClass(pushColorStyle, {
            isOp: target.isOp,
            isTombstone: previewTombstone,
          })}`}
        >
          {target.userId}
        </span>
        <span className="font-mono-num ml-auto shrink-0 text-[0.625rem] text-[var(--text-muted)]">
          {target.floor}F
        </span>
        {onJump && (
          <button
            type="button"
            data-testid="floor-preview-jump"
            onClick={() => onJump(target.floor, fromFloor)}
            className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:brightness-110"
          >
            跳至此樓
          </button>
        )}
        {onClose && (
          <button
            type="button"
            aria-label="關閉樓層預覽"
            data-testid="floor-preview-close"
            onClick={onClose}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      <p className="mt-1 line-clamp-3 break-words text-[0.75rem] leading-relaxed text-[var(--text-secondary)]">
        {previewDeleted
          ? '此留言已由作者刪除'
          : previewRemoved
            ? `此留言已被板主移除${target.removalReason ? `（${target.removalReason}）` : ''}`
            : extractCommentPlainText(target) || '（無文字內容）'}
      </p>
    </div>
  );
}

export interface PushRowProps {
  push: PushItem;
  pushIndex: number;
  pushKey: string;
  authorId?: string;
  commentMode?: 'legacy' | 'nest';
  sameAsPrev: boolean;
  mergedWithPrev: boolean;
  mergedWithNext: boolean;
  groupEndFloor: number;
  groupTag: PushItem['tag'];
  groupVoteCount: number;
  isFirstNew: boolean;
  newCount: number;
  isNew: boolean;
  isSelf: boolean;
  sameIpGroupIndex: number | null;
  isHighlighted: boolean;
  isUserHighlighted: boolean;
  isUserHighlightActive: boolean;
  isOpInsertHighlighted: boolean;
  isOpInsertHighlightActive: boolean;
  pushColorStyle: PushColorStyle;
  canManageOwnComment: boolean;
  autoLoadImages: boolean;
  linkPreviewUrls?: readonly string[];
  inlineReplyLinkPreviewUrls?: readonly string[];
  onSelectUser: (target: PushUserSheetTarget, source?: PushSheetOpenSource) => void;
  onFilterIp?: (ip: string) => void;
  onLongPressTouchEnd: () => void;
  onOpenLightbox: (url: string) => void;
  onOpenLink?: (url: string) => void;
  onJumpToFloor: (floor: number, fromFloor?: number, inInlineReply?: boolean) => void;
  onQuoteFloor: (floor: number) => void;
  floorPreviewTarget?: PushItem | null;
  floorPreviewInInlineReply?: boolean;
  onJumpFromFloorPreview?: (targetFloor: number, fromFloor: number) => void;
  onCloseFloorPreview?: () => void;
  onEditComment?: (floor: number, newText: string) => Promise<void>;
  onDeleteComment?: (floor: number) => Promise<void>;
  searchQueryLower?: string;
  searchActiveOccurrence?: number;
}


export const PushRow = React.memo(function PushRow({
  push: p,
  pushIndex,
  pushKey,
  authorId,
  commentMode,
  sameAsPrev,
  mergedWithPrev,
  mergedWithNext,
  groupEndFloor,
  groupTag,
  groupVoteCount,
  isFirstNew,
  newCount,
  isNew,
  isSelf,
  sameIpGroupIndex,
  isHighlighted,
  isUserHighlighted,
  isUserHighlightActive,
  isOpInsertHighlighted,
  isOpInsertHighlightActive,
  pushColorStyle,
  canManageOwnComment,
  autoLoadImages,
  linkPreviewUrls,
  inlineReplyLinkPreviewUrls,
  onSelectUser,
  onFilterIp,
  onLongPressTouchEnd,
  onOpenLightbox,
  onOpenLink,
  onJumpToFloor,
  onQuoteFloor,
  floorPreviewTarget = null,
  floorPreviewInInlineReply = false,
  onJumpFromFloorPreview,
  onCloseFloorPreview,
  onEditComment,
  onDeleteComment,
  searchQueryLower,
  searchActiveOccurrence = -1,
}: PushRowProps) {
  const handleFloorRefClick = useCallback(
    (targetFloor: number) => {
      onJumpToFloor(targetFloor, p.floor, false);
    },
    [onJumpToFloor, p.floor],
  );
  const handleInlineReplyFloorRefClick = useCallback(
    (targetFloor: number) => {
      onJumpToFloor(targetFloor, p.floor, true);
    },
    [onJumpToFloor, p.floor],
  );
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!canManageOwnComment || p.isDeleted || p.isRemoved) {
      setEditing(false);
      setConfirmingDelete(false);
      setEditError(null);
      setDeleteError(null);
    }
  }, [canManageOwnComment, p.isDeleted, p.isRemoved]);

  const editWrap = useMemo(
    () => (editing ? wrapCommentForNest(editText) : null),
    [editing, editText],
  );
  const editRawBytes = useMemo(
    () => (editing ? getUtf8ByteLength(editText) : 0),
    [editing, editText],
  );
  const isEditOverLimit = Boolean(
    editWrap?.truncated || editRawBytes > NEST_COMMENT_MAX_BYTES,
  );

  const isTombstone = Boolean(p.isDeleted || p.isRemoved);
  const isNestComment = p.mode === 'nest' || commentMode === 'nest';
  const rowHighlight: SegmentHighlightContext | undefined =
    searchQueryLower && !isTombstone && !editing
      ? { queryLower: searchQueryLower, activeOccurrence: searchActiveOccurrence, cursor: 0 }
      : undefined;

  const buildUserSheetTarget = useCallback((): PushUserSheetTarget => {
    const { ip } = splitPushIpAndTime(p.ipDatetime);
    return {
      userId: p.userId,
      isOp: p.isOp,
      ip: ip ?? undefined,
      pushTag: p.tag,
      pushContent: isTombstone ? undefined : extractCommentPlainText(p),
      pushFloor: p.floor,
      pushIndex,
      pushKey,
    };
  }, [isTombstone, p, pushIndex, pushKey]);

  const handleOpenSheetFromRow = useCallback(
    (source: 'touch' | 'contextmenu') => {
      onSelectUser(buildUserSheetTarget(), source);
    },
    [buildUserSheetTarget, onSelectUser],
  );

  const longPressHandlers = usePushRowLongPress({
    disabled: editing,
    onOpen: handleOpenSheetFromRow,
    onLongPressTouchEnd,
  });

  const effectiveHeaderTag = !isNestComment && !isTombstone ? groupTag : p.tag;
  const tagColor = getPushTagColorClass(effectiveHeaderTag, pushColorStyle, isTombstone);
  const userIdColorClass = getPushUserIdColorClass(pushColorStyle, {
    isOp: p.isOp,
    isTombstone,
    interactive: true,
  });
  const pushContentColorClass = getPushContentColorClass(pushColorStyle);

  const handleOpenEdit = () => {
    setConfirmingDelete(false);
    setDeleteError(null);
    setEditError(null);
    setEditText(extractCommentPlainText(p));
    setEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!onEditComment || savingEdit) return;
    const trimmed = editText.trim();
    if (!trimmed) {
      setEditError('留言內容不可為空');
      return;
    }
    if (isEditOverLimit) {
      setEditError(`留言超出上限（最多 ${NEST_COMMENT_MAX_ROWS} 行 / ${NEST_COMMENT_MAX_BYTES} 位元組）`);
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      await onEditComment(p.floor, trimmed);
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : '更新留言失敗，請稍後重試');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!onDeleteComment || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDeleteComment(p.floor);
      setConfirmingDelete(false);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '刪除留言失敗，請稍後重試');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <React.Fragment>
      {isFirstNew && newCount > 0 && (
        <div
          id="minptt-new-pushes-divider"
          className="flex items-center gap-2 bg-emerald-500/10 px-3 py-1.5 text-[0.6875rem] font-semibold text-emerald-400 @[30rem]/reader:px-3.5"
        >
          <span className="h-px flex-1 bg-emerald-500/30" />
          <span>以下為 {newCount} 則新推文</span>
          <span className="h-px flex-1 bg-emerald-500/30" />
        </div>
      )}
      <div
        id={`minptt-floor-${p.floor}`}
        data-floor={p.floor}
        data-merged-continuation={mergedWithPrev ? 'true' : undefined}
        data-self={isSelf ? 'true' : undefined}
        data-same-ip-group={sameIpGroupIndex !== null ? String(sameIpGroupIndex) : undefined}
        data-highlighted={isUserHighlighted ? 'true' : undefined}
        data-highlight-active={isUserHighlightActive ? 'true' : undefined}
        {...longPressHandlers}
        className={`no-touch-callout pointer-fine:select-text! px-3 py-1.5 transition-[background-color,box-shadow,opacity] @[30rem]/reader:px-3.5 ${
          isHighlighted
            ? isUserHighlighted
              ? 'border-l-2 border-l-[var(--accent)] pl-[0.625rem] @[30rem]/reader:pl-[0.75rem] ring-1 ring-inset ring-[var(--accent)] bg-[var(--accent)]/10'
              : 'ring-1 ring-inset ring-[var(--accent)] bg-[var(--accent)]/10'
            : isUserHighlightActive
              ? 'border-l-2 border-l-[var(--accent)] bg-[var(--accent)]/20 pl-[0.625rem] @[30rem]/reader:pl-[0.75rem] ring-1 ring-inset ring-[var(--accent)]/45'
              : isUserHighlighted
                ? 'border-l-2 border-l-[var(--accent)] bg-[var(--accent)]/12 pl-[0.625rem] @[30rem]/reader:pl-[0.75rem]'
                : isNew
                  ? 'bg-emerald-500/[0.07]'
                  : isSelf
                    ? 'border-l-2 border-l-sky-400/70 bg-sky-500/[0.045] pl-[0.625rem] @[30rem]/reader:pl-[0.75rem]'
                    : p.isOp
                      ? 'bg-emerald-500/[0.04]'
                      : ''
        } ${
          mergedWithPrev
            ? 'border-t-0 pt-0.5'
            : sameAsPrev && !isFirstNew
              ? 'border-t-0 pt-1'
              : ''
        } ${
          mergedWithNext ? 'border-b-0! pb-0.5' : ''
        } ${
          p.inlineReplies && p.inlineReplies.length > 0 ? 'border-b-[var(--border-strong)]' : ''
        }`}
      >
        <div
          className={`min-w-0 ${
            sameAsPrev && !isFirstNew && !mergedWithPrev
              ? isUserHighlighted
                ? 'border-l-2 border-l-[var(--accent)]/45 pl-2.5'
                : 'border-l-2 border-l-[var(--border-strong)] pl-2.5'
              : ''
          }`}
        >
          {mergedWithPrev && !editing && !isTombstone ? (
            <>
              <div className={`break-words ${pushContentColorClass} ${PUSH_TEXT_FONT_CLASS}`}>
                {renderRichSegments(
                  p.segments,
                  autoLoadImages,
                  onOpenLightbox,
                  true,
                  handleFloorRefClick,
                  onOpenLink,
                  rowHighlight,
                )}
              </div>
              {linkPreviewUrls && linkPreviewUrls.length > 0 && (
                <div
                  data-testid={`push-link-previews-${p.floor}`}
                  data-no-long-press="true"
                  className="flex flex-col items-stretch @[30rem]/reader:items-start"
                  onClick={(e) => e.stopPropagation()}
                  onContextMenu={(e) => e.stopPropagation()}
                >
                  {linkPreviewUrls.map((previewUrl) => (
                    <LinkPreviewCard
                      key={previewUrl}
                      url={previewUrl}
                      autoLoad={true}
                      autoLoadImages={autoLoadImages}
                      compact={true}
                      onOpenLink={onOpenLink}
                    />
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
          <div className="flex items-center gap-1.5 text-xs">
            <span
              data-testid={`push-tag-${p.floor}`}
              className={`inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.6875rem] font-bold leading-none ${tagColor}`}
            >
              {isNestComment && p.tag === '→' ? (
                <MessageSquare className="h-2.5 w-2.5" />
              ) : (
                effectiveHeaderTag
              )}
            </span>
            {!isNestComment &&
              !isTombstone &&
              (effectiveHeaderTag === '推' || effectiveHeaderTag === '噓') &&
              groupVoteCount > 1 && (
                <span
                  data-testid={`push-tag-count-${p.floor}`}
                  className={`font-mono-num -ml-1 shrink-0 text-[0.65625rem] font-bold leading-none ${
                    pushColorStyle === 'classic'
                      ? effectiveHeaderTag === '推'
                        ? 'text-[var(--ansi-hl)]'
                        : 'text-[var(--ansi-f1-hl)]'
                      : effectiveHeaderTag === '推'
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                  }`}
                >
                  ×{groupVoteCount}
                </span>
              )}
            <button
              type="button"
              onClick={() => onSelectUser(buildUserSheetTarget(), 'click')}
              title="點擊開啟此 ID 的快捷選單"
              className={`no-touch-callout min-w-0 truncate select-none font-semibold ${userIdColorClass}`}
            >
              {p.userId}
            </button>
              {p.isOp && (
                <span className={PUSH_OP_BADGE_CLASS}>
                  原PO
                </span>
              )}
              {isSelf && (
                <span
                  data-testid={`push-self-badge-${p.floor}`}
                  className={PUSH_SELF_BADGE_CLASS}
                >
                  我
                </span>
              )}
              {sameIpGroupIndex !== null && !isTombstone && (() => {
                const { ip: ipForBadge } = splitPushIpAndTime(p.ipDatetime);
                if (!ipForBadge) return null;
                return (
                  <button
                    type="button"
                    data-testid={`push-same-ip-badge-${p.floor}`}
                    onClick={() => onFilterIp?.(ipForBadge)}
                    title={`點擊篩選同 IP（${ipForBadge}，共用網路亦可能相同）`}
                    aria-label={`篩選同 IP 群組 ${sameIpGroupIndex}`}
                    className={`no-touch-callout font-mono-num shrink-0 select-none rounded px-1 py-0.5 text-[0.625rem] font-semibold leading-none transition active:scale-95 ${getSameIpBadgeToneClass(sameIpGroupIndex)}`}
                  >
                    IP#{sameIpGroupIndex}
                  </button>
                );
              })()}
              {(() => {
                const { ip: ipOnly, time: timeOnly } = splitPushIpAndTime(p.ipDatetime);
                return (
                  <span
                    title={p.ipDatetime}
                    className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap"
                  >
                    {p.isEdited && !isTombstone && (
                      <span
                        data-testid={`comment-edited-${p.floor}`}
                        className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]"
                      >
                        已編輯
                      </span>
                    )}
                    {ipOnly && (
                      <span className="font-mono-num hidden text-[0.65625rem] text-[var(--text-muted)] @[30rem]/reader:inline">
                        {ipOnly}
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid={`floor-badge-${p.floor}`}
                      onClick={() => onQuoteFloor(p.floor)}
                      title={
                        groupEndFloor > p.floor
                          ? '點擊引用此段首樓（長按任一行可引用單樓）'
                          : '點擊引用樓層'
                      }
                      aria-label={`引用 ${p.floor}F`}
                      className="no-touch-callout font-mono-num select-none rounded px-1 py-0.5 text-right text-[0.65625rem] font-medium text-[var(--text-muted)] transition hover:bg-[var(--accent)]/15 hover:text-[var(--accent-strong)] active:scale-95"
                    >
                      {formatPushFloorLabel(p.floor, groupEndFloor)}
                    </button>
                    {timeOnly && (
                      <span className="font-mono-num text-right text-[0.65625rem] text-[var(--text-muted)]">
                        {timeOnly}
                      </span>
                    )}
                  </span>
                );
              })()}
            </div>

            {p.isDeleted ? (
              <div
                data-testid={`comment-deleted-${p.floor}`}
                className="mt-1 text-xs italic text-[var(--text-muted)]"
              >
                此留言已由作者刪除
              </div>
            ) : p.isRemoved ? (
              <div
                data-testid={`comment-removed-${p.floor}`}
                className="mt-1 text-xs italic text-[var(--text-muted)]"
              >
                此留言已被板主移除{p.removalReason ? `（${p.removalReason}）` : ''}
              </div>
            ) : editing ? (
              <div
                data-testid={`edit-comment-box-${p.floor}`}
                className="mt-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-app)] p-2.5"
              >
                <div className="relative">
                  <textarea
                    ref={editInputRef}
                    data-testid={`edit-comment-input-${p.floor}`}
                    aria-label="編輯留言內容"
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        if (!isEditOverLimit) {
                          void handleSaveEdit();
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        if (!savingEdit) setEditing(false);
                      }
                    }}
                    rows={3}
                    disabled={savingEdit}
                    className={`w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs ${
                      editText.length > 0 && !savingEdit ? 'pr-9' : 'pr-2.5'
                    }`}
                  />
                  {editText.length > 0 && !savingEdit && (
                    <button
                      type="button"
                      data-testid={`edit-comment-clear-btn-${p.floor}`}
                      aria-label="清空編輯文字"
                      title="清空文字"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setEditText('');
                        setEditError(null);
                        editInputRef.current?.focus();
                      }}
                      className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {editError && (
                  <p className="mt-1 text-xs text-rose-400">{editError}</p>
                )}
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span
                    data-testid={`edit-comment-counter-${p.floor}`}
                    className={`font-mono-num text-xs ${
                      isEditOverLimit
                        ? 'font-semibold text-rose-400'
                        : editRawBytes >= NEST_COMMENT_MAX_BYTES - 100
                          ? 'font-semibold text-amber-400'
                          : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {editWrap?.rowCount ?? 0}/{NEST_COMMENT_MAX_ROWS} 行 · {editRawBytes}/
                    {NEST_COMMENT_MAX_BYTES} B{isEditOverLimit ? '（超出上限）' : ''}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`cancel-edit-comment-btn-${p.floor}`}
                      disabled={savingEdit}
                      onClick={() => {
                        setEditing(false);
                        setEditError(null);
                      }}
                      className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-45"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-testid={`save-comment-btn-${p.floor}`}
                      disabled={savingEdit || !editText.trim() || isEditOverLimit}
                      onClick={() => void handleSaveEdit()}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-bold text-[var(--accent-fg)] transition hover:brightness-110 disabled:opacity-45"
                    >
                      {savingEdit && <Loader2 className="h-3 w-3 animate-spin" />}
                      儲存
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div
                className={`mt-0.5 break-words ${pushContentColorClass} ${PUSH_TEXT_FONT_CLASS}`}
              >
                {p.commentLines && p.commentLines.length > 0 ? (
                  <div
                    data-testid={`nest-comment-lines-${p.floor}`}
                    className="space-y-0.5 whitespace-pre-wrap"
                  >
                    {p.commentLines.map((line, lineIdx) =>
                      line.segments.length === 0 ? (
                        <div key={lineIdx} className="h-2.5" />
                      ) : (
                        <div key={lineIdx} className="min-h-[1.25em]">
                          {renderRichSegments(
                            line.segments,
                            autoLoadImages,
                            onOpenLightbox,
                            true,
                            handleFloorRefClick,
                            onOpenLink,
                            rowHighlight,
                          )}
                        </div>
                      ),
                    )}
                  </div>
                ) : (
                  renderRichSegments(
                    p.segments,
                    autoLoadImages,
                    onOpenLightbox,
                    true,
                    handleFloorRefClick,
                    onOpenLink,
                    rowHighlight,
                  )
                )}
              </div>
            )}

            {!editing && !isTombstone && linkPreviewUrls && linkPreviewUrls.length > 0 && (
              <div
                data-testid={`push-link-previews-${p.floor}`}
                data-no-long-press="true"
                className="flex flex-col items-stretch @[30rem]/reader:items-start"
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
              >
                {linkPreviewUrls.map((previewUrl) => (
                  <LinkPreviewCard
                    key={previewUrl}
                    url={previewUrl}
                    autoLoad={true}
                    autoLoadImages={autoLoadImages}
                    compact={true}
                    onOpenLink={onOpenLink}
                  />
                ))}
              </div>
            )}

            {canManageOwnComment && !editing && !isTombstone && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {!confirmingDelete ? (
                  <>
                    <button
                      type="button"
                      data-testid={`edit-comment-btn-${p.floor}`}
                      aria-label={`編輯 ${p.floor}F 留言`}
                      onClick={handleOpenEdit}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-3 w-3" />
                      編輯
                    </button>
                    <button
                      type="button"
                      data-testid={`delete-comment-btn-${p.floor}`}
                      aria-label={`刪除 ${p.floor}F 留言`}
                      onClick={() => {
                        setDeleteError(null);
                        setConfirmingDelete(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--text-muted)] transition hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                      刪除
                    </button>
                  </>
                ) : (
                  <div
                    data-testid={`confirm-delete-comment-${p.floor}`}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium text-rose-300">確定刪除此留言？</span>
                    {deleteError && <span className="text-rose-400">{deleteError}</span>}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`cancel-delete-comment-btn-${p.floor}`}
                        disabled={deleting}
                        onClick={() => {
                          setConfirmingDelete(false);
                          setDeleteError(null);
                        }}
                        className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-45"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        data-testid={`confirm-delete-comment-btn-${p.floor}`}
                        disabled={deleting}
                        onClick={() => void handleConfirmDelete()}
                        className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-xs font-bold text-white disabled:opacity-55"
                      >
                        {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                        確認刪除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            </>
          )}
          {floorPreviewTarget && !floorPreviewInInlineReply && (
            <FloorRefPreviewCard
              target={floorPreviewTarget}
              fromFloor={p.floor}
              pushColorStyle={pushColorStyle}
              className={`mt-1.5 ${mergedWithNext ? 'mb-1' : ''}`}
              onJump={onJumpFromFloorPreview}
              onClose={onCloseFloorPreview}
            />
          )}
        </div>
      </div>

      {p.inlineReplies && p.inlineReplies.length > 0 && (
        <div
          data-testid={`inline-reply-${p.floor}`}
          data-highlighted={isOpInsertHighlighted ? 'true' : undefined}
          data-highlight-active={isOpInsertHighlightActive ? 'true' : undefined}
          className={`border-b-[var(--border-strong)] border-l-[3px] border-l-[var(--accent)] py-3 pr-3 pl-[0.5625rem] @[30rem]/reader:pr-3.5 @[30rem]/reader:pl-[0.6875rem] ${
            isOpInsertHighlightActive
              ? 'bg-[var(--accent)]/14 ring-1 ring-inset ring-[var(--accent)]/45'
              : isOpInsertHighlighted
                ? 'bg-[var(--accent)]/10'
                : 'bg-[var(--bg-app)]'
          }`}
        >
          <div className="mb-1.5 flex items-center gap-1.5 text-xs">
            <span className={PUSH_OP_BADGE_CLASS}>原PO</span>
            {authorId && (
              <span
                className={`min-w-0 truncate font-semibold ${getPushUserIdColorClass(pushColorStyle, { isOp: true })}`}
              >
                {authorId}
              </span>
            )}
            <span className="ml-auto shrink-0 text-[0.65625rem] font-medium text-[var(--text-muted)]">
              作者補充
            </span>
          </div>
          <div
            className={`space-y-0.5 whitespace-pre-wrap break-words leading-relaxed text-[var(--text-primary)] ${PUSH_TEXT_FONT_CLASS}`}
          >
            {p.inlineReplies.map((line, lineIdx) => {
              if (line.segments.length === 0) {
                return <div key={lineIdx} className="h-2.5" />;
              }
              return (
                <div key={lineIdx} className="min-h-[1.25em]">
                  {renderRichSegments(
                    line.segments,
                    autoLoadImages,
                    onOpenLightbox,
                    true,
                    handleInlineReplyFloorRefClick,
                    onOpenLink,
                    rowHighlight,
                  )}
                </div>
              );
            })}
          </div>
          {inlineReplyLinkPreviewUrls && inlineReplyLinkPreviewUrls.length > 0 && (
            <div
              data-testid={`inline-reply-link-previews-${p.floor}`}
              data-no-long-press="true"
              className="flex flex-col items-stretch @[30rem]/reader:items-start"
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
            >
              {inlineReplyLinkPreviewUrls.map((previewUrl) => (
                <LinkPreviewCard
                  key={previewUrl}
                  url={previewUrl}
                  autoLoad={true}
                  autoLoadImages={autoLoadImages}
                  compact={true}
                  onOpenLink={onOpenLink}
                />
              ))}
            </div>
          )}
          {floorPreviewTarget && floorPreviewInInlineReply && (
            <FloorRefPreviewCard
              target={floorPreviewTarget}
              fromFloor={p.floor}
              pushColorStyle={pushColorStyle}
              className="mt-2"
              onJump={onJumpFromFloorPreview}
              onClose={onCloseFloorPreview}
            />
          )}
        </div>
      )}
    </React.Fragment>
  );
});

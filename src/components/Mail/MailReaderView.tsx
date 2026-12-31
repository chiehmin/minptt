import React, { useMemo } from 'react';
import { ArrowLeft, Ban, EyeOff, Flag, Loader2, Reply, Trash2, User } from 'lucide-react';
import { buildMailRichLines } from '../../../shared/mailLines';
import type { MailDetail, MailSummary } from '../../../shared/types';
import { formatPttArticleDate, parsePttAuthorDisplay } from '../../lib/formatArticleMeta';
import { ARTICLE_BODY_FONT_CLASS, ARTICLE_TITLE_FONT_CLASS } from '../../lib/pushColorClasses';
import { renderMailRichLine } from './MailListRow';

export interface MailReaderViewProps {
  selectedMail: MailSummary;
  mailDetail: MailDetail | null;
  loadingDetail: boolean;
  detailError: string | null;
  isPeekingInbox: boolean;
  isMailPushing: boolean;
  deleting: boolean;
  confirmDelete: boolean;
  isAuthenticated: boolean;
  senderId?: string | null;
  isSenderBlocked?: boolean;
  isMailHidden?: boolean;
  onToggleBlockSender?: (senderId: string) => void;
  onUnhideMail?: () => void;
  onRequestReportMail?: () => void;
  setReaderEl: (el: HTMLDivElement | null) => void;
  setConfirmDelete: (next: boolean) => void;
  handleCloseReader: () => void;
  handleReplyCurrent: () => void;
  handleDeleteCurrent: () => void;
  handleOpenMail: (mail: MailSummary) => void | Promise<void>;
}

export function MailReaderView({
  selectedMail,
  mailDetail,
  loadingDetail,
  detailError,
  isPeekingInbox,
  isMailPushing,
  deleting,
  confirmDelete,
  isAuthenticated,
  senderId,
  isSenderBlocked = false,
  isMailHidden = false,
  onToggleBlockSender,
  onUnhideMail,
  onRequestReportMail,
  setReaderEl,
  setConfirmDelete,
  handleCloseReader,
  handleReplyCurrent,
  handleDeleteCurrent,
  handleOpenMail,
}: MailReaderViewProps) {
  const richLines = useMemo(() => {
    if (!mailDetail) return [];
    return mailDetail.richLines ?? buildMailRichLines(mailDetail.lines);
  }, [mailDetail]);
  const isModeratedHidden = isSenderBlocked || isMailHidden;

  return (
        <div
          ref={setReaderEl}
          className={
            isPeekingInbox
              ? `swipe-back-surface-active ${isMailPushing ? 'minptt-page-push-in ' : ''}absolute inset-0 z-20 flex min-h-0 flex-col overflow-hidden bg-[var(--bg-app)]`
              : 'relative flex min-h-0 flex-1 h-full flex-col overflow-hidden bg-[var(--bg-app)]'
          }
        >
          <div className="flex min-h-0 flex-1 h-full flex-col bg-[var(--bg-app)]">
            {/* Mail Reader Header */}
            <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 backdrop-blur-md">
              <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2 py-2">
                <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleCloseReader}
                  aria-label="返回收件匣"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  <ArrowLeft className="h-4.5 w-4.5" />
                </button>
                <span className="truncate text-sm font-bold">信件內容</span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {onRequestReportMail && !confirmDelete && !isModeratedHidden && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={onRequestReportMail}
                    aria-label="檢舉／隱藏此信件"
                    title="檢舉／隱藏此信件"
                    data-testid="mail-report-btn"
                    className="inline-flex h-9 items-center justify-center rounded-xl px-2 text-xs font-semibold text-[var(--text-secondary)] transition active:scale-95 hover:bg-rose-500/12 hover:text-rose-400 disabled:opacity-45"
                  >
                    <Flag className="h-3.5 w-3.5" />
                  </button>
                )}
                {senderId && senderId !== '-' && onToggleBlockSender && !confirmDelete && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => onToggleBlockSender(senderId)}
                    aria-label={isSenderBlocked ? `解除封鎖 ${senderId}` : `封鎖寄件人 ${senderId}`}
                    title={isSenderBlocked ? '解除封鎖寄件人' : '封鎖寄件人'}
                    data-testid="mail-block-sender-btn"
                    className={`inline-flex h-9 items-center justify-center rounded-xl px-2 text-xs font-semibold transition active:scale-95 disabled:opacity-45 ${
                      isSenderBlocked
                        ? 'bg-rose-500/15 text-rose-400'
                        : 'text-[var(--text-secondary)] hover:bg-rose-500/12 hover:text-rose-400'
                    }`}
                  >
                    <Ban className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleReplyCurrent}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 disabled:opacity-45"
                >
                  <Reply className="h-3.5 w-3.5" />
                  回覆
                </button>
                {confirmDelete && !deleting && (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="inline-flex h-9 items-center rounded-xl bg-[var(--bg-elevated)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                  >
                    取消
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDeleteCurrent}
                  disabled={deleting}
                  aria-label={confirmDelete ? '確認刪除此封信件' : '刪除信件'}
                  title={confirmDelete ? '確認刪除' : '刪除信件'}
                  className={`inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold transition active:scale-95 ${
                    confirmDelete || deleting
                      ? 'bg-rose-600 text-white'
                      : 'text-[var(--text-secondary)] hover:bg-rose-500/12 hover:text-rose-400'
                  }`}
                >
                  {deleting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{!isAuthenticated ? '等待自動重連…' : '刪除中…'}</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-3.5 w-3.5" />
                      {confirmDelete && <span>確認刪除</span>}
                    </>
                  )}
                </button>
              </div>
              </div>
            </div>

            {/* Mail Reader Body */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 py-3.5 sm:px-6 sm:py-5">
              {isModeratedHidden ? (
                <div
                  data-testid="mail-hidden-notice"
                  className="mx-auto flex h-full max-w-sm items-center justify-center"
                >
                  <div className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
                    <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                      <EyeOff className="h-6 w-6" />
                    </div>
                    <h2 className="text-base font-bold text-[var(--text-primary)]">
                      {isSenderBlocked ? '已封鎖此寄件人' : '已隱藏此封信件'}
                    </h2>
                    <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {isSenderBlocked && senderId
                        ? `您已封鎖 ${senderId}，其站內信已立即從您的畫面隱藏。隨時可解除封鎖，或前往「設定 → 黑名單與關鍵字過濾」管理。`
                        : '您已將此信件標記為隱藏內容。隨時可於下方恢復顯示，或前往「設定 → 資料管理」管理。'}
                    </p>
                    <div className="mt-5 flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={handleCloseReader}
                        className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                      >
                        返回收件匣
                      </button>
                      {(isSenderBlocked || isMailHidden) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isMailHidden) onUnhideMail?.();
                            if (isSenderBlocked && senderId) onToggleBlockSender?.(senderId);
                          }}
                          className="w-full rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          {isSenderBlocked && senderId
                            ? `解除封鎖 ${senderId}`
                            : '暫時恢復顯示此信件'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : loadingDetail ? (
                <div className="mx-auto max-w-2xl space-y-3">
                  <div
                    role="status"
                    data-testid="mail-detail-loading-status"
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium ${
                      !isAuthenticated
                        ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                        : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
                    }`}
                  >
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    <span>{!isAuthenticated ? '等待自動重連並讀取信件…' : '讀取信件內容中…'}</span>
                  </div>
                  <div aria-hidden="true" className="minptt-skeleton-fade space-y-3 select-none">
                    <div className="minptt-skeleton h-6 w-[76%] rounded-lg" />
                    <div className="minptt-skeleton h-4 w-[44%] rounded" />
                    <div className="mt-5 space-y-2.5">
                      {(['92%', '100%', '84%', '62%', '96%', '78%', '52%'] as const).map(
                        (width, i) => (
                          <div
                            key={i}
                            style={{ width }}
                            className="minptt-skeleton h-[0.875rem] rounded-md"
                          />
                        ),
                      )}
                    </div>
                  </div>
                </div>
              ) : detailError ? (
                <div className="mx-auto max-w-md rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 text-center text-xs text-rose-300">
                  <p>{detailError}</p>
                  <button
                    type="button"
                    onClick={() => handleOpenMail(selectedMail)}
                    className="mt-3 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-4 py-1.5 font-semibold"
                  >
                    重試
                  </button>
                </div>
              ) : mailDetail ? (
                <article className="mx-auto max-w-2xl pb-8">
                  <header className="border-b border-[var(--border-subtle)] pb-3">
                    <h1 className={ARTICLE_TITLE_FONT_CLASS}>
                      {mailDetail.title}
                    </h1>
                    {(() => {
                      const authorMeta = parsePttAuthorDisplay(mailDetail.author);
                      const dateMeta = formatPttArticleDate(mailDetail.date);
                      return (
                        <div className="mt-2 flex items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                            <span className="max-w-[11rem] shrink-0 truncate font-semibold text-[var(--text-primary)] sm:max-w-none">
                              {authorMeta.id}
                            </span>
                            {authorMeta.nickname && (
                              <span className="min-w-0 truncate text-[var(--text-muted)]">
                                {authorMeta.nickname}
                              </span>
                            )}
                          </span>
                          {dateMeta.short && (
                            <time
                              title={dateMeta.full}
                              className="shrink-0 whitespace-nowrap text-[0.6875rem] tabular-nums text-[var(--text-muted)]"
                            >
                              {dateMeta.short}
                            </time>
                          )}
                        </div>
                      );
                    })()}
                  </header>
                  <div
                    data-testid="mail-body"
                    className={`mt-4 break-words whitespace-pre-wrap ${ARTICLE_BODY_FONT_CLASS} text-[var(--text-primary)]`}
                  >
                    {richLines.map((line, i) => (
                      <React.Fragment key={i}>{renderMailRichLine(line)}</React.Fragment>
                    ))}
                  </div>
                </article>
              ) : null}
            </div>
          </div>
        </div>
  );
}

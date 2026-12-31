import React, { useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, ExternalLink, Flag, Mail, ShieldAlert, X } from 'lucide-react';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { BottomSheet } from '../UI/BottomSheet';
import { useBackHandler } from '../../lib/backButton';
import { openExternalUrl } from '../../native/pttNative';
import {
  buildReportMailtoUrl,
  REPORT_REASON_OPTIONS,
  SUPPORT_URL,
  TERMS_OF_USE_URL,
  type ReportContentTarget,
  type ReportReasonId,
} from '../../lib/legalLinks';

export interface ReportConfirmResult {
  reasonId: ReportReasonId;
  reasonLabel: string;
  alsoBlockAuthor: boolean;
}

interface ReportContentModalProps {
  target: ReportContentTarget | null;
  canBlockAuthor?: boolean;
  authorAlreadyBlocked?: boolean;
  onConfirm: (result: ReportConfirmResult) => void;
  onClose: () => void;
}

export function ReportContentModal({
  target,
  canBlockAuthor = false,
  authorAlreadyBlocked = false,
  onConfirm,
  onClose,
}: ReportContentModalProps) {
  const open = target !== null;
  const [reasonId, setReasonId] = useState<ReportReasonId>('harassment');
  const [alsoBlockAuthor, setAlsoBlockAuthor] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submittedBlockedAuthor, setSubmittedBlockedAuthor] = useState(false);

  const targetIdentity = target
    ? `${target.kind}:${target.board}:${target.articleId}:${target.floor ?? ''}`
    : '';

  useEffect(() => {
    setReasonId('harassment');
    setAlsoBlockAuthor(false);
    setSubmitted(false);
    setSubmittedBlockedAuthor(false);
  }, [targetIdentity]);

  const sheetSwipe = useSheetSwipeDismiss({
    enabled: open,
    onClose,
  });

  useBackHandler(open, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const selectedReason = useMemo(
    () => REPORT_REASON_OPTIONS.find((opt) => opt.id === reasonId) ?? REPORT_REASON_OPTIONS[0],
    [reasonId],
  );

  const mailtoUrl = useMemo(() => {
    if (!target) return '';
    return buildReportMailtoUrl(target, selectedReason.label);
  }, [target, selectedReason.label]);

  if (!target) return null;

  const isPush = target.kind === 'push';
  const showBlockOption = Boolean(
    canBlockAuthor && target.authorId && target.authorId !== '-' && !authorAlreadyBlocked,
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const block = showBlockOption && alsoBlockAuthor;
    onConfirm({
      reasonId: selectedReason.id,
      reasonLabel: selectedReason.label,
      alsoBlockAuthor: block,
    });
    setSubmittedBlockedAuthor(block);
    setSubmitted(true);
  };

  return (
    <BottomSheet
      ariaLabel={isPush ? '檢舉或隱藏推文' : '檢舉或隱藏文章'}
      testId="report-content-modal"
      onClose={onClose}
      swipe={sheetSwipe}
      flush
      maxHeightClass="max-h-[min(90dvh,100%)]"
      backdropClassName="bg-black/70 backdrop-blur-xs"
    >

        <div
          {...sheetSwipe.handleProps}
          className="flex shrink-0 cursor-grab items-center justify-between border-b border-[var(--border-subtle)] px-4 pt-0.5 pb-3 select-none active:cursor-grabbing sm:py-3"
        >
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                submitted
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-rose-500/15 text-rose-400'
              }`}
            >
              {submitted ? (
                <CheckCircle2 className="h-4.5 w-4.5" />
              ) : (
                <Flag className="h-4.5 w-4.5" />
              )}
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                {submitted
                  ? '已隱藏並建立回報'
                  : isPush
                    ? '檢舉／隱藏此推文'
                    : '檢舉／隱藏此文章'}
              </h2>
              <p className="text-[0.6875rem] text-[var(--text-muted)]">
                {target.board}
                {isPush && target.floor ? ` · #${target.floor} 樓` : ''}
                {target.authorId ? ` · ${target.authorId}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          ref={sheetSwipe.scrollRef}
          className="flex-1 overflow-y-auto overscroll-contain px-4 py-3.5 sm:p-4"
        >
          {submitted ? (
            <div data-testid="report-content-submitted" className="space-y-4">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-3 text-xs leading-relaxed text-emerald-300">
                <p className="font-semibold">
                  {isPush ? '已立即在您的裝置隱藏這則推文。' : '已立即在您的裝置隱藏這篇文章。'}
                  {submittedBlockedAuthor && target.authorId
                    ? `同時已封鎖 ${target.authorId} 的所有文章與推文。`
                    : ''}
                </p>
                <p className="mt-1 text-[0.6875rem] opacity-90">
                  您隨時可於「設定 → 資料管理」還原已隱藏內容或管理黑名單。
                </p>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                <p>
                  MinPtt 為獨立第三方開源閱讀器，文章與推文存放於批踢踢實業坊（PTT）官方站台。若需進一步處理違規內容，您可點擊下方按鈕直接寄送檢舉信給 MinPtt 開發者（我們將於 24 小時內審核與協助），亦可依 PTT 站規向該板板主申訴。
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <a
                  href={mailtoUrl}
                  data-testid="report-content-mailto"
                  className="flex min-h-[2.75rem] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                >
                  <Mail className="h-4 w-4 shrink-0" />
                  透過 Email 回報給開發者
                </a>
                <button
                  type="button"
                  onClick={() => void openExternalUrl(SUPPORT_URL)}
                  className="flex min-h-[2.5rem] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  查看檢舉與社群支援說明
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[2.5rem] w-full rounded-xl px-4 py-2 text-xs font-semibold text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  完成
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs">
                <div className="line-clamp-2 font-semibold text-[var(--text-primary)]">
                  {target.title}
                </div>
                {target.snippet && (
                  <p className="mt-1 line-clamp-2 text-[0.6875rem] text-[var(--text-muted)]">
                    {target.snippet}
                  </p>
                )}
              </div>

              <fieldset className="space-y-2">
                <legend className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                  請選擇回報原因
                </legend>
                {REPORT_REASON_OPTIONS.map((opt) => {
                  const selected = reasonId === opt.id;
                  return (
                    <label
                      key={opt.id}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 transition ${
                        selected
                          ? 'border-rose-500/50 bg-rose-500/10'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="report-reason"
                        value={opt.id}
                        checked={selected}
                        onChange={() => setReasonId(opt.id)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-rose-500"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold text-[var(--text-primary)]">
                          {opt.label}
                        </span>
                        <span className="mt-0.5 block text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                          {opt.desc}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>

              {showBlockOption && target.authorId && (
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
                  <input
                    type="checkbox"
                    data-testid="report-also-block-author"
                    checked={alsoBlockAuthor}
                    onChange={(e) => setAlsoBlockAuthor(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded accent-rose-500"
                  />
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-rose-400">
                    <Ban className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      同時封鎖 {target.authorId}（隱藏其所有文章與推文）
                    </span>
                  </span>
                </label>
              )}

              <div className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/60 px-3 py-2 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  送出後會立即在本機隱藏此內容，並可透過 Email 通報開發者依{' '}
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(TERMS_OF_USE_URL)}
                    className="font-medium text-[var(--accent-strong)] underline underline-offset-2"
                  >
                    使用條款與社群規範
                  </button>{' '}
                  於 24 小時內審核處理。
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[2.75rem] flex-1 rounded-xl bg-[var(--bg-elevated)] px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  data-testid="report-content-submit"
                  className="min-h-[2.75rem] flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white transition active:scale-[0.98] hover:brightness-110"
                >
                  隱藏並提交回報
                </button>
              </div>
            </form>
          )}
        </div>
    </BottomSheet>
  );
}

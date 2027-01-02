import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flag,
  Mail,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import {
  BottomSheet,
  SHEET_CLOSE_BTN_CLASS,
  SHEET_FLUSH_BODY_CLASS,
  SHEET_FLUSH_HEADER_CLASS,
} from '../UI/BottomSheet';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import { copyTextNative, openExternalUrl } from '../../native/pttNative';
import {
  buildReportCopyText,
  buildReportMailtoUrl,
  FEEDBACK_FORM_URL,
  MODERATION_REPORT_EMAIL,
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
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const targetIdentity = target
    ? `${target.kind}:${target.board}:${target.articleId}:${target.floor ?? ''}`
    : '';

  useEffect(() => {
    setReasonId('harassment');
    setAlsoBlockAuthor(false);
    setSubmitted(false);
    setSubmittedBlockedAuthor(false);
    setCopyState('idle');
  }, [targetIdentity]);

  const sheetSwipe = useSheetSwipeDismiss({
    enabled: open,
    onClose,
  });

  useBackHandler(
    open,
    () => {
      onClose();
      return true;
    },
    BACK_LAYER.MODAL,
  );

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

  const copyText = useMemo(() => {
    if (!target) return '';
    return buildReportCopyText(target, selectedReason.label);
  }, [target, selectedReason.label]);

  const handleCopyReport = async () => {
    if (!copyText) return;
    let ok = false;
    try {
      ok = await copyTextNative(copyText);
    } catch {
      ok = false;
    }
    if (!ok && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(copyText);
        ok = true;
      } catch {
        ok = false;
      }
    }
    setCopyState(ok ? 'copied' : 'failed');
  };

  if (!target) return null;

  const isPush = target.kind === 'push';
  const isMail = target.kind === 'mail';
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
      ariaLabel={isPush ? '檢舉或隱藏推文' : isMail ? '檢舉或隱藏信件' : '檢舉或隱藏文章'}
      testId="report-content-modal"
      onClose={onClose}
      swipe={sheetSwipe}
      flush
      maxHeightClass="max-h-[min(90dvh,100%)]"
      backdropClassName="bg-black/70 backdrop-blur-xs"
    >

        <div
          {...sheetSwipe.handleProps}
          className={SHEET_FLUSH_HEADER_CLASS}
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
                  ? '已在本機隱藏，請寄出回報'
                  : isPush
                    ? '檢舉／隱藏此推文'
                    : isMail
                      ? '檢舉／隱藏此信件'
                      : '檢舉／隱藏此文章'}
              </h2>
              <p className="text-[0.6875rem] text-[var(--text-muted)]">
                {isMail ? '站內信' : target.board}
                {isPush && target.floor ? ` · #${target.floor} 樓` : ''}
                {target.authorId ? ` · ${target.authorId}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className={SHEET_CLOSE_BTN_CLASS}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          ref={sheetSwipe.scrollRef}
          className={SHEET_FLUSH_BODY_CLASS}
        >
          {submitted ? (
            <div data-testid="report-content-submitted" className="space-y-3">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-3 text-xs leading-relaxed text-emerald-300">
                <p className="font-semibold">
                  {isPush
                    ? '已立即在您的裝置隱藏這則推文。'
                    : isMail
                      ? '已立即在您的裝置隱藏這封信件。'
                      : '已立即在您的裝置隱藏這篇文章。'}
                  {submittedBlockedAuthor && target.authorId
                    ? `同時已封鎖 ${target.authorId}。`
                    : ''}
                </p>
                <p className="mt-1 text-[0.6875rem] opacity-90">
                  您隨時可於「設定 → 資料管理」或「黑名單與關鍵字過濾」管理已隱藏內容與封鎖名單。
                </p>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                <p>
                  MinPtt 無自建開發者伺服器，不會自動上傳檢舉。請點下方開啟郵件 App 寄出，或複製回報內容寄至{' '}
                  <span className="select-text font-mono font-semibold text-[var(--text-primary)]">
                    {MODERATION_REPORT_EMAIL}
                  </span>
                  （我們將於 24 小時內審核協助），亦可透過線上表單或依 PTT 站規向板主申訴。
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
                  data-testid="report-content-copy"
                  onClick={() => void handleCopyReport()}
                  className="flex min-h-[2.5rem] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition hover:bg-[var(--bg-hover)]"
                >
                  {copyState === 'copied' ? (
                    <>
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      已複製回報內容與信箱
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 shrink-0" />
                      複製回報內容與信箱（無郵件 App 備援）
                    </>
                  )}
                </button>
                {copyState === 'failed' && (
                  <pre
                    data-testid="report-content-copy-fallback"
                    className="max-h-36 select-all overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 font-mono text-[0.6875rem] leading-relaxed text-[var(--text-secondary)]"
                  >
                    {copyText}
                  </pre>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="report-content-form"
                    onClick={() => void openExternalUrl(FEEDBACK_FORM_URL)}
                    className="flex min-h-[2.5rem] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    線上回報表單
                  </button>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(SUPPORT_URL)}
                    className="flex min-h-[2.5rem] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    檢舉與支援說明
                  </button>
                </div>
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
            <form onSubmit={handleSubmit} className="space-y-3">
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

              <fieldset className="space-y-1.5">
                <legend className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                  請選擇回報原因
                </legend>
                {REPORT_REASON_OPTIONS.map((opt) => {
                  const selected = reasonId === opt.id;
                  return (
                    <label
                      key={opt.id}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2 transition ${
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
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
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
                  點擊後會立即在本機隱藏此內容，並於下一步產生預填回報供您透過 Email 或複製內容寄給開發者，依{' '}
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
                  隱藏並準備回報
                </button>
              </div>
            </form>
          )}
        </div>
    </BottomSheet>
  );
}

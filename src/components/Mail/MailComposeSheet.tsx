import React from 'react';
import { Loader2, Send, X } from 'lucide-react';
import type { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import {
  BottomSheet,
  SHEET_CLOSE_BTN_CLASS,
  SHEET_FLUSH_BODY_CLASS,
  SHEET_FLUSH_HEADER_CLASS,
} from '../UI/BottomSheet';
import type { MailComposePrefill } from './MailPanel';

export interface MailComposeSheetProps {
  composeSwipe: ReturnType<typeof useSheetSwipeDismiss>;
  isSignedIn: boolean;
  isAuthenticated: boolean;
  isReconnecting: boolean;
  isOfflineReady: boolean;
  displayUsername: string | null;
  sending: boolean;
  pendingPrefill: MailComposePrefill | null;
  confirmDiscardMail: boolean;
  composeTo: string;
  composeSubject: string;
  composeBody: string;
  composeError: string | null;
  saveCopy: boolean;
  requestCloseCompose: () => void;
  setPendingPrefill: (next: MailComposePrefill | null) => void;
  handleConfirmOverwriteDraft: () => void;
  setConfirmDiscardMail: (next: boolean) => void;
  forceCloseCompose: () => void;
  discardAndCloseCompose: () => void;
  handleSendMail: (e: React.FormEvent) => void | Promise<void>;
  handleComposeToChange: (value: string) => void;
  handleComposeSubjectChange: (value: string) => void;
  handleComposeBodyChange: (value: string) => void;
  setSaveCopy: (next: boolean) => void;
}

export function MailComposeSheet({
  composeSwipe,
  isSignedIn,
  isAuthenticated,
  isReconnecting,
  isOfflineReady,
  displayUsername,
  sending,
  pendingPrefill,
  confirmDiscardMail,
  composeTo,
  composeSubject,
  composeBody,
  composeError,
  saveCopy,
  requestCloseCompose,
  setPendingPrefill,
  handleConfirmOverwriteDraft,
  setConfirmDiscardMail,
  forceCloseCompose,
  discardAndCloseCompose,
  handleSendMail,
  handleComposeToChange,
  handleComposeSubjectChange,
  handleComposeBodyChange,
  setSaveCopy,
}: MailComposeSheetProps) {
  return (
        <BottomSheet
          ariaLabel="撰寫站內信"
          onClose={requestCloseCompose}
          swipe={composeSwipe}
          flush
          maxWidthClass="sm:max-w-lg"
          maxHeightClass="max-h-[min(90dvh,100%)]"
          backdropClassName="bg-black/70 backdrop-blur-sm"
        >

            <div
              {...composeSwipe.handleProps}
              className={SHEET_FLUSH_HEADER_CLASS}
            >
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">撰寫站內信</h2>
                {isSignedIn && (
                  <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                    {isReconnecting
                      ? `以 ${displayUsername || 'PTT 帳號'} 身份寄送（自動重連中）`
                      : isOfflineReady
                        ? `以 ${displayUsername || 'PTT 帳號'} 身份寄送（送出時將自動重連）`
                        : displayUsername
                          ? `以 ${displayUsername} 身份寄送`
                          : ''}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={sending}
                onClick={requestCloseCompose}
                aria-label="關閉撰寫站內信"
                className={SHEET_CLOSE_BTN_CLASS}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pendingPrefill && (
              <div
                role="alertdialog"
                aria-label="確認覆蓋站內信草稿"
                data-testid="mail-prefill-confirm-bar"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-300"
              >
                <span className="font-medium">
                  {pendingPrefill.to.trim()
                    ? `尚有未寄出的草稿，要改為寄給 ${pendingPrefill.to.trim()} 嗎？`
                    : '尚有未寄出的草稿，要以新的信件內容覆蓋嗎？'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="mail-prefill-keep"
                    onClick={() => setPendingPrefill(null)}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    保留草稿
                  </button>
                  <button
                    type="button"
                    data-testid="mail-prefill-overwrite"
                    onClick={handleConfirmOverwriteDraft}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95"
                  >
                    覆蓋草稿
                  </button>
                </div>
              </div>
            )}

            {confirmDiscardMail && (
              <div
                role="alertdialog"
                aria-label="放棄信件草稿確認"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-300"
              >
                <span className="font-medium">尚有未寄出的信件內容，確定要放棄嗎？</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmDiscardMail(false)}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    繼續編輯
                  </button>
                  <button
                    type="button"
                    onClick={forceCloseCompose}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    保留並離開
                  </button>
                  <button
                    type="button"
                    onClick={discardAndCloseCompose}
                    className="min-h-[2.125rem] rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white transition active:scale-95"
                  >
                    放棄草稿
                  </button>
                </div>
              </div>
            )}

            <form
              ref={composeSwipe.scrollRef}
              onSubmit={handleSendMail}
              className={`${SHEET_FLUSH_BODY_CLASS} flex flex-col gap-3`}
            >
              <div>
                <label
                  htmlFor="mail-compose-to"
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  收件人 PTT ID
                </label>
                <input
                  id="mail-compose-to"
                  type="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={composeTo}
                  onChange={(e) => handleComposeToChange(e.target.value)}
                  placeholder="輸入對方 ID"
                  disabled={sending}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="mail-compose-subject"
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  主旨
                </label>
                <input
                  id="mail-compose-subject"
                  type="text"
                  value={composeSubject}
                  onChange={(e) => handleComposeSubjectChange(e.target.value)}
                  placeholder="輸入信件標題"
                  disabled={sending}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="flex flex-1 flex-col">
                <label
                  htmlFor="mail-compose-body"
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  內容
                </label>
                <textarea
                  id="mail-compose-body"
                  rows={6}
                  value={composeBody}
                  onChange={(e) => handleComposeBodyChange(e.target.value)}
                  placeholder="輸入站內信內文..."
                  disabled={sending}
                  className="w-full flex-1 resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              {composeError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {composeError}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={saveCopy}
                    disabled={sending}
                    onChange={(e) => setSaveCopy(e.target.checked)}
                    className="h-4 w-4 accent-emerald-500 disabled:opacity-50"
                  />
                  自存底稿
                </label>
                <button
                  type="submit"
                  disabled={sending || !composeTo.trim() || !composeSubject.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-45"
                >
                  {sending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {sending ? (!isAuthenticated ? '等待自動重連…' : '寄送中…') : '送出信件'}
                </button>
              </div>
            </form>
        </BottomSheet>
  );
}

import { Check, Copy, ExternalLink, X } from 'lucide-react';
import {
  buildFeedbackFormUrl,
  buildGitHubBugReportUrl,
  formatDiagnosticsText,
  type BugReportDiagnostics,
} from '../../lib/bugReport';
import { openExternalUrl } from '../../native/pttNative';
import type { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { BottomSheet } from '../UI/BottomSheet';

export interface SettingsBugReportSheetProps {
  bugReportDiagnostics: BugReportDiagnostics;
  bugReportSwipe: ReturnType<typeof useSheetSwipeDismiss>;
  copiedDiagnostics: boolean;
  closeBugReport: () => void;
  handleCopyDiagnostics: () => void | Promise<void>;
}

export function SettingsBugReportSheet({
  bugReportDiagnostics,
  bugReportSwipe,
  copiedDiagnostics,
  closeBugReport,
  handleCopyDiagnostics,
}: SettingsBugReportSheetProps) {
  return (
        <BottomSheet
          ariaLabel="回報問題與建議"
          testId="bug-report-sheet"
          onClose={closeBugReport}
          swipe={bugReportSwipe}
        >
          <div
            {...bugReportSwipe.handleProps}
            className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
          >
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">回報問題與建議</h2>
              <p className="mt-0.5 text-[0.75rem] text-[var(--text-muted)]">
                預設以系統瀏覽器開啟免登入表單，並自動預填精簡環境資訊
              </p>
            </div>
            <button
              type="button"
              onClick={closeBugReport}
              aria-label="關閉回報問題選單"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div
            ref={bugReportSwipe.scrollRef}
            className="mt-3 flex-1 space-y-3 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
          >
            <button
              type="button"
              data-testid="bug-report-form-btn"
              onClick={() => void openExternalUrl(buildFeedbackFormUrl(bugReportDiagnostics))}
              className="flex min-h-[2.75rem] w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
            >
              <ExternalLink className="h-4 w-4 shrink-0" />
              填寫問題回報表單（免登入）
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="bug-report-github-btn"
                onClick={() => void openExternalUrl(buildGitHubBugReportUrl(bugReportDiagnostics))}
                className="flex min-h-[2.5rem] items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)]"
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                GitHub Issues
              </button>
              <button
                type="button"
                data-testid="bug-report-copy-btn"
                onClick={() => void handleCopyDiagnostics()}
                className="flex min-h-[2.5rem] items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)]"
              >
                {copiedDiagnostics ? (
                  <>
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    已複製診斷資訊
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                    複製診斷資訊
                  </>
                )}
              </button>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3">
              <div className="mb-1.5 text-[0.6875rem] font-semibold text-[var(--text-secondary)]">
                將預填的環境摘要
              </div>
              <pre
                data-testid="bug-report-diagnostics-preview"
                className="select-text whitespace-pre-wrap break-words font-mono text-[0.6875rem] leading-relaxed text-[var(--text-muted)]"
              >
                {formatDiagnosticsText(bugReportDiagnostics)}
              </pre>
            </div>

            <p className="text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
              僅帶入以上非個人化環境資訊，絕不附帶 PTT 帳號、密碼、驗證碼、瀏覽看板、文章或信件內容；開啟表單後可先檢視與修改再決定是否送出。
            </p>
          </div>
        </BottomSheet>
  );
}

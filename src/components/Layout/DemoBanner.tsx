import { useEffect, useState } from 'react';
import { Download, ExternalLink, FlaskConical, Sparkles, Star, X } from 'lucide-react';
import { GITHUB_REPO_URL } from '../../lib/legalLinks';
import {
  CAN_USE_DEMO_SNAPSHOT,
  DEMO_APP_DOWNLOAD_URL,
  DEMO_SITE_URL,
  formatSnapshotTimestamp,
  getDemoChannel,
  isDemoMode,
} from '../../lib/demoMode';
import {
  getLoadedDemoSnapshotMeta,
  subscribeDemoSnapshotMeta,
} from '../../lib/demoSnapshot';

const DISMISS_KEY = 'minptt_demo_banner_dismissed';

export function DemoBanner() {
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [snapshotMeta, setSnapshotMeta] = useState(() =>
    CAN_USE_DEMO_SNAPSHOT ? getLoadedDemoSnapshotMeta() : null,
  );

  useEffect(() => {
    if (!CAN_USE_DEMO_SNAPSHOT || !isDemoMode()) return;
    setSnapshotMeta(getLoadedDemoSnapshotMeta());
    return subscribeDemoSnapshotMeta(setSnapshotMeta);
  }, []);

  if (!CAN_USE_DEMO_SNAPSHOT || !isDemoMode() || import.meta.env.VITE_NATIVE_SMOKE === '1' || dismissed) return null;

  const channel = getDemoChannel();
  const isNightly = channel === 'nightly';
  const formattedTime = formatSnapshotTimestamp(snapshotMeta?.generatedAt);

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // ignore
    }
  };

  return (
    <div
      role="region"
      data-top-banner="true"
      aria-label={isNightly ? 'Nightly 試用快照提示' : '網頁試用快照提示'}
      className={`pt-safe pl-safe pr-safe shrink-0 border-b text-xs ${
        isNightly
          ? 'border-fuchsia-500/20 bg-fuchsia-500/10 text-[var(--text-primary)]'
          : 'border-emerald-500/20 bg-emerald-500/10 text-[var(--text-primary)]'
      }`}
    >
      <div className="flex min-h-[2.5rem] w-full items-center justify-between gap-3 px-3 py-1 md:pl-4 md:pr-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold leading-tight ${
              isNightly
                ? 'bg-[var(--bg-surface)] text-fuchsia-400 ring-1 ring-fuchsia-500/35'
                : 'bg-[var(--bg-surface)] text-emerald-400 ring-1 ring-emerald-500/35'
            }`}
          >
            {isNightly ? (
              <FlaskConical className="h-3 w-3 shrink-0" />
            ) : (
              <Sparkles className="h-3 w-3 shrink-0" />
            )}
            <span>{isNightly ? 'Nightly 試用快照' : '試用快照'}</span>
          </span>
          <span className="truncate text-[0.75rem] leading-snug text-[var(--text-secondary)]">
            <span className="sm:hidden">
              {formattedTime ? `更新 ${formattedTime}` : '純瀏覽試用快照'}
            </span>
            <span className="hidden sm:inline">
              {formattedTime
                ? `真實 PTT 試用快照 · 更新於 ${formattedTime}（純瀏覽體驗，登入與推文請下載 App）`
                : '真實 PTT 試用快照 · 純瀏覽體驗；登入、推文、發文與站內信請下載 App'}
            </span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href={DEMO_APP_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[1.75rem] items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[0.6875rem] font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>下載 App</span>
          </a>
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="demo-banner-github-star"
            aria-label="到 GitHub 給 MinPtt 按星星"
            className="hidden min-h-[1.75rem] items-center gap-1 whitespace-nowrap rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[0.6875rem] font-semibold text-amber-300 transition active:scale-95 hover:bg-amber-500/20 sm:inline-flex"
          >
            <Star className="h-3 w-3 shrink-0 fill-current" />
            <span>GitHub</span>
          </a>
          <a
            href={DEMO_SITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden min-h-[1.75rem] items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:inline-flex"
          >
            <span>前往官網</span>
            <ExternalLink className="h-3 w-3 shrink-0" />
          </a>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="關閉試用版提示"
            title="暫時隱藏"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:h-7 sm:w-7"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

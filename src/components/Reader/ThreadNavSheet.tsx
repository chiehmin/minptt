import { useCallback, useLayoutEffect, useRef } from 'react';
import {
  ArrowLeftToLine,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import type { ArticleSummary } from '../../../shared/types';
import type { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { ARTICLE_RE_BADGE_CLASS } from '../../lib/pushColorClasses';
import {
  formatThreadPositionLabel,
  resolveAdjacentThreadArticle,
  type ThreadSlideDirection,
  type ThreadSnapshot,
  type ThreadStepDirection,
  type ThreadTarget,
} from '../../lib/threadNav';
import { getPushCountStyle, normalizeThreadTitleText } from '../Articles/articleListUtils';
import { LoadingProgressBar } from '../Layout/LoadingState';
import {
  BottomSheet,
  SHEET_CLOSE_BTN_CLASS,
  SHEET_HEADER_START_CLASS,
  SHEET_SUBTITLE_CLASS,
  SHEET_TITLE_CLASS,
} from '../UI/BottomSheet';

type SheetSwipeBinding = ReturnType<typeof useSheetSwipeDismiss>;

export interface ThreadNavSheetProps {
  target: ThreadTarget;
  snapshot: ThreadSnapshot | null;
  currentArticleId: string;
  currentAuthorId?: string;
  loading: boolean;
  loadingPage: number | null;
  error: string | null;
  swipe: SheetSwipeBinding;
  isRead?: (board: string, articleId: string) => boolean;
  onConfirmOver18?: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onLoadPage: (page: number) => void;
  onSelectArticle: (article: ArticleSummary, slide: ThreadSlideDirection) => void;
  onStep: (direction: ThreadStepDirection) => void;
  onSearchInBoard: (query: string, board?: string) => void;
}

const SKELETON_ROWS = [0, 1, 2] as const;

export function ThreadNavSheet({
  target,
  snapshot,
  currentArticleId,
  currentAuthorId,
  loading,
  loadingPage,
  error,
  swipe,
  isRead,
  onConfirmOver18,
  onClose,
  onRefresh,
  onLoadPage,
  onSelectArticle,
  onStep,
  onSearchInBoard,
}: ThreadNavSheetProps) {
  const listElRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledSigRef = useRef<string>('');

  const setListRef = useCallback(
    (node: HTMLDivElement | null) => {
      listElRef.current = node;
      const targetRef = swipe.scrollRef as
        | ((el: HTMLDivElement | null) => void)
        | { current: HTMLDivElement | null }
        | undefined;
      if (typeof targetRef === 'function') {
        targetRef(node);
      } else if (targetRef && typeof targetRef === 'object') {
        targetRef.current = node;
      }
    },
    [swipe.scrollRef],
  );

  const hydrated = Boolean(snapshot?.hydrated);
  const needsOver18 = Boolean(snapshot?.requiresOver18);
  const entries = snapshot?.entries ?? [];
  const items = snapshot?.items ?? [];
  const position = needsOver18
    ? { text: '需滿 18 歲', isExact: false, currentIndex: -1 }
    : snapshot && (hydrated || loading || items.length > 0)
      ? formatThreadPositionLabel(snapshot, currentArticleId)
      : { text: loading ? '載入中' : '0 篇', isExact: false, currentIndex: -1 };

  // Center the active article row inside the sheet list once on open and once after hydration
  // (using direct scrollTop math so outer reader/list panes are never scrolled, and keeping the
  // user's scroll position intact when older pages are manually prepended).
  useLayoutEffect(() => {
    const listEl = listElRef.current;
    if (!listEl || entries.length === 0 || needsOver18) {
      lastScrolledSigRef.current = '';
      return;
    }
    const sig = `${currentArticleId}:${hydrated ? 'h' : 's'}`;
    if (lastScrolledSigRef.current === sig) return;
    const activeRow = listEl.querySelector<HTMLElement>('[data-thread-current="true"]');
    if (!activeRow) return;
    if (listEl.clientHeight <= 0) return;
    lastScrolledSigRef.current = sig;
    if (listEl.scrollHeight <= listEl.clientHeight) return;
    const centeredTop =
      activeRow.offsetTop - Math.round((listEl.clientHeight - activeRow.offsetHeight) / 2);
    listEl.scrollTop = Math.max(
      0,
      Math.min(listEl.scrollHeight - listEl.clientHeight, centeredTop),
    );
  }, [currentArticleId, hydrated, needsOver18, entries]);

  const busy = loading || loadingPage !== null;
  const firstStep = snapshot && hydrated
    ? resolveAdjacentThreadArticle(snapshot, currentArticleId, 'first')
    : null;
  const prevStep = snapshot && hydrated
    ? resolveAdjacentThreadArticle(snapshot, currentArticleId, 'prev')
    : null;
  const nextStep = snapshot && hydrated
    ? resolveAdjacentThreadArticle(snapshot, currentArticleId, 'next')
    : null;

  const isFirstDisabled =
    busy ||
    needsOver18 ||
    (hydrated && (firstStep?.kind === 'boundary' || firstStep?.kind === 'not_found'));
  const isPrevDisabled =
    busy ||
    needsOver18 ||
    (hydrated &&
      (items.length === 0 || prevStep?.kind === 'boundary' || prevStep?.kind === 'not_found'));
  const isNextDisabled =
    busy ||
    needsOver18 ||
    (hydrated &&
      (items.length === 0 || nextStep?.kind === 'boundary' || nextStep?.kind === 'not_found'));

  const currentItemIndex = position.currentIndex;
  const showSinglePostHint =
    hydrated &&
    !needsOver18 &&
    !loading &&
    !error &&
    !snapshot?.hasUnloadedOlder &&
    !snapshot?.hasPageGap &&
    items.length === 1;
  const showEmptyHint =
    hydrated &&
    !needsOver18 &&
    !loading &&
    !error &&
    !snapshot?.hasUnloadedOlder &&
    !snapshot?.hasPageGap &&
    items.length === 0;
  const showUnhydratedRetryHint =
    !hydrated && !needsOver18 && !busy && !error && entries.length === 0;
  const cleanAuthor = currentAuthorId?.trim() || '';

  return (
    <BottomSheet
      ariaLabel="同標題討論串"
      testId="reader-thread-sheet"
      onClose={onClose}
      swipe={swipe}
      maxWidthClass="max-w-md"
      maxHeightClass="max-h-[min(82dvh,100%)]"
    >
      <div {...swipe.handleProps} className={`relative ${SHEET_HEADER_START_CLASS}`}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className={`truncate ${SHEET_TITLE_CLASS}`}>同標題討論串</h2>
            <span
              data-testid="thread-sheet-count"
              className="font-mono-num shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--text-secondary)]"
            >
              {position.text}
            </span>
          </div>
          <p className={`mt-0.5 truncate ${SHEET_SUBTITLE_CLASS}`}>
            {target.board} · {target.queryTitle}
          </p>
        </div>
        <div className="-mt-0.5 flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="thread-sheet-refresh"
            disabled={busy}
            onClick={onRefresh}
            aria-label="重新整理討論串"
            title="重新整理討論串"
            className={SHEET_CLOSE_BTN_CLASS}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-[var(--accent-strong)]' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="thread-sheet-close"
            onClick={onClose}
            aria-label="關閉同標題討論串"
            className={SHEET_CLOSE_BTN_CLASS}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {loading && <LoadingProgressBar label="載入同標題討論串" />}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
        >
          <span className="min-w-0">{error}</span>
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[2rem] shrink-0 whitespace-nowrap rounded-lg bg-rose-500/20 px-2.5 py-1 font-semibold transition-[background-color,opacity] hover:bg-rose-500/30"
          >
            重試
          </button>
        </div>
      )}

      <div
        ref={setListRef}
        data-testid="thread-sheet-list"
        className="relative mt-2 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-1"
      >
        {snapshot?.hasUnloadedOlder && snapshot.nextOlderPage !== null && (
          <button
            type="button"
            data-testid="thread-sheet-load-older"
            disabled={busy}
            onClick={() => onLoadPage(snapshot.nextOlderPage!)}
            className="flex min-h-[2.375rem] w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition-[background-color,opacity] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            {loadingPage === snapshot.nextOlderPage ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-strong)]" />
                <span>載入較舊回文中…</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <span>載入較舊的回文</span>
              </>
            )}
          </button>
        )}

        {!hydrated && entries.length === 0 && loading && (
          <div aria-hidden="true" data-testid="thread-sheet-skeleton" className="space-y-1.5 py-1">
            {SKELETON_ROWS.map((idx) => (
              <div
                key={idx}
                className="flex min-h-[3.125rem] items-center gap-2.5 rounded-xl bg-[var(--bg-elevated)]/45 px-3 py-2"
              >
                <div className="minptt-skeleton h-4 w-6 shrink-0 rounded" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="minptt-skeleton h-3.5 w-36 rounded" />
                  <div className="minptt-skeleton h-3 w-24 rounded" />
                </div>
              </div>
            ))}
          </div>
        )}

        {(() => {
          let itemCursor = 0;
          return entries.map((entry) => {
            if (entry.kind === 'gap') {
              const targetPage = entry.olderPageToLoad;
              const isLoadingGap = loadingPage === targetPage;
              return (
                <button
                  key={`gap-${entry.olderPageToLoad}-${entry.newerPageToLoad}`}
                  type="button"
                  data-testid="thread-sheet-load-gap"
                  disabled={busy}
                  onClick={() => onLoadPage(targetPage)}
                  className="my-1 flex min-h-[2.375rem] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)]/45 px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,opacity] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  {isLoadingGap ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-strong)]" />
                      <span>載入中間頁面中…</span>
                    </>
                  ) : (
                    <span>中間尚有 {entry.missingPages} 頁未載入 · 載入下一頁</span>
                  )}
                </button>
              );
            }

            const art = entry.article;
            const artItemIdx = itemCursor++;
            const isCurrent = art.id === currentArticleId;
            const isRoot = !art.isReply;
            const read = isCurrent || Boolean(isRead?.(art.board, art.id));
            const normArtTitle = normalizeThreadTitleText(art.title || art.cleanTitle);
            const hasTitleVariant =
              Boolean(normArtTitle) && normArtTitle !== target.normalizedTitle && Boolean(art.cleanTitle);
            const authorColorClass = isCurrent
              ? 'font-bold text-[var(--text-primary)]'
              : isRoot
                ? read
                  ? 'font-semibold text-[var(--thread-root-title-read)]'
                  : 'font-bold text-[var(--thread-root-title)]'
                : read
                  ? 'font-medium text-[var(--thread-reply-title-read)]'
                  : 'font-semibold text-[var(--thread-reply-title)]';

            return (
              <button
                key={art.id}
                type="button"
                data-testid={`thread-sheet-row-${art.id}`}
                data-thread-current={isCurrent ? 'true' : undefined}
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => {
                  if (isCurrent) {
                    onClose();
                    return;
                  }
                  const slide: ThreadSlideDirection =
                    currentItemIndex >= 0 && artItemIdx < currentItemIndex ? 'prev' : 'next';
                  onSelectArticle(art, slide);
                }}
                className={`relative flex min-h-[2.875rem] w-full items-center gap-2 rounded-xl py-2 pr-3 pl-3.5 text-left transition-[background-color,opacity] ${
                  isCurrent
                    ? 'bg-[var(--bg-active)]'
                    : 'bg-[var(--thread-row-bg)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute top-2 bottom-2 left-1 rounded-full ${
                    isCurrent
                      ? 'w-[3px] bg-[var(--accent-strong)]'
                      : isRoot
                        ? 'w-[2.5px] bg-[var(--thread-root-bar)]'
                        : 'w-[2.5px] bg-[var(--thread-reply-bar)]'
                  }`}
                />
                <span
                  className={`font-mono-num w-7 shrink-0 text-center text-xs ${getPushCountStyle(
                    art.pushRaw,
                    art.pushScore,
                  )}`}
                >
                  {art.pushRaw || '0'}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs leading-snug">
                    {!read && !isCurrent && (
                      <span
                        aria-label="未讀"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--unread-dot)]"
                      />
                    )}
                    {entry.exactIndex !== null && (
                      <span className="font-mono-num shrink-0 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                        #{entry.exactIndex}
                      </span>
                    )}
                    {isRoot ? (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[0.625rem] leading-none font-bold text-amber-300">
                        原文
                      </span>
                    ) : (
                      <span
                        className={`${ARTICLE_RE_BADGE_CLASS} shrink-0 px-1 py-0.5 text-[0.625rem] leading-none`}
                      >
                        Re:
                      </span>
                    )}
                    <span className={`min-w-0 truncate ${authorColorClass}`}>
                      {art.author || '-'}
                    </span>
                    {isCurrent && (
                      <span className="ml-auto shrink-0 rounded bg-[var(--accent)] px-1.5 py-0.5 text-[0.625rem] leading-none font-bold text-[var(--accent-fg)]">
                        目前
                      </span>
                    )}
                    {art.date && (
                      <span
                        className={`font-mono-num shrink-0 text-[0.6875rem] text-[var(--text-muted)] ${
                          isCurrent ? '' : 'ml-auto'
                        }`}
                      >
                        {art.date}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[0.6875rem] text-[var(--text-muted)]">
                    {hasTitleVariant
                      ? art.cleanTitle
                      : `${isRoot ? '發起討論' : '回文'}${art.aid ? ` · ${art.aid}` : ''}${
                          read && !isCurrent ? ' · 已讀' : ''
                        }`}
                  </p>
                </div>
              </button>
            );
          });
        })()}

        {needsOver18 && !loading && (
          <div
            data-testid="thread-sheet-over18"
            className="flex flex-col items-center gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-4 text-center"
          >
            <ShieldAlert className="h-5 w-5 text-amber-400" aria-hidden="true" />
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              此看板包含十八歲以上內容，確認已滿 18 歲後即可查看同標題討論串。
            </p>
            {onConfirmOver18 && (
              <button
                type="button"
                data-testid="thread-sheet-confirm-over18"
                onClick={onConfirmOver18}
                className="min-h-[2.375rem] rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-fg)] transition-[filter,transform] hover:brightness-110 active:scale-[0.98]"
              >
                我已年滿 18 歲，繼續查看
              </button>
            )}
          </div>
        )}

        {showSinglePostHint && (
          <p className="px-2 py-2 text-center text-xs text-[var(--text-muted)]">
            目前沒有其他同標題回文
          </p>
        )}

        {showEmptyHint && (
          <p className="px-2 py-4 text-center text-xs text-[var(--text-muted)]">
            目前查無同標題討論串文章
          </p>
        )}

        {showUnhydratedRetryHint && (
          <div
            data-testid="thread-sheet-retry-empty"
            className="flex flex-col items-center gap-2 px-2 py-4 text-center"
          >
            <p className="text-xs text-[var(--text-muted)]">討論串內容尚未載入完成</p>
            <button
              type="button"
              onClick={onRefresh}
              className="min-h-[2.25rem] whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-secondary)] transition-[background-color,color] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              重新整理
            </button>
          </div>
        )}
      </div>

      {/* Bottom thumb-reachable quick controls */}
      <div className="mt-2 shrink-0 border-t border-[var(--border-subtle)] pt-2.5 pb-1 sm:pb-0">
        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            data-testid="thread-sheet-first"
            disabled={isFirstDisabled}
            onClick={() => onStep('first')}
            className="inline-flex min-h-[2.375rem] items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-xs font-semibold text-[var(--text-primary)] transition-[background-color,opacity,transform] hover:bg-[var(--bg-hover)] active:scale-[0.97] disabled:opacity-40"
          >
            <ArrowLeftToLine className="h-3.5 w-3.5 shrink-0" />
            <span>第一篇</span>
            <kbd className="font-mono-num ml-0.5 hidden rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-[0.625rem] font-semibold text-[var(--text-muted)] sm:inline-block">
              =
            </kbd>
          </button>
          <button
            type="button"
            data-testid="thread-sheet-prev"
            disabled={isPrevDisabled}
            onClick={() => onStep('prev')}
            className="inline-flex min-h-[2.375rem] items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-xs font-semibold text-[var(--text-primary)] transition-[background-color,opacity,transform] hover:bg-[var(--bg-hover)] active:scale-[0.97] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5 shrink-0" />
            <span>上一篇</span>
            <kbd className="font-mono-num ml-0.5 hidden rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-[0.625rem] font-semibold text-[var(--text-muted)] sm:inline-block">
              [
            </kbd>
          </button>
          <button
            type="button"
            data-testid="thread-sheet-next"
            disabled={isNextDisabled}
            onClick={() => onStep('next')}
            className="inline-flex min-h-[2.375rem] items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-emerald-500/30 bg-[var(--accent-soft)] px-2 text-xs font-semibold text-[var(--accent-strong)] transition-[background-color,opacity,transform] hover:brightness-105 active:scale-[0.97] disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-elevated)] disabled:text-[var(--text-muted)] disabled:opacity-40"
          >
            <span>下一篇</span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            <kbd className="font-mono-num ml-0.5 hidden rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-[0.625rem] font-semibold text-[var(--text-muted)] sm:inline-block">
              ]
            </kbd>
          </button>
        </div>

        <div className={`mt-1.5 grid gap-1.5 ${cleanAuthor ? 'grid-cols-2' : 'grid-cols-1'}`}>
          <button
            type="button"
            data-testid="thread-sheet-open-board-search"
            onClick={() => {
              onClose();
              onSearchInBoard(target.searchQuery, target.board);
            }}
            className="inline-flex min-h-[2.375rem] min-w-0 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,opacity] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)]"
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">在看板開啟搜尋</span>
          </button>
          {cleanAuthor && (
            <button
              type="button"
              data-testid="thread-sheet-search-author"
              onClick={() => {
                onClose();
                onSearchInBoard(`author:${cleanAuthor}`, target.board);
              }}
              className="inline-flex min-h-[2.375rem] min-w-0 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,opacity] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)]"
            >
              <User className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">同作者：{cleanAuthor}</span>
            </button>
          )}
        </div>
      </div>
    </BottomSheet>
  );
}

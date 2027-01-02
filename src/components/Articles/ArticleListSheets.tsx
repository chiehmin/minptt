import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Bell,
  BellOff,
  Bookmark,
  CheckCheck,
  CornerDownRight,
  ExternalLink,
  Eye,
  EyeOff,
  Flag,
  Flame,
  Layers,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { ArticleSummary } from '../../../shared/types';
import { articleIdToAid, isValidArticleId } from '../../../shared/aid';
import { isDemoMode } from '../../lib/demoMode';
import { useBackHandler } from '../../lib/backButton';
import {
  BOARD_PUSH_THRESHOLD_PRESETS,
  DEFAULT_BOARD_PUSH_THRESHOLD,
  MAX_BOARD_PUSH_THRESHOLD,
  MIN_BOARD_PUSH_THRESHOLD,
  useAppStoreActions,
} from '../../store/useAppStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import {
  BottomSheet,
  SHEET_ACTION_DIVIDER_CLASS,
  SHEET_ACTION_LIST_CLASS,
  SHEET_SUBTITLE_CLASS,
  SHEET_TITLE_CLASS,
  SHEET_ACTION_ROW_CLASS,
  SHEET_ACTION_ROW_DANGER_CLASS,
  SHEET_CLOSE_BTN_CLASS,
  SHEET_HEADER_START_CLASS,
} from '../UI/BottomSheet';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { pttBbsSession } from '../../backend';
import { resolveTrackedOwnerKey } from '../../lib/trackedThreads';
import { trackedThreadsStore, useTrackedThread } from '../../lib/trackedThreadsStore';
import { shareArticleNative } from '../../native/pttNative';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import {
  SearchHistoryStrip,
  type SearchHistoryChipItem,
} from '../UI/SearchHistoryStrip';
import { categoriesMatch, resolveDeletableArticleAid } from './articleListUtils';

export interface ArticleActionSheetProps {
  article: ArticleSummary;
  isHotFeed: boolean;
  isReversedBoardList?: boolean;
  isVisible: boolean;
  bookmarked: boolean;
  isBlockedAuthor: (author: string) => boolean;
  onToggleBookmark: (item: {
    id: string;
    board: string;
    title: string;
    author: string;
    date: string;
  }) => void;
  onMarkReadUpTo?: (article: ArticleSummary) => void;
  onAddBlockedAuthor: (author: string) => void;
  onRemoveBlockedAuthor: (author: string) => void;
  onReportArticle: (article: ArticleSummary) => void;
  onSearch: (query: string, board?: string) => void;
  onEditArticle?: (article: ArticleSummary) => void;
  onArticleDeleted?: (board: string, articleId: string) => void;
  onNotify: (kind: 'ok' | 'err', text: string) => void;
  onClose: () => void;
}

export function ArticleActionSheet({
  article: art,
  isHotFeed,
  isReversedBoardList = false,
  isVisible,
  bookmarked,
  isBlockedAuthor,
  onToggleBookmark,
  onMarkReadUpTo,
  onAddBlockedAuthor,
  onRemoveBlockedAuthor,
  onReportArticle,
  onSearch,
  onEditArticle,
  onArticleDeleted,
  onNotify,
  onClose,
}: ArticleActionSheetProps) {
  const { getLastReadFloor } = useAppStoreActions();
  const bbs = useBbsSessionSelector((s) => ({
    accountState: resolveBbsAccountState(s),
    isAuthenticated: s.isAuthenticated,
    username: s.username,
    savedUsername: s.savedUsername,
    effectiveUsername: s.effectiveUsername,
  }));
  const trackedOwnerKey = resolveTrackedOwnerKey(bbs);
  const isArticleTracked = Boolean(
    useTrackedThread(
      trackedOwnerKey,
      art.id.startsWith('optimistic-') ? null : art.board,
      art.id.startsWith('optimistic-') ? null : art.id,
    ),
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingArticle, setDeletingArticle] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const safeClose = useCallback(() => {
    if (deletingArticle) return;
    setConfirmDelete(false);
    setDeleteError(null);
    onClose();
  }, [deletingArticle, onClose]);

  const articleActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && !deletingArticle,
    onClose: safeClose,
  });

  // LIFO priority: Android back dismisses Article Action Bottom Sheet before other overlays
  useBackHandler(isVisible, () => {
    if (deletingArticle) return;
    if (confirmDelete) {
      setConfirmDelete(false);
      setDeleteError(null);
    } else {
      onClose();
    }
  });

  useEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!deletingArticle) {
        safeClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, deletingArticle, safeClose]);

  const authorClean = art.author.trim();
  const accountState = resolveBbsAccountState(bbs);
  const effectiveUser = bbs.effectiveUsername || bbs.username || null;
  const isSignedIn = accountState !== 'logged_out';
  const currentUserLower =
    isSignedIn && effectiveUser ? effectiveUser.trim().toLowerCase() : '';
  const isSelfAuthor = Boolean(
    currentUserLower && authorClean && authorClean.toLowerCase() === currentUserLower,
  );
  const canBlockAuthor = Boolean(authorClean && authorClean !== '-' && !isSelfAuthor);
  const authorBlocked = canBlockAuthor && isBlockedAuthor(authorClean);
  const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
  const deletableAid = resolveDeletableArticleAid(art, isSignedIn, effectiveUser);
  const canManageOwnArticle = Boolean(deletableAid && !isDemoMode());
  const shareUrl =
    art.url ||
    (isValidArticleId(art.id)
      ? `https://www.ptt.cc/bbs/${encodeURIComponent(art.board)}/${encodeURIComponent(art.id)}.html`
      : '');

  const handleConfirmDelete = async () => {
    if (!deletableAid || deletingArticle) return;
    setDeletingArticle(true);
    setDeleteError(null);
    try {
      await pttBbsSession.deleteArticle(art.board, deletableAid);
      setConfirmDelete(false);
      setDeleteError(null);
      onClose();
      if (onArticleDeleted) {
        onArticleDeleted(art.board, art.id);
      } else {
        onNotify('ok', '已刪除文章');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '刪除文章失敗，請稍後重試';
      setDeleteError(msg);
      onNotify('err', msg);
    } finally {
      setDeletingArticle(false);
    }
  };

  return (
    <BottomSheet
      ariaLabel="文章快捷選單"
      onClose={safeClose}
      swipe={articleActionSwipe}
      overlayClassName="no-touch-callout select-none"
      grabberClassName="no-touch-callout select-none"
      onContextMenu={(e) => e.preventDefault()}
    >

        <div
          {...articleActionSwipe.handleProps}
          className={`no-touch-callout ${SHEET_HEADER_START_CLASS}`}
        >
          <div className="no-touch-callout min-w-0 flex-1 select-none">
            <h2 className="no-touch-callout line-clamp-2 select-none text-sm font-bold leading-snug text-[var(--text-primary)]">
              {art.title}
            </h2>
            <div className="no-touch-callout mt-1 flex select-none flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.75rem] text-[var(--text-muted)]">
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-[var(--accent-strong)]">
                {art.board}
              </span>
              {authorClean && (
                <span className="truncate font-medium text-[var(--text-secondary)]">
                  {authorClean}
                </span>
              )}
              {art.date && <span className="font-mono-num shrink-0">{art.date}</span>}
              {resolvedAid && (
                <span className="font-mono-num shrink-0 text-[var(--text-muted)]">{resolvedAid}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={deletingArticle}
            onClick={safeClose}
            aria-label="關閉文章選單"
            className={`no-touch-callout select-none ${SHEET_CLOSE_BTN_CLASS}`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          ref={articleActionSwipe.scrollRef}
          className={`no-touch-callout select-none ${SHEET_ACTION_LIST_CLASS}`}
        >
          {!art.id.startsWith('optimistic-') && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                onToggleBookmark({
                  id: art.id,
                  board: art.board,
                  title: art.title,
                  author: art.author,
                  date: art.date,
                });
                safeClose();
                onNotify('ok', bookmarked ? '已取消收藏' : '已收藏文章');
              }}
              className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
            >
              <Bookmark
                className={`h-4 w-4 shrink-0 ${
                  bookmarked ? 'fill-current text-amber-400' : 'text-amber-400'
                }`}
              />
              {bookmarked ? '取消收藏' : '收藏文章'}
            </button>
          )}

          {!art.id.startsWith('optimistic-') && !art.isDeleted && (
            <button
              type="button"
              data-testid="article-action-toggle-track"
              disabled={deletingArticle}
              onClick={() => {
                const seenFloor = getLastReadFloor(art.board, art.id);
                const res = trackedThreadsStore.toggleManual(trackedOwnerKey, {
                  board: art.board,
                  articleId: art.id,
                  title: art.title,
                  author: art.author,
                  date: art.date,
                  lastSeenFloor: seenFloor,
                  latestKnownFloor: seenFloor,
                });
                safeClose();
                if (res.thread || !res.tracked) {
                  onNotify('ok', res.tracked ? '已加入推文追蹤' : '已取消追蹤');
                }
              }}
              className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
            >
              {isArticleTracked ? (
                <>
                  <BellOff className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  取消追蹤推文
                </>
              ) : (
                <>
                  <Bell className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  追蹤推文
                </>
              )}
            </button>
          )}

          {art.cleanTitle && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                safeClose();
                onSearch(`thread:${art.cleanTitle}`, isHotFeed ? art.board : undefined);
              }}
              className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
            >
              <Layers className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
              {isHotFeed ? `在 ${art.board} 搜尋同標題討論串` : '搜尋同標題討論串'}
            </button>
          )}

          {authorClean && authorClean !== '-' && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                safeClose();
                onSearch(`author:${authorClean}`, isHotFeed ? art.board : undefined);
              }}
              className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
            >
              <User className="h-4 w-4 shrink-0 text-sky-400" />
              {isHotFeed
                ? `在 ${art.board} 搜尋 ${authorClean} 的文章`
                : `搜尋作者文章 (${authorClean})`}
            </button>
          )}

          {shareUrl && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={async () => {
                safeClose();
                const res = await shareArticleNative({
                  title: `${art.title} - ${art.board} | PTT`,
                  text: `[${art.board}] ${art.title}${resolvedAid ? ` (${resolvedAid})` : ''}`,
                  url: shareUrl,
                });
                if (res === 'copied') {
                  onNotify('ok', '已複製文章連結');
                }
              }}
              className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
            >
              <Share2 className="h-4 w-4 shrink-0 text-emerald-400" />
              分享／複製文章網址
            </button>
          )}

          {onMarkReadUpTo && (
            <button
              type="button"
              data-testid="article-action-mark-read-up-to"
              disabled={deletingArticle}
              onClick={() => {
                onMarkReadUpTo(art);
                safeClose();
              }}
              className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS}`}
            >
              <CheckCheck className="h-4 w-4 shrink-0 text-amber-400" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium leading-tight text-[var(--text-primary)]">
                  標記看到這裡
                </span>
                <span className="mt-0.5 block text-[0.6875rem] leading-tight text-[var(--text-muted)]">
                  {isReversedBoardList ? '含這篇以上已讀，以下改未讀' : '含這篇以下已讀，以上改未讀'}
                </span>
              </span>
            </button>
          )}

          {(canBlockAuthor || (!isSelfAuthor && !art.isDeleted)) && (
            <div className={SHEET_ACTION_DIVIDER_CLASS}>
              {canBlockAuthor && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    if (authorBlocked) {
                      onRemoveBlockedAuthor(authorClean);
                      onNotify('ok', `已將 ${authorClean} 移出黑名單`);
                    } else {
                      onAddBlockedAuthor(authorClean);
                      onNotify('ok', `已封鎖作者 ${authorClean}`);
                    }
                    safeClose();
                  }}
                  className={`no-touch-callout select-none ${SHEET_ACTION_ROW_DANGER_CLASS}`}
                >
                  <Ban className="h-4 w-4 shrink-0" />
                  {authorBlocked
                    ? `將 ${authorClean} 移出黑名單`
                    : `封鎖作者 (${authorClean})`}
                </button>
              )}

              {!isSelfAuthor && !art.isDeleted && (
                <button
                  type="button"
                  data-testid="article-action-report"
                  disabled={deletingArticle}
                  onClick={() => {
                    safeClose();
                    onReportArticle(art);
                  }}
                  className={`no-touch-callout select-none ${SHEET_ACTION_ROW_DANGER_CLASS}`}
                >
                  <Flag className="h-4 w-4 shrink-0" />
                  檢舉／隱藏此文章
                </button>
              )}
            </div>
          )}

          {canManageOwnArticle && (
            <div className={SHEET_ACTION_DIVIDER_CLASS}>
              {!confirmDelete && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    safeClose();
                    onEditArticle?.(art);
                  }}
                  className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
                >
                  <Pencil className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  編輯文章
                </button>
              )}
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDelete(true);
                    setDeleteError(null);
                  }}
                  className={`no-touch-callout select-none ${SHEET_ACTION_ROW_DANGER_CLASS} font-semibold`}
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                  刪除文章
                </button>
              ) : (
                <div className="no-touch-callout select-none rounded-2xl border border-rose-500/30 bg-rose-500/10 p-3">
                  <p className="text-sm font-semibold text-rose-300">
                    確定要永久刪除這篇文章？
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    刪除後無法復原（{art.board} · {deletableAid}）
                  </p>
                  {deleteError && (
                    <p className="mt-2 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-xs text-rose-300">
                      {deleteError}
                    </p>
                  )}
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={() => {
                        setConfirmDelete(false);
                        setDeleteError(null);
                      }}
                      className="no-touch-callout flex h-10 flex-1 select-none items-center justify-center rounded-xl bg-[var(--bg-elevated)] px-3 text-sm font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-45"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={() => void handleConfirmDelete()}
                      className="no-touch-callout inline-flex h-10 flex-1 select-none items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 text-sm font-bold text-white transition active:scale-[0.98] hover:brightness-110 disabled:opacity-60"
                    >
                      {deletingArticle ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {!bbs.isAuthenticated ? '等待自動重連…' : '刪除文章中…'}
                        </>
                      ) : (
                        '確認刪除'
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
    </BottomSheet>
  );
}

export interface PushThresholdSheetProps {
  board: string;
  value: number;
  isVisible: boolean;
  onApply: (threshold: number) => void;
  onReset: () => void;
  onClose: () => void;
}

export function PushThresholdSheet({
  board,
  value,
  isVisible,
  onApply,
  onReset,
  onClose,
}: PushThresholdSheetProps) {
  const [draft, setDraft] = useState(String(value));
  const sheetSwipe = useSheetSwipeDismiss({
    enabled: isVisible,
    handleOnly: true,
    onClose,
  });

  useBackHandler(isVisible, onClose);

  useEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, onClose]);

  const trimmedDraft = draft.trim();
  const parsed = /^\d+$/.test(trimmedDraft) ? Number.parseInt(trimmedDraft, 10) : Number.NaN;
  const isDraftValid =
    Number.isFinite(parsed) &&
    parsed >= MIN_BOARD_PUSH_THRESHOLD &&
    parsed <= MAX_BOARD_PUSH_THRESHOLD;
  const isCustomized = value !== DEFAULT_BOARD_PUSH_THRESHOLD;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDraftValid) return;
    onApply(parsed);
  };

  return (
    <BottomSheet
      testId="push-threshold-sheet"
      ariaLabel={`自訂 ${board} 推數篩選門檻`}
      onClose={onClose}
      swipe={sheetSwipe}
      maxWidthClass="sm:max-w-xs"
      backdropClassName="bg-black/55 backdrop-blur-xs"
    >

        <div
          {...sheetSwipe.handleProps}
          className="flex items-center justify-between gap-2 pb-2.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-bold text-[var(--text-primary)]">
              推數篩選門檻
            </h2>
            <span className="shrink-0 rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-amber-400">
              {board}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉推數門檻設定"
            className={SHEET_CLOSE_BTN_CLASS}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {BOARD_PUSH_THRESHOLD_PRESETS.map((preset) => {
            const active = value === preset;
            return (
              <button
                key={preset}
                type="button"
                data-testid={`push-threshold-preset-${preset}`}
                aria-pressed={active}
                onClick={() => onApply(preset)}
                className={`font-mono-num flex min-h-[2.5rem] items-center justify-center rounded-xl text-xs font-semibold transition active:scale-95 ${
                  active
                    ? 'bg-amber-500 text-[var(--accent-fg)] shadow-xs'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {preset}推+
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSubmit} className="mt-2.5 flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="number"
              inputMode="numeric"
              min={MIN_BOARD_PUSH_THRESHOLD}
              max={MAX_BOARD_PUSH_THRESHOLD}
              step={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="自訂推數"
              placeholder={`${MIN_BOARD_PUSH_THRESHOLD}–${MAX_BOARD_PUSH_THRESHOLD}`}
              className="font-mono-num h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] pl-3 pr-10 text-[0.9375rem] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-sm"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
              推+
            </span>
          </div>
          <button
            type="submit"
            disabled={!isDraftValid}
            className="h-10 shrink-0 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-40"
          >
            套用
          </button>
        </form>

        {isCustomized && (
          <button
            type="button"
            data-testid="push-threshold-reset"
            onClick={onReset}
            className="mt-2.5 flex min-h-[2.375rem] w-full items-center justify-center rounded-xl text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            恢復此板預設（{DEFAULT_BOARD_PUSH_THRESHOLD}推+）
          </button>
        )}
    </BottomSheet>
  );
}

export interface BoardSearchSheetProps {
  board: string;
  isVisible: boolean;
  value: string;
  onChange: (next: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
  onClearDraft: () => void;
  onInsertPrefix: (prefix: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  pushThreshold: number;
  selectedCategory: string;
  activeRecommendThreshold: number | null;
  categories: readonly string[];
  onSelectRecommend: (threshold: number) => void;
  onSelectCategory: (cat: string) => void;
  parsedJump?: { board: string; aid: string } | null;
  onJumpSubmit?: () => void;
  boardHistory?: readonly SearchHistoryChipItem[];
  globalHistory?: readonly SearchHistoryChipItem[];
  onSelectHistory?: (query: string) => void;
  onRemoveBoardHistory?: (query: string) => void;
  onClearBoardHistory?: () => void;
  onRemoveGlobalHistory?: (query: string) => void;
  onClearGlobalHistory?: () => void;
}

export function BoardSearchSheet({
  board,
  isVisible,
  value,
  onChange,
  onSubmit,
  onClose,
  onClearDraft,
  onInsertPrefix,
  inputRef,
  pushThreshold,
  selectedCategory,
  activeRecommendThreshold,
  categories,
  onSelectRecommend,
  onSelectCategory,
  parsedJump,
  onJumpSubmit,
  boardHistory = [],
  globalHistory = [],
  onSelectHistory,
  onRemoveBoardHistory,
  onClearBoardHistory,
  onRemoveGlobalHistory,
  onClearGlobalHistory,
}: BoardSearchSheetProps) {
  const sheetSwipe = useSheetSwipeDismiss({
    enabled: isVisible,
    handleOnly: true,
    onClose,
  });

  useBackHandler(isVisible, onClose);

  useEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, onClose]);

  const recommendPresets = Array.from(new Set([100, 50, pushThreshold, 20])).sort((a, b) => b - a);
  const hasDraft = value.length > 0;
  const hasTrimmedDraft = value.trim().length > 0;

  return (
    <BottomSheet
      testId="board-search-sheet"
      ariaLabel={`搜尋 ${board} 文章與分類`}
      onClose={onClose}
      swipe={sheetSwipe}
      flush
      portal
      keyboardMode="lift"
      maxWidthClass="max-w-none"
      maxHeightClass="max-h-[calc(100%-1.5rem)]"
      backdropClassName="bg-black/55"
    >
      <div ref={sheetSwipe.scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 pt-0.5 pb-2.5">
        {!hasTrimmedDraft && onSelectHistory && (boardHistory.length > 0 || globalHistory.length > 0) && (
          <div className="mb-3 space-y-2">
            {boardHistory.length > 0 && onRemoveBoardHistory && onClearBoardHistory && (
              <SearchHistoryStrip
                testId="board-search-history-local"
                label={`${board} 近期搜尋`}
                items={boardHistory}
                onSelect={(item) => onSelectHistory(item.query)}
                onRemove={(item) => onRemoveBoardHistory(item.query)}
                onClear={onClearBoardHistory}
              />
            )}
            {globalHistory.length > 0 && onRemoveGlobalHistory && onClearGlobalHistory && (
              <SearchHistoryStrip
                testId="board-search-history-global"
                label="跨板近期搜尋"
                items={globalHistory}
                onSelect={(item) => onSelectHistory(item.query)}
                onRemove={(item) => onRemoveGlobalHistory(item.query)}
                onClear={onClearGlobalHistory}
              />
            )}
          </div>
        )}
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
            <span className="shrink-0">推數與快捷</span>
            {categories.length === 0 && (
              <span className="truncate font-normal opacity-80">{board}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
            {recommendPresets.map((threshold) => {
              const isBoom = threshold === 100;
              const isActive =
                activeRecommendThreshold === threshold ||
                (isBoom && selectedCategory === '__boom__') ||
                (threshold === pushThreshold && selectedCategory === '__hot30__');
              return (
                <button
                  key={threshold}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onSelectRecommend(threshold)}
                  className={`inline-flex min-h-[2rem] items-center gap-0.5 rounded-full border px-2 py-1 text-[0.6875rem] font-semibold whitespace-nowrap transition active:scale-95 ${
                    isBoom
                      ? isActive
                        ? 'border-rose-600 bg-rose-600 text-white'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-rose-400 hover:bg-rose-500/15'
                      : isActive
                        ? 'border-amber-500 bg-amber-500 text-[var(--accent-fg)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-amber-400 hover:bg-amber-500/15'
                  }`}
                >
                  {isBoom && <Flame className="h-3 w-3 shrink-0" />}
                  {isBoom ? '爆 100+' : `${threshold}推+`}
                </button>
              );
            })}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onInsertPrefix('author:')}
              className="font-mono-num inline-flex min-h-[2rem] items-center rounded-lg border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-[0.65625rem] font-semibold whitespace-nowrap text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
            >
              author:
            </button>
          </div>
        </div>

        {categories.length > 0 && (
          <div data-testid="board-search-sheet-categories" className="mt-3">
            <div className="mb-1.5 flex items-center justify-between text-[0.6875rem] font-semibold text-[var(--text-muted)]">
              <span>{board} 分類</span>
              <span className="font-normal opacity-80">常用分類</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {categories.map((cat) => {
                const isActive = categoriesMatch(selectedCategory, cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onSelectCategory(cat)}
                    className={`inline-flex min-h-[2rem] items-center rounded-full border px-2.5 py-1 text-xs font-semibold transition active:scale-95 ${
                      isActive
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {parsedJump && onJumpSubmit && (
          <button
            type="button"
            onClick={onJumpSubmit}
            className="mt-3 flex min-h-[2.375rem] w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-[var(--accent-soft)] px-3 py-2 text-left text-xs font-semibold text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110"
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                直達文章：{parsedJump.board} · {parsedJump.aid}
              </span>
            </span>
            <span className="font-mono-num shrink-0 text-[0.6875rem] opacity-80">開啟 ↵</span>
          </button>
        )}
      </div>

      <form
        onSubmit={onSubmit}
        className="flex shrink-0 items-center gap-1.5 border-t border-[var(--border-subtle)] px-3 py-2.5"
      >
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            type="text"
            aria-label="搜尋看板文章"
            enterKeyHint="search"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="搜尋標題或 #AID"
            className={`h-10 w-full rounded-full border-[1.5px] border-[var(--accent)] bg-[var(--bg-app)] pl-9 text-sm text-ellipsis text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
              hasDraft ? 'pr-10' : 'pr-3.5'
            }`}
          />
          {hasDraft && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onClearDraft}
              aria-label="清空搜尋輸入"
              className="group absolute top-1/2 right-0 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-elevated)] transition group-active:scale-95">
                <X className="h-3 w-3" />
              </span>
            </button>
          )}
        </div>
        {hasTrimmedDraft ? (
          <button
            type="submit"
            className="h-10 shrink-0 rounded-full bg-[var(--accent)] px-3.5 text-xs font-bold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95"
          >
            搜尋
          </button>
        ) : (
          <button
            type="button"
            onClick={onClose}
            className="h-10 shrink-0 rounded-full px-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            取消
          </button>
        )}
      </form>
    </BottomSheet>
  );
}

export interface BoardMoreSheetProps {
  board: string;
  boardTitle?: string;
  isBlocked: boolean;
  loading: boolean;
  swipe: ReturnType<typeof import('../../hooks/useSheetSwipeDismiss').useSheetSwipeDismiss>;
  onToggleBlock: () => void;
  onRefresh: () => void;
  onOpenExternal: () => void;
  onClose: () => void;
}

export function BoardMoreSheet({
  board,
  boardTitle,
  isBlocked,
  loading,
  swipe,
  onToggleBlock,
  onRefresh,
  onOpenExternal,
  onClose,
}: BoardMoreSheetProps) {
  return (
    <BottomSheet
      ariaLabel="看板更多功能"
      testId="board-more-sheet"
      onClose={onClose}
      swipe={swipe}
    >
      <div {...swipe.handleProps} className={`no-touch-callout ${SHEET_HEADER_START_CLASS}`}>
        <div className="min-w-0 flex-1 select-none">
          <h2 className={`truncate ${SHEET_TITLE_CLASS}`}>{board}</h2>
          {boardTitle && <p className={`mt-0.5 truncate ${SHEET_SUBTITLE_CLASS}`}>{boardTitle}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉看板更多功能"
          className={`no-touch-callout select-none ${SHEET_CLOSE_BTN_CLASS}`}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div ref={swipe.scrollRef} className={`no-touch-callout select-none ${SHEET_ACTION_LIST_CLASS}`}>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            onClose();
            onRefresh();
          }}
          className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)] disabled:opacity-45`}
        >
          <RefreshCw className={`h-4 w-4 shrink-0 text-[var(--text-secondary)] ${loading ? 'animate-spin' : ''}`} />
          重新整理列表
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenExternal();
          }}
          className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium text-[var(--text-primary)]`}
        >
          <ExternalLink className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          在瀏覽器開啟看板
        </button>
        <div className={SHEET_ACTION_DIVIDER_CLASS}>
          <button
            type="button"
            data-testid="board-more-toggle-block"
            onClick={() => {
              onToggleBlock();
              onClose();
            }}
            className={`no-touch-callout select-none ${SHEET_ACTION_ROW_CLASS} font-medium ${
              isBlocked ? 'text-[var(--accent-strong)]' : 'text-amber-300'
            }`}
          >
            {isBlocked ? (
              <>
                <Eye className="h-4 w-4 shrink-0" />
                取消隱藏此看板
              </>
            ) : (
              <>
                <EyeOff className="h-4 w-4 shrink-0" />
                隱藏此看板
              </>
            )}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}

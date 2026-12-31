import {
  Ban,
  Bell,
  BellOff,
  Bookmark,
  Copy,
  ExternalLink,
  Flag,
  Globe,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mail,
  MessageSquare,
  Monitor,
  Pencil,
  RefreshCw,
  Reply,
  Search,
  Share2,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  ArticleDetail,
  ArticleRatingInfo,
  PushItem,
  VoteDetailItem,
} from '../../../shared/types';
import type { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { isDemoMode } from '../../lib/demoMode';
import type { ReportContentTarget } from '../../lib/legalLinks';
import { PUSH_SELF_BADGE_CLASS } from '../../lib/pushColorClasses';
import type { SameIpGroup } from '../../lib/pushSameIp';
import { extractMaxPushFloor, reconcileMyFloorsWithDetail } from '../../lib/trackedThreads';
import { trackedThreadsStore } from '../../lib/trackedThreadsStore';
import { openExternalUrl } from '../../native/pttNative';
import { BottomSheet } from '../UI/BottomSheet';
import { formatPushFloorLabel, type PushUserSheetTarget } from './readerUtils';

type SheetSwipeBinding = ReturnType<typeof useSheetSwipeDismiss>;

export interface ArticleMoreSheetProps {
  article: ArticleDetail;
  anchor: 'bottom' | 'header';
  swipe: SheetSwipeBinding;
  deletingArticle: boolean;
  confirmDeleteArticle: boolean;
  deleteArticleError: string | null;
  isAuthenticated: boolean;
  loading: boolean;
  bookmarked: boolean;
  boardMode: boolean;
  isTracked: boolean;
  trackedOwnerKey: string;
  trackedUserLower: string;
  articleOwnerId: string;
  myLastFloor: number | null;
  canManageCurrentArticle: boolean;
  signedInUserLower: string;
  isBlockedAuthor: (userId: string) => boolean;
  onClose: () => void;
  onComposeReply?: (article: ArticleDetail) => void;
  onEditArticle?: (article: ArticleDetail) => void;
  onJumpToFloor: (floor: number) => void;
  onToggleBookmark: () => void;
  onShareArticle: () => void;
  onSearchInBoard: (query: string, board?: string) => void;
  onOpenLightbox: () => void;
  onToggleBoardMode: () => void;
  onRefresh: () => void;
  onCopyAid: () => void;
  onToggleBlockAuthor: (userId: string) => void;
  onReportArticle: (target: ReportContentTarget) => void;
  onStartDeleteArticle: () => void;
  onCancelDeleteArticle: () => void;
  onConfirmDeleteArticle: () => void;
  onNotify: (kind: 'ok' | 'err', message: string) => void;
}

export function ArticleMoreSheet({
  article,
  anchor,
  swipe,
  deletingArticle,
  confirmDeleteArticle,
  deleteArticleError,
  isAuthenticated,
  loading,
  bookmarked,
  boardMode,
  isTracked,
  trackedOwnerKey,
  trackedUserLower,
  articleOwnerId,
  myLastFloor,
  canManageCurrentArticle,
  signedInUserLower,
  isBlockedAuthor,
  onClose,
  onComposeReply,
  onEditArticle,
  onJumpToFloor,
  onToggleBookmark,
  onShareArticle,
  onSearchInBoard,
  onOpenLightbox,
  onToggleBoardMode,
  onRefresh,
  onCopyAid,
  onToggleBlockAuthor,
  onReportArticle,
  onStartDeleteArticle,
  onCancelDeleteArticle,
  onConfirmDeleteArticle,
  onNotify,
}: ArticleMoreSheetProps) {
  const isPopover = anchor !== 'bottom';
  const moreItemDensity = isPopover
    ? 'min-h-[2.375rem] gap-2.5 py-2 text-xs'
    : 'min-h-[2.75rem] gap-3 py-2.5 text-sm';
  const moreDividerSpace = isPopover ? 'space-y-0.5' : 'space-y-1';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="文章更多功能"
      data-anchor={anchor}
      className={`fixed inset-x-0 top-0 keyboard-inset-overlay z-50 flex ${
        anchor === 'bottom'
          ? 'pt-safe pl-safe pr-safe items-end justify-center'
          : 'items-start justify-end pt-[calc(max(env(safe-area-inset-top,0px),var(--ios-duo-top-clearance,0px))+3.5rem)] pr-[calc(env(safe-area-inset-right,0px)+0.75rem)] pl-[max(0.75rem,env(safe-area-inset-left,0px))] pb-[max(0.75rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]'
      }`}
      onClick={onClose}
    >
      <div
        aria-hidden="true"
        style={swipe.backdropStyle}
        className={`minptt-fade-in pointer-events-none absolute inset-0 ${
          anchor === 'bottom' ? 'bg-black/60 backdrop-blur-xs' : 'bg-black/15 backdrop-blur-none'
        }`}
      />
      <div
        ref={swipe.sheetRef}
        style={swipe.sheetStyle}
        onClick={(e) => e.stopPropagation()}
        className={`no-touch-callout minptt-sheet-up relative z-10 flex max-h-[85dvh] select-none flex-col border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl ${
          anchor === 'bottom'
            ? 'pb-sheet-safe w-full max-w-md rounded-t-3xl border-t px-4'
            : 'minptt-popover-desktop w-64 origin-top-right rounded-2xl border p-1.5'
        }`}
      >
        {anchor === 'bottom' && (
          <>
            <div
              {...swipe.handleProps}
              data-sheet-grabber="true"
              className="-mx-4 flex shrink-0 cursor-grab items-center justify-center pt-2.5 pb-1.5 touch-none active:cursor-grabbing"
            >
              <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
            </div>

            <div
              {...swipe.handleProps}
              className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 select-none active:cursor-grabbing"
            >
              <div className="min-w-0">
                <h2 className="truncate text-sm font-bold text-[var(--text-primary)]">更多功能</h2>
                <p className="truncate text-[0.75rem] text-[var(--text-muted)]">
                  {article.board}
                  {article.aid ? ` · ${article.aid}` : ''}
                </p>
              </div>
              <button
                type="button"
                disabled={deletingArticle}
                onClick={onClose}
                aria-label="關閉更多功能選單"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </>
        )}

        <div
          ref={swipe.scrollRef}
          className={
            anchor === 'bottom'
              ? 'mt-2 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-3'
              : 'flex-1 space-y-0.5 overflow-y-auto overscroll-contain'
          }
        >
          {onComposeReply && article.aid && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                onClose();
                onComposeReply(article);
              }}
              className={`flex w-full items-center rounded-xl px-3 text-left font-semibold text-[var(--accent-strong)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
            >
              <Reply className="h-4 w-4 shrink-0" />
              回覆此篇文章
            </button>
          )}
          {!article.id.startsWith('optimistic-') && (
            <button
              type="button"
              data-testid="reader-more-toggle-track"
              disabled={deletingArticle}
              onClick={() => {
                const maxFloor = extractMaxPushFloor(article.pushes);
                const myFloors = reconcileMyFloorsWithDetail([], article.pushes, trackedUserLower);
                const res = trackedThreadsStore.toggleManual(trackedOwnerKey, {
                  board: article.board,
                  articleId: article.id,
                  title: article.title,
                  author: articleOwnerId || article.author,
                  date: article.date,
                  lastSeenFloor: maxFloor,
                  latestKnownFloor: maxFloor,
                  latestKnownPushCount: article.pushes.length,
                  myFloors,
                });
                onClose();
                if (res.thread || !res.tracked) {
                  onNotify('ok', res.tracked ? '已加入推文追蹤' : '已取消追蹤');
                }
              }}
              className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
            >
              {isTracked ? (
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
          {myLastFloor !== null && (
            <button
              type="button"
              data-testid="reader-more-jump-my-last"
              disabled={deletingArticle}
              onClick={() => {
                const floor = myLastFloor;
                onClose();
                onJumpToFloor(floor);
              }}
              className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
            >
              <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
              跳至我的最後留言 ({myLastFloor}F)
            </button>
          )}
          <button
            type="button"
            data-testid="reader-more-bookmark"
            disabled={deletingArticle}
            onClick={() => {
              onToggleBookmark();
              onClose();
            }}
            className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
          >
            <Bookmark
              className={`h-4 w-4 shrink-0 ${
                bookmarked ? 'fill-current text-amber-400' : 'text-[var(--text-secondary)]'
              }`}
            />
            {bookmarked ? '取消收藏' : '收藏文章'}
          </button>
          <button
            type="button"
            data-testid="reader-more-share"
            disabled={deletingArticle}
            onClick={() => {
              onShareArticle();
              onClose();
            }}
            className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
          >
            <Share2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            分享文章
          </button>
          {article.cleanTitle && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                onClose();
                onSearchInBoard(`thread:${article.cleanTitle}`, article.board);
              }}
              className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
            >
              <Layers className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
              搜尋同標題串
            </button>
          )}
          {article.media.length > 0 && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                onClose();
                onOpenLightbox();
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${
                isPopover ? 'min-h-[2.375rem] py-2 text-xs' : 'min-h-[2.75rem] py-2.5 text-sm'
              }`}
            >
              <span className={`flex items-center ${isPopover ? 'gap-2.5' : 'gap-3'}`}>
                <ImageIcon className="h-4 w-4 shrink-0 text-sky-400" />
                整篇相冊
              </span>
              <span className="font-mono-num rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)]">
                {article.media.length}
              </span>
            </button>
          )}
          <button
            type="button"
            disabled={deletingArticle}
            onClick={() => {
              onClose();
              onToggleBoardMode();
            }}
            className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
          >
            <Monitor className="h-4 w-4 shrink-0 text-emerald-400" />
            {boardMode ? '切換閱讀模式' : '切換看板模式（80 欄）'}
          </button>
          <button
            type="button"
            disabled={deletingArticle}
            onClick={() => {
              onClose();
              onRefresh();
            }}
            className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
          >
            <RefreshCw
              className={`h-4 w-4 shrink-0 text-[var(--text-secondary)] ${loading ? 'animate-spin' : ''}`}
            />
            重新整理推文
          </button>
          <button
            type="button"
            disabled={deletingArticle}
            onClick={() => {
              onClose();
              void openExternalUrl(article.url);
            }}
            className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
          >
            <ExternalLink className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            在瀏覽器開啟原文
          </button>
          {article.aid && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                onCopyAid();
                onClose();
              }}
              className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
            >
              <Copy className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
              複製代碼 ({article.aid})
            </button>
          )}
          {!canManageCurrentArticle && (
            <div className={`mt-1 border-t border-[var(--border-subtle)] pt-1 ${moreDividerSpace}`}>
              {article.authorId &&
                !(signedInUserLower && article.authorId.toLowerCase() === signedInUserLower) && (
                  <button
                    type="button"
                    data-testid="reader-more-block-author"
                    disabled={deletingArticle}
                    onClick={() => {
                      const authorId = article.authorId;
                      onClose();
                      onToggleBlockAuthor(authorId);
                    }}
                    className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-45 ${moreItemDensity}`}
                  >
                    <Ban className="h-4 w-4 shrink-0" />
                    {isBlockedAuthor(article.authorId)
                      ? `將 ${article.authorId} 移出黑名單`
                      : `封鎖作者 (${article.authorId})`}
                  </button>
                )}
              <button
                type="button"
                data-testid="reader-more-report"
                disabled={deletingArticle}
                onClick={() => {
                  onClose();
                  onReportArticle({
                    kind: 'article',
                    board: article.board,
                    articleId: article.id,
                    aid: article.aid || undefined,
                    title: article.title,
                    authorId: article.authorId || undefined,
                    url: article.url,
                  });
                }}
                className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-45 ${moreItemDensity}`}
              >
                <Flag className="h-4 w-4 shrink-0" />
                檢舉／隱藏此文章
              </button>
            </div>
          )}
          {canManageCurrentArticle && article.aid && (
            <div className={`mt-1 border-t border-[var(--border-subtle)] pt-1 ${moreDividerSpace}`}>
              {!confirmDeleteArticle && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    onClose();
                    onEditArticle?.(article);
                  }}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                >
                  <Pencil className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  編輯文章
                </button>
              )}
              {!confirmDeleteArticle ? (
                <button
                  type="button"
                  onClick={onStartDeleteArticle}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 ${moreItemDensity}`}
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                  刪除文章
                </button>
              ) : (
                <div
                  className={`rounded-xl border border-rose-500/30 bg-rose-500/10 ${
                    isPopover ? 'p-2.5' : 'p-3'
                  }`}
                >
                  <p className={`font-semibold text-rose-300 ${isPopover ? 'text-xs' : 'text-sm'}`}>
                    確定要永久刪除這篇文章？
                  </p>
                  {deleteArticleError && (
                    <p
                      className={`mt-1 leading-snug text-rose-300 ${
                        isPopover ? 'text-[0.6875rem]' : 'text-xs'
                      }`}
                    >
                      {deleteArticleError}
                    </p>
                  )}
                  <div
                    className={`flex items-center ${isPopover ? 'mt-2 gap-1.5' : 'mt-2.5 gap-2'}`}
                  >
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={onCancelDeleteArticle}
                      className={`flex flex-1 items-center justify-center bg-[var(--bg-elevated)] px-2 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-45 ${
                        isPopover ? 'h-9 rounded-lg text-xs' : 'h-10 rounded-xl text-sm'
                      }`}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={onConfirmDeleteArticle}
                      className={`inline-flex flex-1 items-center justify-center gap-1 bg-rose-600 px-2 font-bold text-white transition active:scale-95 hover:brightness-110 disabled:opacity-60 ${
                        isPopover ? 'h-9 rounded-lg text-xs' : 'h-10 rounded-xl text-sm'
                      }`}
                    >
                      {deletingArticle ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {!isAuthenticated ? '等待自動重連…' : '刪除文章中…'}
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
      </div>
    </div>
  );
}

export interface AuthorActionSheetProps {
  article: ArticleDetail;
  swipe: SheetSwipeBinding;
  signedInUserLower: string;
  isBlockedAuthor: (userId: string) => boolean;
  onClose: () => void;
  onSearchInBoard: (query: string, board?: string) => void;
  onFilterAuthorPushes: (authorId: string) => void;
  onSendMailToUser?: (userId: string, subjectHint?: string) => void;
  onToggleBlockAuthor: (userId: string) => void;
}

export function AuthorActionSheet({
  article,
  swipe,
  signedInUserLower,
  isBlockedAuthor,
  onClose,
  onSearchInBoard,
  onFilterAuthorPushes,
  onSendMailToUser,
  onToggleBlockAuthor,
}: AuthorActionSheetProps) {
  return (
    <BottomSheet ariaLabel="作者快捷選單" onClose={onClose} swipe={swipe}>
      <div
        {...swipe.handleProps}
        className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 select-none active:cursor-grabbing"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-base font-bold text-[var(--text-primary)]">
              {article.authorId}
            </span>
            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-bold text-[var(--accent-strong)]">
              原PO
            </span>
          </div>
          {article.author && article.author !== article.authorId && (
            <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">{article.author}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉作者選單"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        ref={swipe.scrollRef}
        className="mt-2.5 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
      >
        <button
          type="button"
          onClick={() => {
            onClose();
            onSearchInBoard(`author:${article.authorId}`, article.board);
          }}
          className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <User className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
          搜尋同作者在本板文章
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onFilterAuthorPushes(article.authorId);
          }}
          className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
          只看原 PO 推文
        </button>
        {onSendMailToUser && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onSendMailToUser(article.authorId, `Re: ${article.title}`);
            }}
            className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
          >
            <Mail className="h-4 w-4 shrink-0 text-emerald-400" />
            寄站內信給原 PO
          </button>
        )}
        {!(signedInUserLower && article.authorId.toLowerCase() === signedInUserLower) && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onToggleBlockAuthor(article.authorId);
            }}
            className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
          >
            <Ban className="h-4 w-4 shrink-0" />
            {isBlockedAuthor(article.authorId)
              ? `將 ${article.authorId} 移出黑名單`
              : `加入黑名單 (${article.authorId})`}
          </button>
        )}
      </div>
    </BottomSheet>
  );
}

export interface PushUserActionSheetProps {
  article: ArticleDetail;
  articleKey: string;
  target: PushUserSheetTarget;
  swipe: SheetSwipeBinding;
  signedInUserLower: string;
  stats: { total: number; push: number; boo: number; arrow: number } | null;
  highlightUserId: string | null;
  filterUserId: string | null;
  filterIp: string | null;
  sameIpGroups: ReadonlyMap<string, SameIpGroup>;
  mergedPushes: readonly PushItem[];
  mergedGroup: { items: PushItem[]; startFloor: number; endFloor: number } | null;
  isBlockedAuthor: (userId: string) => boolean;
  onClose: () => void;
  onToggleHighlightUser: (target: PushUserSheetTarget) => void;
  onToggleFilterUser: (userId: string) => void;
  onToggleFilterIp: (ip: string) => void;
  onScrollToPushes: () => void;
  onCopyPushGroup: (items: PushItem[]) => void;
  onCopyPush: (target: PushUserSheetTarget) => void;
  onQuoteFloor: (floor: number) => void;
  onSearchInBoard: (query: string, board?: string) => void;
  onSendMailToUser?: (userId: string, subjectHint?: string) => void;
  onReportPush: (target: ReportContentTarget) => void;
  onToggleBlockAuthor: (userId: string) => void;
}

export function PushUserActionSheet({
  article,
  articleKey,
  target,
  swipe,
  signedInUserLower,
  stats,
  highlightUserId,
  filterUserId,
  filterIp,
  sameIpGroups,
  mergedPushes,
  mergedGroup,
  isBlockedAuthor,
  onClose,
  onToggleHighlightUser,
  onToggleFilterUser,
  onToggleFilterIp,
  onScrollToPushes,
  onCopyPushGroup,
  onCopyPush,
  onQuoteFloor,
  onSearchInBoard,
  onSendMailToUser,
  onReportPush,
  onToggleBlockAuthor,
}: PushUserActionSheetProps) {
  return (
    <BottomSheet ariaLabel={`${target.userId} 操作選單`} onClose={onClose} swipe={swipe}>
      <div
        {...swipe.handleProps}
        className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 select-none active:cursor-grabbing"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-base font-bold text-[var(--text-primary)]">
              {target.userId}
            </span>
            {target.isOp && (
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-bold text-[var(--accent-strong)]">
                原PO
              </span>
            )}
            {signedInUserLower &&
              !isDemoMode() &&
              target.userId.toLowerCase() === signedInUserLower && (
                <span data-testid="push-sheet-self-badge" className={PUSH_SELF_BADGE_CLASS}>
                  我
                </span>
              )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.75rem] text-[var(--text-muted)]">
            {target.pushFloor !== undefined && target.pushFloor > 0 && (
              <span className="font-mono-num font-semibold text-[var(--text-secondary)]">
                {target.pushFloor}F
              </span>
            )}
            {stats && (
              <span>
                本篇 {stats.total} 則（推 {stats.push} · 噓 {stats.boo} · → {stats.arrow}）
              </span>
            )}
            {target.ip && <span className="font-mono-num text-[var(--text-muted)]">{target.ip}</span>}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉 ID 選單"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        ref={swipe.scrollRef}
        className="mt-2.5 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
      >
        <button
          type="button"
          onClick={() => {
            onToggleHighlightUser(target);
            onClose();
          }}
          className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <Highlighter className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
          {highlightUserId === target.userId
            ? '取消凸顯此 ID 推文'
            : '凸顯此 ID 推文（保留上下文）'}
        </button>

        <button
          type="button"
          onClick={() => {
            const willFilter = filterUserId !== target.userId;
            onToggleFilterUser(target.userId);
            onClose();
            if (willFilter) {
              onScrollToPushes();
            }
          }}
          className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
          {filterUserId === target.userId
            ? '取消篩選，顯示本篇全部推文'
            : '只看此 ID 在本篇的所有推文'}
        </button>

        {(() => {
          const sheetIp = target.ip?.trim();
          const ipGroup =
            sheetIp && sameIpGroups.size > 0 ? sameIpGroups.get(sheetIp.toLowerCase()) : undefined;
          if (!sheetIp || !ipGroup) return null;
          const peerIds = ipGroup.userIds.filter(
            (id) => id.toLowerCase() !== target.userId.toLowerCase(),
          );
          const isFilteringThisIp = filterIp?.toLowerCase() === sheetIp.toLowerCase();
          return (
            <>
              <button
                type="button"
                data-testid="push-sheet-filter-ip"
                onClick={() => {
                  const willFilter = !isFilteringThisIp;
                  onToggleFilterIp(sheetIp);
                  onClose();
                  if (willFilter) {
                    onScrollToPushes();
                  }
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
              >
                <Globe className="h-4 w-4 shrink-0 text-amber-400" />
                {isFilteringThisIp
                  ? '取消同 IP 篩選，顯示全部推文'
                  : `只看同 IP（IP#${ipGroup.index}）推文`}
              </button>
              {peerIds.length > 0 && (
                <div
                  data-testid="push-sheet-same-ip-peers"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 px-3 py-2 text-[0.75rem]"
                >
                  <div className="text-[0.6875rem] text-[var(--text-muted)]">
                    同 IP 的其他 ID（共用網路亦可能相同）
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {peerIds.map((peerId) => (
                      <button
                        key={peerId}
                        type="button"
                        onClick={() => {
                          const peerTarget = mergedPushes.find(
                            (item) => item.userId.toLowerCase() === peerId.toLowerCase(),
                          );
                          onClose();
                          if (peerTarget) {
                            onToggleHighlightUser({
                              userId: peerTarget.userId,
                              isOp: peerTarget.isOp,
                              pushFloor: peerTarget.floor,
                              pushIndex: -1,
                              pushKey: `${articleKey}-${peerTarget.floor}`,
                            });
                          }
                        }}
                        className="rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition hover:ring-[var(--accent)]/50 active:scale-95"
                      >
                        {peerId}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          );
        })()}

        {target.pushContent !== undefined && mergedGroup ? (
          <>
            <button
              type="button"
              data-testid="push-sheet-copy-group"
              onClick={() => {
                const items = mergedGroup.items;
                onClose();
                onCopyPushGroup(items);
              }}
              className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
              <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <span>複製整段推文</span>
                <span className="font-mono-num shrink-0 text-xs text-[var(--text-muted)]">
                  {formatPushFloorLabel(mergedGroup.startFloor, mergedGroup.endFloor)} ·{' '}
                  {mergedGroup.items.length} 則
                </span>
              </span>
            </button>
            <button
              type="button"
              data-testid="push-sheet-copy-single"
              onClick={() => {
                onClose();
                onCopyPush(target);
              }}
              className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-secondary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Copy className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <span>
                僅複製此行
                {target.pushFloor !== undefined && target.pushFloor > 0
                  ? `（${target.pushFloor}F）`
                  : ''}
              </span>
            </button>
          </>
        ) : (
          target.pushContent !== undefined && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onCopyPush(target);
              }}
              className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
              複製這則推文
            </button>
          )
        )}

        {target.pushFloor !== undefined && target.pushFloor > 0 && (
          <button
            type="button"
            onClick={() => {
              const floor = target.pushFloor!;
              onClose();
              onQuoteFloor(floor);
            }}
            className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
          >
            <Reply className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
            引用 &gt;&gt;{target.pushFloor} 回覆
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            onClose();
            onSearchInBoard(`author:${target.userId}`, article.board);
          }}
          className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <Search className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
          搜尋此作者在 {article.board} 板的文章
        </button>

        {onSendMailToUser && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onSendMailToUser(target.userId, `Re: ${article.title}`);
            }}
            className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
          >
            <Mail className="h-4 w-4 shrink-0 text-emerald-400" />
            寄站內信給 {target.userId}
          </button>
        )}

        {!(signedInUserLower && target.userId.toLowerCase() === signedInUserLower) && (
          <>
            {target.pushFloor !== undefined && target.pushFloor > 0 && (
              <button
                type="button"
                data-testid="push-sheet-report"
                onClick={() => {
                  const targetFloor = target.pushFloor!;
                  onClose();
                  onReportPush({
                    kind: 'push',
                    board: article.board,
                    articleId: article.id,
                    aid: article.aid || undefined,
                    title: article.title,
                    authorId: target.userId,
                    floor: targetFloor,
                    snippet: target.pushContent,
                    url: article.url,
                  });
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
              >
                <Flag className="h-4 w-4 shrink-0" />
                檢舉／隱藏此推文
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onToggleBlockAuthor(target.userId);
                onClose();
              }}
              className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
            >
              <Ban className="h-4 w-4 shrink-0" />
              {isBlockedAuthor(target.userId)
                ? `將 ${target.userId} 移出黑名單`
                : `封鎖 ${target.userId}（隱藏其文章與推文）`}
            </button>
          </>
        )}
      </div>
    </BottomSheet>
  );
}

export interface ArticleRatingDetailsSheetProps {
  board: string;
  aid: string | null;
  swipe: SheetSwipeBinding;
  loading: boolean;
  error: string | null;
  data: {
    summary: ArticleRatingInfo | null;
    items: VoteDetailItem[];
  } | null;
  onClose: () => void;
  onRetry: () => void;
}

export function ArticleRatingDetailsSheet({
  board,
  aid,
  swipe,
  loading,
  error,
  data,
  onClose,
  onRetry,
}: ArticleRatingDetailsSheetProps) {
  return (
    <BottomSheet
      ariaLabel="評分明細"
      testId="rating-details-modal"
      onClose={onClose}
      swipe={swipe}
    >
      <div
        {...swipe.handleProps}
        className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 select-none active:cursor-grabbing"
      >
        <div className="min-w-0">
          <h2 className="truncate text-base font-bold text-[var(--text-primary)]">評分明細</h2>
          <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
            {board}
            {aid ? ` · ${aid}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉評分明細"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        ref={swipe.scrollRef}
        className="mt-3 flex-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
            <span>載入評分明細中…</span>
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300">
            <p>{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 rounded-lg bg-rose-500/20 px-3 py-1.5 font-semibold hover:bg-rose-500/30"
            >
              重試
            </button>
          </div>
        ) : data ? (
          (() => {
            const summary = data.summary ?? {
              upvotes: data.items.filter((i) => i.score > 0).length,
              downvotes: data.items.filter((i) => i.score < 0).length,
              score: data.items.reduce((acc, i) => acc + i.score, 0),
            };
            return (
              <>
                <div
                  data-testid="rating-details-summary"
                  className="mb-3 grid grid-cols-3 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 text-center"
                >
                  <div>
                    <div className="text-xs text-[var(--text-muted)]">推</div>
                    <div className="font-mono-num mt-0.5 text-sm font-bold text-emerald-400">
                      {summary.upvotes}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[var(--text-muted)]">噓</div>
                    <div className="font-mono-num mt-0.5 text-sm font-bold text-rose-400">
                      {summary.downvotes}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[var(--text-muted)]">淨分</div>
                    <div
                      className={`font-mono-num mt-0.5 text-sm font-bold ${
                        summary.score > 0
                          ? 'text-emerald-400'
                          : summary.score < 0
                            ? 'text-rose-400'
                            : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {summary.score > 0 ? `+${summary.score}` : summary.score}
                    </div>
                  </div>
                </div>

                {data.items.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                    目前尚無評分紀錄
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]">
                    {data.items.map((item) => (
                      <div
                        key={`${item.index}-${item.userId}-${item.timestamp}`}
                        className="flex items-center gap-2 px-3 py-2 text-xs"
                      >
                        <span
                          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[0.6875rem] font-bold ${
                            item.score > 0
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : item.score < 0
                                ? 'bg-rose-500/15 text-rose-400'
                                : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                          }`}
                        >
                          {item.score > 0 ? '推' : item.score < 0 ? '噓' : '0'}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)]">
                          {item.userId}
                        </span>
                        {item.ip && (
                          <span className="font-mono-num hidden text-[0.65625rem] text-[var(--text-muted)] sm:inline">
                            {item.ip}
                          </span>
                        )}
                        <span className="font-mono-num shrink-0 text-[0.65625rem] text-[var(--text-muted)]">
                          {item.timestamp}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            );
          })()
        ) : null}
      </div>
    </BottomSheet>
  );
}

export interface ManualCopySheetProps {
  text: string;
  onClose: () => void;
}

export function ManualCopySheet({ text, onClose }: ManualCopySheetProps) {
  return (
    <BottomSheet ariaLabel="手動複製文字" onClose={onClose} panelClassName="pt-4 pb-4">
      <h3 className="text-[0.9375rem] font-semibold text-[var(--text-primary)]">手動複製文字</h3>
      <p className="mt-1 text-[0.75rem] text-[var(--text-muted)]">
        目前環境不支援自動複製，請長按或全選下方文字複製。
      </p>
      <textarea
        readOnly
        rows={Math.min(8, Math.max(3, text.split('\n').length + 1))}
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        className="mt-3 w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 text-[0.875rem] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
      />
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[0.8125rem] font-medium text-[var(--accent-fg)]"
        >
          關閉
        </button>
      </div>
    </BottomSheet>
  );
}

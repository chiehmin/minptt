import { useEffect, type RefObject } from 'react';
import type { ArticleSummary } from '../../shared/types';
import type { SelectedArticleRef } from './appOptimistic';
import { getScrollBehavior } from '../lib/motion';
import type { NavSection } from './appRouting';

export interface UseGlobalKeyboardShortcutsOptions {
  articles: readonly ArticleSummary[];
  selectedArticle: SelectedArticleRef | null;
  selectedArticleKey: string | null;
  selectedBoard: string;
  activeQuery: string;
  activeSection: NavSection;
  boardDrillOpen: boolean;
  isMasterPaneCollapsed: boolean;
  showArticleList: boolean;
  showArticleReader: boolean;
  loginOpen: boolean;
  composerTarget: unknown;
  articleListPaneRef: RefObject<HTMLElement | null>;
  handleSelectArticle: (article: ArticleSummary) => void;
  loadArticle: (
    board: string,
    articleId: string,
    opts?: { refresh?: boolean },
  ) => Promise<boolean | void>;
  onRefreshArticle?: (board: string, articleId: string) => Promise<boolean | void> | void;
  loadBoard: (
    board: string,
    opts?: { query?: string; refresh?: boolean },
  ) => Promise<void>;
}

export function useGlobalKeyboardShortcuts({
  articles,
  selectedArticle,
  selectedArticleKey,
  selectedBoard,
  activeQuery,
  activeSection,
  boardDrillOpen,
  isMasterPaneCollapsed,
  showArticleList,
  showArticleReader,
  loginOpen,
  composerTarget,
  articleListPaneRef,
  handleSelectArticle,
  loadArticle,
  onRefreshArticle,
  loadBoard,
}: UseGlobalKeyboardShortcutsOptions): void {
  // Global desktop keyboard shortcuts (strictly guarded to browsing sections)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        loginOpen ||
        composerTarget ||
        (activeSection !== 'hot' && activeSection !== 'boards')
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (
        targetEl &&
        (targetEl.tagName === 'INPUT' ||
          targetEl.tagName === 'TEXTAREA' ||
          targetEl.tagName === 'SELECT' ||
          (targetEl as HTMLElement).isContentEditable ||
          targetEl.closest('[contenteditable="true"], [contenteditable=""]'))
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;

      if (e.key === 'j' || e.key === 'k') {
        const canCycleArticles =
          showArticleList ||
          (isMasterPaneCollapsed && (activeSection === 'hot' || boardDrillOpen));
        if (!canCycleArticles) return;
        const readableRaw = articles.filter((a) => !a.isDeleted);
        if (readableRaw.length === 0) return;
        const byLowerKey = new Map<string, ArticleSummary>();
        for (const a of readableRaw) {
          byLowerKey.set(`${a.board.toLowerCase()}:${a.id}`, a);
        }
        const domNodes = articleListPaneRef.current?.querySelectorAll<HTMLElement>(
          '[data-article-key]:not(:disabled)',
        );
        const readable =
          domNodes && domNodes.length > 0
            ? Array.from(domNodes)
                .map((el) => {
                  const rawKey = el.getAttribute('data-article-key') ?? '';
                  const sep = rawKey.indexOf(':');
                  const norm =
                    sep > 0 ? `${rawKey.slice(0, sep).toLowerCase()}:${rawKey.slice(sep + 1)}` : rawKey;
                  return byLowerKey.get(norm);
                })
                .filter((a): a is ArticleSummary => Boolean(a))
            : articleListPaneRef.current
              ? []
              : readableRaw;
        if (readable.length === 0) return;
        const selectedLower = selectedArticleKey
          ? (() => {
              const sep = selectedArticleKey.indexOf(':');
              return sep > 0
                ? `${selectedArticleKey.slice(0, sep).toLowerCase()}:${selectedArticleKey.slice(sep + 1)}`
                : selectedArticleKey;
            })()
          : '';
        const curIdx = readable.findIndex(
          (a) => `${a.board.toLowerCase()}:${a.id}` === selectedLower,
        );
        const nextIdx =
          e.key === 'j'
            ? curIdx < 0
              ? 0
              : Math.min(readable.length - 1, curIdx + 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        const next = readable[nextIdx];
        if (next) {
          handleSelectArticle(next);
        }
      } else if (e.key === 'r') {
        if (selectedArticle && showArticleReader) {
          if (onRefreshArticle) {
            void onRefreshArticle(selectedArticle.board, selectedArticle.id);
          } else {
            void loadArticle(selectedArticle.board, selectedArticle.id, { refresh: true });
          }
        } else if (showArticleList) {
          void loadBoard(selectedBoard, { query: activeQuery, refresh: true });
        }
      } else if (e.key === 'g') {
        if (showArticleReader) {
          document.getElementById('minptt-pushes')?.scrollIntoView({ behavior: getScrollBehavior() });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    articles,
    selectedArticle,
    selectedArticleKey,
    selectedBoard,
    activeQuery,
    activeSection,
    boardDrillOpen,
    isMasterPaneCollapsed,
    showArticleList,
    showArticleReader,
    loginOpen,
    composerTarget,
    handleSelectArticle,
    loadArticle,
    onRefreshArticle,
    loadBoard,
  ]);
}

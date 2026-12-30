import { HOT_ARTICLES_BOARD } from '../../shared/types';
import { isValidArticleId, isValidBoardName } from '../../shared/aid';
import type { BoardTab } from '../components/Boards/BoardsPanel';
import type { StartupPage } from '../store/useAppStore';
import type { SelectedArticleRef } from './appOptimistic';

export type NavSection = 'hot' | 'boards' | 'mail' | 'settings';
export type MobileView = 'list' | 'reader';

export function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseHashRoute(
  hashInput?: string,
): { board: string; article: SelectedArticleRef | null } {
  const rawHash =
    hashInput !== undefined
      ? hashInput
      : typeof window !== 'undefined'
        ? window.location.hash
        : '';
  const hash = rawHash.replace(/^#\/?/, '').trim();
  if (!hash) return { board: HOT_ARTICLES_BOARD, article: null };
  const parts = hash.split('/').filter(Boolean);
  const first = safeDecodeURIComponent(parts[0] || HOT_ARTICLES_BOARD).trim();
  if (first === '_hot' || first === HOT_ARTICLES_BOARD) {
    const artBoard = parts[1] ? safeDecodeURIComponent(parts[1]).trim() : null;
    const rawArtId = parts[2] ? safeDecodeURIComponent(parts[2]).trim() : null;
    const artId = rawArtId ? rawArtId.replace(/\.html$/i, '') : null;
    const validArticle =
      artBoard &&
      artId &&
      artBoard !== '.' &&
      artBoard !== '..' &&
      isValidBoardName(artBoard) &&
      isValidArticleId(artId)
        ? { board: artBoard, id: artId }
        : null;
    return {
      board: HOT_ARTICLES_BOARD,
      article: validArticle,
    };
  }
  if (first === '.' || first === '..' || !isValidBoardName(first)) {
    return { board: HOT_ARTICLES_BOARD, article: null };
  }
  const rawArticleId = parts[1] ? safeDecodeURIComponent(parts[1]).trim() : null;
  const articleId = rawArticleId ? rawArticleId.replace(/\.html$/i, '') : null;
  return {
    board: first,
    article: articleId && isValidArticleId(articleId) ? { board: first, id: articleId } : null,
  };
}

export function hasExplicitHashRoute(hashInput?: string): boolean {
  const rawHash =
    hashInput !== undefined
      ? hashInput
      : typeof window !== 'undefined'
        ? window.location.hash
        : '';
  return rawHash.replace(/^#\/?/, '').trim().length > 0;
}

export interface InitialLaunchState {
  board: string;
  activeSection: NavSection;
  boardDrillOpen: boolean;
  boardTab: BoardTab;
  skipInitialBoardFetch: boolean;
  hasExplicitHash: boolean;
}

export function resolveInitialLaunch(params: {
  initialRoute: { board: string; article: SelectedArticleRef | null };
  hasExplicitHash: boolean;
  startupPage: StartupPage;
  lastVisitedBoard: string | null;
  favorites: readonly string[];
}): InitialLaunchState {
  const { initialRoute, hasExplicitHash, startupPage, lastVisitedBoard } = params;
  if (hasExplicitHash || startupPage === 'hot') {
    const isHot = initialRoute.board === HOT_ARTICLES_BOARD;
    return {
      board: initialRoute.board,
      activeSection: isHot ? 'hot' : 'boards',
      boardDrillOpen: !isHot,
      boardTab: 'favorites',
      skipInitialBoardFetch: false,
      hasExplicitHash,
    };
  }

  const cleanLast =
    lastVisitedBoard &&
    lastVisitedBoard !== HOT_ARTICLES_BOARD &&
    isValidBoardName(lastVisitedBoard)
      ? lastVisitedBoard
      : null;

  if (startupPage === 'last_board' && cleanLast) {
    return {
      board: cleanLast,
      activeSection: 'boards',
      boardDrillOpen: true,
      boardTab: 'favorites',
      skipInitialBoardFetch: false,
      hasExplicitHash: false,
    };
  }

  const boardTab: BoardTab = startupPage === 'hot_boards' ? 'hot' : 'favorites';
  return {
    board: HOT_ARTICLES_BOARD,
    activeSection: 'boards',
    boardDrillOpen: false,
    boardTab,
    skipInitialBoardFetch: true,
    hasExplicitHash: false,
  };
}

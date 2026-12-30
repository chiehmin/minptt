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

const PTT_DEEP_LINK_HOSTS = new Set(['www.ptt.cc', 'ptt.cc']);
const PTT_INDEX_LEAF_RE = /^index\d*(?:\.html)?$/i;

/**
 * Parse an incoming Android/native PTT web URL (`www.ptt.cc` / `ptt.cc`) into a
 * MinPtt board or article route. Supports `/bbs/<Board>`, `/bbs/<Board>/index*.html`,
 * `/bbs/<Board>/<M|G>...(.html)?`, and `/ask/over18?from=/bbs/...` (the in-app 18+
 * gate is still enforced by the loader). Rejects non-PTT hosts, userinfo, non-default
 * ports, path traversal, and non-board `.html` pages such as `/bbs/hotboards.html`.
 */
export function parsePttDeepLinkUrl(
  rawUrl: string,
): { board: string; article: SelectedArticleRef | null } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('\\')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port !== '') return null;
  if (!PTT_DEEP_LINK_HOSTS.has(parsed.hostname.toLowerCase())) return null;

  let effectivePath = parsed.pathname;
  if (effectivePath.replace(/\/+$/, '').toLowerCase() === '/ask/over18') {
    const from = parsed.searchParams.get('from')?.trim() ?? '';
    if (!from.toLowerCase().startsWith('/bbs/') || from.startsWith('//') || from.includes('\\')) {
      return null;
    }
    effectivePath = from.split(/[?#]/, 1)[0];
  }

  const rawSegments = effectivePath.split('/').filter(Boolean);
  if (rawSegments.length < 2 || rawSegments.length > 3) return null;
  if (rawSegments[0].toLowerCase() !== 'bbs') return null;
  if (rawSegments.some((seg) => seg === '.' || seg === '..')) return null;

  const board = safeDecodeURIComponent(rawSegments[1]).trim();
  if (
    !board ||
    board === '.' ||
    board === '..' ||
    board.includes('/') ||
    board.includes('\\') ||
    /\.html?$/i.test(board) ||
    !isValidBoardName(board)
  ) {
    return null;
  }

  if (rawSegments.length === 2) {
    return { board, article: null };
  }

  const leaf = safeDecodeURIComponent(rawSegments[2]).trim();
  if (!leaf || leaf === '.' || leaf === '..' || leaf.includes('/') || leaf.includes('\\')) {
    return null;
  }
  if (PTT_INDEX_LEAF_RE.test(leaf)) {
    return { board, article: null };
  }

  const normalizedId = leaf.replace(/\.html$/i, '').trim().toUpperCase();
  if (!isValidArticleId(normalizedId)) {
    return null;
  }
  return {
    board,
    article: { board, id: normalizedId },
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

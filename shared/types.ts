export interface BoardInfo {
  name: string;
  nuser: number;
  nuserRaw: string;
  className: string;
  title: string;
}

/**
 * Classic PTT1 per-board push layout flags reported by `mbbsd` `b_config` (`i` screen)
 * (`BRD_COMMENT_SHOWIP` and `BRD_ALIGNEDCMT` in `ptt/pttbbs`).
 */
export interface BoardPushAttrs {
  /** Whether the board appends the commenter's IPv4 (reserves 15 cols on the 80-col line). */
  showIp: boolean;
  /** Whether the board pads commenter IDs to `IDLEN` (12 cols). */
  aligned: boolean;
}

export type BoardClassEntry =
  | {
      kind: 'class';
      classId: number;
      name: string;
      className: string;
      title: string;
    }
  | {
      kind: 'board';
      name: string;
      nuser: number;
      nuserRaw: string;
      className: string;
      title: string;
    };

export interface BoardClassResponse {
  classId: number;
  entries: BoardClassEntry[];
}

export interface ArticleSummary {
  id: string;
  board: string;
  title: string;
  category: string | null;
  cleanTitle: string;
  isReply: boolean;
  author: string;
  date: string;
  pushRaw: string;
  pushScore: number;
  url: string;
  aid: string | null;
  isPinned: boolean;
  isDeleted: boolean;
}

export interface BoardPageResponse {
  board: string;
  page: number | null;
  prevPage: number | null;
  nextPage: number | null;
  /** Optional `最舊` page number from `.btn-group-paging` (highest page in `search?q=...` mode). */
  oldestPage?: number | null;
  query: string | null;
  articles: ArticleSummary[];
  pinnedArticles: ArticleSummary[];
  requiresOver18?: boolean;
}

export type RichSegment =
  | {
      type: 'text';
      text: string;
      /** Space-separated PTT ANSI tokens (`f0`..`f7`, `b0`..`b7`, `hl`), e.g. `'f3 b4 hl'`. */
      colorClass?: string;
    }
  | { type: 'link'; url: string; label: string }
  | { type: 'image'; url: string; originalUrl: string }
  | { type: 'youtube'; videoId: string; url: string }
  | { type: 'floorRef'; floor: number; raw: string };

export interface ArticleLine {
  segments: RichSegment[];
  isQuote?: boolean;
  isSignature?: boolean;
  isMeta?: boolean;
}

export interface MediaItem {
  id: string;
  url: string;
  originalUrl: string;
  source: 'body' | 'push';
  floor?: number;
  author?: string;
}

export type PushTag = '推' | '噓' | '→';

export interface PushItem {
  floor: number;
  tag: PushTag;
  userId: string;
  content: string;
  segments: RichSegment[];
  ipDatetime: string;
  isOp: boolean;
  media: MediaItem[];
  /** Author inline reply lines inserted between this push and the next push (PTT 編輯插行回覆). */
  inlineReplies?: ArticleLine[];
  /** Multi-line Nest comment body lines (paragraphs/lines rendered in order). */
  commentLines?: ArticleLine[];
  /** True when the comment was edited (`~No` in Nest format). */
  isEdited?: boolean;
  /** True when the comment was self-deleted by its author (`-userid`). */
  isDeleted?: boolean;
  /** True when the comment was removed by a board moderator (`!userid`). */
  isRemoved?: boolean;
  /** Optional moderator removal reason. */
  removalReason?: string;
  /** Comment system mode (`legacy` PTT1 pushes vs `nest` new comments). */
  mode?: 'legacy' | 'nest';
  /** True when this push was optimistically appended client-side before server confirmation. */
  isOptimistic?: boolean;
}

export interface ArticleRatingInfo {
  enabled?: boolean;
  upvotes: number;
  downvotes: number;
  score: number;
  myVote?: 1 | -1 | 0;
  commentCount?: number;
}

export interface VoteDetailItem {
  index: number;
  timestamp: string;
  score: 1 | -1 | 0;
  userId: string;
  ip: string;
}

export interface MyCommentEntry {
  floor: number;
  userId: string;
  preview: string;
  isDeleted?: boolean;
  isRemoved?: boolean;
}

export interface ArticleDetail {
  id: string;
  board: string;
  aid: string | null;
  author: string;
  authorId: string;
  title: string;
  category: string | null;
  cleanTitle: string;
  date: string;
  url: string;
  lines: ArticleLine[];
  pushes: PushItem[];
  media: MediaItem[];
  stats: {
    total: number;
    push: number;
    boo: number;
    arrow: number;
    score: number;
  };
  truncatedWarning?: string;
  requiresOver18?: boolean;
  /** True when the body contains ANSI block/box art, background-colored art, or wide aligned tables/boxscores suited for 80-column BBS board mode. */
  hasAnsiArt?: boolean;
  /** Comment system mode detected for this article (`legacy` PTT1 vs `nest` new comments). */
  commentMode?: 'legacy' | 'nest';
  /** Decoupled article rating summary (`%` voting system in `CONFIG_NEST`). */
  rating?: ArticleRatingInfo;
}

export const HOT_ARTICLES_BOARD = '__HOT__';

export type HotArticlesMode = 'all' | 'favorites';

export type HotTimeWindow = '6h' | '24h' | '72h';

export interface HotArticleItem extends ArticleSummary {
  /** Unix epoch seconds extracted from article id (M.<ts>.A.<hex>) */
  createdAt: number;
  /** Hours since creation at ranking time */
  ageHours: number;
  /** Computed time-decayed hotness score (higher = hotter) */
  hotScore: number;
  /** Optional board online user count for context */
  boardNuser?: number;
}

export interface HotArticlesResponse {
  mode: HotArticlesMode;
  articles: HotArticleItem[];
  scannedBoards: string[];
  skippedOver18Boards: string[];
  failedBoards: string[];
  updatedAt: number;
}

export type BbsAuthStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected_guest'
  | 'logging_in'
  | 'needs_kick_confirm'
  | 'needs_2fa'
  | 'logged_in'
  | 'busy'
  | 'error';

export type PushType = 'push' | 'boo' | 'arrow';

export interface MailSummary {
  index: number;
  date: string;
  author: string;
  title: string;
  isUnread: boolean;
  isReplied: boolean;
  isMarked: boolean;
  isReply: boolean;
}

export interface MailDetail {
  index: number;
  author: string;
  authorId: string;
  title: string;
  date: string;
  lines: string[];
  /** ANSI-styled & link-tokenized mail body lines matching `ArticleLine` semantics. */
  richLines?: ArticleLine[];
  /** True when the mail exceeded the pager safety cap and trailing lines may be omitted. */
  truncated?: boolean;
}

export interface FavoriteBoardItem {
  kind: 'board';
  board: string;
  pttIndex?: number;
}

export interface FavoriteFolderItem {
  kind: 'folder';
  /** Clean folder display title (stripped of leading 目錄 / Σ markers) */
  title: string;
  pttIndex?: number;
  items: FavoriteTreeNode[];
}

export interface FavoriteSeparatorItem {
  kind: 'separator';
  pttIndex?: number;
}

export type FavoriteTreeNode = FavoriteBoardItem | FavoriteFolderItem | FavoriteSeparatorItem;

/**
 * Depth-first traversal collecting deduplicated case-insensitive board names
 * in exact appearance order.
 */
export function flattenFavoriteBoards(nodes: readonly FavoriteTreeNode[]): string[] {
  if (!Array.isArray(nodes)) return [];
  const boards: string[] = [];
  const seen = new Set<string>();
  const walk = (list: readonly FavoriteTreeNode[]): void => {
    if (!Array.isArray(list)) return;
    for (const node of list) {
      if (!node || typeof node !== 'object') continue;
      if (node.kind === 'board') {
        const board = typeof node.board === 'string' ? node.board.trim() : '';
        if (!board) continue;
        const lower = board.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          boards.push(board);
        }
      } else if (node.kind === 'folder' && Array.isArray(node.items)) {
        walk(node.items);
      }
    }
  };
  walk(nodes);
  return boards;
}

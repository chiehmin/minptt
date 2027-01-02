import type {
  BbsAccountState,
  BbsSessionSnapshot,
  BbsSnapshot,
  PttBbsSession,
} from '../bbs/session';
import type { fetchHotArticles } from '../api/hotFeed';
import type {
  fetchArticleDetail,
  fetchBoardClass,
  fetchBoardPage,
  fetchHotBoards,
  pollArticlePushesOnce,
} from '../api/pttApi';

export type { BbsAccountState, BbsSessionSnapshot, BbsSnapshot };

/**
 * Capability flags advertised by the active backend implementation.
 * Aligned with GitHub Issue #53 so a future BoF / Lemmy API v3 backend can
 * coexist with (or gradually replace) the legacy HTTPS + 24x80 BBS hybrid.
 */
export interface BackendCapabilities {
  readonly backendId: 'ptt-legacy-hybrid' | 'ptt-bof-v3';
  readonly supportsNativeHttpReads: boolean;
  readonly supportsBbsWrites: boolean;
  readonly supportsNestComments: boolean;
  readonly supportsDecoupledRating: boolean;
  readonly supportsFavoriteFoldersRead: boolean;
  readonly supportsFavoriteFoldersWrite: boolean;
  readonly supportsMail: boolean;
  readonly supportsAccountUnreadSync: boolean;
  readonly supportsBofApi: boolean;
}

export type AuthPort = Pick<
  PttBbsSession,
  | 'getSnapshot'
  | 'subscribe'
  | 'getLastUsername'
  | 'getDdosBlockedUntil'
  | 'setAllowOver18'
  | 'refreshSavedAccounts'
  | 'handleAppResume'
  | 'tryDailyAutoLogin'
  | 'login'
  | 'disconnect'
  | 'cancelPendingAuth'
  | 'reconnectNow'
  | 'respondKickDuplicate'
  | 'submit2faCode'
  | 'loginSavedAccount'
  | 'switchAccount'
  | 'removeSavedAccount'
>;

export interface FeedPort {
  fetchHotBoards: typeof fetchHotBoards;
  fetchBoardClass: typeof fetchBoardClass;
  fetchHotArticles: typeof fetchHotArticles;
  fetchBoardPage: typeof fetchBoardPage;
}

export interface ArticlePort {
  fetchArticleDetail: typeof fetchArticleDetail;
  pollArticlePushesOnce: typeof pollArticlePushesOnce;
  fetchArticleTailPushes: PttBbsSession['fetchArticleTailPushes'];
}

export type InteractionPort = Pick<
  PttBbsSession,
  | 'getCachedBoardPushAttrs'
  | 'postArticle'
  | 'replyArticle'
  | 'editArticle'
  | 'deleteArticle'
  | 'pushArticle'
  | 'editMyComment'
  | 'deleteMyComment'
  | 'rateArticle'
  | 'fetchArticleRatingDetails'
>;

export type FavoritesPort = Pick<
  PttBbsSession,
  | 'getCachedFavorites'
  | 'getCachedFavoriteTree'
  | 'fetchFavoriteTree'
  | 'addFavoriteBoard'
  | 'removeFavoriteBoard'
  | 'moveFavoriteBoard'
  | 'addFavoriteSeparator'
  | 'removeFavoriteSeparator'
>;

export type MailPort = Pick<
  PttBbsSession,
  | 'getCachedMailList'
  | 'getCachedMailDetail'
  | 'markCachedMailRead'
  | 'fetchMailList'
  | 'fetchOlderMails'
  | 'fetchMailDetail'
  | 'sendMail'
  | 'deleteMail'
>;

export type BbsSessionFacade = AuthPort &
  InteractionPort &
  FavoritesPort &
  MailPort &
  Pick<PttBbsSession, 'fetchArticleTailPushes'>;

export interface MinPttBackend {
  readonly capabilities: BackendCapabilities;
  readonly auth: AuthPort;
  readonly feed: FeedPort;
  readonly article: ArticlePort;
  readonly interaction: InteractionPort;
  readonly favorites: FavoritesPort;
  readonly mail: MailPort;
}

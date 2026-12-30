import { fetchHotArticles } from '../api/hotFeed';
import {
  fetchArticleDetail,
  fetchBoardClass,
  fetchBoardPage,
  fetchHotBoards,
  pollArticlePushesOnce,
} from '../api/pttApi';
import { pttBbsSession } from './bbsSessionProxy';
import type { BackendCapabilities, MinPttBackend } from './types';

export { getLoadedBbsSession, loadBbsSession, pttBbsSession } from './bbsSessionProxy';
export { isAnonymousRequiredError, isEditPartialError } from './bbsErrors';
export type {
  ArticlePort,
  AuthPort,
  BackendCapabilities,
  BbsAccountState,
  BbsSessionFacade,
  BbsSessionSnapshot,
  BbsSnapshot,
  FavoritesPort,
  FeedPort,
  InteractionPort,
  MailPort,
  MinPttBackend,
} from './types';

export const PTT_LEGACY_HYBRID_CAPABILITIES: BackendCapabilities = {
  backendId: 'ptt-legacy-hybrid',
  supportsNativeHttpReads: true,
  supportsBbsWrites: true,
  supportsNestComments: true,
  supportsDecoupledRating: true,
  supportsFavoriteFoldersRead: true,
  supportsFavoriteFoldersWrite: false,
  supportsMail: true,
  supportsAccountUnreadSync: false,
  supportsBofApi: false,
};

/**
 * Unified backend facade wrapping stateless `www.ptt.cc` HTTPS reads and the
 * lazily-loaded `PttBbsSession` interactive engine behind the `#53` port contract.
 */
export const pttBackend: MinPttBackend = {
  capabilities: PTT_LEGACY_HYBRID_CAPABILITIES,
  auth: pttBbsSession,
  feed: {
    fetchHotBoards,
    fetchBoardClass,
    fetchHotArticles,
    fetchBoardPage,
  },
  article: {
    fetchArticleDetail,
    pollArticlePushesOnce,
    fetchArticleTailPushes: (...args) => pttBbsSession.fetchArticleTailPushes(...args),
  },
  interaction: pttBbsSession,
  favorites: pttBbsSession,
  mail: pttBbsSession,
};

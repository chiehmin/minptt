import type { PluginListenerHandle } from '@capacitor/core';
import {
  flattenFavoriteBoards,
  type ArticleRatingInfo,
  type BbsAuthStatus,
  type BoardPushAttrs,
  type FavoriteFolderItem,
  type FavoriteTreeNode,
  type MailDetail,
  type MailSummary,
  type MyCommentEntry,
  type PushItem,
  type PushType,
  type VoteDetailItem,
} from '../../shared/types';
import {
  aidToArticleId,
  calcClassicPushMaxBytes,
  CLASSIC_PUSH_MAX_BYTES,
  getBig5ByteLength,
  hasPushLineExceeding,
  isValidBoardName,
  splitPushText,
} from '../../shared/aid';
import { parseBbsTailLines } from '../../shared/bbsTailPushes';
import { NEST_COMMENT_MAX_ROWS, wrapCommentForNest } from '../../shared/nestComments';
import { LruTtlCache } from '../../shared/ttlCache';
import {
  clearAllDailyLoginState,
  clearDailyLoginUser,
  evaluateDailyAutoLogin,
  getLastBbsConnectedAt,
  readDailyLoginState,
  recordBbsLoginActivity,
  recordBbsLoginConnected,
  recordDailyAutoLoginAttempt,
} from '../lib/bbsDailyLogin';
import { normalizeCustomWsUrl } from '../lib/safeUrl';
import {
  base64ToBytes,
  bytesToBase64,
  isNativeApp,
  PttNative,
} from '../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';
import {
  mergePagerPageEntries,
  parseMailContent,
  parseMailListLines,
  parseMailListScreen,
  parseMailPagerFooter,
  stripMailAuthorNickname,
  type MailListScreenRow,
  type RawMailScreenLine,
} from './mailParser';
import {
  choosePushOptionKey,
  detectBbsRestriction,
  detectDeleteRejection,
  detectEditRejection,
  detectMailSendRejection,
  detectMailboxQuotaPrompt,
  detectPttLoginBlock,
  detectPushYesNoAbortPrompt,
  detectVeditBodyStartRow,
  extractBbsCooldownSeconds,
  extractClassicPushConfirmText,
  extractUnexpectedRow23Vmsg,
  extractVeditOriginBoundariesInBody,
  findLatestRegularBoardArticle,
  findReplyDestPromptLine,
  formatSanitizedLoginSnippet,
  formatScreenDebugSnippet,
  getBottomPromptText,
  getTopBottomPromptText,
  hasBoardConfigPostCommentMarker,
  hasBoardDirectoryListChrome,
  hasBoardListChrome,
  hasBoardListFooter,
  hasEmptyFavoritesMarker,
  hasMailListChrome,
  isAddFavoritePrompt,
  isAnonymousConfirmPrompt,
  isAnonymousIdPrompt,
  isArticleReaderScreen,
  isBoardConfigScreen,
  isBoardListScreen,
  isClassicPushConfirmTruncated,
  isDeleteConfirmPrompt,
  isDeleteMyCommentConfirmPrompt,
  isEditChoicePrompt,
  isEditTitleConfirmPrompt,
  isEditTitlePrompt,
  isEditorScreen,
  isFavoriteDeleteConfirmPrompt,
  isFavoritesArticleCountMode,
  isFavoritesScreen,
  isIncompleteClassicPushConfirm,
  isIncompleteDiamondVmsg,
  isIndependentRatingPrompt,
  isLegacyCompatVotePrompt,
  isLegacyPushTypePrompt,
  isMailComposePrompt,
  isMailDeleteConfirmPrompt,
  isMailInboxScreen,
  isMailReaderScreen,
  isMailSubmenuScreen,
  isMainMenuScreen,
  isModRemovalFormScreen,
  isModernUnfinishedEditRecoveryPrompt,
  isMoveFavoritePrompt,
  isMyCommentsListScreen,
  isNewCommentDiscardConfirmPrompt,
  isNewCommentMultilineEditorEmpty,
  isNewCommentMultilinePrompt,
  isNewCommentMultilineSubmitConfirmPrompt,
  isNewCommentSingleLineEditorEmpty,
  isNewCommentSingleLinePrompt,
  isNewCommentSingleLineSubmitConfirmPrompt,
  isPagerScreen,
  isPostCategoryPrompt,
  isPostFormScreen,
  isPostInfoOverlayScreen,
  isPostTitlePrompt,
  isPushConfirmPrompt,
  isPushOrCommentInputRow,
  isPushTextInputPrompt,
  isReplyAdoptTitlePrompt,
  isReplyDestPrompt,
  isReplyQuotePrompt,
  isTmpbufOverwritePrompt,
  isTmpbufSelectPrompt,
  isUnfinishedEditRecoveryPrompt,
  isVeditEofTilde,
  isVeditOriginBoundary,
  isVeditSaveMenuScreen,
  isVoteDetailsScreen,
  listRegularBoardArticles,
  parseAddFavoriteEcho,
  parseArticleInfoFromScreen,
  parseArticleViewerPageInfo,
  parseBoardPushAttrs,
  parseFavoritesScreen,
  parseMyCommentsScreen,
  parseMyCommentsScreenRows,
  parsePostInfoRating,
  parseVeditStatusPosition,
  parseVoteDetailsScreen,
  stripVeditAnsiEscapes,
  type ArticleViewerPageInfo,
  type FavoriteScreenEntry,
  type MailboxQuotaPrompt,
  type ParsedFavoritesScreen,
  type PttLoginBlockInfo,
} from './prompts';
import { encodeUtf8Bytes, PttStreamDecoder } from './protocol';
import { AnsiScreen } from './screen';

export type BbsAccountState = 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected';

export interface BbsSnapshot {
  status: BbsAuthStatus;
  /** True whenever the user has an active session (remains true while busy fetching mail/pushing) */
  isAuthenticated: boolean;
  /** True while an interactive BBS operation (mail, push, favorites sync) is running */
  isBusy: boolean;
  username: string | null;
  /** Persisted username (username ONLY — never password) when saved credentials are active */
  savedUsername: string | null;
  /** Active username if connected, otherwise savedUsername */
  effectiveUsername: string | null;
  /** Saved account usernames in native Keychain/Keystore (usernames ONLY — never passwords), MRU first */
  savedAccounts: string[];
  /** True while auto-reconnecting with saved credentials */
  isReconnecting: boolean;
  /** Unambiguous 4-state account & connection model */
  accountState: BbsAccountState;
  statusMessage: string;
  lastError: string | null;
  hasSavedCredentials: boolean;
  /** Epoch ms until which automatic background logins are blocked by DDoS cooldown or anti-storm guard */
  autoLoginBlockedUntil?: number | null;
  /** Epoch ms until which reconnects are blocked by a server-side PTT DDoS/BOT cooldown (excludes benign 3m auto-login guard) */
  ddosBlockedUntil?: number | null;
  /** Epoch ms of the most recent successful BBS login for `effectiveUsername` (persisted locally) */
  lastConnectedAt?: number | null;
  version: number;
}

export type BbsSessionSnapshot = BbsSnapshot;

export interface PublishArticleResult {
  aid?: string;
  articleId?: string;
}

export interface EditArticleTitleParams {
  board: string;
  aid: string;
  title: string;
}

export interface EditArticleBodyParams {
  board: string;
  aid: string;
  body: string;
  originalBody?: string;
}

export interface EditArticleParams {
  board: string;
  aid: string;
  title?: string;
  body?: string;
  originalBody?: string;
}

export interface EditPartialErrorDetails {
  bodyUpdated: boolean;
  titleUpdated: boolean;
  cause?: unknown;
}

export class EditPartialError extends Error {
  readonly bodyUpdated: boolean;
  readonly titleUpdated: boolean;
  override readonly cause?: unknown;

  constructor(message: string, details: EditPartialErrorDetails) {
    super(message);
    this.name = 'EditPartialError';
    this.bodyUpdated = details.bodyUpdated;
    this.titleUpdated = details.titleUpdated;
    this.cause = details.cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isEditPartialError(err: unknown): err is EditPartialError {
  return err instanceof EditPartialError;
}

export class AnonymousBoardRequiredError extends Error {
  constructor(
    message = '此看板為匿名板，為避免誤用真實 ID 已取消送出，請明確指定匿名設定後再試',
  ) {
    super(message);
    this.name = 'AnonymousBoardRequiredError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isAnonymousRequiredError(err: unknown): err is AnonymousBoardRequiredError {
  return (
    err instanceof AnonymousBoardRequiredError ||
    (err instanceof Error && err.name === 'AnonymousBoardRequiredError')
  );
}

export interface BbsEndpointConfig {
  wsUrl: string;
  origin: string;
}

export interface PttBbsSessionOptions {
  endpoint?: Partial<BbsEndpointConfig>;
}

export interface PushProgressInfo {
  sent: number;
  total: number;
  currentLine: number;
  cooldownSeconds?: number;
  cooldownRemainingSec?: number;
  phase?: 'sending' | 'cooldown';
  /** Active classic push chunk list (emitted when starting or re-splitting dynamically). */
  chunks?: readonly string[];
}

export interface PushArticleResult {
  mode: 'legacy' | 'nest';
  sentLines: string[];
  truncated: boolean;
}

export interface PushArticleOptions {
  signal?: AbortSignal;
  maxAutoCooldownSec?: number;
  maxLines?: number;
  /** Optional callback receiving structured result metadata while `pushArticle` continues returning `Promise<number>` for existing callers. */
  onResult?: (result: PushArticleResult) => void;
}

export interface MailRowExpectation {
  author?: string;
  title?: string;
}

export interface FetchArticleTailPushesResult {
  pushes: PushItem[];
  rawLines: string[];
  /** True when the 2-page tail window did not reach the top/overlap or the reader exited early. */
  hasGap: boolean;
}

export interface PushPartialErrorDetails {
  sentCount: number;
  totalCount: number;
  remainingText: string;
  /** Exact classic lines already committed before the failure/cancellation. */
  sentLines?: readonly string[];
  cooldownSeconds?: number;
  cancelled?: boolean;
}

export class PushPartialError extends Error {
  readonly sentCount: number;
  readonly totalCount: number;
  readonly remainingText: string;
  readonly sentLines?: readonly string[];
  readonly cooldownSeconds?: number;
  readonly cancelled?: boolean;

  constructor(message: string, details: PushPartialErrorDetails) {
    super(message);
    this.name = 'PushPartialError';
    this.sentCount = details.sentCount;
    this.totalCount = details.totalCount;
    this.remainingText = details.remainingText;
    if (details.sentLines) {
      this.sentLines = [...details.sentLines];
    }
    this.cooldownSeconds = details.cooldownSeconds;
    this.cancelled = details.cancelled;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const DEFAULT_CLASSIC_PUSH_MAX_LINES = 10;
const DEFAULT_MAX_AUTO_COOLDOWN_SEC = 30;
const CLASSIC_PUSH_INTER_LINE_PACING_MS = 350;
const CLASSIC_PUSH_COOLDOWN_MARGIN_MS = 400;
const NEST_VTEXTAREA_CHUNK_BYTES = 64;
const BOARD_CONFIG_PROBE_TIMEOUT_MS = 1_200;
const MAX_CACHED_BOARD_PUSH_ATTRS = 64;
const BOARD_PUSH_ATTRS_CACHE_TTL_MS = 30 * 60 * 1_000;
const NEST_VTEXTAREA_CHUNK_DELAY_MS = 30;
const NEST_VTEXTAREA_PRE_SUBMIT_DELAY_MS = 40;
const EDIT_COMMENT_CLEAR_WAIT_MS = 1_000;
const MAX_MAIL_DETAIL_PAGES = 24;
const MAX_MAIL_SUBJECT_BYTES = 64;
const MAIL_DETAIL_CACHE_TTL_MS = 10 * 60_000;
const PTT_MAIL_RECIPIENT_RE =
  /^(?:[A-Za-z][A-Za-z0-9_.-]{1,15}|[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/;

/**
 * Strips disallowed ASCII control characters (`\x00-\x08`, `\x0b-\x1f`, `\x7f`) from a single
 * BBS editor body line while preserving printable text and horizontal tabs.
 */
export function sanitizeBbsLine(line: string): string {
  return line.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/**
 * Normalizes a single-line BBS input (title, subject, category, recipient) by collapsing line
 * breaks into spaces, removing ASCII control characters (`\x00-\x09`, `\x0b-\x1f`, `\x7f`),
 * and trimming surrounding whitespace.
 */
export function sanitizeBbsSingleLine(value: string): string {
  return value
    .replace(/\r\n?|\n/g, ' ')
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
    .trim();
}

function normalizeMailAuthorId(raw: string): string {
  return stripMailAuthorNickname(raw).toLowerCase();
}

function normalizeMailTitleForCompare(raw: string): string {
  return raw
    .trim()
    .replace(/^[□◇●]\s*/, '')
    .replace(/^R:\s*/i, 'Re: ')
    .replace(/\s+/g, ' ');
}

function matchesMailExpectation(
  row: Pick<MailSummary, 'author' | 'title'>,
  expected?: MailRowExpectation,
): boolean {
  if (!expected) return true;
  if (expected.author !== undefined && expected.author.trim() !== '') {
    if (normalizeMailAuthorId(row.author) !== normalizeMailAuthorId(expected.author)) {
      return false;
    }
  }
  if (expected.title !== undefined && expected.title.trim() !== '') {
    if (
      normalizeMailTitleForCompare(row.title) !== normalizeMailTitleForCompare(expected.title)
    ) {
      return false;
    }
  }
  return true;
}

function matchesCachedMailDetail(detail: MailDetail, expected?: MailRowExpectation): boolean {
  if (!expected) return true;
  if (expected.author !== undefined && expected.author.trim() !== '') {
    if (
      normalizeMailAuthorId(detail.authorId || detail.author) !==
      normalizeMailAuthorId(expected.author)
    ) {
      return false;
    }
  }
  if (expected.title !== undefined && expected.title.trim() !== '') {
    const cachedTitle = normalizeMailTitleForCompare(detail.title);
    const expectedTitle = normalizeMailTitleForCompare(expected.title);
    if (
      cachedTitle !== expectedTitle &&
      !(expectedTitle.length > 0 && cachedTitle.startsWith(expectedTitle)) &&
      !(cachedTitle.length > 0 && expectedTitle.startsWith(cachedTitle))
    ) {
      return false;
    }
  }
  return true;
}

function maskMiddleScreenRows(lines: readonly string[]): string[] {
  return Array.from({ length: 24 }, (_, i) => (i <= 2 || i >= 21 ? (lines[i] ?? '') : ''));
}

type Listener = (snapshot: BbsSnapshot) => void;

const KEY_DOWN = '\x1b[B';
const KEY_LEFT = '\x1b[D';
const KEY_HOME = '\x1b[1~';
const KEY_INSERT = '\x1b[2~';
const KEY_ESC_INDENT = '\x1bI';
const KEY_PAGE_UP = '\x1b[5~';
const KEY_PAGE_DOWN = '\x1b[6~';
const KEY_CTRL_A = '\x01';
const KEY_CTRL_C = '\x03';
const KEY_CTRL_E = '\x05';
const KEY_CTRL_L = '\x0c';
const KEY_CTRL_P = '\x10';
const KEY_CTRL_X = '\x18';
const KEY_CTRL_Y = '\x19';
const MAX_EDIT_TITLE_BYTES = 64;
const MAX_EDIT_DELETE_LINES = 2_000;
const VEDIT_DELETE_BATCH_SIZE = 8;
const MAX_FAVORITES_PAGES = 30;
const MAX_FAV_FOLDER_DEPTH = 3;
const MAX_FAV_FOLDERS_SCAN = 16;

function cloneFavoriteTree(nodes: readonly FavoriteTreeNode[]): FavoriteTreeNode[] {
  return nodes.map((node) => {
    if (node.kind === 'folder') {
      return {
        kind: 'folder',
        title: node.title,
        ...(node.pttIndex !== undefined ? { pttIndex: node.pttIndex } : {}),
        items: cloneFavoriteTree(node.items),
      };
    }
    if (node.kind === 'separator') {
      return node.pttIndex !== undefined
        ? { kind: 'separator', pttIndex: node.pttIndex }
        : { kind: 'separator' };
    }
    return {
      kind: 'board',
      board: node.board,
      ...(node.pttIndex !== undefined ? { pttIndex: node.pttIndex } : {}),
    };
  });
}

function favoriteTreeContainsBoard(
  nodes: readonly FavoriteTreeNode[],
  targetLower: string,
): boolean {
  for (const node of nodes) {
    if (node.kind === 'board') {
      if (node.board.toLowerCase() === targetLower) return true;
    } else if (node.kind === 'folder') {
      if (favoriteTreeContainsBoard(node.items, targetLower)) return true;
    }
  }
  return false;
}

function hasBoardInFavoriteFolders(
  nodes: readonly FavoriteTreeNode[],
  targetLower: string,
): boolean {
  for (const node of nodes) {
    if (node.kind === 'folder' && favoriteTreeContainsBoard(node.items, targetLower)) {
      return true;
    }
  }
  return false;
}

function reconcileTopLevelFavoriteTreeBoards(
  tree: readonly FavoriteTreeNode[],
  canonicalTopBoards: readonly string[],
): FavoriteTreeNode[] {
  const nextTree: FavoriteTreeNode[] = [];
  let boardCursor = 0;

  for (const node of tree) {
    if (node.kind === 'folder' || node.kind === 'separator') {
      nextTree.push(cloneFavoriteTree([node])[0]);
    } else if (boardCursor < canonicalTopBoards.length) {
      nextTree.push({
        kind: 'board',
        board: canonicalTopBoards[boardCursor++],
      });
    }
  }

  while (boardCursor < canonicalTopBoards.length) {
    nextTree.push({
      kind: 'board',
      board: canonicalTopBoards[boardCursor++],
    });
  }

  return nextTree;
}

/**
 * Mirrors pttbbs `(M)移動位置` inside `cachedFavoriteTree` by splicing the moved top-level
 * board node from its old tree index to the destination board's tree index (e.g. moving `A`
 * past folder `F` to `B` in `[A, F, B]` yields `[F, B, A]`, rather than pinning `F` at index 1).
 */
function moveTopLevelFavoriteTreeBoard(
  tree: readonly FavoriteTreeNode[],
  prevTopBoards: readonly string[],
  nextTopBoards: readonly string[],
  movedBoard: string,
  destBoard: string,
): FavoriteTreeNode[] {
  const nextTree = reconcileTopLevelFavoriteTreeBoards(tree, prevTopBoards);
  const movedLower = movedBoard.toLowerCase();
  const destLower = destBoard.toLowerCase();
  const fromTreeIdx = nextTree.findIndex(
    (node) => node.kind === 'board' && node.board.toLowerCase() === movedLower,
  );
  const toTreeIdx = nextTree.findIndex(
    (node) => node.kind === 'board' && node.board.toLowerCase() === destLower,
  );
  if (fromTreeIdx >= 0 && toTreeIdx >= 0 && fromTreeIdx !== toTreeIdx) {
    const [movedNode] = nextTree.splice(fromTreeIdx, 1);
    nextTree.splice(toTreeIdx, 0, movedNode);
    return nextTree;
  }
  return reconcileTopLevelFavoriteTreeBoards(tree, nextTopBoards);
}

/**
 * Converts flat top-level PTT `orderedEntries` (boards, folders, separators) into a
 * `FavoriteTreeNode[]` while preserving previously fetched subfolder `items` matched by
 * folder title + ordinal so separator mutations never trigger redundant subfolder scans.
 */
function buildTopLevelFavoriteTreeFromEntries(
  orderedEntries: readonly FavoriteScreenEntry[],
  prevTree: readonly FavoriteTreeNode[] | null,
): FavoriteTreeNode[] {
  const prevFoldersByTitle = new Map<string, FavoriteTreeNode[][]>();
  if (prevTree) {
    for (const node of prevTree) {
      if (node.kind !== 'folder') continue;
      const list = prevFoldersByTitle.get(node.title) ?? [];
      list.push(cloneFavoriteTree(node.items));
      prevFoldersByTitle.set(node.title, list);
    }
  }
  const nodes: FavoriteTreeNode[] = [];
  for (const entry of orderedEntries) {
    const pttIndex = nodes.length + 1;
    if (entry.kind === 'board' && entry.board) {
      nodes.push({ kind: 'board', board: entry.board, pttIndex });
    } else if (entry.kind === 'folder') {
      const title = entry.folderTitle || '我的最愛目錄';
      const queued = prevFoldersByTitle.get(title);
      const items = queued && queued.length > 0 ? queued.shift()! : [];
      nodes.push({ kind: 'folder', title, pttIndex, items });
    } else if (entry.kind === 'separator') {
      nodes.push({ kind: 'separator', pttIndex });
    }
  }
  return nodes;
}

function reindexTopLevelFavoriteTree(nodes: readonly FavoriteTreeNode[]): FavoriteTreeNode[] {
  return nodes.map((node, idx) => ({ ...cloneFavoriteTree([node])[0], pttIndex: idx + 1 }));
}

function findNeighborFavoriteBoards(
  entries: readonly FavoriteScreenEntry[],
  index: number,
): { prevBoard: string | null; nextBoard: string | null } {
  let prevBoard: string | null = null;
  for (let i = index - 1; i >= 0; i--) {
    if (entries[i].kind === 'board' && entries[i].board) {
      prevBoard = entries[i].board;
      break;
    }
  }
  let nextBoard: string | null = null;
  for (let i = index + 1; i < entries.length; i++) {
    if (entries[i].kind === 'board' && entries[i].board) {
      nextBoard = entries[i].board;
      break;
    }
  }
  return { prevBoard, nextBoard };
}
const TELNET_NOP = new Uint8Array([255, 241]);
const PTT_DIRECT_WSS = 'wss://ws.ptt.cc/bbs';
const PTT_REQUIRED_ORIGIN = 'https://term.ptt.cc';
const LAST_USER_STORAGE_KEY = 'minptt_last_username';
const SAVED_USER_STORAGE_KEY = 'minptt_bbs_saved_user';
const SAVED_ACCOUNTS_STORAGE_KEY = 'minptt_bbs_saved_accounts';
const LEGACY_LOGIN_COOLDOWN_STORAGE_KEY = 'minptt_bbs_login_cooldown';
const LOGIN_COOLDOWN_STORAGE_KEY = 'minptt_bbs_login_cooldown_v2';
export const AUTO_LOGIN_GUARD_STORAGE_KEY = 'minptt_bbs_autologin_guard_v1';
export const AUTO_LOGIN_MIN_INTERVAL_MS = 3 * 60 * 1000;
export const AUTO_LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const AUTO_LOGIN_MAX_PER_WINDOW = 3;
export const AUTO_LOGIN_FAILURE_BACKOFF_MS = [30_000, 120_000, 300_000, 900_000] as const;
const STANDBY_STATUS_MESSAGE = '待命中 · 操作時自動連線';
const SILENT_BACKGROUND_PAUSE_ERROR = '背景執行已暫停自動連線';
const MAX_SAVED_ACCOUNTS = 20;
const MAX_CACHED_MAIL_DETAILS = 50;
const KEEPALIVE_INTERVAL_MS = 120_000;
const DDOS_HARD_GUARD_MS = 60_000;
const MAX_PERSISTED_COOLDOWN_MS = 14 * 24 * 60 * 60_000;

interface LoginBlockState {
  until: number;
  hardGuardUntil: number;
  reason: string;
  kind: PttLoginBlockInfo['kind'];
}

export interface AutoLoginGuardEntry {
  /** Epoch ms timestamps of recent login attempts inside AUTO_LOGIN_WINDOW_MS */
  attemptTimestamps: number[];
  /** Epoch ms of the most recent successful automatic/background login */
  lastAutoAttemptAt: number;
  /** Consecutive failed login attempts; resets to 0 on successful authentication */
  consecutiveFailures: number;
  /** Epoch ms until which automatic logins are blocked by exponential failure backoff */
  backoffUntil: number;
}

export type AutoLoginBlockReason =
  | 'ddos_cooldown'
  | 'failure_backoff'
  | 'min_interval'
  | 'window_cap';

export interface AutoLoginGuardCheck {
  allowed: boolean;
  blockedUntil: number;
  reason: AutoLoginBlockReason | null;
}

const MAX_FAILURE_BACKOFF_MS =
  AUTO_LOGIN_FAILURE_BACKOFF_MS[AUTO_LOGIN_FAILURE_BACKOFF_MS.length - 1];

export function evaluateAutoLoginGuard(
  entry: AutoLoginGuardEntry | null | undefined,
  now = Date.now(),
): AutoLoginGuardCheck {
  if (!entry) {
    return { allowed: true, blockedUntil: 0, reason: null };
  }

  const recentAttempts = entry.attemptTimestamps
    .filter((ts) => Number.isFinite(ts) && ts <= now && now - ts < AUTO_LOGIN_WINDOW_MS)
    .sort((a, b) => a - b);

  const backoffBlockedUntil =
    Number.isFinite(entry.backoffUntil) && entry.backoffUntil > now ? entry.backoffUntil : 0;

  const minIntervalBlockedUntil =
    Number.isFinite(entry.lastAutoAttemptAt) &&
    entry.lastAutoAttemptAt > 0 &&
    entry.lastAutoAttemptAt <= now &&
    now - entry.lastAutoAttemptAt < AUTO_LOGIN_MIN_INTERVAL_MS
      ? entry.lastAutoAttemptAt + AUTO_LOGIN_MIN_INTERVAL_MS
      : 0;

  const windowBlockedUntil =
    recentAttempts.length >= AUTO_LOGIN_MAX_PER_WINDOW
      ? recentAttempts[recentAttempts.length - AUTO_LOGIN_MAX_PER_WINDOW] + AUTO_LOGIN_WINDOW_MS
      : 0;

  let blockedUntil = 0;
  let reason: AutoLoginBlockReason | null = null;
  if (backoffBlockedUntil > blockedUntil) {
    blockedUntil = backoffBlockedUntil;
    reason = 'failure_backoff';
  }
  if (minIntervalBlockedUntil > blockedUntil) {
    blockedUntil = minIntervalBlockedUntil;
    reason = 'min_interval';
  }
  if (windowBlockedUntil > blockedUntil) {
    blockedUntil = windowBlockedUntil;
    reason = 'window_cap';
  }

  return blockedUntil > now
    ? { allowed: false, blockedUntil, reason }
    : { allowed: true, blockedUntil: 0, reason: null };
}

export class PttBbsSession {
  private ws: WebSocket | null = null;
  private nativeConnected = false;
  private nativeConnId = 0;
  private nativeHandles: PluginListenerHandle[] = [];
  private pendingListenerCleanup: Promise<void> = Promise.resolve();
  private screen = new AnsiScreen();
  private decoder: PttStreamDecoder;
  private status: BbsAuthStatus = 'disconnected';
  private authenticated = false;
  private username: string | null = null;
  private savedUsername: string | null = null;
  private savedAccounts: string[] = [];
  private statusMessage = '尚未連線至 PTT';
  private lastError: string | null = null;
  private lastErrorOwner: string | null = null;
  private hasSavedCredentials = false;
  private autoLoginSuppressed = false;
  private autoLoginSilent = true;
  private autoLoginIsForeground: (() => boolean) | null = null;
  private pendingRemoveCount = 0;
  private autoLoginGuards = new Map<string, AutoLoginGuardEntry>();
  private loginBlocks = new Map<string, LoginBlockState>();
  private authEpoch = 0;
  private savedCredsLoadEpoch = 0;
  private disconnectSeq = 0;
  private sessionAbortController = new AbortController();
  private allowOver18 = true;
  private recentlyPublishedAids = new Map<string, number>();
  private pendingRememberCreds: { username: string; password: string; remember: boolean } | null =
    null;
  private version = 0;
  private cachedSnapshot: BbsSnapshot | null = null;
  private screenRevision = 0;
  private listeners = new Set<Listener>();
  private screenWaiters: Array<{
    onUpdate: () => void;
    onAbort: (err: Error) => void;
  }> = [];
  private pendingConnectReject: ((err: Error) => void) | null = null;
  private opLock = false;
  private activeOpToken: symbol | null = null;
  private opQueue: Promise<void> = Promise.resolve();
  private inFlightMailLists = new Map<number, Promise<MailSummary[]>>();
  private inFlightFavoriteTree: Promise<{ boards: string[]; tree: FavoriteTreeNode[] }> | null =
    null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private autoLoginPromise: Promise<boolean> | null = null;
  private activeLoginPromise: Promise<void> | null = null;
  private activeLoginUser: string | null = null;

  // In-memory favorites cache (cleared on logout/disconnect/account switch)
  private cachedFavorites: string[] | null = null;
  private cachedFavoriteTree: FavoriteTreeNode[] | null = null;
  private cachedFavoritesOwner: string | null = null;

  // In-memory mail cache so switching tabs or reopening a mail is 0ms instant
  private cachedMailList: MailSummary[] = [];
  private cachedMailUpdatedAt = 0;
  private cachedMailDetails = new LruTtlCache<number, MailDetail>({
    maxEntries: MAX_CACHED_MAIL_DETAILS,
    defaultTtlMs: MAIL_DETAIL_CACHE_TTL_MS,
  });
  private cachedMailOwner: string | null = null;
  // In-memory per-board classic push width flags (cleared on disconnect/transport reset/endpoint change)
  private cachedBoardPushAttrs = new LruTtlCache<string, BoardPushAttrs | 'unsupported'>({
    maxEntries: MAX_CACHED_BOARD_PUSH_ATTRS,
    defaultTtlMs: BOARD_PUSH_ATTRS_CACHE_TTL_MS,
  });
  private endpoint: BbsEndpointConfig = {
    wsUrl: PTT_DIRECT_WSS,
    origin: PTT_REQUIRED_ORIGIN,
  };

  constructor(options?: PttBbsSessionOptions) {
    if (options?.endpoint) {
      this.setEndpoint(options.endpoint);
    }
    this.decoder = new PttStreamDecoder({
      onSendRaw: (bytes) => this.sendBytes(bytes),
    });
    if (isNativeApp()) {
      const hydratedAccounts = this.readSavedAccounts();
      const hydrated = this.readSavedUsername();
      if (hydrated) {
        this.savedUsername = hydrated;
        this.hasSavedCredentials = true;
        this.statusMessage = STANDBY_STATUS_MESSAGE;
        if (!hydratedAccounts.some((u) => this.isSameUser(u, hydrated))) {
          this.savedAccounts = [hydrated, ...hydratedAccounts].slice(0, MAX_SAVED_ACCOUNTS);
        } else {
          this.savedAccounts = hydratedAccounts;
        }
      } else {
        this.savedAccounts = hydratedAccounts;
      }
    }
    this.hydratePersistedLoginCooldown();
    this.hydratePersistedAutoLoginGuard();
  }

  private normalizeUserKey(username: string | null | undefined): string | null {
    const norm = username?.trim().replace(/,$/, '').toLowerCase() || '';
    return norm || null;
  }

  private hydratePersistedLoginCooldown(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      // Discard legacy v0.3.13 un-scoped single-slot cooldown so it can never poison another account.
      window.localStorage.removeItem(LEGACY_LOGIN_COOLDOWN_STORAGE_KEY);

      const raw = window.localStorage.getItem(LOGIN_COOLDOWN_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        window.localStorage.removeItem(LOGIN_COOLDOWN_STORAGE_KEY);
        return;
      }

      const now = Date.now();
      let dirty = false;
      for (const [rawKey, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
        const userKey = this.normalizeUserKey(rawKey);
        if (!userKey || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
          dirty = true;
          continue;
        }
        const entry = rawEntry as Partial<LoginBlockState>;
        if (
          typeof entry.until === 'number' &&
          Number.isFinite(entry.until) &&
          entry.until > now &&
          typeof entry.reason === 'string' &&
          entry.reason.trim()
        ) {
          const clampedUntil = Math.min(entry.until, now + MAX_PERSISTED_COOLDOWN_MS);
          const clampedHardGuard =
            typeof entry.hardGuardUntil === 'number' && Number.isFinite(entry.hardGuardUntil)
              ? Math.min(entry.hardGuardUntil, now + DDOS_HARD_GUARD_MS)
              : 0;
          this.loginBlocks.set(userKey, {
            until: clampedUntil,
            hardGuardUntil: clampedHardGuard,
            reason: entry.reason,
            kind: entry.kind ?? 'ddos_bot',
          });
          if (
            userKey !== rawKey ||
            clampedUntil !== entry.until ||
            clampedHardGuard !== (entry.hardGuardUntil ?? 0)
          ) {
            dirty = true;
          }
        } else {
          dirty = true;
        }
      }

      if (this.loginBlocks.size === 0) {
        window.localStorage.removeItem(LOGIN_COOLDOWN_STORAGE_KEY);
      } else if (dirty) {
        this.persistLoginCooldowns();
      }
    } catch {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(LOGIN_COOLDOWN_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  private persistLoginCooldowns(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const now = Date.now();
      const persisted: Record<string, LoginBlockState> = {};
      for (const [userKey, block] of this.loginBlocks.entries()) {
        if (block.until <= now) {
          this.loginBlocks.delete(userKey);
          continue;
        }
        if (block.kind === 'ddos_bot') {
          persisted[userKey] = block;
        }
      }
      if (Object.keys(persisted).length > 0) {
        window.localStorage.setItem(LOGIN_COOLDOWN_STORAGE_KEY, JSON.stringify(persisted));
      } else {
        window.localStorage.removeItem(LOGIN_COOLDOWN_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  private hydratePersistedAutoLoginGuard(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(AUTO_LOGIN_GUARD_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        window.localStorage.removeItem(AUTO_LOGIN_GUARD_STORAGE_KEY);
        return;
      }

      const now = Date.now();
      let dirty = false;
      for (const [rawKey, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
        const userKey = this.normalizeUserKey(rawKey);
        if (!userKey || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
          dirty = true;
          continue;
        }
        const rec = rawEntry as Partial<AutoLoginGuardEntry>;
        const rawAttempts = Array.isArray(rec.attemptTimestamps) ? rec.attemptTimestamps : [];
        const attemptTimestamps = rawAttempts
          .filter(
            (ts): ts is number =>
              typeof ts === 'number' &&
              Number.isFinite(ts) &&
              ts <= now &&
              now - ts < AUTO_LOGIN_WINDOW_MS,
          )
          .sort((a, b) => a - b)
          .slice(-Math.max(AUTO_LOGIN_MAX_PER_WINDOW + 4, 10));

        const lastAutoAttemptAt =
          typeof rec.lastAutoAttemptAt === 'number' &&
          Number.isFinite(rec.lastAutoAttemptAt) &&
          rec.lastAutoAttemptAt > 0 &&
          rec.lastAutoAttemptAt <= now &&
          now - rec.lastAutoAttemptAt < AUTO_LOGIN_MIN_INTERVAL_MS
            ? rec.lastAutoAttemptAt
            : 0;

        const consecutiveFailures =
          typeof rec.consecutiveFailures === 'number' &&
          Number.isFinite(rec.consecutiveFailures) &&
          rec.consecutiveFailures > 0
            ? Math.min(Math.floor(rec.consecutiveFailures), AUTO_LOGIN_FAILURE_BACKOFF_MS.length)
            : 0;

        const backoffUntil =
          typeof rec.backoffUntil === 'number' &&
          Number.isFinite(rec.backoffUntil) &&
          rec.backoffUntil > now
            ? Math.min(rec.backoffUntil, now + MAX_FAILURE_BACKOFF_MS)
            : 0;

        if (
          attemptTimestamps.length === 0 &&
          lastAutoAttemptAt === 0 &&
          consecutiveFailures === 0 &&
          backoffUntil === 0
        ) {
          dirty = true;
          continue;
        }

        this.autoLoginGuards.set(userKey, {
          attemptTimestamps,
          lastAutoAttemptAt,
          consecutiveFailures,
          backoffUntil,
        });
        if (
          userKey !== rawKey ||
          attemptTimestamps.length !== rawAttempts.length ||
          lastAutoAttemptAt !== (rec.lastAutoAttemptAt ?? 0) ||
          consecutiveFailures !== (rec.consecutiveFailures ?? 0) ||
          backoffUntil !== (rec.backoffUntil ?? 0)
        ) {
          dirty = true;
        }
      }

      if (this.autoLoginGuards.size === 0) {
        window.localStorage.removeItem(AUTO_LOGIN_GUARD_STORAGE_KEY);
      } else if (dirty) {
        this.persistAutoLoginGuards();
      }
    } catch {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(AUTO_LOGIN_GUARD_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  private persistAutoLoginGuards(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const now = Date.now();
      const persisted: Record<string, AutoLoginGuardEntry> = {};
      for (const [userKey, entry] of this.autoLoginGuards.entries()) {
        const recentAttempts = entry.attemptTimestamps
          .filter((ts) => Number.isFinite(ts) && ts <= now && now - ts < AUTO_LOGIN_WINDOW_MS)
          .sort((a, b) => a - b)
          .slice(-Math.max(AUTO_LOGIN_MAX_PER_WINDOW + 4, 10));
        const lastAutoAttemptAt =
          entry.lastAutoAttemptAt > 0 &&
          entry.lastAutoAttemptAt <= now &&
          now - entry.lastAutoAttemptAt < AUTO_LOGIN_MIN_INTERVAL_MS
            ? entry.lastAutoAttemptAt
            : 0;
        const backoffUntil = entry.backoffUntil > now ? entry.backoffUntil : 0;
        const consecutiveFailures = Math.max(0, Math.floor(entry.consecutiveFailures));

        if (
          recentAttempts.length === 0 &&
          lastAutoAttemptAt === 0 &&
          consecutiveFailures === 0 &&
          backoffUntil === 0
        ) {
          this.autoLoginGuards.delete(userKey);
          continue;
        }
        const normalized: AutoLoginGuardEntry = {
          attemptTimestamps: recentAttempts,
          lastAutoAttemptAt,
          consecutiveFailures,
          backoffUntil,
        };
        this.autoLoginGuards.set(userKey, normalized);
        persisted[userKey] = normalized;
      }
      if (Object.keys(persisted).length > 0) {
        window.localStorage.setItem(AUTO_LOGIN_GUARD_STORAGE_KEY, JSON.stringify(persisted));
      } else {
        window.localStorage.removeItem(AUTO_LOGIN_GUARD_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  private getOrCreateAutoLoginGuard(userKey: string): AutoLoginGuardEntry {
    let entry = this.autoLoginGuards.get(userKey);
    if (!entry) {
      entry = {
        attemptTimestamps: [],
        lastAutoAttemptAt: 0,
        consecutiveFailures: 0,
        backoffUntil: 0,
      };
      this.autoLoginGuards.set(userKey, entry);
    }
    return entry;
  }

  private recordLoginAttempt(targetUsername: string | null | undefined, now = Date.now()): void {
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return;
    const entry = this.getOrCreateAutoLoginGuard(userKey);
    const pruned = entry.attemptTimestamps.filter(
      (ts) => Number.isFinite(ts) && ts <= now && now - ts < AUTO_LOGIN_WINDOW_MS,
    );
    pruned.push(now);
    entry.attemptTimestamps = pruned.slice(-Math.max(AUTO_LOGIN_MAX_PER_WINDOW + 4, 10));
    this.persistAutoLoginGuards();
    recordBbsLoginActivity(targetUsername, now);
  }

  private recordLoginSuccess(
    targetUsername: string | null | undefined,
    isSilentAutoLogin: boolean,
    now = Date.now(),
  ): void {
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return;
    const entry = this.getOrCreateAutoLoginGuard(userKey);
    entry.consecutiveFailures = 0;
    entry.backoffUntil = 0;
    if (isSilentAutoLogin) {
      entry.lastAutoAttemptAt = now;
    }
    this.persistAutoLoginGuards();
    recordBbsLoginConnected(targetUsername, now);
  }

  private recordLoginFailure(targetUsername: string | null | undefined, now = Date.now()): void {
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return;
    const entry = this.getOrCreateAutoLoginGuard(userKey);
    const nextFailures = Math.min(
      entry.consecutiveFailures + 1,
      AUTO_LOGIN_FAILURE_BACKOFF_MS.length,
    );
    const backoffMs =
      AUTO_LOGIN_FAILURE_BACKOFF_MS[
        Math.min(nextFailures - 1, AUTO_LOGIN_FAILURE_BACKOFF_MS.length - 1)
      ];
    entry.consecutiveFailures = nextFailures;
    entry.backoffUntil = Math.max(entry.backoffUntil, now + backoffMs);
    this.persistAutoLoginGuards();
  }

  private clearAutoLoginGuard(targetUsername?: string | null): void {
    if (targetUsername === undefined) {
      if (this.autoLoginGuards.size > 0) {
        this.autoLoginGuards.clear();
        this.persistAutoLoginGuards();
      }
      return;
    }
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return;
    if (this.autoLoginGuards.delete(userKey)) {
      this.persistAutoLoginGuards();
    }
  }

  getAutoLoginGuardState(username?: string | null): AutoLoginGuardEntry {
    const userKey = this.normalizeUserKey(username !== undefined ? username : this.getEffectiveUser());
    const entry = userKey ? this.autoLoginGuards.get(userKey) : undefined;
    if (!entry) {
      return {
        attemptTimestamps: [],
        lastAutoAttemptAt: 0,
        consecutiveFailures: 0,
        backoffUntil: 0,
      };
    }
    return {
      attemptTimestamps: [...entry.attemptTimestamps],
      lastAutoAttemptAt: entry.lastAutoAttemptAt,
      consecutiveFailures: entry.consecutiveFailures,
      backoffUntil: entry.backoffUntil,
    };
  }

  getAutoLoginBlockedUntil(username?: string | null, now = Date.now()): number | null {
    const target = username !== undefined ? username : this.getEffectiveUser();
    const userKey = this.normalizeUserKey(target);
    if (!userKey) return null;
    const block = this.getActiveLoginBlock(userKey, now);
    const guardCheck = evaluateAutoLoginGuard(this.autoLoginGuards.get(userKey), now);
    const until = Math.max(block?.until ?? 0, guardCheck.blockedUntil);
    return until > now ? until : null;
  }

  getDdosBlockedUntil(username?: string | null, now = Date.now()): number | null {
    const target = username !== undefined ? username : this.getEffectiveUser();
    const userKey = this.normalizeUserKey(target);
    if (!userKey) return null;
    const block = this.getActiveLoginBlock(userKey, now);
    return block && block.kind === 'ddos_bot' && block.until > now ? block.until : null;
  }

  private getActiveLoginBlock(
    targetUsername: string | null | undefined,
    now = Date.now(),
  ): LoginBlockState | null {
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return null;
    const block = this.loginBlocks.get(userKey);
    if (!block) return null;
    if (now >= block.until) {
      this.loginBlocks.delete(userKey);
      this.persistLoginCooldowns();
      return null;
    }
    return block;
  }

  private assertNotInDdosHardGuard(targetUsername: string, now = Date.now()): void {
    const block = this.getActiveLoginBlock(targetUsername, now);
    if (!block || block.hardGuardUntil <= now) return;
    const remainingSec = Math.max(1, Math.ceil((block.hardGuardUntil - now) / 1_000));
    const msg = `PTT 防護系統暫停連線，為避免延長限制，請等待 ${remainingSec} 秒後再手動重試`;
    const isForeign =
      (this.authenticated &&
        Boolean(this.username) &&
        !this.isSameUser(this.username, targetUsername)) ||
      (this.hasSavedCredentials &&
        Boolean(this.savedUsername) &&
        !this.isSameUser(this.savedUsername, targetUsername));
    if (!isForeign) {
      this.setStatus('error', 'PTT 暫時限制連線', msg, targetUsername);
    }
    throw new Error(msg);
  }

  private assertNotInDdosCooldown(targetUsername: string, now = Date.now()): void {
    this.assertNotInDdosHardGuard(targetUsername, now);
    const block = this.getActiveLoginBlock(targetUsername, now);
    if (!block || (block.kind !== 'ddos_bot' && block.kind !== 'rate_limit') || block.until <= now) {
      return;
    }
    const msg =
      block.reason ||
      'PTT 防護系統偵測到頻繁連線而暫停登入，已暫停自動重連以避免延長限制，請稍後再試';
    const isForeign =
      (this.authenticated &&
        Boolean(this.username) &&
        !this.isSameUser(this.username, targetUsername)) ||
      (this.hasSavedCredentials &&
        Boolean(this.savedUsername) &&
        !this.isSameUser(this.savedUsername, targetUsername));
    if (!isForeign) {
      this.setStatus('error', 'PTT 暫時限制連線', msg, targetUsername);
    }
    throw new Error(msg);
  }

  private async settleDdosLoginBlock(
    block: PttLoginBlockInfo,
    epoch: number,
  ): Promise<PttLoginBlockInfo> {
    if (
      block.kind !== 'ddos_bot' ||
      block.message.includes('後恢復') ||
      !this.isTransportOpen()
    ) {
      return block;
    }
    try {
      const settled = await this.waitForCondition(
        (t) => t.replace(/\r?\n/g, '').includes('後恢復'),
        300,
      );
      this.assertAuthEpoch(epoch);
      return detectPttLoginBlock(settled) ?? block;
    } catch {
      this.assertAuthEpoch(epoch);
      return detectPttLoginBlock(this.screen.getPlainText()) ?? block;
    }
  }

  private recordLoginBlockCooldown(
    block: PttLoginBlockInfo,
    targetUsername?: string | null,
  ): void {
    const now = Date.now();
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return;
    const existing = this.loginBlocks.get(userKey);
    const candidateUntil = now + block.cooldownMs;
    const keepExistingDdos =
      existing !== undefined && existing.kind === 'ddos_bot' && existing.until > candidateUntil;
    const nextUntil = Math.max(existing?.until ?? 0, candidateUntil);
    const nextHardGuardUntil =
      block.kind === 'ddos_bot'
        ? Math.max(
            existing?.hardGuardUntil ?? 0,
            now + Math.min(DDOS_HARD_GUARD_MS, block.cooldownMs),
          )
        : (existing?.hardGuardUntil ?? 0);
    this.loginBlocks.set(userKey, {
      until: nextUntil,
      hardGuardUntil: nextHardGuardUntil,
      reason: keepExistingDdos ? existing.reason : block.message,
      kind: keepExistingDdos ? existing.kind : block.kind,
    });
    if (block.kind === 'ddos_bot') {
      this.persistLoginCooldowns();
    }
  }

  private clearLoginCooldown(targetUsername?: string | null): void {
    if (targetUsername === undefined) {
      this.loginBlocks.clear();
      this.persistLoginCooldowns();
      return;
    }
    const userKey = this.normalizeUserKey(targetUsername);
    if (!userKey) return;
    const hadBlock = this.loginBlocks.delete(userKey);
    if (hadBlock) {
      this.persistLoginCooldowns();
    }
  }

  private normalizeSavedAccounts(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const clean = item.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(clean);
      if (out.length >= MAX_SAVED_ACCOUNTS) break;
    }
    return out;
  }

  private readSavedAccounts(): string[] {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return [];
      const raw = window.localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
      if (!raw) return [];
      return this.normalizeSavedAccounts(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  private persistSavedAccounts(accounts: string[]): boolean {
    const normalized = this.normalizeSavedAccounts(accounts);
    const changed =
      normalized.length !== this.savedAccounts.length ||
      normalized.some((u, idx) => u !== this.savedAccounts[idx]);
    this.savedAccounts = normalized;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        if (normalized.length > 0) {
          window.localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify(normalized));
        } else {
          window.localStorage.removeItem(SAVED_ACCOUNTS_STORAGE_KEY);
        }
      }
    } catch {
      // ignore storage errors
    }
    return changed;
  }

  private upsertSavedAccountLocal(username: string): boolean {
    const clean = username.trim();
    if (!clean) return false;
    const lower = clean.toLowerCase();
    const next = [
      clean,
      ...this.savedAccounts.filter((u) => u.toLowerCase() !== lower),
    ].slice(0, MAX_SAVED_ACCOUNTS);
    return this.persistSavedAccounts(next);
  }

  private removeSavedAccountLocal(username: string): boolean {
    const clean = username.trim();
    if (!clean) return false;
    const lower = clean.toLowerCase();
    const next = this.savedAccounts.filter((u) => u.toLowerCase() !== lower);
    return this.persistSavedAccounts(next);
  }

  private readSavedUsername(): string | null {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null;
      const raw = window.localStorage.getItem(SAVED_USER_STORAGE_KEY);
      const trimmed = raw?.trim() || '';
      return trimmed || null;
    } catch {
      return null;
    }
  }

  private persistSavedUsername(username: string | null): void {
    const clean = username?.trim() || null;
    this.savedUsername = clean;
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      if (clean) {
        window.localStorage.setItem(SAVED_USER_STORAGE_KEY, clean);
      } else {
        window.localStorage.removeItem(SAVED_USER_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  getSnapshot(): BbsSnapshot {
    const now = Date.now();
    const cachedBlockedUntil = this.cachedSnapshot?.autoLoginBlockedUntil ?? null;
    const cachedDdosBlockedUntil = this.cachedSnapshot?.ddosBlockedUntil ?? null;
    if (
      this.cachedSnapshot &&
      this.cachedSnapshot.version === this.version &&
      (cachedBlockedUntil === null || cachedBlockedUntil > now) &&
      (cachedDdosBlockedUntil === null || cachedDdosBlockedUntil > now)
    ) {
      return this.cachedSnapshot;
    }
    const isReconnecting =
      this.hasSavedCredentials &&
      !this.authenticated &&
      (this.status === 'connecting' ||
        this.status === 'logging_in' ||
        this.autoLoginPromise !== null ||
        (this.status === 'connected_guest' && this.activeLoginPromise !== null));
    const accountState: BbsAccountState = this.authenticated
      ? 'connected'
      : !this.hasSavedCredentials
        ? 'logged_out'
        : isReconnecting
          ? 'reconnecting'
          : 'offline_ready';
    const effectiveUsername = this.username || this.savedUsername;
    const hasForeignError = Boolean(
      this.lastErrorOwner &&
        effectiveUsername &&
        !this.isSameUser(this.lastErrorOwner, effectiveUsername),
    );
    const exposedLastError = hasForeignError ? null : this.lastError;
    const exposedStatusMessage =
      hasForeignError && this.status === 'error'
        ? this.hasSavedCredentials
          ? STANDBY_STATUS_MESSAGE
          : '尚未連線至 PTT'
        : this.statusMessage;
    const autoLoginBlockedUntil = this.getAutoLoginBlockedUntil(effectiveUsername, now);
    const ddosBlockedUntil = this.getDdosBlockedUntil(effectiveUsername, now);
    const lastConnectedAt = getLastBbsConnectedAt(effectiveUsername, now);
    const snap: BbsSnapshot = {
      status: this.status,
      isAuthenticated: this.authenticated,
      isBusy: this.status === 'busy',
      username: this.username,
      savedUsername: this.savedUsername,
      effectiveUsername,
      savedAccounts: [...this.savedAccounts],
      isReconnecting,
      accountState,
      statusMessage: exposedStatusMessage,
      lastError: exposedLastError,
      hasSavedCredentials: this.hasSavedCredentials,
      autoLoginBlockedUntil,
      ddosBlockedUntil,
      lastConnectedAt,
      version: this.version,
    };
    this.cachedSnapshot = snap;
    return snap;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getLastUsername(): string {
    try {
      return window.localStorage.getItem(LAST_USER_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  }

  private getEffectiveUser(): string | null {
    return this.username || this.savedUsername;
  }

  private isSameUser(a: string | null, b: string | null): boolean {
    return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
  }

  private assertAuthEpoch(epoch: number): void {
    if (epoch !== this.authEpoch) {
      throw new Error('登入已取消');
    }
  }

  getCachedFavorites(): string[] | null {
    const owner = this.getEffectiveUser();
    if (!this.isSameUser(this.cachedFavoritesOwner, owner) || this.cachedFavorites === null) {
      return null;
    }
    return [...this.cachedFavorites];
  }

  getCachedFavoriteTree(): FavoriteTreeNode[] | null {
    const owner = this.getEffectiveUser();
    if (!this.isSameUser(this.cachedFavoritesOwner, owner) || this.cachedFavoriteTree === null) {
      return null;
    }
    return cloneFavoriteTree(this.cachedFavoriteTree);
  }

  private clearFavoritesCache(): void {
    this.cachedFavorites = null;
    this.cachedFavoriteTree = null;
    this.cachedFavoritesOwner = null;
    this.inFlightFavoriteTree = null;
  }

  getCachedMailList(): { mails: MailSummary[]; updatedAt: number } {
    const owner = this.getEffectiveUser();
    if (!this.isSameUser(this.cachedMailOwner, owner)) {
      return { mails: [], updatedAt: 0 };
    }
    return { mails: this.cachedMailList, updatedAt: this.cachedMailUpdatedAt };
  }

  getCachedMailDetail(index: number): MailDetail | null {
    const owner = this.getEffectiveUser();
    if (!this.isSameUser(this.cachedMailOwner, owner)) {
      return null;
    }
    return this.cachedMailDetails.get(index) ?? null;
  }

  private setCachedMailDetail(index: number, detail: MailDetail): void {
    this.cachedMailDetails.set(index, detail);
  }

  markCachedMailRead(index: number): void {
    this.cachedMailList = this.cachedMailList.map((m) =>
      m.index === index ? { ...m, isUnread: false } : m,
    );
  }

  setAllowOver18(allowed: boolean): void {
    this.allowOver18 = Boolean(allowed);
  }

  private clearMailCache(): void {
    this.cachedMailList = [];
    this.cachedMailUpdatedAt = 0;
    this.cachedMailDetails.clear();
    this.cachedMailOwner = null;
    this.inFlightMailLists.clear();
  }

  private normalizeBoardCacheKey(board: string): string {
    return board.trim().toLowerCase();
  }

  getCachedBoardPushAttrs(board: string): BoardPushAttrs | null {
    const key = this.normalizeBoardCacheKey(board);
    if (!key) return null;
    const entry = this.cachedBoardPushAttrs.get(key);
    return entry && entry !== 'unsupported' ? { ...entry } : null;
  }

  private clearBoardPushAttrsCache(): boolean {
    let hadPublic = false;
    this.cachedBoardPushAttrs.prune();
    for (const key of Array.from(this.cachedBoardPushAttrs.keys())) {
      const val = this.cachedBoardPushAttrs.get(key);
      if (val && val !== 'unsupported') {
        hadPublic = true;
        break;
      }
    }
    this.cachedBoardPushAttrs.clear();
    return hadPublic;
  }

  private setCachedBoardPushAttrs(board: string, entry: BoardPushAttrs | 'unsupported'): void {
    const key = this.normalizeBoardCacheKey(board);
    if (!key) return;
    const prev = this.cachedBoardPushAttrs.get(key);
    this.cachedBoardPushAttrs.set(key, entry);
    const prevPublic = prev && prev !== 'unsupported' ? prev : null;
    const nextPublic = entry !== 'unsupported' ? entry : null;
    const changed =
      (prevPublic === null) !== (nextPublic === null) ||
      (prevPublic !== null &&
        nextPublic !== null &&
        (prevPublic.showIp !== nextPublic.showIp || prevPublic.aligned !== nextPublic.aligned));
    if (changed) {
      this.emit();
    }
  }

  private isEpochActive(epoch: number): boolean {
    return (
      epoch === this.authEpoch &&
      this.authenticated &&
      this.isTransportOpen() &&
      this.username !== null
    );
  }

  private resetSessionAbortController(reason = '與 PTT 的連線已中斷'): void {
    const prev = this.sessionAbortController;
    this.sessionAbortController = new AbortController();
    if (!prev.signal.aborted) {
      prev.abort(new Error(reason));
    }
  }

  private bumpAuthEpoch(reason = '與 PTT 的連線已中斷'): number {
    this.authEpoch++;
    this.savedCredsLoadEpoch++;
    this.resetSessionAbortController(reason);
    return this.authEpoch;
  }

  private rethrowIfDisconnected(err: unknown, startEpoch: number): void {
    if (!this.isTransportOpen() || startEpoch !== this.authEpoch) {
      throw err;
    }
  }

  private catchWaitTimeoutLines(startEpoch: number): (err: unknown) => string[] {
    return (err: unknown) => {
      this.rethrowIfDisconnected(err, startEpoch);
      return this.getScreenLines();
    };
  }

  /**
   * Runs interactive BBS operations strictly sequentially on a FIFO queue
   * instead of rejecting concurrent calls with a busy error banner.
   * Captures the originating user & disconnect/switch sequence at enqueue time so an op
   * queued under one account can never execute under a different account after `switchAccount`
   * or `disconnect()`, while still permitting same-user lazy auto-login from `offline_ready`.
   */
  private runQueuedOp<T>(busyMessage: string, fn: (opEpoch: number) => Promise<T>): Promise<T> {
    const enqueuedUser = this.getEffectiveUser();
    const enqueuedDisconnectSeq = this.disconnectSeq;
    const assertEnqueueStillValid = () => {
      if (this.disconnectSeq !== enqueuedDisconnectSeq) {
        throw new Error('帳號已變更或已登出，已取消操作');
      }
      if (enqueuedUser) {
        const currentUser = this.getEffectiveUser();
        if (!currentUser || !this.isSameUser(enqueuedUser, currentUser)) {
          throw new Error('帳號已變更或已登出，已取消操作');
        }
      }
    };

    const run = async (): Promise<T> => {
      assertEnqueueStillValid();
      await this.ensureAuthenticated();
      assertEnqueueStillValid();
      const opEpoch = this.authEpoch;
      if (!this.authenticated || !this.isTransportOpen() || this.username === null) {
        throw new Error('與 PTT 的連線已中斷');
      }
      if (enqueuedUser && !this.isSameUser(enqueuedUser, this.username)) {
        throw new Error('帳號已變更或已登出，已取消操作');
      }
      const token = Symbol('bbsOp');
      this.activeOpToken = token;
      this.opLock = true;
      this.setStatus('busy', busyMessage);
      try {
        return await fn(opEpoch);
      } finally {
        if (this.activeOpToken === token) {
          this.activeOpToken = null;
          this.opLock = false;
        }
        if (this.isEpochActive(opEpoch) && this.status === 'busy') {
          this.setStatus('logged_in', `已登入 PTT（${this.username}）`);
        }
      }
    };

    const resultPromise = this.opQueue.then(run, run);
    this.opQueue = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  private emit(): void {
    this.version++;
    const snap = this.getSnapshot();
    for (const l of this.listeners) {
      l(snap);
    }
  }

  private wakeWaiters(): void {
    if (this.screenWaiters.length === 0) return;
    const waiters = this.screenWaiters.splice(0, this.screenWaiters.length);
    for (const waiter of waiters) waiter.onUpdate();
  }

  private abortWaiters(reason = '與 PTT 的連線已中斷'): void {
    if (this.screenWaiters.length === 0) return;
    const err = new Error(reason);
    const waiters = this.screenWaiters.splice(0, this.screenWaiters.length);
    for (const waiter of waiters) waiter.onAbort(err);
  }

  private setStatus(
    status: BbsAuthStatus,
    message: string,
    error: string | null = null,
    errorOwner?: string | null,
  ): void {
    const nextAuth = status === 'logged_in' || status === 'busy';
    if (nextAuth && (!this.isTransportOpen() || this.username === null)) {
      return;
    }
    const nextErrorOwner = error
      ? this.normalizeUserKey(errorOwner !== undefined ? errorOwner : this.getEffectiveUser())
      : null;
    if (
      this.status === status &&
      this.authenticated === nextAuth &&
      this.statusMessage === message &&
      this.lastError === error &&
      this.lastErrorOwner === nextErrorOwner
    ) {
      return;
    }
    this.status = status;
    this.authenticated = nextAuth;
    this.statusMessage = message;
    this.lastError = error;
    this.lastErrorOwner = nextErrorOwner;
    if (nextAuth) {
      this.clearLoginCooldown(this.username);
      this.startKeepalive();
    } else if (status === 'disconnected' || status === 'error') {
      this.stopKeepalive();
    }
    this.emit();
  }

  private startKeepalive(): void {
    if (this.keepaliveTimer) return;
    this.keepaliveTimer = setInterval(() => {
      if (this.authenticated && !this.opLock && this.isTransportOpen()) {
        this.sendBytes(TELNET_NOP, this.authEpoch);
      }
    }, KEEPALIVE_INTERVAL_MS);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private isTransportOpen(): boolean {
    if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) return this.nativeConnected;
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  private handleIncomingBytes(bytes: Uint8Array): void {
    const text = this.decoder.feed(bytes);
    if (!text) return;

    this.screen.feed(text);
    this.screenRevision++;
    // Wake protocol waiters immediately without triggering expensive React re-renders per frame!
    this.wakeWaiters();
  }

  private resolveWebWsUrl(): string {
    if (this.endpoint.wsUrl !== PTT_DIRECT_WSS) {
      return this.endpoint.wsUrl;
    }
    let custom: string | null = null;
    try {
      custom = typeof window !== 'undefined' ? window.localStorage.getItem('minptt_ws_url') : null;
    } catch {
      custom = null;
    }
    const normalizedCustom = normalizeCustomWsUrl(custom);
    if (normalizedCustom) {
      return normalizedCustom;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/api/ws/bbs`;
  }

  getEndpoint(): BbsEndpointConfig {
    return { ...this.endpoint };
  }

  setEndpoint(endpoint?: Partial<BbsEndpointConfig> | null): void {
    const prevWsUrl = this.endpoint.wsUrl;
    if (!endpoint) {
      this.endpoint = { wsUrl: PTT_DIRECT_WSS, origin: PTT_REQUIRED_ORIGIN };
    } else {
      const normalizedWsUrl = normalizeCustomWsUrl(endpoint.wsUrl);
      const origin = endpoint.origin?.trim();
      this.endpoint = {
        wsUrl: normalizedWsUrl ?? PTT_DIRECT_WSS,
        origin: origin && /^https?:\/\//i.test(origin) ? origin : PTT_REQUIRED_ORIGIN,
      };
    }
    if (this.endpoint.wsUrl !== prevWsUrl && this.clearBoardPushAttrsCache()) {
      this.emit();
    }
  }

  private clearNativeListeners(): Promise<void> {
    const old = this.nativeHandles.splice(0, this.nativeHandles.length);
    if (old.length === 0) {
      return this.pendingListenerCleanup;
    }
    const removeBatch = () =>
      Promise.all(
        old.map((h) =>
          Promise.resolve()
            .then(() => h.remove())
            .catch(() => {}),
        ),
      ).then(() => undefined);
    const chained = this.pendingListenerCleanup.then(removeBatch, removeBatch);
    this.pendingListenerCleanup = chained;
    return chained;
  }

  private async syncSavedAccountsFromNative(expectedEpoch?: number): Promise<void> {
    if (!isNativeApp() || typeof PttNative.listSavedAccounts !== 'function') return;
    const epoch = expectedEpoch ?? this.authEpoch;
    const res = await PttNative.listSavedAccounts().catch(() => null);
    if (!res || !Array.isArray(res.accounts)) return;
    if (epoch !== this.authEpoch) return;
    const changed = this.persistSavedAccounts(res.accounts);
    if (changed) {
      this.emit();
    }
  }

  /**
   * Syncs the list of saved account usernames (never passwords) from OS Keychain / Android Keystore.
   */
  async refreshSavedAccounts(): Promise<string[]> {
    if (!isNativeApp() || typeof PttNative.listSavedAccounts !== 'function') {
      return [...this.savedAccounts];
    }
    const epoch = this.authEpoch;
    const res = await PttNative.listSavedAccounts().catch(() => null);
    if (!res || !Array.isArray(res.accounts) || epoch !== this.authEpoch) {
      return [...this.savedAccounts];
    }
    let changed = this.persistSavedAccounts(res.accounts);
    const activeUser =
      typeof res.activeUsername === 'string' && res.activeUsername.trim()
        ? res.activeUsername.trim()
        : null;

    if (
      !this.authenticated &&
      this.status !== 'connecting' &&
      this.status !== 'logging_in' &&
      this.autoLoginPromise === null &&
      !(this.status === 'connected_guest' && this.activeLoginPromise !== null)
    ) {
      if (activeUser && !this.autoLoginSuppressed) {
        if (!this.hasSavedCredentials || this.savedUsername !== activeUser) {
          this.hasSavedCredentials = true;
          this.persistSavedUsername(activeUser);
          if (this.status === 'disconnected') {
            this.statusMessage = STANDBY_STATUS_MESSAGE;
          }
          changed = true;
        }
      } else if (!activeUser && (this.hasSavedCredentials || this.savedUsername !== null)) {
        this.hasSavedCredentials = false;
        this.persistSavedUsername(null);
        if (this.status === 'disconnected') {
          this.statusMessage = '尚未連線至 PTT';
        }
        changed = true;
      }
    } else if (
      this.authenticated &&
      activeUser &&
      this.isSameUser(this.username, activeUser) &&
      (!this.hasSavedCredentials || this.savedUsername !== activeUser)
    ) {
      this.hasSavedCredentials = true;
      this.persistSavedUsername(activeUser);
      changed = true;
    }

    if (changed) {
      this.emit();
    }
    return [...this.savedAccounts];
  }

  /**
   * 1-tap login using credentials stored in OS Keychain / Android Keystore for `username`.
   */
  async loginSavedAccount(username: string): Promise<void> {
    const cleanId = username.trim().replace(/,$/, '');
    if (!cleanId || !isNativeApp()) {
      throw new Error('找不到該帳號的已儲存密碼，請重新輸入密碼登入');
    }
    this.assertNotInDdosCooldown(cleanId);
    // Supersede any earlier pending loginSavedAccount() call and abort an in-flight
    // unauthenticated auto-login/explicit-login so the newest explicit account choice wins
    // without wasting a WebSocket (while keeping an already-authenticated session intact
    // until Keychain/Keystore returns valid credentials).
    this.savedCredsLoadEpoch++;
    if (!this.authenticated && (this.autoLoginPromise !== null || this.activeLoginPromise !== null)) {
      const versionBefore = this.version;
      this.bumpAuthEpoch('切換帳號');
      this.autoLoginPromise = null;
      this.pendingRememberCreds = null;
      this.username = null;
      const clearedBoardAttrs = this.teardownTransportOnly();
      this.setStatus(
        'disconnected',
        this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
      );
      if (clearedBoardAttrs && this.version === versionBefore) {
        this.emit();
      }
    }
    // Expose the pending explicit login immediately before awaiting native Keychain/Keystore
    // IPC so concurrent tryAutoLogin() / reconnectNow() / queued ensureAuthenticated() calls
    // yield instead of bumping authEpoch and cancelling the saved-account login.
    const pendingPromise = this.runLoginSavedAccount(cleanId);
    this.activeLoginPromise = pendingPromise;
    this.activeLoginUser = cleanId;
    try {
      return await pendingPromise;
    } finally {
      if (this.activeLoginPromise === pendingPromise) {
        this.activeLoginPromise = null;
        this.activeLoginUser = null;
      }
    }
  }

  private async runLoginSavedAccount(cleanId: string): Promise<void> {
    const epoch = this.authEpoch;
    const credsEpoch = this.savedCredsLoadEpoch;
    const creds = await PttNative.loadCredentials({ username: cleanId });
    this.assertAuthEpoch(epoch);
    if (credsEpoch !== this.savedCredsLoadEpoch) {
      throw new Error('登入已取消');
    }
    const storedUser = creds?.username?.trim() || '';
    const storedPass = creds?.password || '';
    if (!storedUser || !storedPass) {
      throw new Error('找不到該帳號的已儲存密碼，請重新輸入密碼登入');
    }
    this.assertNotInDdosCooldown(storedUser);

    const prevUser = this.getEffectiveUser();
    const isSwitchingUser = Boolean(prevUser && !this.isSameUser(prevUser, storedUser));
    // Unconditionally invalidate any queued ops enqueued before an explicit saved-account login.
    this.disconnectSeq++;
    this.autoLoginPromise = null;
    this.pendingRememberCreds = null;
    if (isSwitchingUser || !this.isSameUser(this.cachedMailOwner, storedUser)) {
      this.clearMailCache();
    }
    if (isSwitchingUser || !this.isSameUser(this.cachedFavoritesOwner, storedUser)) {
      this.clearFavoritesCache();
    }
    const versionBefore = this.version;
    let clearedBoardAttrs = false;
    if (
      this.authenticated ||
      this.isTransportOpen() ||
      this.status === 'needs_2fa' ||
      this.status === 'needs_kick_confirm'
    ) {
      this.bumpAuthEpoch(isSwitchingUser ? '切換帳號' : '重新連線');
      clearedBoardAttrs = this.teardownTransportOnly();
      this.authenticated = false;
      this.username = null;
    }

    try {
      await this.login(storedUser, storedPass, {
        remember: true,
        autoKeepDuplicate: false,
        fromSavedAccount: true,
      });
    } finally {
      if (clearedBoardAttrs && this.version === versionBefore) {
        if (!this.authenticated && (this.status === 'logged_in' || this.status === 'busy')) {
          this.setStatus(
            'disconnected',
            this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
          );
        } else {
          this.emit();
        }
      }
    }
  }

  /**
   * Switches to a saved account (no-op if already authenticated & connected as that exact user).
   */
  async switchAccount(username: string): Promise<void> {
    const cleanId = username.trim().replace(/,$/, '');
    if (
      cleanId &&
      this.authenticated &&
      this.isTransportOpen() &&
      this.isSameUser(this.username, cleanId)
    ) {
      return;
    }
    await this.loginSavedAccount(username);
  }

  /**
   * Permanently removes a single saved account from OS Keychain / Android Keystore.
   * Disconnects cleanly if removing the active/effective account.
   */
  async removeSavedAccount(username: string): Promise<void> {
    const cleanId = username.trim().replace(/,$/, '');
    if (!cleanId) return;
    this.pendingRemoveCount += 1;
    try {
    // Cancel an in-flight non-active login for this exact removed account before awaiting
    // native Keychain/Keystore IPC so it cannot race ahead and connect underneath removal.
    const matchesActiveBefore =
      (this.authenticated && this.isSameUser(this.username, cleanId)) ||
      this.isSameUser(this.savedUsername, cleanId);
    if (
      (!matchesActiveBefore &&
        (this.isSameUser(this.activeLoginUser, cleanId) ||
          (!this.authenticated && this.isSameUser(this.username, cleanId)))) ||
      (matchesActiveBefore &&
        !this.authenticated &&
        (this.autoLoginPromise !== null || this.isSameUser(this.activeLoginUser, cleanId)))
    ) {
      this.cancelPendingAuth();
    }
    const epoch = this.authEpoch;

    if (isNativeApp()) {
      await PttNative.clearCredentials({ username: cleanId }).catch(() => {});
    }
    if (epoch !== this.authEpoch) return;

    const matchesActive =
      (this.authenticated && this.isSameUser(this.username, cleanId)) ||
      this.isSameUser(this.savedUsername, cleanId);
    const matchesPendingLogin =
      !matchesActive &&
      (this.isSameUser(this.activeLoginUser, cleanId) ||
        (!this.authenticated && this.isSameUser(this.username, cleanId)));
    const removed = this.removeSavedAccountLocal(cleanId);
    this.clearLoginCooldown(cleanId);
    this.clearAutoLoginGuard(cleanId);
    clearDailyLoginUser(cleanId);

    if (matchesActive) {
      const versionBefore = this.version;
      this.disconnectSeq++;
      this.bumpAuthEpoch('帳號已移除');
      this.autoLoginSuppressed = true;
      this.autoLoginPromise = null;
      this.autoLoginIsForeground = null;
      this.activeLoginPromise = null;
      this.activeLoginUser = null;
      this.pendingRememberCreds = null;
      this.username = null;
      this.hasSavedCredentials = false;
      this.persistSavedUsername(null);
      this.clearMailCache();
      this.clearFavoritesCache();
      this.clearBoardPushAttrsCache();
      this.setStatus('disconnected', '尚未連線至 PTT');
      if (this.version === versionBefore) {
        this.emit();
      }
      this.teardownTransportOnly();
    } else if (matchesPendingLogin) {
      const versionBefore = this.version;
      this.cancelPendingAuth();
      if (removed && this.version === versionBefore) {
        this.emit();
      }
    } else if (removed) {
      this.emit();
    }
    } finally {
      this.pendingRemoveCount = Math.max(0, this.pendingRemoveCount - 1);
    }
  }

  /**
   * Check OS Keychain / Android Keystore for saved credentials and connect.
   * - When `silent === true` (automatic/background path): strictly enforces PTT DDoS cooldown
   *   plus the 3-layer persisted anti-storm guard (3m min interval, 15m/3x sliding window,
   *   and exponential failure backoff) and stays calmly in standby if throttled.
   * - When `silent === false` (explicit interactive action such as push/post/mail/reconnectNow):
   *   still strictly obeys PTT DDoS lockout cooldown (`minptt_bbs_login_cooldown_v2`),
   *   while connecting on demand without being blocked by the 3m background interval.
   */
  async tryAutoLogin(
    silent = true,
    opts?: { expectedUsername?: string; isForeground?: () => boolean },
  ): Promise<boolean> {
    if (!isNativeApp() || this.autoLoginSuppressed) return false;
    if (this.authenticated && this.isTransportOpen()) return true;
    if (this.getInteractiveAuthPromptError() !== null) return false;
    if (this.autoLoginPromise) {
      if (!silent) {
        this.autoLoginSilent = false;
        this.autoLoginIsForeground = null;
      }
      return this.autoLoginPromise;
    }
    if (this.activeLoginPromise) {
      const pending = this.activeLoginPromise;
      const expectedUser = this.savedUsername || this.username;
      if (
        expectedUser &&
        this.activeLoginUser &&
        !this.isSameUser(expectedUser, this.activeLoginUser)
      ) {
        return false;
      }
      await pending.catch(() => {});
      return Boolean(this.authenticated && this.isTransportOpen());
    }

    const now = Date.now();
    const expectedUser = this.savedUsername || this.username;
    const expectedBlock = this.getActiveLoginBlock(expectedUser, now);
    const expectedGuard = evaluateAutoLoginGuard(
      expectedUser ? this.autoLoginGuards.get(this.normalizeUserKey(expectedUser) ?? '') : undefined,
      now,
    );
    if (
      expectedBlock &&
      (expectedBlock.kind === 'ddos_bot' || expectedBlock.kind === 'rate_limit')
    ) {
      const reason =
        expectedBlock.reason ||
        'PTT 防護系統偵測到頻繁連線而暫停登入，已暫停自動重連以避免延長限制，請稍後再試';
      void this.syncSavedAccountsFromNative();
      this.setStatus('error', 'PTT 暫時限制連線', reason, expectedUser);
      return false;
    }
    if (silent && (expectedBlock !== null || !expectedGuard.allowed)) {
      if (this.status === 'error' && !this.lastError) {
        this.setStatus('disconnected', STANDBY_STATUS_MESSAGE);
      }
      void this.syncSavedAccountsFromNative();
      return false;
    }

    const epoch = this.bumpAuthEpoch('開始自動重連');
    this.pendingRememberCreds = null;
    if (!this.authenticated) {
      this.username = null;
    }
    this.autoLoginSilent = silent;
    this.autoLoginIsForeground = silent ? (opts?.isForeground ?? null) : null;
    let attemptedUser: string | null = expectedUser;
    let attemptedPass = '';
    let retriedBgUpgrade = false;
    let loginInvoked = false;
    let currentPromise!: Promise<boolean>;
    currentPromise = (async () => {
      try {
        const [creds] = await Promise.all([
          PttNative.loadCredentials(),
          this.syncSavedAccountsFromNative(epoch),
        ]);
        if (epoch !== this.authEpoch || this.autoLoginSuppressed || this.activeLoginPromise !== null) {
          return false;
        }
        if (this.autoLoginSilent && this.autoLoginIsForeground && !this.autoLoginIsForeground()) {
          this.setStatus(
            'disconnected',
            this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
          );
          return false;
        }
        const savedUser = creds?.username?.trim() || '';
        const savedPass = creds?.password || '';
        const hasCreds = Boolean(savedUser && savedPass);
        if (!hasCreds) {
          const hadSaved = this.hasSavedCredentials || this.savedUsername !== null;
          this.hasSavedCredentials = false;
          this.persistSavedUsername(null);
          if (hadSaved) {
            this.setStatus('disconnected', '尚未連線至 PTT');
            this.emit();
          }
          return false;
        }
        if (
          this.autoLoginSilent &&
          opts?.expectedUsername &&
          !this.isSameUser(savedUser, opts.expectedUsername)
        ) {
          // Vault activeUsername drifted from the account whose daily slot was checked/reserved;
          // sync metadata and abort silently instead of logging into an unchecked account.
          this.hasSavedCredentials = true;
          this.persistSavedUsername(savedUser);
          this.setStatus('disconnected', STANDBY_STATUS_MESSAGE);
          return false;
        }

        attemptedUser = savedUser;
        attemptedPass = savedPass;
        const nowAfterLoad = Date.now();
        const savedBlock = this.getActiveLoginBlock(savedUser, nowAfterLoad);
        const savedGuard = evaluateAutoLoginGuard(
          this.autoLoginGuards.get(this.normalizeUserKey(savedUser) ?? ''),
          nowAfterLoad,
        );
        if (
          savedBlock &&
          (savedBlock.kind === 'ddos_bot' || savedBlock.kind === 'rate_limit')
        ) {
          const reason =
            savedBlock.reason ||
            'PTT 防護系統偵測到頻繁連線而暫停登入，已暫停自動重連以避免延長限制，請稍後再試';
          this.hasSavedCredentials = true;
          this.persistSavedUsername(savedUser);
          this.setStatus('error', 'PTT 暫時限制連線', reason, savedUser);
          return false;
        }
        if (this.autoLoginSilent && (savedBlock !== null || !savedGuard.allowed)) {
          this.hasSavedCredentials = true;
          this.persistSavedUsername(savedUser);
          if (this.status === 'error' && !this.lastError) {
            this.setStatus('disconnected', STANDBY_STATUS_MESSAGE);
          } else if (this.status === 'disconnected' && this.statusMessage !== STANDBY_STATUS_MESSAGE) {
            this.statusMessage = STANDBY_STATUS_MESSAGE;
            this.emit();
          }
          return false;
        }

        const credsChanged =
          !this.hasSavedCredentials ||
          this.savedUsername !== savedUser ||
          this.statusMessage !== '正在自動重連 PTT…';
        this.hasSavedCredentials = true;
        this.persistSavedUsername(savedUser);
        this.statusMessage = '正在自動重連 PTT…';
        this.lastError = null;
        this.lastErrorOwner = null;
        if (credsChanged) {
          this.emit();
        }

        loginInvoked = true;
        await this.login(savedUser, savedPass, {
          remember: true,
          autoKeepDuplicate: true,
          isAutoLogin: true,
          isSilentAutoLogin: this.autoLoginSilent,
        });
        return this.authenticated;
      } catch (err) {
        let caughtErr: unknown = err;
        const isSilentBgPause = (e: unknown) =>
          e instanceof Error && e.message === SILENT_BACKGROUND_PAUSE_ERROR;
        if (
          !retriedBgUpgrade &&
          !this.autoLoginSilent &&
          isSilentBgPause(caughtErr) &&
          attemptedUser &&
          attemptedPass &&
          epoch === this.authEpoch &&
          !this.autoLoginSuppressed &&
          this.activeLoginPromise === null
        ) {
          retriedBgUpgrade = true;
          try {
            await this.login(attemptedUser, attemptedPass, {
              remember: true,
              autoKeepDuplicate: true,
              isAutoLogin: true,
              isSilentAutoLogin: false,
            });
            return this.authenticated;
          } catch (retryErr) {
            caughtErr = retryErr;
          }
        }
        if (epoch !== this.authEpoch || this.autoLoginSuppressed || this.activeLoginPromise !== null) {
          return false;
        }
        const errorUser = attemptedUser ?? this.savedUsername ?? this.username;
        if (!this.authenticated) {
          this.username = null;
        }
        if (!loginInvoked && errorUser && !isSilentBgPause(caughtErr)) {
          this.recordLoginFailure(errorUser);
        }
        if (this.autoLoginSilent) {
          const activeBlock = this.getActiveLoginBlock(errorUser);
          const preserveDdosError = activeBlock?.kind === 'ddos_bot';
          if (
            !preserveDdosError &&
            (this.status === 'error' ||
              this.status === 'connecting' ||
              this.statusMessage === '正在自動重連 PTT…')
          ) {
            this.setStatus(
              'disconnected',
              this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
            );
          }
        } else if (this.status !== 'error' || !this.lastError) {
          const msg =
            caughtErr instanceof Error && caughtErr.message
              ? caughtErr.message
              : '自動重連失敗，請稍後再試';
          this.setStatus('error', '重連失敗', msg, errorUser);
        }
        return false;
      } finally {
        attemptedPass = '';
        if (this.autoLoginPromise === currentPromise) {
          this.autoLoginPromise = null;
          this.autoLoginIsForeground = null;
          this.emit();
        }
      }
    })();

    this.autoLoginPromise = currentPromise;
    if (this.hasSavedCredentials) {
      this.statusMessage = '正在自動重連 PTT…';
      this.lastError = null;
      this.lastErrorOwner = null;
      this.emit();
    }
    return currentPromise;
  }

  /**
   * Cancels a pending reconnect or saved-account switch without deactivating saved
   * credentials or dropping an already-authenticated active session.
   */
  cancelPendingAuth(): void {
    this.savedCredsLoadEpoch++;
    if (this.authenticated && this.isTransportOpen()) {
      this.activeLoginPromise = null;
      this.activeLoginUser = null;
      return;
    }
    const versionBefore = this.version;
    const hadPending =
      this.autoLoginPromise !== null || this.activeLoginPromise !== null || this.username !== null;
    this.bumpAuthEpoch('登入已取消');
    this.autoLoginPromise = null;
    this.autoLoginIsForeground = null;
    this.activeLoginPromise = null;
    this.activeLoginUser = null;
    this.pendingRememberCreds = null;
    this.username = null;
    const clearedBoardAttrs = this.teardownTransportOnly();
    this.setStatus(
      'disconnected',
      this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
    );
    if ((hadPending || clearedBoardAttrs) && this.version === versionBefore) {
      this.emit();
    }
  }

  /**
   * Explicitly reconnects using saved credentials and surfaces errors on `lastError`
   * without clearing saved credentials unless PTT rejects the password.
   */
  async reconnectNow(): Promise<boolean> {
    if (this.authenticated && this.isTransportOpen()) return true;
    if (this.getInteractiveAuthPromptError() !== null) return false;
    if (!isNativeApp()) return false;
    this.autoLoginSuppressed = false;
    return this.tryAutoLogin(false);
  }

  /**
   * Called when the app returns to foreground.
   * Keepalive-only: sends a lightweight TELNET_NOP liveness probe ONLY when an
   * authenticated WebSocket is already open. Never opens a new BBS WebSocket or
   * calls tryAutoLogin() on a closed/disconnected socket so frequent app switching
   * (e.g. LINE <-> MinPtt) produces zero BBS logins.
   */
  async handleAppResume(): Promise<void> {
    if (this.authenticated && this.isTransportOpen()) {
      this.sendBytes(TELNET_NOP);
    }
  }

  /**
   * Opt-in daily keep-alive (Issue #97): attempts at most one silent auto-login per UTC+8
   * calendar day for the currently active saved account. Never retries on failure within
   * the same UTC+8 day and strictly obeys all DDoS cooldown and anti-storm guards.
   */
  async tryDailyAutoLogin(opts?: { isForeground?: () => boolean }): Promise<boolean> {
    if (!isNativeApp() || this.autoLoginSuppressed || this.pendingRemoveCount > 0) return false;
    if (opts?.isForeground && !opts.isForeground()) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (this.authenticated || this.autoLoginPromise || this.activeLoginPromise) return false;
    if (this.getInteractiveAuthPromptError() !== null) return false;
    const expectedUser = this.hasSavedCredentials ? this.savedUsername : null;
    if (!expectedUser) return false;
    if (this.getSnapshot().accountState !== 'offline_ready') return false;

    const now = Date.now();
    const expectedBlock = this.getActiveLoginBlock(expectedUser, now);
    const expectedGuard = evaluateAutoLoginGuard(
      this.autoLoginGuards.get(this.normalizeUserKey(expectedUser) ?? ''),
      now,
    );
    if (expectedBlock !== null || !expectedGuard.allowed) return false;
    if (!evaluateDailyAutoLogin(readDailyLoginState(now), expectedUser, now).eligible) {
      return false;
    }

    // Lock out the rest of the UTC+8 day before touching Keychain/Keystore or opening a
    // socket so any failure performs zero retries until the next UTC+8 calendar day.
    // Fail closed if `localStorage` cannot persist the lock (e.g. quota full / read-only).
    if (!recordDailyAutoLoginAttempt(expectedUser, now)) {
      return false;
    }
    return this.tryAutoLogin(true, {
      expectedUsername: expectedUser,
      isForeground: opts?.isForeground,
    });
  }

  private getInteractiveAuthPromptError(): string | null {
    if (this.status === 'needs_2fa') {
      return '請先完成 PTT 兩步驟驗證';
    }
    if (this.status === 'needs_kick_confirm') {
      return '請先確認是否剔除重複登入連線';
    }
    return null;
  }

  async ensureAuthenticated(): Promise<void> {
    if (this.authenticated && this.isTransportOpen()) return;
    const promptErrBefore = this.getInteractiveAuthPromptError();
    if (promptErrBefore) {
      throw new Error(promptErrBefore);
    }
    if (isNativeApp() && !this.autoLoginSuppressed) {
      // If autoLoginPromise is already in flight, tryAutoLogin(false) upgrades autoLoginSilent
      // to false and shares that exact attempt instead of firing a second login back-to-back.
      const ok = await this.tryAutoLogin(false);
      if (ok && this.authenticated && this.isTransportOpen()) return;
      const promptErrAfter = this.getInteractiveAuthPromptError();
      if (promptErrAfter) {
        throw new Error(promptErrAfter);
      }
    } else if (this.autoLoginPromise) {
      const ok = await this.autoLoginPromise;
      if (ok && this.authenticated && this.isTransportOpen()) return;
      const promptErrAfter = this.getInteractiveAuthPromptError();
      if (promptErrAfter) {
        throw new Error(promptErrAfter);
      }
    }
    if (this.hasSavedCredentials) {
      const snap = this.getSnapshot();
      throw new Error(snap.lastError || '無法自動重連 PTT，請檢查網路後重試');
    }
    throw new Error('請先登入 PTT 帳號');
  }

  async connect(
    opts: { forceReconnect?: boolean; expectedEpoch?: number; targetUsername?: string | null } = {},
  ): Promise<void> {
    const epoch = opts.expectedEpoch ?? this.authEpoch;
    const errorOwner = opts.targetUsername;
    if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
      if (!opts.forceReconnect && this.nativeConnected) return;
      await this.connectNative(epoch, errorOwner);
      return;
    }

    if (!opts.forceReconnect && this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    const versionBefore = this.version;
    const clearedBoardAttrs = this.teardownTransportOnly();
    this.assertAuthEpoch(epoch);
    this.screen.reset();
    this.decoder.reset();
    this.setStatus('connecting', '正在連線至 PTT...');
    if (clearedBoardAttrs && this.version === versionBefore) {
      this.emit();
    }

    const url = this.resolveWebWsUrl();
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      let settled = false;

      const cancelConnect = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (this.pendingConnectReject === cancelConnect) {
          this.pendingConnectReject = null;
        }
        reject(err);
      };
      this.pendingConnectReject = cancelConnect;

      const timeout = setTimeout(() => {
        if (settled || this.ws !== ws) return;
        settled = true;
        if (this.pendingConnectReject === cancelConnect) {
          this.pendingConnectReject = null;
        }
        this.ws = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (epoch === this.authEpoch) {
          this.setStatus(
            'error',
            '連線逾時',
            '無法連上 PTT 中繼伺服器，請確認後端服務運行中',
            errorOwner,
          );
        }
        reject(new Error('連線逾時'));
      }, 12_000);

      ws.onopen = () => {
        if (this.ws !== ws) return;
        clearTimeout(timeout);
        if (this.pendingConnectReject === cancelConnect) {
          this.pendingConnectReject = null;
        }
        if (epoch !== this.authEpoch) {
          if (!settled) {
            settled = true;
            this.ws = null;
            try {
              ws.close(1000, 'Stale connection');
            } catch {
              // ignore
            }
            reject(new Error('登入已取消'));
          }
          return;
        }
        this.setStatus('connected_guest', '已連線至 PTT，等待登入畫面...');
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        const bytes =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : encodeUtf8Bytes(String(event.data));
        this.handleIncomingBytes(bytes);
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        clearTimeout(timeout);
        if (!settled) {
          settled = true;
          if (this.pendingConnectReject === cancelConnect) {
            this.pendingConnectReject = null;
          }
          this.ws = null;
          if (epoch === this.authEpoch) {
            this.setStatus('error', '連線失敗', 'WebSocket 中繼連線失敗', errorOwner);
          }
          reject(new Error('WebSocket 連線失敗'));
        }
      };

      ws.onclose = () => {
        clearTimeout(timeout);
        const isCurrent = this.ws === ws;
        if (isCurrent) {
          const versionBefore = this.version;
          this.ws = null;
          this.clearUnauthenticatedLoginState();
          const clearedBoardAttrs = this.clearBoardPushAttrsCache();
          if (!settled) {
            settled = true;
            if (this.pendingConnectReject === cancelConnect) {
              this.pendingConnectReject = null;
            }
            if (epoch === this.authEpoch && this.status !== 'error') {
              this.setStatus('error', '連線中斷', 'PTT 伺服器已關閉連線', errorOwner);
            }
            if (clearedBoardAttrs && this.version === versionBefore) {
              this.emit();
            }
            reject(new Error('連線已關閉'));
          } else {
            if (this.status !== 'error') {
              this.setStatus('disconnected', '已中斷與 PTT 的連線');
            }
            if (clearedBoardAttrs && this.version === versionBefore) {
              this.emit();
            }
          }
          this.resetSessionAbortController('與 PTT 的連線已中斷');
          this.abortWaiters('與 PTT 的連線已中斷');
        } else if (!settled) {
          settled = true;
          if (this.pendingConnectReject === cancelConnect) {
            this.pendingConnectReject = null;
          }
          reject(new Error('連線已關閉'));
        }
      };
    });
  }

  private async connectNative(epoch: number, errorOwner?: string | null): Promise<void> {
    this.assertAuthEpoch(epoch);
    const versionBefore = this.version;
    const clearedBoardAttrs = this.teardownTransportOnly();
    this.assertAuthEpoch(epoch);
    const connId = ++this.nativeConnId;
    this.setStatus(
      'connecting',
      this.autoLoginPromise ? '正在自動重連 PTT…' : '正在連線至 PTT...',
    );
    if (clearedBoardAttrs && this.version === versionBefore) {
      this.emit();
    }
    await this.clearNativeListeners();
    await PttNative.wsClose().catch(() => {});
    this.assertAuthEpoch(epoch);
    if (connId !== this.nativeConnId) {
      throw new Error('登入已取消');
    }
    this.screen.reset();
    this.decoder.reset();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let closed = false;
      let expectedToken: number | null = null;
      let pendingEvents: Array<{ token: number; dispatch: () => void }> = [];
      const MAX_PENDING_NATIVE_EVENTS = 1024;
      const isCurrentConn = () => !closed && epoch === this.authEpoch && connId === this.nativeConnId;

      const routeByToken = (rawToken: unknown, dispatch: () => void) => {
        if (!isCurrentConn()) return;
        if (typeof rawToken !== 'number' || !Number.isFinite(rawToken)) return;
        if (expectedToken === null) {
          if (pendingEvents.length < MAX_PENDING_NATIVE_EVENTS) {
            pendingEvents.push({ token: rawToken, dispatch });
          }
          return;
        }
        if (rawToken !== expectedToken) return;
        dispatch();
      };

      const cancelConnect = (err: Error) => {
        if (settled) return;
        settled = true;
        closed = true;
        pendingEvents = [];
        clearTimeout(timeout);
        if (this.pendingConnectReject === cancelConnect) {
          this.pendingConnectReject = null;
        }
        reject(err);
      };
      this.pendingConnectReject = cancelConnect;

      const timeout = setTimeout(() => {
        if (settled || !isCurrentConn()) return;
        settled = true;
        closed = true;
        pendingEvents = [];
        if (this.pendingConnectReject === cancelConnect) {
          this.pendingConnectReject = null;
        }
        this.nativeConnected = false;
        this.nativeConnId++;
        PttNative.wsClose().catch(() => {});
        void this.clearNativeListeners();
        if (epoch === this.authEpoch) {
          this.setStatus('error', '連線逾時', '連線至 PTT 逾時，請確認網路連線', errorOwner);
        }
        reject(new Error('連線逾時'));
      }, 12_000);

      Promise.all([
        PttNative.addListener('wsOpen', (ev) => {
          routeByToken(ev?.token, () => {
            clearTimeout(timeout);
            if (this.pendingConnectReject === cancelConnect) {
              this.pendingConnectReject = null;
            }
            this.nativeConnected = true;
            this.setStatus(
              'connected_guest',
              this.autoLoginPromise ? '正在自動重連 PTT…' : '已連線，等待登入畫面...',
            );
            if (!settled) {
              settled = true;
              resolve();
            }
          });
        }),
        PttNative.addListener('wsMessage', (ev) => {
          routeByToken(ev?.token, () => {
            if (ev?.dataBase64) {
              this.handleIncomingBytes(base64ToBytes(ev.dataBase64));
            }
          });
        }),
        PttNative.addListener('wsError', (ev) => {
          routeByToken(ev?.token, () => {
            closed = true;
            pendingEvents = [];
            clearTimeout(timeout);
            const versionBefore = this.version;
            const msg = ev?.message || '連線發生網路錯誤';
            this.nativeConnected = false;
            this.clearUnauthenticatedLoginState();
            const clearedBoardAttrs = this.clearBoardPushAttrsCache();
            void this.clearNativeListeners();
            if (!settled) {
              settled = true;
              if (this.pendingConnectReject === cancelConnect) {
                this.pendingConnectReject = null;
              }
              if (this.status !== 'error') {
                this.setStatus('error', '連線失敗', msg, errorOwner);
              }
              if (clearedBoardAttrs && this.version === versionBefore) {
                this.emit();
              }
              reject(new Error(msg));
            } else {
              if (this.status !== 'error') {
                this.setStatus(
                  'disconnected',
                  this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '連線中斷，將於操作時自動重連',
                );
              }
              if (clearedBoardAttrs && this.version === versionBefore) {
                this.emit();
              }
            }
            this.resetSessionAbortController(msg);
            this.abortWaiters(msg);
          });
        }),
        PttNative.addListener('wsClose', (ev) => {
          routeByToken(ev?.token, () => {
            closed = true;
            pendingEvents = [];
            clearTimeout(timeout);
            const versionBefore = this.version;
            this.nativeConnected = false;
            this.clearUnauthenticatedLoginState();
            const clearedBoardAttrs = this.clearBoardPushAttrsCache();
            void this.clearNativeListeners();
            if (!settled) {
              settled = true;
              if (this.pendingConnectReject === cancelConnect) {
                this.pendingConnectReject = null;
              }
              if (this.status !== 'error') {
                this.setStatus('error', '連線中斷', 'PTT 伺服器已關閉連線', errorOwner);
              }
              if (clearedBoardAttrs && this.version === versionBefore) {
                this.emit();
              }
              reject(new Error('連線已關閉'));
            } else {
              if (this.status !== 'error') {
                this.setStatus(
                  'disconnected',
                  this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '已中斷與 PTT 的連線',
                );
              }
              if (clearedBoardAttrs && this.version === versionBefore) {
                this.emit();
              }
            }
            this.resetSessionAbortController('與 PTT 的連線已中斷');
            this.abortWaiters('與 PTT 的連線已中斷');
          });
        }),
      ])
        .then((handles) => {
          const backgroundedSilent =
            this.autoLoginPromise !== null &&
            this.autoLoginSilent &&
            this.autoLoginIsForeground !== null &&
            !this.autoLoginIsForeground();
          if (!isCurrentConn() || settled || backgroundedSilent) {
            pendingEvents = [];
            for (const h of handles) {
              void Promise.resolve()
                .then(() => h.remove())
                .catch(() => {});
            }
            if (!settled) {
              clearTimeout(timeout);
              settled = true;
              closed = true;
              if (this.pendingConnectReject === cancelConnect) {
                this.pendingConnectReject = null;
              }
              reject(new Error(backgroundedSilent ? SILENT_BACKGROUND_PAUSE_ERROR : '登入已取消'));
            }
            return undefined;
          }
          this.nativeHandles.push(...handles);
          return PttNative.wsConnect({
            url: this.endpoint.wsUrl,
            origin: this.endpoint.origin,
          });
        })
        .then((res) => {
          if (!isCurrentConn() || settled) {
            pendingEvents = [];
            return;
          }
          const token = res?.token;
          if (typeof token !== 'number' || !Number.isFinite(token)) {
            pendingEvents = [];
            PttNative.wsClose().catch(() => {});
            throw new Error('原生連線未回傳有效識別碼');
          }
          expectedToken = token;
          const queued = pendingEvents;
          pendingEvents = [];
          for (const item of queued) {
            if (!isCurrentConn()) break;
            if (item.token === token) {
              item.dispatch();
            }
          }
        })
        .catch((err) => {
          clearTimeout(timeout);
          const wasCurrent = isCurrentConn();
          closed = true;
          pendingEvents = [];
          if (wasCurrent) {
            this.nativeConnected = false;
            void this.clearNativeListeners();
          }
          if (!settled) {
            settled = true;
            if (this.pendingConnectReject === cancelConnect) {
              this.pendingConnectReject = null;
            }
            const msg = err instanceof Error ? err.message : '無法啟動原生連線';
            if (wasCurrent) {
              this.setStatus('error', '連線失敗', msg, errorOwner);
            }
            reject(new Error(msg));
          }
        });
    });
  }

  private clearUnauthenticatedLoginState(): void {
    if (!this.authenticated) {
      this.username = null;
      this.pendingRememberCreds = null;
    }
  }

  private teardownTransportOnly(): boolean {
    this.stopKeepalive();
    const cancelConnect = this.pendingConnectReject;
    this.pendingConnectReject = null;
    if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
      this.nativeConnected = false;
      this.nativeConnId++;
      PttNative.wsClose().catch(() => {});
      void this.clearNativeListeners();
    } else if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      try {
        oldWs.close(1000, 'Client reconnect');
      } catch {
        // ignore
      }
    }
    if (cancelConnect) {
      cancelConnect(new Error('連線已中斷'));
    }
    // Never emit synchronously here: callers may still be mid-transition before updating
    // `authenticated`/`username`/`status`. Return whether a public board entry was cleared
    // so the caller emits (if `version` did not advance) after its state fields settle.
    const clearedBoardAttrs = this.clearBoardPushAttrsCache();
    this.resetSessionAbortController('與 PTT 的連線已中斷');
    this.abortWaiters('與 PTT 的連線已中斷');
    return clearedBoardAttrs;
  }

  private abortTrappedAnonymousSave(reason: string): void {
    // pttbbs mbbsd/edit.c:write_header() loops `do { getdata_str; getdata("確定[y/N]?"); } while (1)`
    // after `s` with no abort return path; closing the transport triggers `abort_bbs(0)` on EOF and
    // discards the temp file without publishing while preserving saved credentials (`offline_ready`).
    const versionBefore = this.version;
    this.bumpAuthEpoch(reason);
    this.authenticated = false;
    this.username = null;
    const clearedBoardAttrs = this.teardownTransportOnly();
    this.setStatus(
      'disconnected',
      this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
    );
    if (clearedBoardAttrs && this.version === versionBefore) {
      this.emit();
    }
  }

  disconnect(clearSavedCredentials = false): void {
    const versionBefore = this.version;
    const hadIdentityOrPending =
      this.hasSavedCredentials ||
      this.savedUsername !== null ||
      this.username !== null ||
      this.autoLoginPromise !== null ||
      this.activeLoginPromise !== null ||
      (clearSavedCredentials && this.savedAccounts.length > 0);
    this.disconnectSeq++;
    this.bumpAuthEpoch('與 PTT 的連線已中斷');
    this.autoLoginSuppressed = true;
    this.autoLoginPromise = null;
    this.activeLoginPromise = null;
    this.activeLoginUser = null;
    this.pendingRememberCreds = null;
    this.username = null;
    this.hasSavedCredentials = false;
    this.persistSavedUsername(null);
    this.clearMailCache();
    this.clearFavoritesCache();
    const clearedBoardAttrs = this.clearBoardPushAttrsCache();
    if (clearSavedCredentials) {
      this.persistSavedAccounts([]);
      this.clearLoginCooldown();
      this.clearAutoLoginGuard();
      clearAllDailyLoginState();
      if (isNativeApp()) {
        PttNative.clearCredentials().catch(() => {});
      }
    } else if (isNativeApp()) {
      PttNative.clearCredentials({ deactivateOnly: true }).catch(() => {});
    }
    this.setStatus('disconnected', '尚未連線至 PTT');
    if ((hadIdentityOrPending || clearedBoardAttrs) && this.version === versionBefore) {
      this.emit();
    }
    this.teardownTransportOnly();
  }

  sendBytes(bytes: Uint8Array, expectedEpoch?: number): void {
    if (expectedEpoch !== undefined && expectedEpoch !== this.authEpoch) {
      return;
    }
    if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
      if (!this.nativeConnected) return;
      const connId = this.nativeConnId;
      const epoch = this.authEpoch;
      PttNative.wsSend({ dataBase64: bytesToBase64(bytes) }).catch((err) => {
        if (connId !== this.nativeConnId || epoch !== this.authEpoch || !this.nativeConnected) {
          return;
        }
        const detail = err instanceof Error && err.message ? err.message : '原生連線傳送失敗';
        const msg = `與 PTT 的連線中斷（${detail}）`;
        const versionBefore = this.version;
        this.nativeConnected = false;
        this.nativeConnId++;
        this.stopKeepalive();
        this.clearUnauthenticatedLoginState();
        const clearedBoardAttrs = this.clearBoardPushAttrsCache();
        PttNative.wsClose().catch(() => {});
        void this.clearNativeListeners();
        if (this.status !== 'error') {
          this.setStatus(
            'disconnected',
            this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '連線中斷，將於操作時自動重連',
          );
        }
        if (clearedBoardAttrs && this.version === versionBefore) {
          this.emit();
        }
        this.resetSessionAbortController(msg);
        this.abortWaiters(msg);
      });
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(bytes);
    }
  }

  sendRaw(text: string, expectedEpoch?: number): void {
    this.sendBytes(encodeUtf8Bytes(text), expectedEpoch);
  }

  private formatTimeoutError(stageLabel?: string): Error {
    return new Error(
      stageLabel
        ? `等待 PTT 回應逾時（${stageLabel}），請稍後重試`
        : '等待 PTT 回應逾時，請稍後重試',
    );
  }

  private async waitForCondition(
    predicate: (plain: string) => boolean,
    timeoutMs = 10_000,
    stageLabel?: string,
  ): Promise<string> {
    const current = this.screen.getPlainText();
    if (predicate(current)) return current;
    if (!this.isTransportOpen()) {
      throw new Error('與 PTT 的連線已中斷');
    }

    return new Promise<string>((resolve, reject) => {
      let done = false;
      const removeWaiter = () => {
        const idx = this.screenWaiters.indexOf(waiter);
        if (idx !== -1) this.screenWaiters.splice(idx, 1);
      };

      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        removeWaiter();
        reject(this.formatTimeoutError(stageLabel));
      }, timeoutMs);

      const waiter = {
        onUpdate: () => {
          if (done) return;
          const text = this.screen.getPlainText();
          if (predicate(text)) {
            done = true;
            clearTimeout(timer);
            resolve(text);
          } else {
            this.screenWaiters.push(waiter);
          }
        },
        onAbort: (err: Error) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err);
        },
      };
      this.screenWaiters.push(waiter);
    });
  }

  /**
   * Resolves as soon as the screen changes relative to `snapshotBefore` (or `beforeRevision`),
   * with a short settle buffer.
   */
  private async waitForScreenUpdate(
    snapshotBefore: string,
    timeoutMs = 2_500,
    beforeRevision?: number,
  ): Promise<string> {
    if (!this.isTransportOpen()) {
      throw new Error('與 PTT 的連線已中斷');
    }
    const startEpoch = this.authEpoch;
    try {
      await this.waitForCondition(
        (t) =>
          t !== snapshotBefore ||
          (beforeRevision !== undefined && this.screenRevision !== beforeRevision),
        timeoutMs,
      );
      await this.delay(65);
    } catch (err) {
      if (!this.isTransportOpen() || startEpoch !== this.authEpoch) {
        throw err;
      }
      // Timed out without screen change
    }
    return this.screen.getPlainText();
  }

  /**
   * Waits until no new terminal bytes arrive for `quietMs` (capped at `maxWaitMs`),
   * or resolves immediately once `stopEarly(lines)` returns true.
   * Rejects immediately if the transport aborts/disconnects.
   */
  private waitForScreenQuietSettle(
    quietMs: number,
    maxWaitMs: number,
    stopEarly?: (lines: string[]) => boolean,
  ): Promise<void> {
    if (!this.isTransportOpen()) {
      return Promise.reject(new Error('與 PTT 的連線已中斷'));
    }
    if (stopEarly?.(this.getScreenLines())) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let done = false;
      let quietTimer: ReturnType<typeof setTimeout> | null = null;
      const removeWaiter = () => {
        const idx = this.screenWaiters.indexOf(waiter);
        if (idx !== -1) this.screenWaiters.splice(idx, 1);
      };
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(maxTimer);
        if (quietTimer !== null) clearTimeout(quietTimer);
        removeWaiter();
        resolve();
      };
      const armQuiet = () => {
        if (quietTimer !== null) clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, quietMs);
      };
      const maxTimer = setTimeout(finish, maxWaitMs);
      const waiter = {
        onUpdate: () => {
          if (done) return;
          if (stopEarly?.(this.getScreenLines())) {
            finish();
            return;
          }
          armQuiet();
          this.screenWaiters.push(waiter);
        },
        onAbort: (err: Error) => {
          if (done) return;
          done = true;
          clearTimeout(maxTimer);
          if (quietTimer !== null) clearTimeout(quietTimer);
          removeWaiter();
          reject(err);
        },
      };
      this.screenWaiters.push(waiter);
      armQuiet();
    });
  }

  private waitForVeditQuietSettle(quietMs: number, maxWaitMs: number): Promise<void> {
    return this.waitForScreenQuietSettle(quietMs, maxWaitMs, (lines) => !isEditorScreen(lines));
  }

  /**
   * Waits for a `Ctrl-Y` delete (single or batched) inside `vedit` to settle:
   * - When `expectedAnchor` is provided (distinct line originally at `curRow + batch`), waits
   *   until that line reaches the cursor row (or the editor exits), then waits `anchorSettleMs`
   *   of silence so the rest of the frame finishes rendering.
   * - When `expectedAnchor` is null (e.g. repeated identical blank lines), waits for at least
   *   one `screenRevision` increment, then waits `quietMs` of silence.
   * Always bounded by `maxWaitMs` and aborted immediately on disconnect/epoch switch.
   */
  private waitForVeditDeleteAck(opts: {
    revBefore: number;
    curRow: number;
    expectedAnchor: string | null;
    deletedLineText?: string;
    quietMs: number;
    anchorSettleMs: number;
    maxWaitMs: number;
  }): Promise<{ updated: boolean; anchorMatched: boolean }> {
    const { revBefore, curRow, expectedAnchor, deletedLineText, quietMs, anchorSettleMs, maxWaitMs } =
      opts;
    if (!this.isTransportOpen()) {
      return Promise.reject(new Error('與 PTT 的連線已中斷'));
    }
    return new Promise<{ updated: boolean; anchorMatched: boolean }>((resolve, reject) => {
      let done = false;
      let updated = this.screenRevision !== revBefore;
      let anchorMatched = false;
      let quietTimer: ReturnType<typeof setTimeout> | null = null;
      const isEofTildeAnchor = expectedAnchor !== null && expectedAnchor.trim() === '~';

      const checkAnchor = (): boolean => {
        if (expectedAnchor === null) return false;
        const lines = this.getScreenLines();
        const actualRow = this.getEditorCursorRow(lines, curRow);
        if ((lines[actualRow] ?? '') === expectedAnchor) return true;
        if (isEofTildeAnchor) {
          // pttbbs mbbsd/edit.c:4442-4464 (do_delete_current_line): when currline->next == NULL,
          // deleting clears the lone line in place (prev == NULL), moves cursor up to prev
          // (curr_window_line > 0), or scrolls top_of_win back to prev (curr_window_line == 0).
          if (isVeditEofTilde(lines, actualRow)) return true;
          if (curRow > 0 && actualRow === curRow - 1 && isVeditEofTilde(lines, curRow)) {
            return true;
          }
          if (actualRow === curRow && curRow <= 21 && isVeditEofTilde(lines, curRow + 1)) {
            const nowText = lines[actualRow] ?? '';
            if (
              nowText.trim() === '' ||
              (curRow === 0 && deletedLineText !== undefined && nowText !== deletedLineText)
            ) {
              return true;
            }
          }
        }
        return false;
      };

      const removeWaiter = () => {
        const idx = this.screenWaiters.indexOf(waiter);
        if (idx !== -1) this.screenWaiters.splice(idx, 1);
      };
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(maxTimer);
        if (quietTimer !== null) clearTimeout(quietTimer);
        removeWaiter();
        resolve({ updated, anchorMatched });
      };
      const armQuiet = (ms: number) => {
        if (quietTimer !== null) clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, ms);
      };
      const evaluate = () => {
        if (this.screenRevision !== revBefore) {
          updated = true;
        }
        if (!updated) return;
        if (!isEditorScreen(this.getScreenLines())) {
          finish();
          return;
        }
        if (expectedAnchor !== null) {
          if (checkAnchor()) {
            anchorMatched = true;
            armQuiet(anchorSettleMs);
          } else {
            // Do NOT settle early on a partial batch render where expectedAnchor hasn't arrived yet
            anchorMatched = false;
            if (quietTimer !== null) {
              clearTimeout(quietTimer);
              quietTimer = null;
            }
          }
        } else {
          armQuiet(quietMs);
        }
      };

      const maxTimer = setTimeout(finish, maxWaitMs);
      const waiter = {
        onUpdate: () => {
          if (done) return;
          evaluate();
          if (!done) {
            this.screenWaiters.push(waiter);
          }
        },
        onAbort: (err: Error) => {
          if (done) return;
          done = true;
          clearTimeout(maxTimer);
          if (quietTimer !== null) clearTimeout(quietTimer);
          reject(err);
        },
      };
      this.screenWaiters.push(waiter);
      evaluate();
    });
  }

  private delay(ms: number): Promise<void> {
    const signal = this.sessionAbortController.signal;
    if (signal.aborted) {
      return Promise.reject(
        signal.reason instanceof Error ? signal.reason : new Error('與 PTT 的連線已中斷'),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error('與 PTT 的連線已中斷'));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private delayAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
    const sessionSignal = this.sessionAbortController.signal;
    if (signal?.aborted || sessionSignal.aborted) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        sessionSignal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        resolve(false);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(true);
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
      sessionSignal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async finalizeSavedCredentials(epoch: number): Promise<void> {
    const pending = this.pendingRememberCreds;
    this.pendingRememberCreds = null;
    if (!pending || !this.authenticated || !isNativeApp() || epoch !== this.authEpoch) return;
    if (pending.remember) {
      const saved = await PttNative.saveCredentials({
        username: pending.username,
        password: pending.password,
      }).then(
        () => true,
        () => false,
      );
      if (!saved || epoch !== this.authEpoch || !this.authenticated) return;
      this.hasSavedCredentials = true;
      this.persistSavedUsername(pending.username);
      this.upsertSavedAccountLocal(pending.username);
      this.emit();
    } else {
      await PttNative.clearCredentials({ deactivateOnly: true }).catch(() => {});
      if (epoch !== this.authEpoch || !this.authenticated) return;
      this.hasSavedCredentials = false;
      this.persistSavedUsername(null);
      this.emit();
    }
  }

  async login(
    username: string,
    password: string,
    opts: {
      remember?: boolean;
      autoKeepDuplicate?: boolean;
      isAutoLogin?: boolean;
      isSilentAutoLogin?: boolean;
      fromSavedAccount?: boolean;
    } = {},
  ): Promise<void> {
    const cleanId = username.trim().replace(/,$/, '');
    if (!cleanId || !password) {
      throw new Error('請輸入帳號與密碼');
    }
    if (!opts.isAutoLogin) {
      this.assertNotInDdosHardGuard(cleanId);
    }

    if (!opts.isAutoLogin) {
      // Unconditionally invalidate queued ops enqueued before an explicit manual login.
      this.disconnectSeq++;
    }
    const epoch =
      opts.isAutoLogin && this.autoLoginPromise ? this.authEpoch : this.bumpAuthEpoch('開始登入');
    if (!opts.isAutoLogin) {
      this.autoLoginPromise = null;
    }
    if (this.username && !this.isSameUser(this.username, cleanId)) {
      this.username = null;
    }
    this.autoLoginSuppressed = false;
    const remember = opts.remember ?? true;
    const allowClearSavedCredentials = Boolean(opts.isAutoLogin || opts.fromSavedAccount);
    this.pendingRememberCreds = isNativeApp()
      ? { username: cleanId, password, remember }
      : null;

    let accountRemovedByCredsRejection = false;
    let initialBannerLines: ReadonlySet<string> | null = null;
    let lastLoginStepText = '';
    let lastLoginStepRev = -1;
    this.recordLoginAttempt(cleanId);

    const runLogin = async (): Promise<void> => {
    try {
      await this.connect({ forceReconnect: true, expectedEpoch: epoch, targetUsername: cleanId });
      this.assertAuthEpoch(epoch);
      this.setStatus(
        'logging_in',
        opts.isAutoLogin ? '正在自動重連 PTT…' : '等待 PTT 帳號提示...',
      );

      let initialScreen = await this.waitForCondition(
        (t) =>
          t.includes('請輸入代號') ||
          t.includes('guest') ||
          Boolean(detectPttLoginBlock(t)),
        10_000,
        '等待登入畫面',
      );
      this.assertAuthEpoch(epoch);
      if (!initialScreen.includes('請輸入代號') && !initialScreen.includes('guest')) {
        let initialBlock = detectPttLoginBlock(initialScreen);
        if (initialBlock) {
          // Split-packet guard: briefly wait for `請輸入代號`/`guest` (or transport close)
          // before persisting a cooldown, in case a normal welcome banner mentions DDoS/BOT first.
          try {
            initialScreen = await this.waitForCondition(
              (t) => t.includes('請輸入代號') || t.includes('guest'),
              250,
            );
          } catch {
            initialScreen = this.screen.getPlainText();
          }
          this.assertAuthEpoch(epoch);
          if (!initialScreen.includes('請輸入代號') && !initialScreen.includes('guest')) {
            initialBlock = detectPttLoginBlock(initialScreen) ?? initialBlock;
            this.pendingRememberCreds = null;
            this.recordLoginBlockCooldown(initialBlock, cleanId);
            this.teardownTransportOnly();
            this.setStatus(
              'error',
              initialBlock.kind === 'ddos_bot' ? 'PTT 暫時限制連線' : '登入失敗',
              initialBlock.message,
              cleanId,
            );
            throw new Error(initialBlock.message);
          }
        }
      }

      // Trailing comma instructs PTT to switch output stream to UTF-8
      initialBannerLines = detectPttLoginBlock(initialScreen)
        ? new Set(
            initialScreen
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
          )
        : null;
      const beforeUserRev = this.screenRevision;
      lastLoginStepText = initialScreen;
      lastLoginStepRev = beforeUserRev;
      this.decoder.armAutoUtf8Switch();
      this.sendRaw(`${cleanId},\r`);
      this.setStatus(
        'logging_in',
        opts.isAutoLogin ? '正在自動重連 PTT…' : '驗證密碼中...',
      );

      const afterUser = await this.waitForCondition(
        (t) =>
          t.includes('請輸入您的密碼') ||
          t.includes('無此帳號') ||
          (this.screenRevision !== beforeUserRev &&
            Boolean(this.detectFreshLoginBlock(t, initialBannerLines))),
        8_000,
        '驗證帳號',
      );
      this.assertAuthEpoch(epoch);

      if (afterUser.includes('無此帳號')) {
        accountRemovedByCredsRejection = true;
        this.pendingRememberCreds = null;
        this.clearAutoLoginGuard(cleanId);
        if (allowClearSavedCredentials) {
          if (this.isSameUser(this.savedUsername, cleanId)) {
            this.hasSavedCredentials = false;
            this.persistSavedUsername(null);
          }
          this.removeSavedAccountLocal(cleanId);
          if (isNativeApp()) {
            PttNative.clearCredentials({ username: cleanId }).catch(() => {});
          }
        }
        this.teardownTransportOnly();
        this.setStatus('error', '登入失敗', 'PTT 回報：無此帳號', cleanId);
        throw new Error('無此帳號');
      }
      if (!afterUser.includes('請輸入您的密碼')) {
        let userBlock = this.detectFreshLoginBlock(afterUser, initialBannerLines);
        if (userBlock) {
          userBlock = await this.settleDdosLoginBlock(userBlock, epoch);
          this.pendingRememberCreds = null;
          this.recordLoginBlockCooldown(userBlock, cleanId);
          this.teardownTransportOnly();
          this.setStatus(
            'error',
            userBlock.kind === 'ddos_bot' ? 'PTT 暫時限制連線' : '登入失敗',
            userBlock.message,
            cleanId,
          );
          throw new Error(userBlock.message);
        }
      }

      const beforePass = this.screen.getPlainText();
      const beforePassRev = this.screenRevision;
      // PTT reverts to Big5 when rejecting a password after `<username>,`; arm chunk-safe
      // UTF-8 -> Big5 fallback during password verification so rejection is detected immediately.
      this.decoder.setBig5Fallback(true);
      this.sendRaw(`${password}\r`);
      if (this.cachedFavoritesOwner && !this.isSameUser(this.cachedFavoritesOwner, cleanId)) {
        this.clearFavoritesCache();
      }
      if (this.cachedMailOwner && !this.isSameUser(this.cachedMailOwner, cleanId)) {
        this.clearMailCache();
      }
      this.username = cleanId;
      try {
        await this.waitForScreenUpdate(beforePass, 4_000, beforePassRev);
      } catch (err) {
        this.assertAuthEpoch(epoch);
        const snapText = this.screen.getPlainText();
        const postPassChanged = this.screenRevision !== beforePassRev || snapText !== beforePass;
        const hasWrongPass =
          snapText.includes('密碼不對') || snapText.includes('密碼錯誤次數過多');
        const snapBlock =
          postPassChanged && !hasWrongPass
            ? this.detectFreshLoginBlock(snapText, initialBannerLines)
            : null;
        if (snapBlock && (snapBlock.kind === 'ddos_bot' || snapBlock.kind === 'rate_limit')) {
          this.username = null;
          this.pendingRememberCreds = null;
          this.recordLoginBlockCooldown(snapBlock, cleanId);
          this.teardownTransportOnly();
          this.setStatus(
            'error',
            snapBlock.kind === 'ddos_bot' ? 'PTT 暫時限制連線' : '登入失敗',
            snapBlock.message,
            cleanId,
          );
          throw new Error(snapBlock.message);
        }
        if (
          !snapText.includes('密碼不對') &&
          !snapText.includes('密碼錯誤次數過多') &&
          !(postPassChanged && (snapText.includes('帳號系統維護中') || Boolean(snapBlock)))
        ) {
          throw err;
        }
      }
      this.assertAuthEpoch(epoch);
      await this.continuePostLoginFlow(Boolean(opts.autoKeepDuplicate), {
        epoch,
        loginUsername: cleanId,
        allowClearSavedCredentials,
        verifyPassword: true,
        isSilentAutoLogin: Boolean(opts.isSilentAutoLogin),
        initialBannerLines,
      });
      this.assertAuthEpoch(epoch);

      try {
        window.localStorage.setItem(LAST_USER_STORAGE_KEY, cleanId);
      } catch {
        // ignore
      }

      if (this.authenticated) {
        this.recordLoginSuccess(cleanId, Boolean(opts.isSilentAutoLogin));
        await this.finalizeSavedCredentials(epoch);
        this.emit();
      }
    } catch (err) {
      let finalErr: unknown = err;
      if (epoch === this.authEpoch) {
        this.pendingRememberCreds = null;
        const blockErr = this.captureDisconnectedLoginBlock(
          err,
          epoch,
          cleanId,
          lastLoginStepText,
          lastLoginStepRev,
          initialBannerLines,
        );
        if (blockErr) {
          finalErr = blockErr;
        }
        const isWrongPassword = finalErr instanceof Error && finalErr.message === '密碼不對';
        const isSilentBgPause =
          finalErr instanceof Error && finalErr.message === SILENT_BACKGROUND_PAUSE_ERROR;
        if (!accountRemovedByCredsRejection && !isWrongPassword && !isSilentBgPause) {
          this.recordLoginFailure(cleanId);
        }
        if (isSilentBgPause) {
          this.setStatus(
            'disconnected',
            this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
          );
        } else if (!blockErr && !this.isolateForeignLoginFailure(cleanId)) {
          this.failIfStillLoggingIn(finalErr, '登入失敗，請稍後重試', cleanId);
        }
      }
      throw finalErr;
    } finally {
      if (epoch === this.authEpoch) {
        this.decoder.setBig5Fallback(false);
      }
    }
    };

    if (opts.isAutoLogin) {
      return runLogin();
    }
    const loginPromise = runLogin();
    this.activeLoginPromise = loginPromise;
    this.activeLoginUser = cleanId;
    try {
      return await loginPromise;
    } finally {
      if (this.activeLoginPromise === loginPromise) {
        this.activeLoginPromise = null;
        this.activeLoginUser = null;
      }
    }
  }

  private isolateForeignLoginFailure(targetUsername: string | null): boolean {
    if (
      !this.hasSavedCredentials ||
      !this.savedUsername ||
      !targetUsername ||
      this.isSameUser(this.savedUsername, targetUsername)
    ) {
      return false;
    }
    const versionBefore = this.version;
    if (!this.authenticated) {
      this.username = null;
    }
    const clearedBoardAttrs = this.isTransportOpen() ? this.teardownTransportOnly() : false;
    this.setStatus('disconnected', STANDBY_STATUS_MESSAGE);
    if (clearedBoardAttrs && this.version === versionBefore) {
      this.emit();
    }
    return true;
  }

  private failIfStillLoggingIn(
    err: unknown,
    fallback: string,
    errorOwner?: string | null,
  ): void {
    if (this.status === 'logging_in') {
      const msg = err instanceof Error ? err.message : fallback;
      this.setStatus('error', '登入失敗', msg, errorOwner);
    }
  }

  /**
   * Inspects the last terminal screen when a login / duplicate-confirm / 2FA / post-login step
   * fails (e.g. PTT emits `[PTT DDoS/BOT 偵測系統]` and drops the WebSocket inside the 65 ms
   * `waitForScreenUpdate` settle window), persisting the cooldown and setting `status: 'error'`
   * even after `wsClose` has transitioned status to `'disconnected'`.
   */
  /**
   * Detects login-block banners while ignoring lines already present in the initial welcome
   * banner whenever the login prompt (`請輸入代號`) is still on screen. Any *newly* added
   * row (e.g. a real post-password `[PTT DDoS/BOT 偵測系統]` or rate-limit line printed on
   * row 22/23 without clearing row 20) is still detected immediately.
   */
  private detectFreshLoginBlock(
    text: string,
    initialBannerLines: ReadonlySet<string> | null | undefined,
  ) {
    if (!initialBannerLines || initialBannerLines.size === 0 || !text.includes('請輸入代號')) {
      return detectPttLoginBlock(text);
    }
    const freshText = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !initialBannerLines.has(line))
      .join('\n');
    return freshText ? detectPttLoginBlock(freshText) : null;
  }

  private captureDisconnectedLoginBlock(
    _err: unknown,
    epoch: number,
    owner: string | null | undefined,
    beforeText: string,
    beforeRev: number,
    initialBannerLines: ReadonlySet<string> | null = null,
  ): Error | null {
    if (this.authenticated || epoch !== this.authEpoch) return null;
    const snapText = this.screen.getPlainText();
    if (beforeRev >= 0 && this.screenRevision === beforeRev && snapText === beforeText) return null;
    const block = this.detectFreshLoginBlock(snapText, initialBannerLines);
    if (!block) return null;
    if (this.status === 'error') {
      return null;
    }
    this.username = null;
    this.pendingRememberCreds = null;
    if (block.kind === 'ddos_bot' || block.kind === 'rate_limit') {
      this.recordLoginBlockCooldown(block, owner);
    }
    const versionBefore = this.version;
    const clearedBoardAttrs = this.teardownTransportOnly();
    if (!this.isolateForeignLoginFailure(owner ?? null)) {
      this.setStatus(
        'error',
        block.kind === 'ddos_bot' ? 'PTT 暫時限制連線' : '登入失敗',
        block.message,
        owner,
      );
    }
    if (clearedBoardAttrs && this.version === versionBefore) {
      this.emit();
    }
    return new Error(block.message);
  }

  async respondKickDuplicate(kick: boolean): Promise<void> {
    if (this.status !== 'needs_kick_confirm') return;
    const epoch = this.authEpoch;
    const attemptingUser = this.username;
    const before = this.screen.getPlainText();
    const beforeRev = this.screenRevision;
    const run = async (): Promise<void> => {
      this.setStatus('logging_in', kick ? '正在剔除其他重複登入...' : '保留其他連線並繼續登入...');
      this.sendRaw(kick ? 'y\r' : 'n\r');
      try {
        await this.waitForScreenUpdate(before, 4_000, beforeRev);
        this.assertAuthEpoch(epoch);
        await this.continuePostLoginFlow(false, {
          initialSentDuplicate: true,
          epoch,
          loginUsername: attemptingUser ?? undefined,
        });
        this.assertAuthEpoch(epoch);
        if (this.authenticated) {
          this.recordLoginSuccess(attemptingUser, false);
          await this.finalizeSavedCredentials(epoch);
          this.emit();
        }
      } catch (err) {
        let finalErr: unknown = err;
        if (epoch === this.authEpoch) {
          this.pendingRememberCreds = null;
          const blockErr = this.captureDisconnectedLoginBlock(
            err,
            epoch,
            attemptingUser,
            before,
            beforeRev,
          );
          if (blockErr) {
            finalErr = blockErr;
          }
          this.recordLoginFailure(attemptingUser);
          if (!blockErr && !this.isolateForeignLoginFailure(attemptingUser)) {
            this.failIfStillLoggingIn(finalErr, '處理重複登入失敗，請稍後重試', attemptingUser);
          }
        }
        throw finalErr;
      }
    };
    const pendingPromise = run();
    this.activeLoginPromise = pendingPromise;
    this.activeLoginUser = attemptingUser;
    try {
      return await pendingPromise;
    } finally {
      if (this.activeLoginPromise === pendingPromise) {
        this.activeLoginPromise = null;
        this.activeLoginUser = null;
      }
    }
  }

  async submit2faCode(code: string): Promise<void> {
    if (this.status !== 'needs_2fa') return;
    const trimmed = code.trim();
    if (!trimmed) return;
    const epoch = this.authEpoch;
    const attemptingUser = this.username;
    const before = this.screen.getPlainText();
    const beforeRev = this.screenRevision;
    const run = async (): Promise<void> => {
      this.setStatus('logging_in', '提交兩步驟驗證碼...');
      this.sendRaw(`${trimmed}\r`);
      try {
        await this.waitForScreenUpdate(before, 4_000, beforeRev);
        this.assertAuthEpoch(epoch);
        await this.continuePostLoginFlow(false, {
          initialSubmitted2fa: true,
          before2faText: before,
          before2faRev: beforeRev,
          submitted2faCode: trimmed,
          epoch,
          loginUsername: attemptingUser ?? undefined,
        });
        this.assertAuthEpoch(epoch);
        if (this.authenticated) {
          this.recordLoginSuccess(attemptingUser, false);
          await this.finalizeSavedCredentials(epoch);
          this.emit();
        }
      } catch (err) {
        let finalErr: unknown = err;
        if (epoch === this.authEpoch) {
          this.pendingRememberCreds = null;
          const blockErr = this.captureDisconnectedLoginBlock(
            err,
            epoch,
            attemptingUser,
            before,
            beforeRev,
          );
          if (blockErr) {
            finalErr = blockErr;
          }
          this.recordLoginFailure(attemptingUser);
          if (!blockErr && !this.isolateForeignLoginFailure(attemptingUser)) {
            this.failIfStillLoggingIn(finalErr, '兩步驟驗證失敗，請稍後重試', attemptingUser);
          }
        }
        throw finalErr;
      }
    };
    const pendingPromise = run();
    this.activeLoginPromise = pendingPromise;
    this.activeLoginUser = attemptingUser;
    try {
      return await pendingPromise;
    } finally {
      if (this.activeLoginPromise === pendingPromise) {
        this.activeLoginPromise = null;
        this.activeLoginUser = null;
      }
    }
  }

  private is2faErrorText(text: string): boolean {
    if (
      text.includes('驗證碼錯誤') ||
      text.includes('驗證失敗') ||
      text.includes('認證碼錯誤') ||
      text.includes('不正確')
    ) {
      return true;
    }
    return (
      text.includes('兩步驟驗證') &&
      (text.includes('錯誤') ||
        text.includes('失敗') ||
        text.includes('無效') ||
        text.includes('重新輸入') ||
        text.includes('重試'))
    );
  }

  private isOnly2faEcho(
    currentText: string,
    beforeText: string,
    submittedCode: string,
  ): boolean {
    if (currentText === beforeText) return false;
    const beforeLines = beforeText.split('\n').map((l) => l.trimEnd());
    const currLines = currentText.split('\n').map((l) => l.trimEnd());
    if (beforeLines.length !== currLines.length) return false;

    let changedCount = 0;
    for (let i = 0; i < currLines.length; i++) {
      const prev = beforeLines[i];
      const next = currLines[i];
      if (prev === next) continue;
      changedCount++;
      if (!next.startsWith(prev)) return false;
      const appended = next.slice(prev.length).trim();
      if (!appended) continue;
      const isCodePrefix = submittedCode.startsWith(appended);
      const isMask =
        /^[*\u2022\u25cf]+$/.test(appended) && appended.length <= submittedCode.length;
      if (!isCodePrefix && !isMask) return false;
    }
    return changedCount > 0;
  }

  private async continuePostLoginFlow(
    autoKeepDuplicate: boolean,
    opts: {
      initialSentDuplicate?: boolean;
      initialSubmitted2fa?: boolean;
      before2faText?: string;
      before2faRev?: number;
      submitted2faCode?: string;
      epoch?: number;
      loginUsername?: string;
      allowClearSavedCredentials?: boolean;
      verifyPassword?: boolean;
      isSilentAutoLogin?: boolean;
      initialBannerLines?: ReadonlySet<string> | null;
    } = {},
  ): Promise<void> {
    const epoch = opts.epoch ?? this.authEpoch;
    const loginUser = opts.loginUsername ?? this.username;
    const initialBannerLines = opts.initialBannerLines ?? null;
    let lastStepText = this.screen.getPlainText();
    let lastStepRev = this.screenRevision;
    const waitPostStep = async (before: string, timeoutMs: number, beforeRev: number) => {
      lastStepText = before;
      lastStepRev = beforeRev;
      await this.waitForScreenUpdate(before, timeoutMs, beforeRev);
    };
    let sentDuplicate = Boolean(opts.initialSentDuplicate);
    let submitted2fa = Boolean(opts.initialSubmitted2fa);
    const before2faText = opts.before2faText;
    const before2faRev = opts.before2faRev;
    const submitted2faCode = opts.submitted2faCode;
    let sentWrongAttempt = false;
    let sentSkipRecover = false;
    let sentSkipNewFav = false;
    let mailboxQuotaWarning: MailboxQuotaPrompt | null = null;
    let sentDismissMailboxWarn = false;
    let sentExitMailboxInbox = false;
    let nextTmpbufSlot = 0;
    let pending2faError: string | null = null;

    const formatMailboxQuotaRatio = (prompt: MailboxQuotaPrompt | null): string =>
      prompt && prompt.count !== null && prompt.limit !== null
        ? `（${prompt.count}/${prompt.limit} 封）`
        : '';
    const formatMailboxQuotaTidyError = (prompt: MailboxQuotaPrompt): string =>
      `站內信箱遠超出上限${formatMailboxQuotaRatio(prompt)}，PTT 強制要求先整理並刪除部分信件後才能進入主選單，請先至 term.ptt.cc 整理後再登入`;
    const formatMailboxQuotaStuckError = (prompt: MailboxQuotaPrompt | null): string =>
      `站內信箱超出上限${formatMailboxQuotaRatio(prompt)}，無法自動略過信箱檢查，請先至 term.ptt.cc 整理信件後再登入`;

    const isRestoreBackupHeader = (l: readonly string[]): boolean => {
      const row0 = l[0] ?? '';
      return row0.includes('編輯器自動復原') || row0.includes('暫存檔已有內容');
    };
    const isAnyRecoveryPrompt = (l: string[], t: string): boolean =>
      isTmpbufOverwritePrompt(l) ||
      isTmpbufSelectPrompt(l) ||
      isUnfinishedEditRecoveryPrompt(t);
    const TMPBUF_FULL_MSG =
      'PTT 有未完成的文章草稿，且暫存檔 0-9 皆已有內容，請先至 term.ptt.cc 整理暫存檔後再登入（已保留原草稿與暫存檔）';
    const TMPBUF_SAVE_FAIL_MSG =
      '無法將未完成的文章草稿寫入暫存檔，請先至 term.ptt.cc 處理後再登入（已保留原草稿與暫存檔）';
    const abortRecovery = (msg: string): never => {
      const targetUser = loginUser || this.username;
      this.username = null;
      this.pendingRememberCreds = null;
      this.teardownTransportOnly();
      this.setStatus('error', '登入需要進一步驗證', msg, targetUser);
      throw new Error(msg);
    };
    const catchRecoveryTimeout = (err: unknown): null => {
      if (!this.isTransportOpen() || epoch !== this.authEpoch) {
        throw err;
      }
      return null;
    };

    const isStaleMaxDuplicatePrompt = (t: string): boolean =>
      sentDuplicate &&
      t.includes('您想刪除其他重複登入') &&
      !t.includes('無法登入') &&
      !t.includes('再見');

    const isPasswordLockedText = (t: string): boolean => t.includes('密碼錯誤次數過多');

    const getSystemUnavailableMessage = (t: string): string | null => {
      if (
        t.includes('【主功能表】') ||
        t.includes('(F)avorite') ||
        t.includes('請按任意鍵繼續') ||
        t.includes('任意鍵')
      ) {
        return null;
      }
      if (t.includes('帳號系統維護中')) return 'PTT 帳號系統維護中，暫時無法登入，請稍後再試';
      if (t.includes('部份系統正在維護中') || t.includes('系統正在維護中')) {
        return 'PTT 系統維護中，請稍後再試';
      }
      if (t.includes('由於人數過多')) return 'PTT 目前人數過多，請稍後再試';
      return null;
    };

    const getInteractiveAccountPromptMessage = (t: string): string | null => {
      if (t.includes('【主功能表】') || t.includes('(F)avorite')) return null;
      if (t.includes('驗證聯絡信箱')) {
        return '此帳號需要先驗證聯絡信箱，請先至 term.ptt.cc 完成驗證後再登入';
      }
      if (t.includes('閒置帳號')) {
        return '此帳號目前為閒置帳號，請先至 term.ptt.cc 完成解鎖後再登入';
      }
      if (t.includes('接受這份使用者條款')) {
        return 'PTT 需要先確認最新版使用者條款，請先至 term.ptt.cc 完成後再登入';
      }
      return null;
    };

    const isNewFavPromptText = (t: string): boolean =>
      !sentSkipNewFav && /找到\s*\d+\s*個新看板/.test(t) && t.includes('我的最愛');

    const is2faChallengeText = (t: string): boolean =>
      t.includes('兩步驟驗證') ||
      t.includes('兩階段驗證') ||
      (t.includes('2FA') && t.includes('驗證碼'));

    const isBig5RevertedLoginPrompt = (t: string): boolean => {
      if (!opts.verifyPassword || !this.decoder.hasFallenBackToBig5()) return false;
      if (
        t.includes('【主功能表】') ||
        t.includes('(F)avorite') ||
        t.includes('密碼正確') ||
        t.includes('請按任意鍵繼續') ||
        t.includes('任意鍵')
      ) {
        return false;
      }
      // Require a fresh blank login prompt line so the prior row-20 echo (`username,`) never matches.
      return t.split('\n').some((line) => /請輸入代號[^\n]*[:：]\s*$/.test(line));
    };

    const isFresh2faError = (t: string): boolean => {
      if (!this.is2faErrorText(t)) return false;
      if (before2faRev !== undefined && this.screenRevision === before2faRev) return false;
      if (
        before2faText !== undefined &&
        submitted2faCode &&
        this.isOnly2faEcho(t, before2faText, submitted2faCode)
      ) {
        return false;
      }
      return true;
    };

    try {
      for (let step = 0; step < 20; step++) {
        this.assertAuthEpoch(epoch);
        let text: string;
        try {
          text = await this.waitForCondition(
            (t) => {
              const l = this.getScreenLines();
              if (
                isTmpbufOverwritePrompt(l) ||
                isTmpbufSelectPrompt(l) ||
                isModernUnfinishedEditRecoveryPrompt(l) ||
                (!sentSkipRecover && isUnfinishedEditRecoveryPrompt(t))
              ) {
                return true;
              }
              // Hold while restore_backup's vs_hdr arrived before getdata() so raw draft text
              // rendered by show_file() on rows 3..20 cannot spoof 【主功能表】 or 任意鍵.
              if (isRestoreBackupHeader(l)) {
                return false;
              }
              // Inspect row-23 mailbox quota vmsg and m_read() inbox BEFORE whole-screen login
              // checks so `MAILBOX_LIMIT_WARN` is recorded before generic 任意鍵 dismissal and
              // mail subjects on rows 3..22 can never spoof 【主功能表】/任意鍵/密碼不對.
              const mailboxQuota = detectMailboxQuotaPrompt(l);
              if (mailboxQuota) {
                return (
                  mailboxQuota.kind === 'tidy' || sentExitMailboxInbox || !sentDismissMailboxWarn
                );
              }
              if (isMailInboxScreen(l)) {
                return Boolean(mailboxQuotaWarning) && !sentExitMailboxInbox;
              }
              return (
                t.includes('【主功能表】') ||
                t.includes('(F)avorite') ||
                t.includes('密碼不對') ||
                isPasswordLockedText(t) ||
                Boolean(getSystemUnavailableMessage(t)) ||
                Boolean(getInteractiveAccountPromptMessage(t)) ||
                isBig5RevertedLoginPrompt(t) ||
                Boolean(this.detectFreshLoginBlock(t, initialBannerLines)) ||
                (!sentDuplicate && t.includes('您想刪除其他重複登入')) ||
                (!submitted2fa && is2faChallengeText(t)) ||
                (submitted2fa && isFresh2faError(t)) ||
                (!sentWrongAttempt && t.includes('您要刪除以上錯誤嘗試')) ||
                isNewFavPromptText(t) ||
                t.includes('請按任意鍵繼續') ||
                t.includes('任意鍵') ||
                isPagerScreen(l) ||
                (t.includes('已超過最大重複登入') && !isStaleMaxDuplicatePrompt(t))
              );
            },
            sentDuplicate ? 20_000 : 9_000,
            '完成登入驗證',
          );
        } catch (err) {
          if (err instanceof Error && err.message.includes('等待 PTT 回應逾時')) {
            const snippet = formatSanitizedLoginSnippet(this.getScreenLines(), loginUser);
            if (snippet) {
              throw new Error(`${err.message}（PTT 畫面：${snippet}）`);
            }
          }
          throw err;
        }
        this.assertAuthEpoch(epoch);

        // Handle restore_backup / ask_tmpbuf(2) BEFORE whole-screen login checks so raw draft
        // text rendered by show_file() on rows 3..20 can never spoof 【主功能表】/任意鍵/密碼不對.
        const curLines = this.getScreenLines();
        if (
          isTmpbufOverwritePrompt(curLines) ||
          isTmpbufSelectPrompt(curLines) ||
          isModernUnfinishedEditRecoveryPrompt(curLines)
        ) {
          let tmpbufStalls = 0;
          let exitedRecovery = false;
          for (let rStep = 0; rStep < 45; rStep++) {
            this.assertAuthEpoch(epoch);
            const rLines = this.getScreenLines();
            if (isTmpbufOverwritePrompt(rLines)) {
              const beforeRev = this.screenRevision;
              this.sendRaw('n\r');
              nextTmpbufSlot++;
              await this.waitForLines(
                (l) =>
                  this.screenRevision !== beforeRev &&
                  (isTmpbufSelectPrompt(l) ||
                    isUnfinishedEditRecoveryPrompt(l.join('\n')) ||
                    (!isTmpbufOverwritePrompt(l) && !isRestoreBackupHeader(l))),
                nextTmpbufSlot > 9 ? 1_000 : 4_000,
              ).catch(catchRecoveryTimeout);
              this.assertAuthEpoch(epoch);
              const afterNoLines = this.getScreenLines();
              if (
                nextTmpbufSlot > 9 &&
                (isAnyRecoveryPrompt(afterNoLines, this.screen.getPlainText()) ||
                  isRestoreBackupHeader(afterNoLines))
              ) {
                abortRecovery(TMPBUF_FULL_MSG);
              }
              tmpbufStalls = 0;
              continue;
            }
            if (isTmpbufSelectPrompt(rLines)) {
              if (nextTmpbufSlot > 9) {
                abortRecovery(TMPBUF_FULL_MSG);
              }
              const beforeRev = this.screenRevision;
              this.sendRaw(`${nextTmpbufSlot}\r`);
              const afterSlot = await this.waitForLines(
                (l) =>
                  this.screenRevision !== beforeRev &&
                  (isTmpbufOverwritePrompt(l) ||
                    (!isTmpbufSelectPrompt(l) && !isRestoreBackupHeader(l)) ||
                    (!isTmpbufSelectPrompt(l) && isUnfinishedEditRecoveryPrompt(l.join('\n')))),
                2_500,
              ).catch(catchRecoveryTimeout);
              this.assertAuthEpoch(epoch);
              if (afterSlot === null && isTmpbufSelectPrompt(this.getScreenLines())) {
                tmpbufStalls++;
                nextTmpbufSlot++;
                if (tmpbufStalls >= 3 || nextTmpbufSlot > 9) {
                  abortRecovery(TMPBUF_SAVE_FAIL_MSG);
                }
              } else {
                tmpbufStalls = 0;
              }
              continue;
            }
            if (isModernUnfinishedEditRecoveryPrompt(rLines)) {
              if (nextTmpbufSlot > 9) {
                abortRecovery(TMPBUF_FULL_MSG);
              }
              const beforeRev = this.screenRevision;
              this.sendRaw('s\r');
              const afterS = await this.waitForLines(
                (l) =>
                  this.screenRevision !== beforeRev &&
                  (isTmpbufSelectPrompt(l) ||
                    isTmpbufOverwritePrompt(l) ||
                    (!isUnfinishedEditRecoveryPrompt(l.join('\n')) && !isRestoreBackupHeader(l))),
                4_000,
              ).catch(catchRecoveryTimeout);
              this.assertAuthEpoch(epoch);
              if (afterS === null && isModernUnfinishedEditRecoveryPrompt(this.getScreenLines())) {
                abortRecovery(TMPBUF_SAVE_FAIL_MSG);
              }
              tmpbufStalls = 0;
              continue;
            }
            if (isRestoreBackupHeader(rLines)) {
              const beforeRev = this.screenRevision;
              const afterHdr = await this.waitForLines(
                (l) =>
                  this.screenRevision !== beforeRev &&
                  (!isRestoreBackupHeader(l) ||
                    isTmpbufOverwritePrompt(l) ||
                    isTmpbufSelectPrompt(l) ||
                    isUnfinishedEditRecoveryPrompt(l.join('\n'))),
                3_000,
              ).catch(catchRecoveryTimeout);
              this.assertAuthEpoch(epoch);
              if (afterHdr === null && isRestoreBackupHeader(this.getScreenLines())) {
                abortRecovery(TMPBUF_SAVE_FAIL_MSG);
              }
              continue;
            }
            exitedRecovery = true;
            break;
          }
          if (!exitedRecovery) {
            abortRecovery(TMPBUF_FULL_MSG);
          }
          continue;
        }
        if (!sentSkipRecover && isUnfinishedEditRecoveryPrompt(text)) {
          const beforeRev = this.screenRevision;
          this.sendRaw('n\r');
          sentSkipRecover = true;
          await waitPostStep(text, 2_000, beforeRev);
          continue;
        }
        if (isRestoreBackupHeader(curLines)) {
          await this.delay(150);
          continue;
        }

        // Handle check_mailbox_quota() (`mbbsd/mbbsd.c:1119-1127`) BEFORE whole-screen login
        // checks so `MAILBOX_LIMIT_WARN` is dismissed and exited via one-shot `q` from `m_read()`,
        // while `>= MAILBOX_LIMIT_TIDY` (`遠超出上限`) aborts cleanly without looping, and mail
        // subjects on rows 3..22 can never spoof `【主功能表】` or `密碼不對`.
        const abortMailboxQuota = (msg: string): never => {
          const targetUser = loginUser || this.username;
          this.username = null;
          this.pendingRememberCreds = null;
          this.teardownTransportOnly();
          this.setStatus('error', '登入需要進一步驗證', msg, targetUser);
          throw new Error(msg);
        };
        const curMailboxQuota = detectMailboxQuotaPrompt(curLines);
        if (curMailboxQuota) {
          if (curMailboxQuota.kind === 'tidy' || sentExitMailboxInbox) {
            abortMailboxQuota(
              curMailboxQuota.kind === 'tidy'
                ? formatMailboxQuotaTidyError(curMailboxQuota)
                : formatMailboxQuotaStuckError(curMailboxQuota),
            );
          }
          mailboxQuotaWarning = curMailboxQuota;
          if (!sentDismissMailboxWarn) {
            const beforeRev = this.screenRevision;
            this.sendRaw(' ');
            sentDismissMailboxWarn = true;
            await this.waitForLines(
              (l) =>
                this.screenRevision !== beforeRev &&
                (isMailInboxScreen(l) ||
                  isMainMenuScreen(l) ||
                  detectMailboxQuotaPrompt(l)?.kind !== 'warn'),
              3_500,
            ).catch(catchRecoveryTimeout);
            this.assertAuthEpoch(epoch);
            continue;
          }
          await this.delay(150);
          continue;
        }
        if (isMailInboxScreen(curLines)) {
          if (mailboxQuotaWarning && !sentExitMailboxInbox) {
            const beforeRev = this.screenRevision;
            this.sendRaw('q');
            sentExitMailboxInbox = true;
            await this.waitForLines(
              (l) =>
                this.screenRevision !== beforeRev &&
                (Boolean(detectMailboxQuotaPrompt(l)) || !isMailInboxScreen(l)),
              4_000,
            ).catch(catchRecoveryTimeout);
            this.assertAuthEpoch(epoch);
            const afterExitLines = this.getScreenLines();
            const afterExitQuota = detectMailboxQuotaPrompt(afterExitLines);
            if (afterExitQuota) {
              abortMailboxQuota(
                afterExitQuota.kind === 'tidy'
                  ? formatMailboxQuotaTidyError(afterExitQuota)
                  : formatMailboxQuotaStuckError(afterExitQuota),
              );
            }
            if (isMailInboxScreen(afterExitLines)) {
              abortMailboxQuota(formatMailboxQuotaStuckError(mailboxQuotaWarning));
            }
            continue;
          }
          await this.delay(150);
          continue;
        }

        if (isPasswordLockedText(text)) {
          const lockedUser = loginUser || this.username;
          this.username = null;
          this.pendingRememberCreds = null;
          const msg = '密碼錯誤次數過多，帳號暫時鎖定，請稍後再試';
          this.teardownTransportOnly();
          this.setStatus('error', '登入失敗', msg, lockedUser);
          throw new Error(msg);
        }
        const sysUnavailableMsg = getSystemUnavailableMessage(text);
        if (sysUnavailableMsg) {
          const targetUser = loginUser || this.username;
          this.username = null;
          this.pendingRememberCreds = null;
          this.teardownTransportOnly();
          this.setStatus('error', '登入失敗', sysUnavailableMsg, targetUser);
          throw new Error(sysUnavailableMsg);
        }
        const interactiveMsg = getInteractiveAccountPromptMessage(text);
        if (interactiveMsg) {
          const targetUser = loginUser || this.username;
          this.username = null;
          this.pendingRememberCreds = null;
          this.teardownTransportOnly();
          this.setStatus('error', '登入需要進一步驗證', interactiveMsg, targetUser);
          throw new Error(interactiveMsg);
        }
        if (text.includes('密碼不對') || isBig5RevertedLoginPrompt(text)) {
          const failingUser = loginUser || this.username;
          this.username = null;
          this.pendingRememberCreds = null;
          if (opts.allowClearSavedCredentials) {
            if (failingUser) {
              this.removeSavedAccountLocal(failingUser);
              this.clearLoginCooldown(failingUser);
              this.clearAutoLoginGuard(failingUser);
              if (this.isSameUser(this.savedUsername, failingUser) || !this.savedUsername) {
                this.hasSavedCredentials = false;
                this.persistSavedUsername(null);
              }
              if (isNativeApp()) {
                PttNative.clearCredentials({ username: failingUser }).catch(() => {});
              }
            } else {
              this.hasSavedCredentials = false;
              this.persistSavedUsername(null);
              this.clearLoginCooldown();
              this.clearAutoLoginGuard();
              if (isNativeApp()) {
                PttNative.clearCredentials().catch(() => {});
              }
            }
          }
          this.teardownTransportOnly();
          this.setStatus('error', '登入失敗', '密碼不對或帳號無法登入', failingUser);
          throw new Error('密碼不對');
        }
        if (text.includes('【主功能表】') || text.includes('(F)avorite')) {
          this.decoder.setEncoding('utf-8');
          this.setStatus('logged_in', `已登入 PTT（${this.username}）`);
          return;
        }
        let postBlock = this.detectFreshLoginBlock(text, initialBannerLines);
        if (postBlock) {
          postBlock = await this.settleDdosLoginBlock(postBlock, epoch);
          const blockedUser = loginUser || this.username;
          this.username = null;
          this.pendingRememberCreds = null;
          this.recordLoginBlockCooldown(postBlock, blockedUser);
          this.teardownTransportOnly();
          this.setStatus(
            'error',
            postBlock.kind === 'ddos_bot' ? 'PTT 暫時限制連線' : '登入失敗',
            postBlock.message,
            blockedUser,
          );
          throw new Error(postBlock.message);
        }
        if (text.includes('已超過最大重複登入') && !isStaleMaxDuplicatePrompt(text)) {
          const isSilentAuto = Boolean(opts.isSilentAutoLogin && this.autoLoginSilent);
          if (
            !sentDuplicate &&
            (!autoKeepDuplicate || !isSilentAuto) &&
            text.includes('您想刪除其他重複登入')
          ) {
            this.setStatus(
              'needs_kick_confirm',
              '已超過最大重複登入次數，是否刪除其他連線？',
              '已超過 PTT 最大重複登入次數，請刪除其他連線以繼續登入',
              loginUser,
            );
            return;
          }
          this.username = null;
          this.pendingRememberCreds = null;
          this.teardownTransportOnly();
          const msg = '已超過 PTT 最大重複登入連線數上限，請先登出其他裝置或選擇刪除其他連線';
          this.setStatus('error', '登入失敗', msg, loginUser);
          throw new Error(msg);
        }
        if (!sentDuplicate && text.includes('您想刪除其他重複登入')) {
          if (autoKeepDuplicate) {
            const beforeRev = this.screenRevision;
            this.sendRaw('n\r');
            sentDuplicate = true;
            await waitPostStep(text, 2_500, beforeRev);
            continue;
          }
          this.setStatus('needs_kick_confirm', '偵測到其他重複登入連線，是否刪除？');
          return;
        }
        if (submitted2fa && isFresh2faError(text)) {
          if (text.includes('請按任意鍵繼續') || text.includes('任意鍵')) {
            pending2faError = '兩步驟驗證碼錯誤，請重新輸入';
            submitted2fa = false;
            const beforeRev = this.screenRevision;
            this.sendRaw(' ');
            await waitPostStep(text, 2_000, beforeRev);
            continue;
          }
          this.setStatus(
            'needs_2fa',
            '請輸入 PTT 兩步驟驗證碼 (2FA)',
            '兩步驟驗證碼錯誤，請重新輸入',
            loginUser,
          );
          return;
        }
        if (!submitted2fa && is2faChallengeText(text)) {
          const isSilentAuto = Boolean(opts.isSilentAutoLogin && this.autoLoginSilent);
          if (isSilentAuto) {
            this.username = null;
            this.pendingRememberCreds = null;
            this.teardownTransportOnly();
            this.setStatus(
              'disconnected',
              this.hasSavedCredentials ? STANDBY_STATUS_MESSAGE : '尚未連線至 PTT',
            );
            return;
          }
          this.setStatus('needs_2fa', '請輸入 PTT 兩步驟驗證碼 (2FA)', pending2faError, loginUser);
          return;
        }
        if (!sentWrongAttempt && text.includes('您要刪除以上錯誤嘗試')) {
          const beforeRev = this.screenRevision;
          this.sendRaw('n\r');
          sentWrongAttempt = true;
          if (!text.includes('您想刪除其他重複登入')) {
            sentDuplicate = false;
          }
          await waitPostStep(text, 2_000, beforeRev);
          continue;
        }
        if (isNewFavPromptText(text)) {
          const beforeRev = this.screenRevision;
          this.sendRaw('n\r');
          sentSkipNewFav = true;
          await waitPostStep(text, 2_000, beforeRev);
          continue;
        }
        if (text.includes('請按任意鍵繼續') || text.includes('任意鍵')) {
          const beforeRev = this.screenRevision;
          this.sendRaw(' ');
          if (!text.includes('您想刪除其他重複登入')) {
            sentDuplicate = false;
          }
          if (!is2faChallengeText(text)) {
            submitted2fa = false;
          }
          await waitPostStep(text, 2_000, beforeRev);
          continue;
        }
        if (isPagerScreen(this.getScreenLines())) {
          const beforeRev = this.screenRevision;
          this.sendRaw('q');
          await waitPostStep(text, 2_000, beforeRev);
          continue;
        }
        await this.delay(250);
      }

      const finalText = this.screen.getPlainText();
      const finalLines = this.getScreenLines();
      if (
        !isRestoreBackupHeader(finalLines) &&
        !isAnyRecoveryPrompt(finalLines, finalText) &&
        !isMailInboxScreen(finalLines) &&
        !detectMailboxQuotaPrompt(finalLines) &&
        (finalText.includes('【主功能表】') || finalText.includes('(F)avorite'))
      ) {
        this.decoder.setEncoding('utf-8');
        this.setStatus('logged_in', `已登入 PTT（${this.username}）`);
        return;
      }
      this.username = null;
      this.pendingRememberCreds = null;
      this.teardownTransportOnly();
      this.setStatus('error', '登入逾時', '登入流程未完成，請重試', loginUser);
      throw new Error('登入流程未完成，請重試');
    } catch (err) {
      const blockErr = this.captureDisconnectedLoginBlock(
        err,
        epoch,
        loginUser || this.username,
        lastStepText,
        lastStepRev,
        initialBannerLines,
      );
      if (blockErr) throw blockErr;
      throw err;
    } finally {
      if (opts.verifyPassword && epoch === this.authEpoch) {
        this.decoder.setBig5Fallback(false);
      }
    }
  }

  private getScreenLines(): string[] {
    const lines: string[] = [];
    for (let r = 0; r < 24; r++) {
      lines.push(this.screen.getLineText(r));
    }
    return lines;
  }

  private async waitForLines(
    predicate: (lines: string[]) => boolean,
    timeoutMs = 10_000,
    stageLabel?: string,
  ): Promise<string[]> {
    const initial = this.getScreenLines();
    if (predicate(initial)) return initial;
    if (!this.isTransportOpen()) {
      throw new Error('與 PTT 的連線已中斷');
    }

    return new Promise<string[]>((resolve, reject) => {
      let done = false;
      const removeWaiter = () => {
        const idx = this.screenWaiters.indexOf(waiter);
        if (idx !== -1) this.screenWaiters.splice(idx, 1);
      };

      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        removeWaiter();
        reject(this.formatTimeoutError(stageLabel));
      }, timeoutMs);

      const waiter = {
        onUpdate: () => {
          if (done) return;
          const lines = this.getScreenLines();
          if (predicate(lines)) {
            done = true;
            clearTimeout(timer);
            resolve(lines);
          } else {
            this.screenWaiters.push(waiter);
          }
        },
        onAbort: (err: Error) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err);
        },
      };
      this.screenWaiters.push(waiter);
    });
  }

  private async ensureMainMenu(): Promise<void> {
    const startEpoch = this.authEpoch;
    let mailboxQuotaBlocks = 0;
    for (let i = 0; i < 12; i++) {
      if (startEpoch !== this.authEpoch || !this.isTransportOpen()) {
        throw new Error('與 PTT 的連線已中斷');
      }
      const lines = this.getScreenLines();
      if (isMainMenuScreen(lines)) return;
      const snap = this.screen.getPlainText();
      const full = lines.join('\n');
      const bottom = getBottomPromptText(lines);
      const row23 = lines[23] ?? '';
      const hasListChrome =
        hasBoardListChrome(lines) ||
        hasMailListChrome(lines) ||
        hasBoardDirectoryListChrome(lines);
      const mailboxQuota = detectMailboxQuotaPrompt(lines);

      if (isEditorScreen(lines)) {
        this.sendRaw(`${KEY_CTRL_X}a\r`, startEpoch);
      } else if (isAnonymousIdPrompt(lines) || isAnonymousConfirmPrompt(lines)) {
        this.abortTrappedAnonymousSave('匿名板發文確認已中斷');
        throw new Error('匿名板發文確認已中斷，已安全斷開連線以避免誤發文章');
      } else if (isVeditSaveMenuScreen(lines)) {
        this.sendRaw('a\r', startEpoch);
      } else if (!hasListChrome && (full.includes('互動式動畫') || bottom.includes('動畫播放中'))) {
        this.sendRaw(KEY_CTRL_C, startEpoch);
      } else if (isAddFavoritePrompt(lines)) {
        // pttbbs CompleteBoard ignores Ctrl-Y / Left; backspaces + Enter cancels cleanly
        const echoedLen = parseAddFavoriteEcho(lines)?.length ?? 0;
        this.sendRaw(`${'\x08'.repeat(Math.max(echoedLen + 4, 24))}\r`, startEpoch);
      } else if (isMoveFavoritePrompt(lines)) {
        // Backspaces + blank Enter cancels `請輸入新次序:` into `輸入範圍有誤! [按任意鍵繼續]`,
        // which the next iteration dismisses cleanly via Space.
        this.sendRaw(`${'\x08'.repeat(12)}\r`, startEpoch);
      } else if (row23.includes('搜尋文章代碼')) {
        this.sendRaw(`${KEY_CTRL_Y}\r`, startEpoch);
      } else if (isDeleteMyCommentConfirmPrompt(lines)) {
        // pttbbs psb_comment_editor delete uses vans() -> vgets(buf, 3): clear buffer + n\r
        this.sendRaw('\x08\x08\x08n\r', startEpoch);
      } else if (detectPushYesNoAbortPrompt(lines) || isMailDeleteConfirmPrompt(lines)) {
        // pttbbs comment() / archive_agree() / m_delete() use vans() -> vgets(buf, 3):
        // clear any partial buffered keystroke before sending `n\r`.
        this.sendRaw('\x08\x08\x08n\r', startEpoch);
      } else if (
        isFavoriteDeleteConfirmPrompt(lines) ||
        isDeleteConfirmPrompt(lines) ||
        isEditTitleConfirmPrompt(lines)
      ) {
        this.sendRaw('n\r', startEpoch);
      } else if (isEditTitlePrompt(lines)) {
        this.sendRaw(`${KEY_CTRL_Y}\r`, startEpoch);
      } else if (isModRemovalFormScreen(lines)) {
        this.sendRaw(KEY_CTRL_C, startEpoch);
      } else if (isNewCommentMultilineSubmitConfirmPrompt(lines)) {
        // vtextarea Ctrl-X uses vans() -> vgets(buf, 3): clear any partial input then submit 'q\r'
        this.sendRaw('\x08\x08\x08q\r', startEpoch);
      } else if (isNewCommentSingleLineSubmitConfirmPrompt(lines)) {
        this.sendRaw('\x08\x08\x08n\r', startEpoch);
      } else if (isNewCommentDiscardConfirmPrompt(lines)) {
        this.sendRaw('\x08\x08\x08y\r', startEpoch);
      } else if (
        isNewCommentMultilinePrompt(lines) ||
        isNewCommentSingleLinePrompt(lines) ||
        isLegacyCompatVotePrompt(lines) ||
        isLegacyPushTypePrompt(lines) ||
        isIndependentRatingPrompt(lines)
      ) {
        // Ctrl-C aborts Nest comment/rating/legacy-vote prompts cleanly without submitting
        this.sendRaw(KEY_CTRL_C, startEpoch);
      } else if (isEditChoicePrompt(lines)) {
        // edit_post() disambiguation uses vans() -> vgets(buf, 3): clear partial input + 'q\r'
        this.sendRaw('\x08\x08\x08q\r', startEpoch);
      } else if (isMyCommentsListScreen(lines) || isVoteDetailsScreen(lines)) {
        this.sendRaw('q', startEpoch);
      } else if (isPushConfirmPrompt(lines)) {
        this.sendRaw('n\r', startEpoch);
      } else if (isPushTextInputPrompt(lines)) {
        // Blank Enter cancels classic push cleanly back to board list
        this.sendRaw('\r', startEpoch);
      } else if (isReplyDestPrompt(lines)) {
        this.sendRaw('q\r', startEpoch);
      } else if (isPostFormScreen(lines)) {
        // Left arrow is ignored by pttbbs getdata() prompts inside post/reply forms:
        // cancel via empty title (`n\r` -> `\r`) or enter editor to abort cleanly via ^X a.
        if (isPostTitlePrompt(lines)) {
          this.sendRaw('\r', startEpoch);
        } else if (isReplyAdoptTitlePrompt(lines)) {
          this.sendRaw('n\r', startEpoch);
        } else if (isReplyQuotePrompt(lines)) {
          this.sendRaw('n\r', startEpoch);
        } else {
          this.sendRaw('\r', startEpoch);
        }
      } else if (mailboxQuota) {
        // pttbbs `menu_cmd_left` (`mbbsd/menu.c:622`) blocks leaving the MAIL submenu whenever
        // `chkmailbox()` is non-zero; dismiss the vmsg once and fail fast instead of spinning.
        mailboxQuotaBlocks++;
        this.sendRaw(' ', startEpoch);
        await this.waitForScreenUpdate(snap, 700);
        if (mailboxQuota.kind === 'tidy' || mailboxQuotaBlocks >= 2) {
          throw new Error('站內信箱超出上限，PTT 限制目前無法離開電子郵件選單，請先刪除部分信件後再試');
        }
        continue;
      } else if (
        isArticleReaderScreen(lines) ||
        (i < 5 && isBoardConfigScreen(lines)) ||
        isPagerScreen(lines) ||
        isMailReaderScreen(lines)
      ) {
        this.sendRaw('q', startEpoch);
      } else if (
        hasListChrome
          ? row23.includes('任意鍵') || Boolean(extractUnexpectedRow23Vmsg(lines))
          : bottom.includes('任意鍵') ||
            full.includes('請按任意鍵') ||
            Boolean(extractUnexpectedRow23Vmsg(lines))
      ) {
        this.sendRaw(' ', startEpoch);
      } else if (!hasListChrome && isMailComposePrompt(lines)) {
        // pttbbs mbbsd/vtuikit.c:1593 & mbbsd/name.c:641: Ctrl-C aborts usercomplete()/getdata()
        // cleanly with empty output (never Ctrl-U, which opens 【休閒聊天】).
        this.sendRaw(KEY_CTRL_C, startEpoch);
      } else if (i >= 5) {
        this.sendRaw(`q${KEY_LEFT}`, startEpoch);
      } else {
        this.sendRaw(KEY_LEFT, startEpoch);
      }
      await this.waitForScreenUpdate(snap, 700);
    }
    if (startEpoch !== this.authEpoch || !this.isTransportOpen()) {
      throw new Error('與 PTT 的連線已中斷');
    }
    if (!isMainMenuScreen(this.getScreenLines())) {
      throw new Error('無法返回 PTT 主選單，請重新登入後再試');
    }
  }

  private async enterFavorites(): Promise<ParsedFavoritesScreen> {
    await this.ensureMainMenu();
    this.sendRaw('f\r');
    let currentLines = await this.waitForLines((l) => isFavoritesScreen(l), 7_000).catch(() => {
      const snap = this.getScreenLines();
      throw new Error(`無法進入 PTT 我的最愛（${formatScreenDebugSnippet(snap)}）`);
    });

    let parsed = parseFavoritesScreen(currentLines);
    if (parsed.entries.length === 0 && !hasEmptyFavoritesMarker(currentLines)) {
      // Allow a brief settle window in case rows 3..22 arrive in a trailing packet before
      // concluding the user's favorites list is genuinely empty.
      const settledLines = await this.waitForLines(
        (l) =>
          !isFavoritesScreen(l) ||
          parseFavoritesScreen(l).entries.length > 0 ||
          hasEmptyFavoritesMarker(l),
        220,
      ).catch(this.catchWaitTimeoutLines(this.authEpoch));
      if (!isFavoritesScreen(settledLines)) {
        throw new Error(`進入 PTT 我的最愛後畫面異常（${formatScreenDebugSnippet(settledLines)}）`);
      }
      currentLines = settledLines;
      parsed = parseFavoritesScreen(settledLines);
    }

    // In pttbbs `choose_board(newflag)`, `newflag=1` (toggled via `c`, non-persisted per entry)
    // replaces sequential `編號` with `總數`, blocking folder jumps and `(M)` reordering.
    if (isFavoritesArticleCountMode(currentLines)) {
      this.sendRaw('c');
      const toggledLines = await this.waitForLines(
        (l) => isFavoritesScreen(l) && !isFavoritesArticleCountMode(l),
        1_000,
      ).catch(this.catchWaitTimeoutLines(this.authEpoch));
      if (isFavoritesScreen(toggledLines)) {
        currentLines = toggledLines;
        parsed = parseFavoritesScreen(toggledLines);
      }
    }
    return parsed;
  }

  /**
   * PTT remembers the last cursor position inside `【我的最愛】` across re-entries.
   * Always jump back to item #1 (Home / `1\r`) before scanning from page 1.
   */
  private async jumpToFavoritesTop(current: ParsedFavoritesScreen): Promise<ParsedFavoritesScreen> {
    if (
      current.entries.length === 0 ||
      current.minIndex === 1 ||
      hasEmptyFavoritesMarker(this.getScreenLines())
    ) {
      return current;
    }

    const beforeHome = this.screen.getPlainText();
    this.sendRaw(KEY_HOME);
    const afterHomeLines = await this.waitForLines(
      (l) =>
        isFavoritesScreen(l) &&
        (parseFavoritesScreen(l).minIndex === 1 || this.screen.getPlainText() !== beforeHome),
      2_500,
    ).catch(this.catchWaitTimeoutLines(this.authEpoch));

    let parsed = parseFavoritesScreen(afterHomeLines);
    if (parsed.minIndex !== null && parsed.minIndex > 1) {
      const beforeJump = this.screen.getPlainText();
      this.sendRaw('1\r');
      const afterJumpLines = await this.waitForLines(
        (l) =>
          isFavoritesScreen(l) &&
          (parseFavoritesScreen(l).minIndex === 1 || this.screen.getPlainText() !== beforeJump),
        2_000,
      ).catch(this.catchWaitTimeoutLines(this.authEpoch));
      parsed = parseFavoritesScreen(afterJumpLines);
    }

    if (!isFavoritesScreen(this.getScreenLines())) {
      throw new Error('讀取我的最愛時畫面異常，請稍後重試');
    }
    return parsed;
  }

  private async scanAllFavorites(
    initial: ParsedFavoritesScreen,
    stopPredicate?: (entry: FavoriteScreenEntry, page: ParsedFavoritesScreen) => boolean,
  ): Promise<{
    boards: string[];
    boardEntries: FavoriteScreenEntry[];
    orderedEntries: FavoriteScreenEntry[];
    matchedEntry: FavoriteScreenEntry | null;
    currentPage: ParsedFavoritesScreen;
  }> {
    let page = await this.jumpToFavoritesTop(initial);
    const boards: string[] = [];
    const boardEntries: FavoriteScreenEntry[] = [];
    const orderedEntries: FavoriteScreenEntry[] = [];
    const seenBoardsLower = new Set<string>();
    const seenOrderedIndices = new Set<number>();
    const seenPageSignatures = new Set<string>();
    let highestRowIndex = 0;

    for (let pageNum = 0; pageNum < MAX_FAVORITES_PAGES; pageNum++) {
      if (!isFavoritesScreen(this.getScreenLines())) {
        throw new Error('讀取我的最愛時離開看板列表，請稍後重試');
      }

      const pageSig = page.entries
        .map((e) => `${e.index ?? '?'}:${e.kind}:${e.board ?? e.folderTitle ?? ''}`)
        .join('|');
      if (pageNum > 0 && seenPageSignatures.has(pageSig)) {
        break;
      }
      seenPageSignatures.add(pageSig);

      for (const entry of page.entries) {
        if (entry.kind === 'board' && entry.board) {
          const lower = entry.board.toLowerCase();
          const isNewBoard = !seenBoardsLower.has(lower);
          if (isNewBoard) {
            seenBoardsLower.add(lower);
            boards.push(entry.board);
            boardEntries.push(entry);
          }
          if (entry.index !== null) {
            if (!seenOrderedIndices.has(entry.index)) {
              seenOrderedIndices.add(entry.index);
              orderedEntries.push(entry);
            }
          } else if (isNewBoard) {
            orderedEntries.push(entry);
          }
        } else if (entry.kind === 'folder' || entry.kind === 'separator') {
          if (entry.index !== null) {
            if (!seenOrderedIndices.has(entry.index)) {
              seenOrderedIndices.add(entry.index);
              orderedEntries.push(entry);
            }
          } else {
            orderedEntries.push(entry);
          }
        }
        if (stopPredicate?.(entry, page)) {
          return { boards, boardEntries, orderedEntries, matchedEntry: entry, currentPage: page };
        }
      }

      if (page.maxIndex !== null && page.maxIndex > highestRowIndex) {
        highestRowIndex = page.maxIndex;
      }

      // Empty list or partial last page (< 20 rows): guaranteed at end of favorites
      if (page.entries.length === 0 || !page.isFullPage) {
        break;
      }

      const snapBeforePageDown = this.screen.getPlainText();
      this.sendRaw(KEY_PAGE_DOWN);
      const afterText = await this.waitForScreenUpdate(snapBeforePageDown, 1_500);
      if (afterText === snapBeforePageDown) {
        break;
      }

      const nextLines = this.getScreenLines();
      if (!isFavoritesScreen(nextLines)) {
        if (!this.isTransportOpen()) {
          throw new Error('同步我的最愛時連線已中斷');
        }
        break;
      }

      const nextPage = parseFavoritesScreen(nextLines);
      if (nextPage.entries.length === 0) {
        break;
      }
      // PTT PageDown on the final page first moves cursor to the bottom row (same maxIndex),
      // and a subsequent PageDown wraps around to page 1 (maxIndex <= highestRowIndex).
      if (nextPage.maxIndex !== null && highestRowIndex > 0 && nextPage.maxIndex <= highestRowIndex) {
        break;
      }

      page = nextPage;
    }

    return { boards, boardEntries, orderedEntries, matchedEntry: null, currentPage: page };
  }

  private async cancelAddFavoritePrompt(echoedLen: number): Promise<void> {
    const count = Math.max(echoedLen + 4, 24);
    this.sendRaw(`${'\x08'.repeat(count)}\r`);
    await this.waitForLines((l) => isFavoritesScreen(l), 3_000).catch(() => {});
  }

  private async cancelMoveFavoritePrompt(): Promise<void> {
    // Clear any partially echoed digits before blank Enter so PTT never commits a partial number
    this.sendRaw(`${'\x08'.repeat(12)}\r`);
    const afterBlank = await this.waitForLines(
      (l) => {
        const row23 = l[23] ?? '';
        return (
          isFavoritesScreen(l) ||
          row23.includes('輸入範圍有誤') ||
          row23.includes('任意鍵')
        );
      },
      2_000,
    ).catch(() => this.getScreenLines());
    const row23 = afterBlank[23] ?? '';
    if (row23.includes('輸入範圍有誤') || row23.includes('任意鍵')) {
      this.sendRaw(' ');
      await this.waitForLines((l) => isFavoritesScreen(l), 2_000).catch(() => {});
    }
  }

  private async focusFavoriteRow(
    targetPttIndex: number,
    matcher: (entry: FavoriteScreenEntry) => boolean,
    options: { jumpTimeoutMs?: number; fallbackTimeoutMs?: number } = {},
  ): Promise<boolean> {
    const jumpTimeoutMs = options.jumpTimeoutMs ?? 3_000;
    const fallbackTimeoutMs = options.fallbackTimeoutMs ?? 2_000;
    const isCursorMatched = (lines: string[]): boolean => {
      if (!isFavoritesScreen(lines)) return false;
      const cur = parseFavoritesScreen(lines).cursorEntry;
      return cur !== null && matcher(cur);
    };

    if (isCursorMatched(this.getScreenLines())) {
      return true;
    }

    // Fast path: PTT jumps directly across pages via 1-based `<index>\r`
    const snapBeforeJump = this.screen.getPlainText();
    this.sendRaw(`${targetPttIndex}\r`);
    await this.waitForLines(isCursorMatched, jumpTimeoutMs).catch(() =>
      this.waitForScreenUpdate(snapBeforeJump, 300),
    );
    if (isCursorMatched(this.getScreenLines())) {
      return true;
    }

    // Fallback path: page from top via Home + PgDn until the target entry appears, then step j/k
    const currentLines = this.getScreenLines();
    if (!isFavoritesScreen(currentLines)) return false;
    let page = parseFavoritesScreen(currentLines);
    let visibleTarget = page.entries.find(matcher);

    if (!visibleTarget) {
      page = await this.jumpToFavoritesTop(page);
      let highestRowIndex = 0;
      const seenPageSignatures = new Set<string>();
      for (let p = 0; p < MAX_FAVORITES_PAGES; p++) {
        visibleTarget = page.entries.find(matcher);
        if (visibleTarget) break;

        const sig = page.entries
          .map((e) => `${e.index ?? '?'}:${e.kind}:${e.board ?? e.folderTitle ?? ''}`)
          .join('|');
        if (p > 0 && seenPageSignatures.has(sig)) break;
        seenPageSignatures.add(sig);
        if (page.maxIndex !== null && page.maxIndex > highestRowIndex) {
          highestRowIndex = page.maxIndex;
        }
        if (!page.isFullPage) break;

        const snap = this.screen.getPlainText();
        this.sendRaw(KEY_PAGE_DOWN);
        const after = await this.waitForScreenUpdate(snap, 1_500);
        if (after === snap) break;
        const nextLines = this.getScreenLines();
        if (!isFavoritesScreen(nextLines)) break;
        const nextPage = parseFavoritesScreen(nextLines);
        if (
          nextPage.entries.length === 0 ||
          (nextPage.maxIndex !== null && highestRowIndex > 0 && nextPage.maxIndex <= highestRowIndex)
        ) {
          break;
        }
        page = nextPage;
      }
    }

    if (visibleTarget && !visibleTarget.isCursor && page.cursorEntry) {
      const delta = visibleTarget.row - page.cursorEntry.row;
      if (delta !== 0) {
        const snap = this.screen.getPlainText();
        this.sendRaw(delta > 0 ? 'j'.repeat(delta) : 'k'.repeat(-delta));
        await this.waitForLines(isCursorMatched, fallbackTimeoutMs).catch(() =>
          this.waitForScreenUpdate(snap, 300),
        );
      }
    }

    return isCursorMatched(this.getScreenLines());
  }

  private async focusFavoriteBoardEntry(board: string, srcPttIndex: number): Promise<void> {
    const targetLower = board.toLowerCase();
    await this.focusFavoriteRow(
      srcPttIndex,
      (e) => e.kind === 'board' && e.board?.toLowerCase() === targetLower && e.index === srcPttIndex,
    );
  }

  private syncTopLevelBoardsIntoCache(canonicalTopBoards: readonly string[]): void {
    if (
      this.isSameUser(this.cachedFavoritesOwner, this.username) &&
      this.cachedFavoriteTree !== null
    ) {
      const nextTree = reconcileTopLevelFavoriteTreeBoards(
        this.cachedFavoriteTree,
        canonicalTopBoards,
      );
      this.cachedFavoriteTree = nextTree;
      this.cachedFavorites = flattenFavoriteBoards(nextTree);
      this.cachedFavoritesOwner = this.username;
    } else {
      this.cachedFavorites = [...canonicalTopBoards];
      this.cachedFavoritesOwner = this.username;
    }
  }

  private async exitFavoriteSubfolder(expectedParentText?: string): Promise<boolean> {
    const initialText = this.screen.getPlainText();
    const expectedParentRows = expectedParentText
      ? expectedParentText.split('\n').slice(3, 23).join('\n')
      : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!this.isTransportOpen()) {
        return false;
      }
      const currentLines = this.getScreenLines();
      const beforeExit = this.screen.getPlainText();
      if (
        attempt > 0 &&
        isFavoritesScreen(currentLines) &&
        beforeExit !== initialText &&
        (!expectedParentRows || currentLines.slice(3, 23).join('\n') === expectedParentRows)
      ) {
        return true;
      }
      if (isMainMenuScreen(currentLines)) {
        return false;
      }
      const key =
        isPagerScreen(currentLines) || isArticleReaderScreen(currentLines) ? 'q' : KEY_LEFT;
      this.sendRaw(key);
      await this.waitForLines(
        (l) =>
          this.screen.getPlainText() !== beforeExit &&
          (isFavoritesScreen(l) || isMainMenuScreen(l)),
        2_500,
      ).catch(() => this.getScreenLines());

      if (!this.isTransportOpen()) {
        return false;
      }
      if (this.screen.getPlainText() !== beforeExit) {
        // Wait briefly for trailing incremental TCP packets so half-drawn child/parent rows
        // are never parsed; resolves immediately when full parent rows or main menu arrive.
        await this.waitForScreenQuietSettle(
          50,
          400,
          (l) =>
            isMainMenuScreen(l) ||
            (expectedParentRows !== null &&
              isFavoritesScreen(l) &&
              l.slice(3, 23).join('\n') === expectedParentRows),
        ).catch(() => {});
        if (!this.isTransportOpen()) {
          return false;
        }
      }

      const afterLines = this.getScreenLines();
      const afterText = this.screen.getPlainText();
      if (isFavoritesScreen(afterLines) && afterText !== beforeExit && afterText !== initialText) {
        return true;
      }
      if (isMainMenuScreen(afterLines)) {
        return false;
      }
    }
    return false;
  }

  private async scanFavoriteLevel(
    initial: ParsedFavoritesScreen,
    depth: number,
    budget: { foldersScanned: number },
  ): Promise<FavoriteTreeNode[]> {
    const { orderedEntries } = await this.scanAllFavorites(initial);
    const nodes: FavoriteTreeNode[] = [];
    const folderTargets: Array<{ entry: FavoriteScreenEntry; node: FavoriteFolderItem }> = [];

    for (const entry of orderedEntries) {
      if (entry.kind === 'board' && entry.board) {
        nodes.push({
          kind: 'board',
          board: entry.board,
          ...(entry.index !== null ? { pttIndex: entry.index } : {}),
        });
      } else if (entry.kind === 'folder') {
        const folderNode: FavoriteFolderItem = {
          kind: 'folder',
          title: entry.folderTitle || '我的最愛目錄',
          ...(entry.index !== null ? { pttIndex: entry.index } : {}),
          items: [],
        };
        nodes.push(folderNode);
        folderTargets.push({ entry, node: folderNode });
      } else if (entry.kind === 'separator') {
        nodes.push(
          entry.index !== null
            ? { kind: 'separator', pttIndex: entry.index }
            : { kind: 'separator' },
        );
      }
    }

    if (depth >= MAX_FAV_FOLDER_DEPTH || folderTargets.length === 0) {
      return nodes;
    }

    for (const { entry: folder, node: folderNode } of folderTargets) {
      if (budget.foldersScanned >= MAX_FAV_FOLDERS_SCAN) {
        break;
      }
      if (folder.index === null) {
        continue;
      }
      if (!isFavoritesScreen(this.getScreenLines())) {
        break;
      }

      const targetIndex = folder.index;
      const focused = await this.focusFavoriteRow(
        targetIndex,
        (e) => e.kind === 'folder' && e.index === targetIndex,
      );
      if (!focused) {
        continue;
      }

      const beforeEnter = this.screen.getPlainText();
      this.sendRaw('\r');
      await this.waitForLines(
        (l) => this.screen.getPlainText() !== beforeEnter && isFavoritesScreen(l),
        2_000,
      ).catch(() => this.getScreenLines());

      if (!this.isTransportOpen()) {
        throw new Error('與 PTT 的連線已中斷');
      }
      if (this.screen.getPlainText() === beforeEnter) {
        // PTT stayed on the same screen — bail cleanly with empty items
        continue;
      }

      // Let incremental TCP packets finish painting the subfolder rows (parent & child share
      // identical header/footer chrome). Resolves immediately on explicit empty-folder marker.
      await this.waitForScreenQuietSettle(50, 400, (l) => hasEmptyFavoritesMarker(l));
      let afterEnterLines = this.getScreenLines();
      if (!isFavoritesScreen(afterEnterLines)) {
        // Guard against a split `\x1b[2J` frame still awaiting row 23 before treating as non-favorites.
        afterEnterLines = await this.waitForLines((l) => isFavoritesScreen(l), 200).catch(
          this.catchWaitTimeoutLines(this.authEpoch),
        );
      }

      if (!isFavoritesScreen(afterEnterLines)) {
        // Entered a non-favorites screen (e.g. PTT Class directory) — back out cleanly
        const exited = await this.exitFavoriteSubfolder(beforeEnter);
        if (!exited) {
          break;
        }
        continue;
      }

      let subParsed = parseFavoritesScreen(afterEnterLines);
      let isExplicitEmpty = hasEmptyFavoritesMarker(afterEnterLines);
      if (subParsed.entries.length === 0 && !isExplicitEmpty) {
        // Brief settle window in case rows 3..22 arrive in a trailing packet
        const settledLines = await this.waitForLines(
          (l) =>
            !isFavoritesScreen(l) ||
            parseFavoritesScreen(l).entries.length > 0 ||
            hasEmptyFavoritesMarker(l),
          70,
        ).catch(this.catchWaitTimeoutLines(this.authEpoch));
        if (!isFavoritesScreen(settledLines)) {
          const exited = await this.exitFavoriteSubfolder(beforeEnter);
          if (!exited) {
            break;
          }
          continue;
        }
        subParsed = parseFavoritesScreen(settledLines);
        isExplicitEmpty = hasEmptyFavoritesMarker(settledLines);
        if (subParsed.entries.length > 0 && !isExplicitEmpty) {
          await this.waitForScreenQuietSettle(40, 200);
          const finalLines = this.getScreenLines();
          if (isFavoritesScreen(finalLines)) {
            subParsed = parseFavoritesScreen(finalLines);
            isExplicitEmpty = hasEmptyFavoritesMarker(finalLines);
          }
        }
      }

      budget.foldersScanned += 1;
      let exitedParent = false;
      try {
        if (subParsed.entries.length === 0 && isExplicitEmpty) {
          // Empty folder confirmed by PTT's `--- 空目錄... ---` banner: return immediately without KEY_HOME.
          folderNode.items = [];
        } else {
          folderNode.items = await this.scanFavoriteLevel(subParsed, depth + 1, budget);
        }
      } finally {
        exitedParent = await this.exitFavoriteSubfolder(beforeEnter);
      }
      if (!exitedParent) {
        break;
      }
    }

    return nodes;
  }

  private async deleteHighlightedFavoriteRow(expectedBoard: string): Promise<void> {
    const targetLower = expectedBoard.toLowerCase();
    const preParsed = parseFavoritesScreen(this.getScreenLines());
    const preCursor = preParsed.cursorEntry;
    if (
      !preCursor ||
      preCursor.kind !== 'board' ||
      preCursor.board?.toLowerCase() !== targetLower
    ) {
      throw new Error(`無法安全定位我的最愛中的看板「${expectedBoard}」`);
    }

    this.sendRaw('d');
    const promptLines = await this.waitForLines(
      (l) => isFavoriteDeleteConfirmPrompt(l),
      4_000,
    ).catch(() => {
      const snap = this.getScreenLines();
      throw new Error(`無法開啟刪除最愛確認畫面（${formatScreenDebugSnippet(snap)}）`);
    });

    // Re-verify the highlighted cursor row is STILL the exact target board before confirming 'y\r'
    const confirmCursor = parseFavoritesScreen(promptLines).cursorEntry;
    if (
      !confirmCursor ||
      confirmCursor.kind !== 'board' ||
      confirmCursor.board?.toLowerCase() !== targetLower
    ) {
      this.sendRaw('n\r');
      await this.waitForLines((l) => isFavoritesScreen(l), 2_000).catch(() => {});
      throw new Error(`刪除確認時游標位置異常，已取消移除「${expectedBoard}」`);
    }

    const beforeConfirm = this.screen.getPlainText();
    this.sendRaw('y\r');
    await this.waitForLines(
      (l) => isFavoritesScreen(l) && this.screen.getPlainText() !== beforeConfirm,
      4_000,
    );
    await this.delay(60);
  }

  /**
   * Fetch the full hierarchical tree (boards + recursive `MyFavFolder` subfolders) and flattened
   * deduplicated board list from the user's PTT `【我的最愛】` in exact PTT order.
   * - Deduplicates concurrent non-forced calls via `inFlightFavoriteTree`; `options.force === true`
   *   bypasses cache AND schedules a fresh queued fetch instead of reusing an earlier in-flight call.
   * - Returns empty arrays ONLY for genuinely empty favorites; throws on navigation/timeout/network failure.
   */
  async fetchFavoriteTree(
    options: { force?: boolean } = {},
  ): Promise<{ boards: string[]; tree: FavoriteTreeNode[] }> {
    const force = Boolean(options.force);
    if (!force) {
      const cachedTree = this.getCachedFavoriteTree();
      const cachedBoards = this.getCachedFavorites();
      if (cachedTree !== null && cachedBoards !== null) {
        return { boards: cachedBoards, tree: cachedTree };
      }
      if (this.inFlightFavoriteTree) {
        return this.inFlightFavoriteTree.then((res) => ({
          boards: [...res.boards],
          tree: cloneFavoriteTree(res.tree),
        }));
      }
    }

    const promise = this.runQueuedOp('正在同步 PTT 我的最愛...', async (opEpoch) => {
      if (!force) {
        const cachedTreeAfterQueue = this.getCachedFavoriteTree();
        const cachedBoardsAfterQueue = this.getCachedFavorites();
        if (cachedTreeAfterQueue !== null && cachedBoardsAfterQueue !== null) {
          return { boards: cachedBoardsAfterQueue, tree: cachedTreeAfterQueue };
        }
      }
      try {
        const initial = await this.enterFavorites();
        const budget = { foldersScanned: 0 };
        const tree = await this.scanFavoriteLevel(initial, 0, budget);
        const boards = flattenFavoriteBoards(tree);

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.cachedFavorites = [...boards];
          this.cachedFavoriteTree = cloneFavoriteTree(tree);
          this.cachedFavoritesOwner = this.username;
          this.setStatus('logged_in', `已同步 ${boards.length} 個最愛看板`);
        }
        return { boards: [...boards], tree: cloneFavoriteTree(tree) };
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    }).finally(() => {
      if (this.inFlightFavoriteTree === promise) {
        this.inFlightFavoriteTree = null;
      }
    });

    this.inFlightFavoriteTree = promise;
    return promise.then((res) => ({
      boards: [...res.boards],
      tree: cloneFavoriteTree(res.tree),
    }));
  }

  /**
   * Fetch all boards (flattened depth-first, deduplicated) in the user's PTT `【我的最愛】`
   * in exact PTT order. Delegates to `fetchFavoriteTree` so both share cache & in-flight work.
   */
  async fetchFavorites(options: { force?: boolean } = {}): Promise<string[]> {
    return this.fetchFavoriteTree(options).then((res) => res.boards);
  }

  /**
   * Safely add a board to the user's PTT `【我的最愛】` (`a` + CompleteBoard echo check + `\r`).
   * - Pre-Enter echo verification prevents pttbbs `CompleteBoard` from auto-completing invalid
   *   input into an unrelated board.
   * - Post-Enter cursor verification rolls back any unintended prefix-completed row if added.
   * - Idempotent when the board is already in favorites; never disturbs existing order or folders.
   */
  async addFavoriteBoard(board: string): Promise<void> {
    const cleanBoard = board.trim();
    if (
      !cleanBoard ||
      !/^[A-Za-z0-9_.-]{1,24}$/.test(cleanBoard) ||
      !/[A-Za-z0-9]/.test(cleanBoard) ||
      cleanBoard.toLowerCase() === 'myfavfolder'
    ) {
      throw new Error('無效的看板名稱');
    }
    const targetLower = cleanBoard.toLowerCase();

    return this.runQueuedOp(`正在將 ${cleanBoard} 加入我的最愛...`, async (opEpoch) => {
      try {
        let page = await this.enterFavorites();
        let prevMaxIndex = page.maxIndex ?? 0;

        if (
          page.entries.length > 0 &&
          (page.isFullPage || !page.cursorEntry || page.cursorEntry.index !== page.maxIndex)
        ) {
          const snapBeforeEnd = this.screen.getPlainText();
          this.sendRaw('$');
          await this.waitForScreenUpdate(snapBeforeEnd, 700);
          const endLines = this.getScreenLines();
          if (isFavoritesScreen(endLines)) {
            page = parseFavoritesScreen(endLines);
            prevMaxIndex = page.maxIndex ?? prevMaxIndex;
          }
        }

        this.sendRaw('a');
        await this.waitForLines((l) => isAddFavoritePrompt(l), 4_000).catch(() => {
          const snap = this.getScreenLines();
          throw new Error(`無法開啟加入最愛輸入畫面（${formatScreenDebugSnippet(snap)}）`);
        });

        // Type board name WITHOUT Enter first to verify PTT CompleteBoard accepted every character
        this.sendRaw(cleanBoard);
        const afterTypeLines = await this.waitForLines(
          (l) => {
            const echo = parseAddFavoriteEcho(l);
            return echo !== null && echo.toLowerCase() === targetLower;
          },
          2_000,
        ).catch(this.catchWaitTimeoutLines(opEpoch));

        const echoed = parseAddFavoriteEcho(afterTypeLines) ?? '';
        if (echoed.toLowerCase() !== targetLower) {
          await this.cancelAddFavoritePrompt(echoed.length);
          throw new Error(`找不到看板「${cleanBoard}」`);
        }

        const beforeSubmit = this.screen.getPlainText();
        this.sendRaw('\r');
        const afterSubmitLines = await this.waitForLines(
          (l) => {
            const row23 = l[23] ?? '';
            return (
              isFavoritesScreen(l) ||
              row23.includes('任意鍵') ||
              row23.includes('已經在我的最愛') ||
              row23.includes('已在我的最愛') ||
              row23.includes('重複') ||
              row23.includes('你的最愛太多了') ||
              row23.includes('最愛太多了') ||
              row23.includes('已滿') ||
              row23.includes('超過上限') ||
              row23.includes('已達上限') ||
              row23.includes('已達最大值') ||
              (!isAddFavoritePrompt(l) && this.screen.getPlainText() !== beforeSubmit)
            );
          },
          4_000,
        ).catch(this.catchWaitTimeoutLines(opEpoch));

        const afterRow23 = afterSubmitLines[23] ?? '';
        const isFavAfterSubmit = isFavoritesScreen(afterSubmitLines);
        const isDuplicateVmsg =
          !isFavAfterSubmit &&
          (afterRow23.includes('已經在我的最愛') ||
            afterRow23.includes('已在我的最愛') ||
            afterRow23.includes('重複'));
        const isFullVmsg =
          !isFavAfterSubmit &&
          (afterRow23.includes('你的最愛太多了') ||
            afterRow23.includes('最愛太多了') ||
            afterRow23.includes('已滿') ||
            afterRow23.includes('超過上限') ||
            afterRow23.includes('已達上限') ||
            afterRow23.includes('已達最大值'));

        if (isDuplicateVmsg || isFullVmsg) {
          if (afterRow23.includes('任意鍵')) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForLines((l) => isFavoritesScreen(l), 1_500).catch(() =>
              this.waitForScreenUpdate(snap, 500),
            );
          }
          if (isDuplicateVmsg) {
            throw new Error(`看板「${cleanBoard}」已經在我的最愛中`);
          }
          throw new Error('PTT 我的最愛數量已滿（超過上限），請先移除部分看板再試');
        }

        if (isAddFavoritePrompt(afterSubmitLines)) {
          await this.cancelAddFavoritePrompt(cleanBoard.length);
          throw new Error(`找不到看板「${cleanBoard}」`);
        }

        if (!isFavAfterSubmit) {
          throw new Error(
            `加入最愛後未返回看板列表（${formatScreenDebugSnippet(afterSubmitLines)}）`,
          );
        }

        const afterParsed = parseFavoritesScreen(afterSubmitLines);
        const cursorEntry = afterParsed.cursorEntry;
        const matched =
          cursorEntry &&
          cursorEntry.kind === 'board' &&
          cursorEntry.board?.toLowerCase() === targetLower
            ? cursorEntry
            : afterParsed.entries.find(
                (e) => e.kind === 'board' && e.board?.toLowerCase() === targetLower,
              ) ?? null;

        if (!matched || !matched.board) {
          // Roll back ONLY if CompleteBoard auto-completed a partial prefix into a brand-new row
          if (
            cursorEntry &&
            cursorEntry.kind === 'board' &&
            cursorEntry.board &&
            cursorEntry.index !== null &&
            cursorEntry.index > prevMaxIndex
          ) {
            await this.deleteHighlightedFavoriteRow(cursorEntry.board).catch(() => {});
          }
          throw new Error(`找不到看板「${cleanBoard}」`);
        }

        const canonicalBoard = matched.board;

        // Exit Favorites to Main Menu so pttbbs flushes .fav cleanly to disk
        await this.ensureMainMenu();

        if (this.isEpochActive(opEpoch)) {
          if (this.isSameUser(this.cachedFavoritesOwner, this.username)) {
            if (this.cachedFavoriteTree !== null) {
              const nextTree = cloneFavoriteTree(this.cachedFavoriteTree);
              const existingTopIdx = nextTree.findIndex(
                (node) => node.kind === 'board' && node.board.toLowerCase() === targetLower,
              );
              if (existingTopIdx >= 0) {
                const existingNode = nextTree[existingTopIdx];
                if (existingNode.kind === 'board') {
                  nextTree[existingTopIdx] = {
                    ...existingNode,
                    board: canonicalBoard,
                    ...(matched.index !== null ? { pttIndex: matched.index } : {}),
                  };
                }
              } else {
                nextTree.push({
                  kind: 'board',
                  board: canonicalBoard,
                  ...(matched.index !== null ? { pttIndex: matched.index } : {}),
                });
              }
              this.cachedFavoriteTree = nextTree;
              this.cachedFavorites = flattenFavoriteBoards(nextTree);
            } else if (this.cachedFavorites !== null) {
              if (!this.cachedFavorites.some((b) => b.toLowerCase() === targetLower)) {
                this.cachedFavorites = [...this.cachedFavorites, canonicalBoard];
              }
            }
          }
          this.setStatus('logged_in', `已將 ${canonicalBoard} 加入我的最愛`);
        }
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          if (isAddFavoritePrompt(this.getScreenLines())) {
            await this.cancelAddFavoritePrompt(cleanBoard.length).catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  /**
   * Safely remove a board from the user's PTT `【我的最愛】`.
   * - Scans from page 1 for an exact `kind === 'board'` match (never targets folders/separators).
   * - Verifies the highlighted cursor row matches `board` both before pressing `d` and before `y\r`.
   * - Idempotent when the board is already absent; exits via `←` so PTT flushes `.fav` to disk.
   */
  async removeFavoriteBoard(board: string): Promise<void> {
    const cleanBoard = board.trim();
    if (!cleanBoard) {
      throw new Error('請指定要移除的看板');
    }
    const targetLower = cleanBoard.toLowerCase();

    return this.runQueuedOp(`正在將 ${cleanBoard} 移出我的最愛...`, async (opEpoch) => {
      try {
        const initial = await this.enterFavorites();
        const { matchedEntry, currentPage } = await this.scanAllFavorites(
          initial,
          (entry) => entry.kind === 'board' && entry.board?.toLowerCase() === targetLower,
        );

        if (!matchedEntry || !matchedEntry.board) {
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            if (
              this.isSameUser(this.cachedFavoritesOwner, this.username) &&
              this.cachedFavoriteTree !== null &&
              hasBoardInFavoriteFolders(this.cachedFavoriteTree, targetLower)
            ) {
              throw new Error('此看板位於自訂目錄內，請於 PTT 調整目錄內容');
            }
            if (this.isSameUser(this.cachedFavoritesOwner, this.username)) {
              if (this.cachedFavoriteTree !== null) {
                const nextTree = this.cachedFavoriteTree.filter(
                  (node) => !(node.kind === 'board' && node.board.toLowerCase() === targetLower),
                );
                this.cachedFavoriteTree = cloneFavoriteTree(nextTree);
                this.cachedFavorites = flattenFavoriteBoards(this.cachedFavoriteTree);
              } else if (this.cachedFavorites !== null) {
                this.cachedFavorites = this.cachedFavorites.filter(
                  (b) => b.toLowerCase() !== targetLower,
                );
              }
            }
            this.setStatus('logged_in', `${cleanBoard} 已不在我的最愛中`);
          }
          return;
        }

        if (!matchedEntry.isCursor) {
          const snapBeforeJump = this.screen.getPlainText();
          if (matchedEntry.index !== null) {
            this.sendRaw(`${matchedEntry.index}\r`);
          } else if (currentPage.cursorEntry) {
            const delta = matchedEntry.row - currentPage.cursorEntry.row;
            if (delta > 0) this.sendRaw('j'.repeat(delta));
            else if (delta < 0) this.sendRaw('k'.repeat(-delta));
          }
          await this.waitForLines(
            (l) => {
              const cur = parseFavoritesScreen(l).cursorEntry;
              return (
                cur !== null &&
                cur.kind === 'board' &&
                cur.board?.toLowerCase() === targetLower
              );
            },
            3_000,
          ).catch(() => this.waitForScreenUpdate(snapBeforeJump, 400));
        }

        await this.deleteHighlightedFavoriteRow(matchedEntry.board);

        // Exit Favorites to Main Menu so pttbbs flushes .fav cleanly to disk
        await this.ensureMainMenu();

        if (this.isEpochActive(opEpoch)) {
          if (this.isSameUser(this.cachedFavoritesOwner, this.username)) {
            if (this.cachedFavoriteTree !== null) {
              const nextTree = this.cachedFavoriteTree.filter(
                (node) => !(node.kind === 'board' && node.board.toLowerCase() === targetLower),
              );
              this.cachedFavoriteTree = cloneFavoriteTree(nextTree);
              this.cachedFavorites = flattenFavoriteBoards(this.cachedFavoriteTree);
            } else if (this.cachedFavorites !== null) {
              this.cachedFavorites = this.cachedFavorites.filter(
                (b) => b.toLowerCase() !== targetLower,
              );
            }
          }
          this.setStatus('logged_in', `已將 ${matchedEntry.board} 移出我的最愛`);
        }
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          if (isFavoriteDeleteConfirmPrompt(this.getScreenLines())) {
            this.sendRaw('n\r', opEpoch);
            await this.delay(150).catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  /**
   * Reorder a board inside the user's PTT `【我的最愛】` via `(M)移動位置` (`請輸入新次序:`).
   * - Maps the UI's 0-based board-only `toBoardIndex` (`0..boardCount-1`, clamped) onto the real
   *   1-based PTT row index (`boardEntries[clampedTo].index`), preserving interleaved `MyFavFolder`
   *   directories and separators untouched.
   * - Double-verifies the highlighted `●` cursor row is `kind === 'board'` matching `board` and
   *   `srcPttIndex` immediately BEFORE sending `M`.
   * - Exits `【我的最愛】` via `←` (`ensureMainMenu`) so `pttbbs` flushes `.fav` to disk, updates
   *   `cachedFavorites`, and returns the canonical updated board list.
   */
  async moveFavoriteBoard(board: string, toBoardIndex: number): Promise<string[]> {
    const cleanBoard = board.trim();
    if (!cleanBoard) {
      throw new Error('請指定要移動的看板');
    }
    if (typeof toBoardIndex !== 'number' || !Number.isFinite(toBoardIndex)) {
      throw new Error('無效的目標位置');
    }
    const targetLower = cleanBoard.toLowerCase();

    return this.runQueuedOp(`正在調整最愛看板「${cleanBoard}」順序...`, async (opEpoch) => {
      try {
        const initial = await this.enterFavorites();
        const { boards, boardEntries } = await this.scanAllFavorites(initial);

        const fromBoardIndex = boardEntries.findIndex(
          (e) => e.kind === 'board' && e.board?.toLowerCase() === targetLower,
        );
        if (fromBoardIndex < 0) {
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            this.syncTopLevelBoardsIntoCache(boards);
          }
          throw new Error(`在 PTT 我的最愛中找不到看板「${cleanBoard}」`);
        }

        const clampedToBoardIndex = Math.max(
          0,
          Math.min(boardEntries.length - 1, Math.trunc(toBoardIndex)),
        );
        if (fromBoardIndex === clampedToBoardIndex) {
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            this.syncTopLevelBoardsIntoCache(boards);
            this.setStatus('logged_in', `已登入 PTT（${this.username}）`);
          }
          return [...boards];
        }

        const srcEntry = boardEntries[fromBoardIndex];
        const destEntry = boardEntries[clampedToBoardIndex];
        if (srcEntry.index === null || destEntry.index === null) {
          throw new Error('PTT 我的最愛目前處於文章數模式，請先切回編號模式再移動位置');
        }

        const srcPttIndex = srcEntry.index;
        const destPttIndex = destEntry.index;
        if (srcPttIndex === destPttIndex) {
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            this.syncTopLevelBoardsIntoCache(boards);
          }
          return [...boards];
        }

        await this.focusFavoriteBoardEntry(srcEntry.board!, srcPttIndex);

        // Hard safety guard: verify highlighted cursor row is the exact board BEFORE sending 'M'
        const verifiedLines = this.getScreenLines();
        if (!isFavoritesScreen(verifiedLines)) {
          throw new Error(
            `移動最愛前畫面異常，已取消移動（${formatScreenDebugSnippet(verifiedLines)}）`,
          );
        }
        const verifiedCursor = parseFavoritesScreen(verifiedLines).cursorEntry;
        if (
          !verifiedCursor ||
          verifiedCursor.kind !== 'board' ||
          verifiedCursor.board?.toLowerCase() !== targetLower ||
          verifiedCursor.index !== srcPttIndex
        ) {
          throw new Error(`無法安全定位我的最愛中的看板「${cleanBoard}」，已取消移動`);
        }

        this.sendRaw('M');
        const promptLines = await this.waitForLines(
          (l) => {
            const row23 = l[23] ?? '';
            return (
              isMoveFavoritePrompt(l) ||
              row23.includes('任意鍵') ||
              row23.includes('無法移動') ||
              row23.includes('排序')
            );
          },
          4_000,
        ).catch(this.catchWaitTimeoutLines(opEpoch));

        if (!isMoveFavoritePrompt(promptLines)) {
          const row23 = promptLines[23] ?? '';
          if (row23.includes('任意鍵')) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(snap, 1_500);
          }
          if (row23.includes('排序')) {
            throw new Error('PTT 我的最愛目前處於排序模式，無法移動位置');
          }
          throw new Error(
            `無法開啟 PTT 移動位置提示（${formatScreenDebugSnippet(promptLines)}）`,
          );
        }

        const isMoveCommittedOnScreen = (lines: string[]): boolean => {
          if (!isFavoritesScreen(lines)) return false;
          const parsed = parseFavoritesScreen(lines);
          if (parsed.entries.length === 0) return false;
          const atDest = parsed.entries.find((e) => e.index === destPttIndex);
          if (atDest) {
            return atDest.kind === 'board' && atDest.board?.toLowerCase() === targetLower;
          }
          const atSrc = parsed.entries.find((e) => e.index === srcPttIndex);
          if (atSrc) {
            return !(atSrc.kind === 'board' && atSrc.board?.toLowerCase() === targetLower);
          }
          return true;
        };

        this.sendRaw(`${destPttIndex}\r`);
        const afterMoveLines = await this.waitForLines(
          (l) => {
            const row23 = l[23] ?? '';
            return (
              row23.includes('輸入範圍有誤') ||
              row23.includes('任意鍵') ||
              isMoveCommittedOnScreen(l)
            );
          },
          5_000,
        ).catch(this.catchWaitTimeoutLines(opEpoch));

        const afterRow23 = afterMoveLines[23] ?? '';
        if (afterRow23.includes('輸入範圍有誤') || afterRow23.includes('任意鍵')) {
          const snap = this.screen.getPlainText();
          this.sendRaw(' ');
          await this.waitForScreenUpdate(snap, 1_500);
          throw new Error('PTT 拒絕此移動位置（輸入範圍有誤）');
        }
        if (isMoveFavoritePrompt(afterMoveLines)) {
          await this.cancelMoveFavoritePrompt();
          throw new Error('移動最愛位置逾時，已取消操作');
        }
        if (!isMoveCommittedOnScreen(afterMoveLines)) {
          throw new Error(
            `PTT 未套用最愛位置變更，已取消同步（${formatScreenDebugSnippet(afterMoveLines)}）`,
          );
        }

        await this.delay(60);

        // Exit Favorites to Main Menu (`←`) so pttbbs flushes `.fav` cleanly to disk
        await this.ensureMainMenu();

        const nextBoards = [...boards];
        const [movedBoard] = nextBoards.splice(fromBoardIndex, 1);
        nextBoards.splice(clampedToBoardIndex, 0, movedBoard);

        if (this.isEpochActive(opEpoch)) {
          if (
            this.isSameUser(this.cachedFavoritesOwner, this.username) &&
            this.cachedFavoriteTree !== null
          ) {
            const nextTree = moveTopLevelFavoriteTreeBoard(
              this.cachedFavoriteTree,
              boards,
              nextBoards,
              movedBoard,
              destEntry.board!,
            );
            this.cachedFavoriteTree = nextTree;
            this.cachedFavorites = flattenFavoriteBoards(nextTree);
            this.cachedFavoritesOwner = this.username;
          } else {
            this.syncTopLevelBoardsIntoCache(nextBoards);
          }
          this.setStatus('logged_in', `已調整最愛看板「${movedBoard}」順序`);
        }
        return [...nextBoards];
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          const errLines = this.getScreenLines();
          if (isMoveFavoritePrompt(errLines)) {
            await this.cancelMoveFavoritePrompt().catch(() => {});
          } else {
            const row23 = errLines[23] ?? '';
            if (row23.includes('輸入範圍有誤') || row23.includes('任意鍵')) {
              this.sendRaw(' ', opEpoch);
              await this.delay(150).catch(() => {});
            }
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  /**
   * Insert a native PTT separator (`FAVT_LINE`, key `'L'` in `mbbsd/board.c` `fav_cmd_add_line_or_link`)
   * into the user's top-level `【我的最愛】` right before or after `anchorBoard` (or at the start/end
   * when `anchorBoard` is `null`).
   * - `pttbbs` inserts `'L'` at the highlighted cursor row (pushing it down by 1). Appending after the
   *   very last non-separator row inserts at `N` and moves the new separator to `N + 1` via `'M'`.
   * - Exits via `←` (`ensureMainMenu`) so `pttbbs` flushes `.fav` to disk and returns the updated tree.
   */
  async addFavoriteSeparator(
    anchorBoard: string | null = null,
    position: 'before' | 'after' = 'after',
  ): Promise<{ boards: string[]; tree: FavoriteTreeNode[] }> {
    const cleanAnchor = anchorBoard?.trim() || null;
    const anchorLower = cleanAnchor ? cleanAnchor.toLowerCase() : null;

    return this.runQueuedOp('正在我的最愛新增分隔線...', async (opEpoch) => {
      try {
        const initial = await this.enterFavorites();
        const { orderedEntries } = await this.scanAllFavorites(initial);
        const total = orderedEntries.length;

        let targetInsertIndex: number;
        if (anchorLower === null) {
          targetInsertIndex = position === 'before' ? 0 : total;
        } else {
          const anchorIdx = orderedEntries.findIndex(
            (e) => e.kind === 'board' && e.board?.toLowerCase() === anchorLower,
          );
          if (anchorIdx < 0) {
            throw new Error(`在 PTT 我的最愛中找不到看板「${cleanAnchor}」`);
          }
          targetInsertIndex = position === 'before' ? anchorIdx : anchorIdx + 1;
        }

        const triggerInsertSeparator = async (
          expectedPttIndex: number,
          wasAlreadySeparator: boolean,
        ): Promise<void> => {
          const beforeInsert = this.screen.getPlainText();
          this.sendRaw('L');
          const afterLines = await this.waitForLines(
            (l) => {
              const nowText = this.screen.getPlainText();
              if (nowText === beforeInsert) {
                return false;
              }
              const row23 = l[23] ?? '';
              if (
                row23.includes('新增失敗') ||
                row23.includes('達最大值') ||
                row23.includes('已滿') ||
                row23.includes('任意鍵')
              ) {
                return true;
              }
              if (!isFavoritesScreen(l)) return false;
              const parsed = parseFavoritesScreen(l);
              const atSlot = parsed.entries.find((e) => e.index === expectedPttIndex);
              if (wasAlreadySeparator) {
                const atNext = parsed.entries.find((e) => e.index === expectedPttIndex + 1);
                if (atNext) return atSlot?.kind === 'separator' && atNext.kind === 'separator';
                return atSlot?.kind === 'separator';
              }
              if (atSlot) return atSlot.kind === 'separator';
              return parsed.entries.length > 0;
            },
            4_000,
          ).catch(this.catchWaitTimeoutLines(opEpoch));

          const row23 = afterLines[23] ?? '';
          const isLimitOrVmsg =
            !isFavoritesScreen(afterLines) &&
            (row23.includes('新增失敗') ||
              row23.includes('達最大值') ||
              row23.includes('已滿') ||
              row23.includes('任意鍵'));
          if (isLimitOrVmsg) {
            if (row23.includes('任意鍵')) {
              const snap = this.screen.getPlainText();
              this.sendRaw(' ');
              await this.waitForLines((l) => isFavoritesScreen(l), 1_500).catch(() =>
                this.waitForScreenUpdate(snap, 500),
              );
            }
            throw new Error('無法新增分隔線：PTT 分隔線或我的最愛數量已達上限');
          }
          if (!isFavoritesScreen(afterLines)) {
            throw new Error(
              `新增分隔線後未返回看板列表（${formatScreenDebugSnippet(afterLines)}）`,
            );
          }
          const atSlot = parseFavoritesScreen(afterLines).entries.find(
            (e) => e.index === expectedPttIndex,
          );
          if (!atSlot || atSlot.kind !== 'separator') {
            throw new Error('PTT 未套用分隔線新增，請重新整理後再試');
          }
          await this.delay(60);
        };

        if (total === 0) {
          await triggerInsertSeparator(1, false);
        } else if (targetInsertIndex < total) {
          const targetRow = orderedEntries[targetInsertIndex];
          if (targetRow.index === null) {
            throw new Error('PTT 我的最愛目前處於文章數模式，請先切回編號模式再新增分隔線');
          }
          const targetPttIndex = targetRow.index;
          const targetKind = targetRow.kind;
          const focused = await this.focusFavoriteRow(
            targetPttIndex,
            (e) => e.index === targetPttIndex && e.kind === targetKind,
          );
          if (!focused) {
            throw new Error('無法安全定位目標位置，已取消新增分隔線');
          }
          await triggerInsertSeparator(targetPttIndex, targetKind === 'separator');
        } else {
          // Append after the last entry (`N`): insert at `N`, then move the new separator to `N + 1`
          // when the previous last entry is not itself a separator.
          const lastRow = orderedEntries[total - 1];
          if (lastRow.index === null) {
            throw new Error('PTT 我的最愛目前處於文章數模式，請先切回編號模式再新增分隔線');
          }
          const lastPttIndex = lastRow.index;
          const lastKind = lastRow.kind;
          const focused = await this.focusFavoriteRow(
            lastPttIndex,
            (e) => e.index === lastPttIndex && e.kind === lastKind,
          );
          if (!focused) {
            throw new Error('無法安全定位最後一列，已取消新增分隔線');
          }
          await triggerInsertSeparator(lastPttIndex, lastKind === 'separator');

          if (lastKind !== 'separator') {
            const destPttIndex = lastPttIndex + 1;
            const sepFocused = await this.focusFavoriteRow(
              lastPttIndex,
              (e) => e.index === lastPttIndex && e.kind === 'separator',
            );
            if (!sepFocused) {
              throw new Error('已新增分隔線，但無法移至最底端，請重新整理後確認');
            }
            const verifiedCursor = parseFavoritesScreen(this.getScreenLines()).cursorEntry;
            if (
              !verifiedCursor ||
              verifiedCursor.kind !== 'separator' ||
              verifiedCursor.index !== lastPttIndex
            ) {
              throw new Error('已新增分隔線，但游標驗證失敗，未移動位置');
            }
            this.sendRaw('M');
            const promptLines = await this.waitForLines(
              (l) => isMoveFavoritePrompt(l) || (l[23] ?? '').includes('任意鍵'),
              4_000,
            ).catch(this.catchWaitTimeoutLines(opEpoch));
            if (!isMoveFavoritePrompt(promptLines)) {
              if ((promptLines[23] ?? '').includes('任意鍵')) {
                this.sendRaw(' ');
                await this.delay(150);
              }
              throw new Error('已新增分隔線，但無法移至最底端');
            }
            const beforeMove = this.screen.getPlainText();
            const isMoved = (lines: string[]): boolean => {
              if (!isFavoritesScreen(lines)) return false;
              const parsed = parseFavoritesScreen(lines);
              const atDest = parsed.entries.find((e) => e.index === destPttIndex);
              if (atDest) return atDest.kind === 'separator';
              const atSrc = parsed.entries.find((e) => e.index === lastPttIndex);
              if (atSrc) return atSrc.kind !== 'separator';
              return this.screen.getPlainText() !== beforeMove;
            };
            this.sendRaw(`${destPttIndex}\r`);
            const afterMoveLines = await this.waitForLines(
              (l) =>
                (l[23] ?? '').includes('輸入範圍有誤') ||
                (l[23] ?? '').includes('任意鍵') ||
                isMoved(l),
              5_000,
            ).catch(this.catchWaitTimeoutLines(opEpoch));
            if (
              (afterMoveLines[23] ?? '').includes('輸入範圍有誤') ||
              (afterMoveLines[23] ?? '').includes('任意鍵')
            ) {
              this.sendRaw(' ');
              await this.delay(150);
              throw new Error('已新增分隔線，但 PTT 拒絕移至最底端');
            }
            if (isMoveFavoritePrompt(afterMoveLines)) {
              await this.cancelMoveFavoritePrompt();
              throw new Error('已新增分隔線，但移動至最底端逾時');
            }
            if (!isMoved(afterMoveLines)) {
              throw new Error('已新增分隔線，但未能確認移至最底端');
            }
            await this.delay(60);
          }
        }

        const prevTree = this.isSameUser(this.cachedFavoritesOwner, this.username)
          ? this.cachedFavoriteTree
          : null;
        const baseTree = buildTopLevelFavoriteTreeFromEntries(orderedEntries, prevTree);
        baseTree.splice(targetInsertIndex, 0, { kind: 'separator' });
        const nextTree = reindexTopLevelFavoriteTree(baseTree);
        const nextBoards = flattenFavoriteBoards(nextTree);

        // Exit Favorites to Main Menu (`←`) so pttbbs flushes `.fav` cleanly to disk
        await this.ensureMainMenu();

        if (this.isEpochActive(opEpoch)) {
          this.cachedFavoriteTree = cloneFavoriteTree(nextTree);
          this.cachedFavorites = [...nextBoards];
          this.cachedFavoritesOwner = this.username;
          this.setStatus('logged_in', '已在我的最愛新增分隔線');
        }
        return { boards: [...nextBoards], tree: cloneFavoriteTree(nextTree) };
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          const errLines = this.getScreenLines();
          if (isMoveFavoritePrompt(errLines)) {
            await this.cancelMoveFavoritePrompt().catch(() => {});
          } else if ((errLines[23] ?? '').includes('任意鍵')) {
            this.sendRaw(' ', opEpoch);
            await this.delay(150).catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  /**
   * Safely remove the `separatorOrdinal`-th (0-based) top-level separator (`FAVT_LINE`) from the
   * user's PTT `【我的最愛】` via `d` + `y\r` (`mbbsd/board.c` `fav_cmd_toggle_or_del`).
   * - Verifies optional neighbor board fingerprints and double-checks `cursorEntry.kind === 'separator'`
   *   and exact `index` both before pressing `d` and before confirming `y\r` so a board or folder
   *   can never be deleted.
   */
  async removeFavoriteSeparator(
    separatorOrdinal: number,
    expected?: { prevBoard?: string | null; nextBoard?: string | null },
  ): Promise<{ boards: string[]; tree: FavoriteTreeNode[] }> {
    if (!Number.isInteger(separatorOrdinal) || separatorOrdinal < 0) {
      throw new Error('無效的分隔線位置');
    }

    return this.runQueuedOp('正在移除我的最愛分隔線...', async (opEpoch) => {
      try {
        const initial = await this.enterFavorites();
        const { orderedEntries } = await this.scanAllFavorites(initial);
        const separators: Array<{ orderedIdx: number; entry: FavoriteScreenEntry }> = [];
        for (let i = 0; i < orderedEntries.length; i++) {
          if (orderedEntries[i].kind === 'separator') {
            separators.push({ orderedIdx: i, entry: orderedEntries[i] });
          }
        }
        const target = separators[separatorOrdinal];
        if (!target) {
          throw new Error('找不到指定的分隔線，請重新整理我的最愛後再試');
        }
        if (expected) {
          const { prevBoard, nextBoard } = findNeighborFavoriteBoards(
            orderedEntries,
            target.orderedIdx,
          );
          if (
            expected.prevBoard !== undefined &&
            (prevBoard?.toLowerCase() ?? null) !== (expected.prevBoard?.trim().toLowerCase() || null)
          ) {
            throw new Error('我的最愛順序已變更，已取消移除分隔線，請重新整理後再試');
          }
          if (
            expected.nextBoard !== undefined &&
            (nextBoard?.toLowerCase() ?? null) !== (expected.nextBoard?.trim().toLowerCase() || null)
          ) {
            throw new Error('我的最愛順序已變更，已取消移除分隔線，請重新整理後再試');
          }
        }
        if (target.entry.index === null) {
          throw new Error('PTT 我的最愛目前處於文章數模式，請先切回編號模式再移除分隔線');
        }
        const targetPttIndex = target.entry.index;
        const focused = await this.focusFavoriteRow(
          targetPttIndex,
          (e) => e.kind === 'separator' && e.index === targetPttIndex,
        );
        if (!focused) {
          throw new Error('無法安全定位該分隔線，已取消移除');
        }

        const preCursor = parseFavoritesScreen(this.getScreenLines()).cursorEntry;
        if (!preCursor || preCursor.kind !== 'separator' || preCursor.index !== targetPttIndex) {
          throw new Error('無法安全定位該分隔線，已取消移除');
        }

        this.sendRaw('d');
        const promptLines = await this.waitForLines(
          (l) => isFavoriteDeleteConfirmPrompt(l),
          4_000,
        ).catch(() => {
          const snap = this.getScreenLines();
          throw new Error(`無法開啟刪除分隔線確認畫面（${formatScreenDebugSnippet(snap)}）`);
        });

        const confirmCursor = parseFavoritesScreen(promptLines).cursorEntry;
        if (
          !confirmCursor ||
          confirmCursor.kind !== 'separator' ||
          confirmCursor.index !== targetPttIndex
        ) {
          this.sendRaw('n\r');
          await this.waitForLines((l) => isFavoritesScreen(l), 2_000).catch(() => {});
          throw new Error('刪除確認時游標位置異常，已取消移除分隔線');
        }

        const beforeConfirm = this.screen.getPlainText();
        this.sendRaw('y\r');
        await this.waitForLines(
          (l) => isFavoritesScreen(l) && this.screen.getPlainText() !== beforeConfirm,
          4_000,
        );
        await this.delay(60);

        const prevTree = this.isSameUser(this.cachedFavoritesOwner, this.username)
          ? this.cachedFavoriteTree
          : null;
        const baseTree = buildTopLevelFavoriteTreeFromEntries(orderedEntries, prevTree);
        baseTree.splice(target.orderedIdx, 1);
        const nextTree = reindexTopLevelFavoriteTree(baseTree);
        const nextBoards = flattenFavoriteBoards(nextTree);

        // Exit Favorites to Main Menu (`←`) so pttbbs flushes `.fav` cleanly to disk
        await this.ensureMainMenu();

        if (this.isEpochActive(opEpoch)) {
          this.cachedFavoriteTree = cloneFavoriteTree(nextTree);
          this.cachedFavorites = [...nextBoards];
          this.cachedFavoritesOwner = this.username;
          this.setStatus('logged_in', '已移除我的最愛分隔線');
        }
        return { boards: [...nextBoards], tree: cloneFavoriteTree(nextTree) };
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          if (isFavoriteDeleteConfirmPrompt(this.getScreenLines())) {
            this.sendRaw('n\r', opEpoch);
            await this.delay(150).catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  private hasPostTemplatePrompt(lines: string[], inPostScreen: boolean): boolean {
    if (!inPostScreen || hasBoardListChrome(lines)) return false;
    const area = lines.slice(20, 24).join('\n');
    return area.includes('範本') && (area.includes('[Y/n]') || area.includes('[y/N]'));
  }

  private assertEnteredExpectedBoard(lines: string[], expectedBoard: string): void {
    const row0 = lines[0] ?? '';
    const match = /看板《([^》]+)》/.exec(row0);
    if (match) {
      const actual = match[1].trim();
      if (actual.toLowerCase() !== expectedBoard.toLowerCase()) {
        throw new Error(
          `進入看板不符（預期 ${expectedBoard}，實際 ${actual}），已取消操作`,
        );
      }
    } else if (row0.includes('看板《')) {
      throw new Error(`無法確認目前所在看板（預期 ${expectedBoard}），已取消操作`);
    }
  }

  private async enterBoard(
    board: string,
    opts: { allowOver18?: boolean } = {},
  ): Promise<void> {
    const cleanBoard = board.trim();
    if (!isValidBoardName(cleanBoard)) {
      throw new Error(`無效的看板名稱「${board}」`);
    }
    await this.ensureMainMenu();
    this.sendRaw('s');
    await this.waitForCondition((t) => t.includes('請輸入看板名稱'), 5_000, '開啟看板選擇');
    const beforeEnter = this.screen.getPlainText();
    this.sendRaw(`${cleanBoard}\r`);
    await this.waitForScreenUpdate(beforeEnter, 1_800);

    let mainMenuStillCount = 0;
    let dismissedCount = 0;

    for (let i = 0; i < 12; i++) {
      const lines = this.getScreenLines();
      if (isBoardListScreen(lines)) {
        this.assertEnteredExpectedBoard(lines, cleanBoard);
        return;
      }

      const full = lines.join('\n');
      const bottom = getBottomPromptText(lines);
      const row23 = lines[23] ?? '';
      const hasListChrome = hasBoardListChrome(lines) || hasMailListChrome(lines);
      const permArea = hasListChrome ? row23 : bottom;

      if (
        permArea.includes('您沒有進入此看板的權限') ||
        (!hasListChrome && full.includes('您沒有進入此看板的權限'))
      ) {
        this.sendRaw(' ');
        throw new Error(`你沒有進入 ${cleanBoard} 板的權限`);
      }
      if (permArea.includes('沒有這個看板') || permArea.includes('無法建立或進入看板目錄')) {
        this.sendRaw(' ');
        throw new Error(`找不到看板「${cleanBoard}」`);
      }

      if (
        !hasListChrome &&
        (full.includes('滿十八歲') || full.includes('滿18歲') || full.includes('年滿十八歲'))
      ) {
        if ((opts.allowOver18 ?? this.allowOver18) === false) {
          this.sendRaw('n\r');
          throw new Error('此看板為 18 禁看板');
        }
        const snap = this.screen.getPlainText();
        this.sendRaw('y\r');
        await this.waitForScreenUpdate(snap, 1_000);
        continue;
      }
      if (!hasListChrome && (full.includes('互動式動畫') || bottom.includes('動畫播放中'))) {
        const snap = this.screen.getPlainText();
        this.sendRaw(full.includes('互動式動畫') ? KEY_CTRL_C : 'q');
        await this.waitForScreenUpdate(snap, 900);
        continue;
      }
      if (isPagerScreen(lines)) {
        // Multi-page board welcome banner (more_doc): 'q' exits straight to pressanykey/board
        const snap = this.screen.getPlainText();
        this.sendRaw('q');
        await this.waitForScreenUpdate(snap, 900);
        continue;
      }
      if (hasListChrome ? row23.includes('任意鍵') : bottom.includes('任意鍵') || full.includes('任意鍵')) {
        const snap = this.screen.getPlainText();
        this.sendRaw(' ');
        await this.waitForScreenUpdate(snap, 1_000);
        continue;
      }
      if (full.includes('請輸入看板名稱')) {
        // Still echoing board name input; wait briefly for PTT to transition
        await this.delay(220);
        continue;
      }
      if (isMainMenuScreen(lines)) {
        // pttbbs ReadSelect() quietly stays on MainMenu if board_enterable() < 0
        mainMenuStillCount++;
        if (mainMenuStillCount >= 3) {
          throw new Error(`無法進入 ${cleanBoard} 板（找不到該看板或無權限進入）`);
        }
        await this.delay(250);
        continue;
      }

      // Unlabelled ANSI welcome banner (進板畫面) or partial redraw:
      // send Space to dismiss, and every 3rd step send Ctrl-L to force a clean 24x80 redraw.
      const snap = this.screen.getPlainText();
      dismissedCount++;
      this.sendRaw(dismissedCount % 3 === 0 ? KEY_CTRL_L : ' ');
      await this.waitForScreenUpdate(snap, 900);
    }

    const finalLines = this.getScreenLines();
    if (!isBoardListScreen(finalLines)) {
      throw new Error(
        `無法進入 ${cleanBoard} 板，請確認看板名稱或連線狀態（${formatScreenDebugSnippet(finalLines)}）`,
      );
    }
    this.assertEnteredExpectedBoard(finalLines, cleanBoard);
  }

  /**
   * Best-effort lookup of the newly published article's `#AID` and `articleId` while still
   * on the board list immediately after saving. Strictly bounded to <= 2.5s so publishing
   * never fails or stalls on metadata capture.
   */
  private async captureLatestPublishedMeta(timeoutMs = 2_500): Promise<PublishArticleResult> {
    const deadline = Date.now() + timeoutMs;
    const remaining = () => deadline - Date.now();

    try {
      if (!isBoardListScreen(this.getScreenLines()) || remaining() < 120) {
        return {};
      }

      const snapBeforeEnd = this.screen.getPlainText();
      const revBeforeEnd = this.screenRevision;
      this.sendRaw('$');
      await this.waitForScreenUpdate(
        snapBeforeEnd,
        Math.min(450, Math.max(80, remaining())),
        revBeforeEnd,
      );
      if (remaining() < 120) return {};

      const afterEndLines = this.getScreenLines();
      if (!isBoardListScreen(afterEndLines)) return {};

      // On boards with pinned (★) notices, `$` lands on the last pinned notice.
      // Move cursor up to the newest regular numbered article (preferring our own username) and
      // wait for the cursor to actually arrive (multi-`k` redraws arrive in separate TCP packets)
      // before pressing `Q`, so we never capture a pinned notice's AID.
      const target = findLatestRegularBoardArticle(afterEndLines, this.username);
      if (!target) {
        return {};
      }
      if (!target.isCursorOnTarget) {
        if (remaining() <= 200) return {};
        if (target.cursorRow !== null && target.cursorRow > target.row) {
          this.sendRaw('k'.repeat(target.cursorRow - target.row));
        } else {
          this.sendRaw(`${target.articleNum}\r`);
        }
        const expectedArticleNum = target.articleNum;
        const expectedRow = target.row;
        await this.waitForLines(
          (l) => {
            if (!isBoardListScreen(l)) return false;
            const latest = findLatestRegularBoardArticle(l, this.username);
            return Boolean(
              latest &&
                latest.isCursorOnTarget &&
                (latest.articleNum === expectedArticleNum || latest.row === expectedRow),
            );
          },
          Math.min(1_000, Math.max(150, remaining())),
        ).catch(() => this.getScreenLines());

        const landed = findLatestRegularBoardArticle(this.getScreenLines(), this.username);
        if (!landed || !landed.isCursorOnTarget) {
          return {};
        }
      }
      if (remaining() < 120) return {};

      const beforeQRev = this.screenRevision;
      this.sendRaw('Q');
      const infoLines = await this.waitForLines(
        (l) => this.screenRevision !== beforeQRev && parseArticleInfoFromScreen(l) !== null,
        Math.min(800, Math.max(150, remaining())),
      ).catch(() => null);

      const parsed =
        infoLines !== null && this.screenRevision !== beforeQRev
          ? parseArticleInfoFromScreen(infoLines)
          : null;
      if (parsed) {
        const qSnap = this.screen.getPlainText();
        this.sendRaw(' ');
        if (remaining() > 100) {
          await this.waitForScreenUpdate(qSnap, Math.min(300, Math.max(60, remaining())));
        }
        return { aid: parsed.aid, articleId: parsed.articleId };
      }

      // Dismiss any partial Q overlay before leaving board
      if (this.screenRevision !== beforeQRev && !isBoardListScreen(this.getScreenLines())) {
        this.sendRaw(' ');
      }
      return {};
    } catch {
      return {};
    }
  }

  private async commitVeditSave(options: {
    mode: 'post' | 'edit' | 'mail';
    anonymous?: boolean;
    saveCopy?: boolean;
    openLabel?: string;
    incompleteErrorMessage: string;
  }): Promise<void> {
    this.sendRaw(KEY_CTRL_X);
    await this.waitForLines(
      (lines) => isVeditSaveMenuScreen(lines),
      5_000,
      options.openLabel ?? '開啟存檔確認',
    );

    const isReturned = (lines: string[]): boolean => {
      if (options.mode === 'mail') {
        return (
          isMailSubmenuScreen(lines) || isMailInboxScreen(lines) || isMainMenuScreen(lines)
        );
      }
      return isBoardListScreen(lines) || isMainMenuScreen(lines);
    };

    const detectRejection = (lines: string[]): string | null => {
      if (options.mode === 'edit') {
        return detectEditRejection(lines);
      }
      if (options.mode === 'mail') {
        return detectMailSendRejection(lines);
      }
      const bottom = getBottomPromptText(lines);
      if (
        bottom.includes('字數不足') ||
        bottom.includes('行數不足') ||
        bottom.includes('文章太短')
      ) {
        return '文章內容過短，未達本板發文門檻';
      }
      const restriction = detectBbsRestriction(maskMiddleScreenRows(lines));
      if (!restriction) return null;
      return restriction === 'RATE_LIMIT' ? '發文過於頻繁，請稍後再試' : restriction;
    };

    // One-shot flags prevent re-answering echoed prompts on pttbbs' 檔案處理 screen.
    // All prompt checks are anchored strictly to top (0..2) and bottom (21..23) rows.
    let sentSave = false;
    let sentAnon = false;
    let sentSign = false;
    let sentSaveCopy = false;
    let sentConfirm = false;
    let returned = false;

    for (let step = 0; step < 16; step++) {
      const lines = this.getScreenLines();
      if (isReturned(lines)) {
        returned = true;
        break;
      }

      const rejection = detectRejection(lines);
      if (rejection) {
        this.sendRaw(' ');
        throw new Error(rejection);
      }

      const bottom = getBottomPromptText(lines);
      const topBottom = getTopBottomPromptText(lines);

      if (!sentSave && isVeditSaveMenuScreen(lines)) {
        const snap = this.screen.getPlainText();
        this.sendRaw('s\r');
        sentSave = true;
        await this.waitForLines(
          (l) => {
            const tb = getTopBottomPromptText(l);
            const b = getBottomPromptText(l);
            return (
              isReturned(l) ||
              Boolean(detectRejection(l)) ||
              isPushConfirmPrompt(l) ||
              isAnonymousIdPrompt(l) ||
              isAnonymousConfirmPrompt(l) ||
              tb.includes('選擇簽名檔') ||
              tb.includes('x=隨機') ||
              tb.includes('自存底稿') ||
              b.includes('任意鍵') ||
              tb.includes('請按任意鍵') ||
              this.screen.getPlainText() !== snap
            );
          },
          options.mode === 'edit' ? 4_500 : 1_500,
        ).catch(this.catchWaitTimeoutLines(this.authEpoch));
        continue;
      }
      if (options.mode === 'post' && !sentAnon && isAnonymousIdPrompt(lines)) {
        if (options.anonymous === undefined) {
          this.sendRaw(KEY_CTRL_C);
          const afterCtrlC = await this.waitForLines(
            (l) => !isAnonymousIdPrompt(l) && !isAnonymousConfirmPrompt(l),
            250,
          ).catch(() => this.getScreenLines());
          if (isAnonymousIdPrompt(afterCtrlC) || isAnonymousConfirmPrompt(afterCtrlC)) {
            this.abortTrappedAnonymousSave('匿名板需先選擇發表身分');
          }
          throw new AnonymousBoardRequiredError();
        }
        const promptArea = `${lines[3] ?? ''}\n${topBottom}`;
        // mbbsd/edit.c:1870-1872: without BRD_DEFAULTANONYMOUS, blank Enter submits `cuser.userid`
        // ("也可直接按[Enter]或[r]或[R]使用原ID："), so send `Anonymous\r` explicitly to avoid leaks.
        const usesRealIdOnEnter =
          promptArea.includes('使用原ID') &&
          !promptArea.includes('暱名') &&
          !promptArea.includes('匿名');
        const reply = options.anonymous ? (usesRealIdOnEnter ? 'Anonymous\r' : '\r') : 'r\r';
        const snap = this.screen.getPlainText();
        this.sendRaw(reply);
        sentAnon = true;
        await this.waitForLines(
          (l) =>
            isAnonymousConfirmPrompt(l) ||
            isReturned(l) ||
            Boolean(detectRejection(l)) ||
            this.screen.getPlainText() !== snap,
          1_200,
        ).catch(this.catchWaitTimeoutLines(this.authEpoch));
        continue;
      }
      if (options.mode === 'post' && sentAnon && !sentConfirm && isAnonymousConfirmPrompt(lines)) {
        const nameMatch = /使用名稱\s*[:：]\s*(\S+)/.exec(lines[3] ?? '');
        const shownName = nameMatch?.[1]?.trim().toLowerCase() ?? '';
        const baseShown = shownName.replace(/\.$/, '');
        const activeUser = (this.username || this.savedUsername || '').trim().toLowerCase();
        if (options.anonymous === true && (!baseShown || !activeUser || baseShown === activeUser)) {
          this.abortTrappedAnonymousSave('匿名板確認名稱與真實 ID 相同或無法辨識');
          throw new Error('匿名板確認名稱與真實 ID 相同或無法辨識，已中止送出以避免身分外洩');
        }
        if (
          options.anonymous === false &&
          (!baseShown || baseShown === 'anonymous' || (activeUser && baseShown !== activeUser))
        ) {
          this.abortTrappedAnonymousSave('匿名板確認名稱非真實 ID');
          throw new Error('匿名板確認名稱為匿名或非真實 ID，已中止送出');
        }
        const snap = this.screen.getPlainText();
        this.sendRaw('y\r');
        sentConfirm = true;
        await this.waitForScreenUpdate(snap, 1_500);
        continue;
      }
      if (
        (options.mode === 'post' || options.mode === 'mail') &&
        !sentSign &&
        (topBottom.includes('x=隨機') ||
          topBottom.includes('選擇簽名檔') ||
          bottom.includes('簽名檔'))
      ) {
        const snap = this.screen.getPlainText();
        this.sendRaw('0\r');
        sentSign = true;
        await this.waitForScreenUpdate(snap, 1_000);
        continue;
      }
      if (options.mode === 'mail' && !sentSaveCopy && topBottom.includes('自存底稿')) {
        const snap = this.screen.getPlainText();
        this.sendRaw(options.saveCopy ? 'y\r' : 'n\r');
        sentSaveCopy = true;
        await this.waitForScreenUpdate(snap, 1_000);
        continue;
      }
      if (!sentConfirm && isPushConfirmPrompt(lines)) {
        const snap = this.screen.getPlainText();
        this.sendRaw('y\r');
        sentConfirm = true;
        await this.waitForScreenUpdate(snap, options.mode === 'edit' ? 1_500 : 1_000);
        continue;
      }
      if (
        bottom.includes('任意鍵') ||
        topBottom.includes('請按任意鍵繼續') ||
        (sentSave &&
          (bottom.includes('獲得') ||
            (lines[21] ?? '').includes('獲得') ||
            (lines[0] ?? '').includes('獲得')))
      ) {
        const snap = this.screen.getPlainText();
        this.sendRaw(' ');
        await this.waitForScreenUpdate(snap, options.mode === 'edit' ? 1_500 : 1_000);
        continue;
      }

      const snap = this.screen.getPlainText();
      const waitEpoch = this.authEpoch;
      await this.waitForLines(
        (l) =>
          isReturned(l) ||
          Boolean(detectRejection(l)) ||
          isPushConfirmPrompt(l) ||
          isAnonymousIdPrompt(l) ||
          isAnonymousConfirmPrompt(l) ||
          getBottomPromptText(l).includes('任意鍵') ||
          this.screen.getPlainText() !== snap,
        options.mode === 'edit' ? 800 : 250,
      ).catch((err) => {
        this.rethrowIfDisconnected(err, waitEpoch);
      });
    }

    if (!returned && !isReturned(this.getScreenLines())) {
      throw new Error(options.incompleteErrorMessage);
    }
  }

  private async writeEditorAndPublish(
    body: string,
    options?: { anonymous?: boolean },
  ): Promise<PublishArticleResult> {
    await this.waitForLines((lines) => isEditorScreen(lines), 6_000, '進入文章編輯器');
    await this.delay(150);

    const bodyLines = body.replace(/\r\n?/g, '\n').split('\n');
    for (let i = 0; i < bodyLines.length; i++) {
      this.sendRaw(`${sanitizeBbsLine(bodyLines[i])}\r`);
      if (i % 8 === 7) {
        await this.delay(55);
      }
    }
    await this.delay(160);

    await this.commitVeditSave({
      mode: 'post',
      anonymous: options?.anonymous,
      openLabel: '開啟存檔確認',
      incompleteErrorMessage: '文章存檔後未收到看板完成回應，請重新確認是否已發表',
    });

    const publishedMeta =
      options?.anonymous !== true && isBoardListScreen(this.getScreenLines())
        ? await this.captureLatestPublishedMeta(2_500)
        : {};

    await this.ensureMainMenu().catch(() => {});
    return publishedMeta;
  }

  /**
   * Publish a brand-new article to a PTT board via Ctrl-P.
   */
  async postArticle(params: {
    board: string;
    category?: string;
    title: string;
    body: string;
    anonymous?: boolean;
  }): Promise<PublishArticleResult> {
    const board = sanitizeBbsSingleLine(params.board);
    const rawTitle = sanitizeBbsSingleLine(params.title);
    const category = sanitizeBbsSingleLine(params.category || '').replace(/[[\]]/g, '').trim();
    const body = params.body
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(sanitizeBbsLine)
      .join('\n');
    if (!board) throw new Error('請指定要發文的看板');
    if (!rawTitle) throw new Error('請輸入文章標題');
    if (!body.trim()) throw new Error('請輸入文章內容');

    const fullTitle =
      category && !rawTitle.startsWith('[') ? `[${category}] ${rawTitle}` : rawTitle;
    if (getBig5ByteLength(fullTitle) > 44) {
      throw new Error('文章標題過長（PTT 上限為 22 個中文字／44 Bytes），請稍微精簡標題');
    }

    return this.runQueuedOp(`正在發表文章至 ${board} 板...`, async (opEpoch) => {
      try {
        await this.enterBoard(board);
        this.sendRaw(KEY_CTRL_P);

        let sentCategorySkip = false;
        let sentTitle = false;

        for (let step = 0; step < 12; step++) {
          const lines = await this.waitForLines(
            (l) => {
              const full = l.join('\n');
              const bottom = getBottomPromptText(l);
              const row23 = l[23] ?? '';
              const hasListChrome = hasBoardListChrome(l) || hasMailListChrome(l);
              const inPostScreen = isPostFormScreen(l);
              const hasTemplatePrompt = this.hasPostTemplatePrompt(l, inPostScreen);
              const hasAnyKey = hasListChrome
                ? !isBoardListScreen(l) && row23.includes('任意鍵')
                : bottom.includes('任意鍵') || full.includes('請按任意鍵');
              return (
                isEditorScreen(l) ||
                isPagerScreen(l) ||
                hasTemplatePrompt ||
                (!sentTitle && inPostScreen && isPostTitlePrompt(l)) ||
                (!sentCategorySkip && !sentTitle && inPostScreen && isPostCategoryPrompt(l)) ||
                (!inPostScreen && hasAnyKey) ||
                Boolean(detectBbsRestriction(l))
              );
            },
            6_000,
            '開啟發文表單',
          );

          const restriction = detectBbsRestriction(lines);
          if (restriction) {
            this.sendRaw(' ');
            if (restriction === 'RATE_LIMIT') {
              const sec = extractBbsCooldownSeconds(lines);
              throw new Error(
                sec !== null
                  ? `發文冷卻中，請再等 ${sec} 秒後再試`
                  : '操作過於頻繁，請稍候再試',
              );
            }
            throw new Error(restriction);
          }
          if (isEditorScreen(lines)) {
            break;
          }

          const full = lines.join('\n');
          const bottom = getBottomPromptText(lines);
          const row23 = lines[23] ?? '';
          const hasListChrome = hasBoardListChrome(lines) || hasMailListChrome(lines);
          const inPostScreen = isPostFormScreen(lines);
          const hasAnyKey = hasListChrome
            ? !isBoardListScreen(lines) && row23.includes('任意鍵')
            : bottom.includes('任意鍵') || full.includes('請按任意鍵');

          if (isPagerScreen(lines)) {
            const snap = this.screen.getPlainText();
            this.sendRaw('q');
            await this.waitForScreenUpdate(snap, 900);
            continue;
          }
          if (this.hasPostTemplatePrompt(lines, inPostScreen)) {
            const snap = this.screen.getPlainText();
            this.sendRaw('n\r');
            await this.waitForScreenUpdate(snap, 900);
            continue;
          }
          if (!inPostScreen && hasAnyKey) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(snap, 900);
            continue;
          }
          if (inPostScreen && !sentTitle && isPostTitlePrompt(lines)) {
            const snap = this.screen.getPlainText();
            this.sendRaw(`${fullTitle}\r`);
            sentTitle = true;
            await this.waitForScreenUpdate(snap, 1_200);
            continue;
          }
          if (inPostScreen && !sentCategorySkip && isPostCategoryPrompt(lines)) {
            const snap = this.screen.getPlainText();
            // Blank Enter skips preset category (and postsample template) so we enter [分類] 標題 directly
            this.sendRaw('\r');
            sentCategorySkip = true;
            await this.waitForScreenUpdate(snap, 1_000);
            continue;
          }
          await this.delay(200);
        }

        const published = await this.writeEditorAndPublish(body, {
          anonymous: params.anonymous,
        });
        if (published.aid) {
          this.recordRecentlyPublishedAid(board, published.aid);
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已發表文章至 ${board}`);
        }
        return published;
      } catch (err) {
        await this.unwindEditBodyEditor(opEpoch);
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  private recordRecentlyPublishedAid(board: string, aid: string, nowMs = Date.now()): void {
    const trimmed = aid.trim();
    const normalized = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    if (!/^#[0-9A-Za-z\-_]{8}$/.test(normalized)) return;
    const ttlMs = 60_000;
    for (const [key, ts] of this.recentlyPublishedAids) {
      if (nowMs - ts > ttlMs) {
        this.recentlyPublishedAids.delete(key);
      }
    }
    const key = `${board.trim().toLowerCase()}:${normalized}`;
    this.recentlyPublishedAids.delete(key);
    this.recentlyPublishedAids.set(key, nowMs);
    while (this.recentlyPublishedAids.size > 32) {
      const oldestKey = this.recentlyPublishedAids.keys().next().value;
      if (oldestKey === undefined) break;
      this.recentlyPublishedAids.delete(oldestKey);
    }
  }

  private isRecentlyPublishedAid(board: string, normalizedAid: string, nowMs = Date.now()): boolean {
    const key = `${board.trim().toLowerCase()}:${normalizedAid}`;
    const ts = this.recentlyPublishedAids.get(key);
    if (ts === undefined) return false;
    if (nowMs - ts > 60_000) {
      this.recentlyPublishedAids.delete(key);
      return false;
    }
    return true;
  }

  private isFreshAidTimestamp(normalizedAid: string, nowMs = Date.now()): boolean {
    const articleId = aidToArticleId(normalizedAid);
    if (!articleId) return false;
    const match = /^[MG]\.(\d{1,12})\./.exec(articleId);
    if (!match) return false;
    const tsSec = Number(match[1]);
    if (!Number.isFinite(tsSec) || tsSec <= 0) return false;
    return Math.abs(nowMs - tsSec * 1_000) <= 5 * 60_000;
  }

  /**
   * Fallback for freshly published articles when `pttbbs` `search.svc` has not yet indexed
   * the new post (`common/bbs/aids.c:308-311` returns `0` without falling back to `.DIR`).
   * Jumps to the board bottom (`$`) and inspects up to the 5 newest regular (non-pinned) rows
   * with strict `Q` (`view_postinfo`) AID verification so the cursor never stops on the wrong post.
   */
  private async locateRecentArticleAtBottomViaQ(
    normalizedAid: string,
    timeoutMs = 4_500,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const remaining = () => deadline - Date.now();
    if (!isBoardListScreen(this.getScreenLines()) || remaining() < 300) {
      return false;
    }

    const snapBeforeEnd = this.screen.getPlainText();
    const revBeforeEnd = this.screenRevision;
    this.sendRaw('$');
    await this.waitForScreenUpdate(
      snapBeforeEnd,
      Math.min(450, Math.max(80, remaining())),
      revBeforeEnd,
    );
    if (remaining() < 300) return false;

    const initialLines = this.getScreenLines();
    if (!isBoardListScreen(initialLines)) return false;

    const candidates = listRegularBoardArticles(initialLines).rows.slice(-5).reverse();
    const checkedNums = new Set<number>();

    for (const candidate of candidates) {
      if (remaining() < 250) break;
      if (checkedNums.has(candidate.articleNum)) continue;
      checkedNums.add(candidate.articleNum);

      const curLines = this.getScreenLines();
      if (!isBoardListScreen(curLines)) break;
      const curListed = listRegularBoardArticles(curLines);
      const liveRow = curListed.rows.find((r) => r.articleNum === candidate.articleNum);
      if (!liveRow) continue;

      if (!liveRow.isCursor) {
        if (curListed.cursorRow !== null && curListed.cursorRow > liveRow.row) {
          this.sendRaw('k'.repeat(curListed.cursorRow - liveRow.row));
        } else if (curListed.cursorRow !== null && curListed.cursorRow < liveRow.row) {
          this.sendRaw('j'.repeat(liveRow.row - curListed.cursorRow));
        } else {
          this.sendRaw(`${liveRow.articleNum}\r`);
        }
        await this.waitForLines(
          (l) => {
            if (!isBoardListScreen(l)) return false;
            const next = listRegularBoardArticles(l).rows.find(
              (r) => r.articleNum === liveRow.articleNum,
            );
            return Boolean(next?.isCursor);
          },
          Math.min(800, Math.max(120, remaining())),
        ).catch(this.catchWaitTimeoutLines(this.authEpoch));
        const landedRow = listRegularBoardArticles(this.getScreenLines()).rows.find(
          (r) => r.articleNum === liveRow.articleNum,
        );
        if (!landedRow?.isCursor) continue;
      }

      if (remaining() < 200) break;
      const beforeQRev = this.screenRevision;
      this.sendRaw('Q');
      let qLines: string[] | null = await this.waitForLines(
        (l) =>
          this.screenRevision !== beforeQRev &&
          (Boolean(parseArticleInfoFromScreen(l)) || isPostInfoOverlayScreen(l)),
        Math.min(1_000, Math.max(150, remaining())),
      ).catch(() => null);
      let parsed =
        qLines !== null && this.screenRevision !== beforeQRev
          ? parseArticleInfoFromScreen(qLines)
          : null;
      if (
        !parsed &&
        qLines !== null &&
        this.screenRevision !== beforeQRev &&
        isPostInfoOverlayScreen(qLines) &&
        remaining() > 150
      ) {
        qLines = await this.waitForLines(
          (l) => this.screenRevision !== beforeQRev && Boolean(parseArticleInfoFromScreen(l)),
          Math.min(400, remaining()),
        ).catch(() => null);
        if (qLines !== null && this.screenRevision !== beforeQRev) {
          parsed = parseArticleInfoFromScreen(qLines);
        }
      }

      const nowLines = this.getScreenLines();
      if (
        this.screenRevision !== beforeQRev &&
        (Boolean(parsed) || isPostInfoOverlayScreen(nowLines) || !isBoardListScreen(nowLines))
      ) {
        const beforeDismissRev = this.screenRevision;
        this.sendRaw(' ');
        await this.waitForLines(
          (l) =>
            this.screenRevision !== beforeDismissRev &&
            isBoardListScreen(l) &&
            !isPostInfoOverlayScreen(l),
          Math.max(800, Math.min(1_200, remaining())),
        ).catch(() => {});
      }

      if (parsed?.aid === normalizedAid) {
        return !isPostInfoOverlayScreen(this.getScreenLines());
      }
    }

    return false;
  }

  /**
   * Jump to an article by `#AID` on the current board list without stalling 1.5s
   * when the cursor is already on that article, while never racing ahead before
   * PTT finishes processing `搜尋文章代碼(AID)`.
   */
  private async jumpToAid(board: string, aid: string): Promise<string> {
    const trimmed = aid.trim();
    const normalized = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    if (!/^#[0-9A-Za-z\-_]{8}$/.test(normalized)) {
      throw new Error('無效的文章代碼');
    }

    const getAidPromptText = (l: string[]): string => {
      if (!hasBoardListChrome(l)) return getBottomPromptText(l);
      const row23 = l[23] ?? '';
      // pttbbs mbbsd/read.c:497-501 & 589-596 prints AID errors on row 22 with pressanykey()
      // on row 23 while rows 0..2 retain board chrome. Exclude row 22 whenever the normal board
      // footer is active so pinned row-22 titles (e.g. `[公告] 找不到這個文章代碼`) never match.
      if (!isBoardListScreen(l) && row23.includes('任意鍵')) {
        return `${l[22] ?? ''}\n${row23}`;
      }
      return row23;
    };

    type AidErrorKind = 'not_found' | 'invalid' | 'unavailable';
    const getAidErrorKind = (prompt: string): AidErrorKind | null => {
      if (prompt.includes('找不到這個文章代碼')) return 'not_found';
      if (prompt.includes('不合法的文章代碼')) return 'invalid';
      if (prompt.includes('無法使用搜尋文章代碼')) return 'unavailable';
      return null;
    };

    const dismissAidOverlay = async (): Promise<void> => {
      const beforeDismissRev = this.screenRevision;
      this.sendRaw(' ');
      await this.waitForLines(
        (l) =>
          this.screenRevision !== beforeDismissRev &&
          isBoardListScreen(l) &&
          !(l[23] ?? '').includes('任意鍵'),
        1_200,
      ).catch(() => {});
    };

    const tryJumpByAidOnce = async (): Promise<'found' | AidErrorKind> => {
      const beforeRev = this.screenRevision;
      this.sendRaw(`${normalized}\r`);

      try {
        try {
          await this.waitForLines(
            () => this.screenRevision !== beforeRev,
            2_500,
            '搜尋文章代碼',
          );
        } catch (revErr) {
          // pfterm typeahead suppression + differential redraw (ds == 0) emits 0 bytes when
          // the cursor is already on the target article. Verify strictly via Q before accepting.
          if (isBoardListScreen(this.getScreenLines())) {
            try {
              await this.verifyArticleAidViaQ(board, normalized);
              return 'found';
            } catch {
              // Fall through to rethrow the original timeout/abort error
            }
          }
          throw revErr;
        }

        let afterAid = await this.waitForLines(
          (l) => {
            const prompt = getAidPromptText(l);
            return (
              getAidErrorKind(prompt) !== null ||
              (isBoardListScreen(l) && !prompt.includes('搜尋文章代碼'))
            );
          },
          2_500,
          '跳轉至文章代碼',
        );

        const initialErr = getAidErrorKind(getAidPromptText(afterAid));
        if (initialErr) {
          await dismissAidOverlay();
          return initialErr;
        }

        await this.delay(70);

        // Re-check after brief settle in case a late `搜尋文章代碼` prompt arrived right after a stale redraw
        const settled = this.getScreenLines();
        if (getAidPromptText(settled).includes('搜尋文章代碼')) {
          afterAid = await this.waitForLines(
            (l) => {
              const prompt = getAidPromptText(l);
              return (
                getAidErrorKind(prompt) !== null ||
                (isBoardListScreen(l) && !prompt.includes('搜尋文章代碼'))
              );
            },
            2_500,
            '跳轉至文章代碼',
          );
        } else {
          afterAid = settled;
        }

        const finalPrompt = getAidPromptText(afterAid);
        const finalErr = getAidErrorKind(finalPrompt);
        if (finalErr) {
          await dismissAidOverlay();
          return finalErr;
        }
        if (!isBoardListScreen(afterAid) || finalPrompt.includes('搜尋文章代碼')) {
          throw new Error(`無法跳轉至 ${board} 板文章代碼 ${normalized}`);
        }
        return 'found';
      } catch (err) {
        if (getAidPromptText(this.getScreenLines()).includes('搜尋文章代碼')) {
          // Ctrl-C exits pttbbs getdata() cleanly (vtuikit.c:1593-1598). Never append a bare
          // `\x1b`, which would remain in VKSTATE_ESC and corrupt the next KEY_LEFT (`\x1b[D`).
          this.sendRaw(KEY_CTRL_C);
        }
        throw err;
      }
    };

    const makeAidError = (kind: AidErrorKind): Error => {
      if (kind === 'invalid') {
        return new Error('無效的文章代碼');
      }
      if (kind === 'unavailable') {
        return new Error(`目前無法在 ${board} 板搜尋文章代碼 ${normalized}`);
      }
      return new Error(`在 ${board} 板找不到文章代碼 ${normalized}`);
    };

    const first = await tryJumpByAidOnce();
    if (first === 'found') return normalized;
    if (first !== 'not_found') {
      throw makeAidError(first);
    }

    if (this.isRecentlyPublishedAid(board, normalized) || this.isFreshAidTimestamp(normalized)) {
      await this.delay(350);
      const retry = await tryJumpByAidOnce();
      if (retry === 'found') return normalized;
      if (retry !== 'not_found') {
        throw makeAidError(retry);
      }
      if (await this.locateRecentArticleAtBottomViaQ(normalized)) {
        return normalized;
      }
    }

    throw makeAidError('not_found');
  }

  /**
   * Opens PTT's `Q` (`view_postinfo`) overlay to verify the highlighted article matches
   * `expectedAid` before executing destructive operations (`d`, `E`, `T`), then dismisses it.
   */
  private async verifyArticleAidViaQ(board: string, expectedAid: string): Promise<void> {
    const beforeRev = this.screenRevision;
    this.sendRaw('Q');
    let qLines = await this.waitForLines(
      (l) =>
        this.screenRevision !== beforeRev &&
        (Boolean(parseArticleInfoFromScreen(l)) ||
          isPostInfoOverlayScreen(l) ||
          Boolean(detectBbsRestriction(l))),
      3_000,
      '確認目標文章代碼',
    );
    let parsed = parseArticleInfoFromScreen(qLines);
    if (!parsed && isPostInfoOverlayScreen(qLines)) {
      qLines = await this.waitForLines(
        (l) => Boolean(parseArticleInfoFromScreen(l)),
        600,
      ).catch(this.catchWaitTimeoutLines(this.authEpoch));
      parsed = parseArticleInfoFromScreen(qLines);
    }
    const curLines = this.getScreenLines();
    if (Boolean(parsed) || isPostInfoOverlayScreen(curLines) || !isBoardListScreen(curLines)) {
      const beforeDismissRev = this.screenRevision;
      this.sendRaw(' ');
      await this.waitForLines(
        (l) =>
          this.screenRevision !== beforeDismissRev &&
          isBoardListScreen(l) &&
          !isPostInfoOverlayScreen(l),
        2_000,
      ).catch(() => {});
    }
    const restriction = detectBbsRestriction(qLines);
    if (restriction && !parsed) {
      throw new Error(restriction);
    }
    if (!parsed || parsed.aid !== expectedAid) {
      throw new Error(
        `無法確認 ${board} 板目標文章（預期 ${expectedAid}，實際 ${parsed?.aid ?? '未知'}），已取消操作`,
      );
    }
  }

  /**
   * Reply to an existing article via `#AID` + `y` (respond to board).
   */
  async replyArticle(params: {
    board: string;
    aid: string;
    title?: string;
    body: string;
    quoteOriginal?: boolean;
    anonymous?: boolean;
  }): Promise<PublishArticleResult> {
    const board = sanitizeBbsSingleLine(params.board);
    const aid = sanitizeBbsSingleLine(params.aid);
    const customTitle = sanitizeBbsSingleLine(params.title || '');
    const body = params.body
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(sanitizeBbsLine)
      .join('\n');
    if (!board || !aid) throw new Error('缺少看板或文章代碼，無法回文');
    if (!body.trim()) throw new Error('請輸入回文內容');
    if (customTitle && getBig5ByteLength(customTitle) > 44) {
      throw new Error('回文標題過長（PTT 上限為 22 個中文字／44 Bytes），請稍微精簡標題');
    }

    return this.runQueuedOp(`正在回覆 ${board} 板文章...`, async (opEpoch) => {
      try {
        await this.enterBoard(board);
        await this.jumpToAid(board, aid);

        this.sendRaw('y');
        let respondedDest = false;
        let respondedTitle = false;
        let respondedQuote = false;

        for (let step = 0; step < 12; step++) {
          const lines = await this.waitForLines(
            (l) => {
              const bottom = getBottomPromptText(l);
              const full = l.join('\n');
              const row23 = l[23] ?? '';
              const hasListChrome = hasBoardListChrome(l) || hasMailListChrome(l);
              const inPostScreen = isPostFormScreen(l);
              const hasTemplatePrompt = this.hasPostTemplatePrompt(l, inPostScreen);
              const hasAnyKey = hasListChrome
                ? !isBoardListScreen(l) && row23.includes('任意鍵')
                : bottom.includes('任意鍵') || full.includes('請按任意鍵');
              return (
                isEditorScreen(l) ||
                isPagerScreen(l) ||
                hasTemplatePrompt ||
                (!respondedDest && isReplyDestPrompt(l)) ||
                (!respondedTitle && isReplyAdoptTitlePrompt(l)) ||
                (!respondedQuote && isReplyQuotePrompt(l)) ||
                (!inPostScreen && hasAnyKey) ||
                Boolean(detectBbsRestriction(l))
              );
            },
            6_000,
            '開啟回文表單',
          );

          const restriction = detectBbsRestriction(lines);
          if (restriction) {
            this.sendRaw(' ');
            if (restriction === 'RATE_LIMIT') {
              const sec = extractBbsCooldownSeconds(lines);
              throw new Error(
                sec !== null
                  ? `回文冷卻中，請再等 ${sec} 秒後再試`
                  : '操作過於頻繁，請稍候再試',
              );
            }
            throw new Error(restriction);
          }
          if (isEditorScreen(lines)) {
            break;
          }

          const full = lines.join('\n');
          const bottom = getBottomPromptText(lines);
          const inPostScreen = isPostFormScreen(lines);

          if (isPagerScreen(lines)) {
            const snap = this.screen.getPlainText();
            this.sendRaw('q');
            await this.waitForScreenUpdate(snap, 900);
            continue;
          }
          if (this.hasPostTemplatePrompt(lines, inPostScreen)) {
            const snap = this.screen.getPlainText();
            this.sendRaw('n\r');
            await this.waitForScreenUpdate(snap, 900);
            continue;
          }
          const destPromptLine = !respondedDest ? findReplyDestPromptLine(lines) : null;
          if (destPromptLine !== null) {
            if (!/\(\s*[Ff]\s*\)\s*看板/.test(destPromptLine)) {
              const snap = this.screen.getPlainText();
              this.sendRaw('q\r');
              await this.waitForScreenUpdate(snap, 800);
              throw new Error(
                destPromptLine.includes('無法回應至看板')
                  ? '無法回應至看板（可能未達本板發文門檻或無權限）'
                  : '此文章或看板不支援回應至看板',
              );
            }
            const snap = this.screen.getPlainText();
            this.sendRaw('f\r');
            respondedDest = true;
            await this.waitForScreenUpdate(snap, 1_000);
            continue;
          }
          if (!respondedTitle && isReplyAdoptTitlePrompt(lines)) {
            const snap = this.screen.getPlainText();
            if (customTitle) {
              this.sendRaw('n\r');
              await this.waitForLines((l) => isPostTitlePrompt(l), 4_000, '輸入回文標題');
              const beforeClear = this.screen.getPlainText();
              const beforeClearRev = this.screenRevision;
              // pttbbs do_reply_title() calls getdata_str(..., default=currtitle) which pre-fills
              // the original title; Ctrl-Y clears the input line before entering customTitle.
              this.sendRaw(KEY_CTRL_Y);
              await this.waitForScreenUpdate(beforeClear, 600, beforeClearRev);
              const snapTitle = this.screen.getPlainText();
              this.sendRaw(`${customTitle}\r`);
              respondedTitle = true;
              await this.waitForScreenUpdate(snapTitle, 1_000);
            } else {
              this.sendRaw('y\r');
              respondedTitle = true;
              await this.waitForScreenUpdate(snap, 1_000);
            }
            continue;
          }
          if (!respondedQuote && isReplyQuotePrompt(lines)) {
            const snap = this.screen.getPlainText();
            this.sendRaw(params.quoteOriginal ? 'y\r' : 'n\r');
            respondedQuote = true;
            await this.waitForScreenUpdate(snap, 1_000);
            continue;
          }
          const replyRow23 = lines[23] ?? '';
          const replyHasListChrome = hasBoardListChrome(lines) || hasMailListChrome(lines);
          const replyHasAnyKey = replyHasListChrome
            ? !isBoardListScreen(lines) && replyRow23.includes('任意鍵')
            : bottom.includes('任意鍵') || full.includes('請按任意鍵');
          if (!inPostScreen && replyHasAnyKey) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(snap, 800);
            continue;
          }
          await this.delay(200);
        }

        const published = await this.writeEditorAndPublish(body, {
          anonymous: params.anonymous,
        });
        if (published.aid) {
          this.recordRecentlyPublishedAid(board, published.aid);
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已回文至 ${board}`);
        }
        return published;
      } catch (err) {
        await this.unwindEditBodyEditor(opEpoch);
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  /**
   * Delete an article authored by the logged-in user via `#AID` + `d` + `y\r`.
   * Handles both 2026 pttbbs full-screen `刪除文章` confirmation forms and classic
   * bottom-line `請確定刪除(Y/N)?[N]` prompts, plus all `del_post` rejection states.
   */
  async deleteArticle(board: string, aid: string): Promise<void> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法刪除文章');
    }

    return this.runQueuedOp(`正在刪除 ${cleanBoard} 板文章...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        const normalizedAid = await this.jumpToAid(cleanBoard, cleanAid);
        await this.verifyArticleAidViaQ(cleanBoard, normalizedAid);

        const beforeDelete = this.screen.getPlainText();
        this.sendRaw('d');

        // Wait for confirmation prompt, rejection banner, or non-board form.
        // Note: pttbbs del_post() silently returns DONOTHING (no screen change) if the post
        // is not owned by the current user, already deleted, or the board is read-only.
        const afterD = await this.waitForLines(
          (l) =>
            isDeleteConfirmPrompt(l) ||
            isModRemovalFormScreen(l) ||
            Boolean(detectDeleteRejection(l)) ||
            Boolean(detectBbsRestriction(l)) ||
            !isBoardListScreen(l) ||
            this.screen.getPlainText() !== beforeDelete,
          2_500,
        ).catch(this.catchWaitTimeoutLines(opEpoch));

        const rejection = detectDeleteRejection(afterD);
        if (rejection) {
          this.sendRaw(' ');
          throw new Error(rejection);
        }

        const restriction = detectBbsRestriction(afterD);
        if (restriction && restriction !== 'RATE_LIMIT') {
          this.sendRaw(' ');
          throw new Error(restriction);
        }

        if (isModRemovalFormScreen(afterD)) {
          this.sendRaw(KEY_CTRL_C);
          throw new Error('無權刪除此文章（僅能刪除本人發表的文章）');
        }

        if (!isDeleteConfirmPrompt(afterD)) {
          // If the board screen did not change at all after 2.5s, pttbbs del_post() returned DONOTHING
          if (isBoardListScreen(afterD) && this.screen.getPlainText() === beforeDelete) {
            throw new Error('無權刪除此文章（非本人文章、文章已被刪除或看板未開放）');
          }
          // Otherwise give one brief settle pass in case the full-screen form just started drawing
          const settled = await this.waitForLines(
            (l) =>
              isDeleteConfirmPrompt(l) ||
              isModRemovalFormScreen(l) ||
              Boolean(detectDeleteRejection(l)) ||
              Boolean(detectBbsRestriction(l)) ||
              Boolean(extractUnexpectedRow23Vmsg(l)),
            1_000,
          ).catch(this.catchWaitTimeoutLines(opEpoch));

          const settledRejection = detectDeleteRejection(settled);
          if (settledRejection) {
            await this.dismissVmsgAndWait(opEpoch);
            throw new Error(settledRejection);
          }
          const settledRestriction = detectBbsRestriction(settled);
          if (settledRestriction && settledRestriction !== 'RATE_LIMIT') {
            await this.dismissVmsgAndWait(opEpoch);
            throw new Error(settledRestriction);
          }
          if (isModRemovalFormScreen(settled)) {
            this.sendRaw(KEY_CTRL_C);
            throw new Error('無權刪除此文章（僅能刪除本人發表的文章）');
          }
          if (!isDeleteConfirmPrompt(settled)) {
            if (isBoardListScreen(settled)) {
              throw new Error('無權刪除此文章（非本人文章、文章已被刪除或看板未開放）');
            }
            const settledVmsg = extractUnexpectedRow23Vmsg(settled, true);
            if (settledVmsg) {
              await this.dismissVmsgAndWait(opEpoch);
              throw new Error(settledVmsg);
            }
            throw new Error(`無法進入刪除確認畫面（${formatScreenDebugSnippet(settled)}）`);
          }
        }

        const beforeConfirm = this.screen.getPlainText();
        this.sendRaw('y\r');

        let returnedToBoard = false;
        for (let step = 0; step < 10; step++) {
          const lines = await this.waitForLines(
            (l) => {
              const full = l.join('\n');
              const bottom = getBottomPromptText(l);
              const row23 = l[23] ?? '';
              const hasChrome = hasBoardListChrome(l);
              const hasPromptDone = hasChrome
                ? !isBoardListScreen(l) &&
                  (row23.includes('任意鍵') ||
                    row23.includes('已刪除文章') ||
                    row23.includes('刪除完畢'))
                : bottom.includes('任意鍵') ||
                  full.includes('請按任意鍵') ||
                  full.includes('已刪除文章') ||
                  full.includes('刪除完畢');
              return (
                isBoardListScreen(l) ||
                isMainMenuScreen(l) ||
                Boolean(detectDeleteRejection(l)) ||
                hasPromptDone ||
                (!isDeleteConfirmPrompt(l) && this.screen.getPlainText() !== beforeConfirm)
              );
            },
            5_000,
          ).catch(this.catchWaitTimeoutLines(opEpoch));

          const postRejection = detectDeleteRejection(lines);
          if (postRejection) {
            this.sendRaw(' ');
            throw new Error(postRejection);
          }

          if (isBoardListScreen(lines) || isMainMenuScreen(lines)) {
            returnedToBoard = true;
            break;
          }

          const full = lines.join('\n');
          const bottom = getBottomPromptText(lines);
          const row23 = lines[23] ?? '';
          const hasChrome = hasBoardListChrome(lines);
          const hasPromptDone = hasChrome
            ? row23.includes('任意鍵') ||
              row23.includes('已刪除文章') ||
              row23.includes('刪除完畢')
            : bottom.includes('任意鍵') ||
              full.includes('請按任意鍵') ||
              full.includes('已刪除文章') ||
              full.includes('刪除完畢');
          if (hasPromptDone) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(snap, 1_500);
            continue;
          }

          await this.delay(200);
        }

        if (!returnedToBoard && !isBoardListScreen(this.getScreenLines()) && !isMainMenuScreen(this.getScreenLines())) {
          throw new Error('刪除文章後未收到看板更新回應，請重新確認');
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已刪除 ${cleanBoard} 板文章`);
        }
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          if (isDeleteConfirmPrompt(this.getScreenLines())) {
            this.sendRaw('n\r', opEpoch);
            await this.delay(150).catch(() => {});
          } else if (isModRemovalFormScreen(this.getScreenLines())) {
            this.sendRaw(KEY_CTRL_C, opEpoch);
            await this.delay(150).catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  private normalizeAndValidateEditTitle(rawTitle: string): string {
    const cleanTitle = sanitizeBbsSingleLine(rawTitle);
    if (!cleanTitle) {
      throw new Error('文章標題不可為空');
    }
    if (getBig5ByteLength(cleanTitle) > MAX_EDIT_TITLE_BYTES) {
      throw new Error('文章標題過長（PTT 上限為 32 個中文字／64 Bytes），請稍微精簡標題');
    }
    return cleanTitle;
  }

  private getEditorCursorRow(lines: string[], fallbackRow: number): number {
    const curRow = this.screen.getCursor().row;
    if (curRow >= 0 && curRow <= 22) {
      return curRow;
    }
    const statusPos = parseVeditStatusPosition(lines);
    if (statusPos && statusPos.line >= 1 && statusPos.line <= 23) {
      return statusPos.line - 1;
    }
    return Math.max(0, Math.min(22, fallbackRow));
  }

  /**
   * Dismisses a row-23 `vmsg()` banner with `' '` and briefly awaits row-23 dismissal ACK so
   * `ensureMainMenu()` does not emit a duplicate Space (`KEY_PGDN`). Best-effort only: disconnects
   * or timeouts are swallowed so callers never mask an already-captured PTT rejection error.
   */
  private async dismissVmsgAndWait(epoch: number, timeoutMs = 400): Promise<void> {
    if (!this.isEpochActive(epoch)) return;
    const beforeRev = this.screenRevision;
    const beforeRow23 = this.screen.getLineText(23).trim();
    this.sendRaw(' ', epoch);
    await this.waitForLines(
      (l) => {
        if (isBoardListScreen(l) || isMainMenuScreen(l)) return true;
        if (this.screenRevision === beforeRev) return false;
        const curRow23 = (l[23] ?? '').trim();
        return (
          curRow23 !== beforeRow23 &&
          !curRow23.includes('任意鍵') &&
          curRow23 !== '◆' &&
          !curRow23.startsWith('◆ ')
        );
      },
      timeoutMs,
    ).catch(() => {});
  }

  private async performEditArticleTitleOnBoard(cleanTitle: string, opEpoch: number): Promise<void> {
    const beforeT = this.screen.getPlainText();
    this.sendRaw('T', opEpoch);

    // pttbbs edit_title() silently returns DONOTHING (no screen change) if user is not author
    const afterT = await this.waitForLines(
      (l) =>
        isEditTitlePrompt(l) ||
        Boolean(detectEditRejection(l)) ||
        Boolean(detectBbsRestriction(l)) ||
        !isBoardListScreen(l) ||
        this.screen.getPlainText() !== beforeT,
      2_500,
    ).catch(this.catchWaitTimeoutLines(opEpoch));

    const rejection = detectEditRejection(afterT);
    if (rejection) {
      await this.dismissVmsgAndWait(opEpoch);
      throw new Error(rejection);
    }
    const restriction = detectBbsRestriction(afterT);
    if (restriction && restriction !== 'RATE_LIMIT') {
      await this.dismissVmsgAndWait(opEpoch);
      throw new Error(restriction);
    }

    if (!isEditTitlePrompt(afterT)) {
      if (isBoardListScreen(afterT) && this.screen.getPlainText() === beforeT) {
        throw new Error('無法修改標題，請確認您為該篇文章作者');
      }
      const settled = await this.waitForLines(
        (l) =>
          isEditTitlePrompt(l) ||
          Boolean(detectEditRejection(l)) ||
          Boolean(detectBbsRestriction(l)) ||
          Boolean(extractUnexpectedRow23Vmsg(l)),
        800,
      ).catch(this.catchWaitTimeoutLines(opEpoch));
      const settledRejection = detectEditRejection(settled);
      if (settledRejection) {
        await this.dismissVmsgAndWait(opEpoch);
        throw new Error(settledRejection);
      }
      const settledRestriction = detectBbsRestriction(settled);
      if (settledRestriction && settledRestriction !== 'RATE_LIMIT') {
        await this.dismissVmsgAndWait(opEpoch);
        throw new Error(settledRestriction);
      }
      if (!isEditTitlePrompt(settled)) {
        const settledVmsg = extractUnexpectedRow23Vmsg(settled, true);
        if (settledVmsg) {
          await this.dismissVmsgAndWait(opEpoch);
          throw new Error(settledVmsg);
        }
        throw new Error('無法修改標題，請確認您為該篇文章作者');
      }
    }

    // Ctrl-Y clears prefilled text in pttbbs getdata_str (verified live on 2026 pttbbs)
    const beforeClear = this.screen.getPlainText();
    const beforeClearRev = this.screenRevision;
    this.sendRaw(KEY_CTRL_Y);
    await this.waitForScreenUpdate(beforeClear, 600, beforeClearRev);

    this.sendBytes(encodeUtf8Bytes(`${cleanTitle}\r`));

    const afterTitle = await this.waitForLines(
      (l) =>
        isEditTitleConfirmPrompt(l) ||
        Boolean(detectEditRejection(l)) ||
        isBoardListScreen(l) ||
        isMainMenuScreen(l),
      4_000,
    ).catch(this.catchWaitTimeoutLines(this.authEpoch));

    const titleRejection = detectEditRejection(afterTitle);
    if (titleRejection) {
      this.sendRaw(' ');
      throw new Error(titleRejection);
    }

    if (isEditTitleConfirmPrompt(afterTitle)) {
      this.sendRaw('y\r');

      let returnedToBoard = false;
      for (let step = 0; step < 8; step++) {
        const lines = await this.waitForLines(
          (l) => {
            const full = l.join('\n');
            const bottom = getBottomPromptText(l);
            const row23 = l[23] ?? '';
            const hasAnyKey = hasBoardListChrome(l)
              ? !isBoardListScreen(l) && row23.includes('任意鍵')
              : bottom.includes('任意鍵') || full.includes('請按任意鍵');
            return (
              isBoardListScreen(l) ||
              isMainMenuScreen(l) ||
              Boolean(detectEditRejection(l)) ||
              hasAnyKey
            );
          },
          4_000,
        ).catch(this.catchWaitTimeoutLines(this.authEpoch));

        const postRejection = detectEditRejection(lines);
        if (postRejection) {
          this.sendRaw(' ');
          throw new Error(postRejection);
        }
        if (isBoardListScreen(lines) || isMainMenuScreen(lines)) {
          returnedToBoard = true;
          break;
        }
        const full = lines.join('\n');
        const bottom = getBottomPromptText(lines);
        const row23 = lines[23] ?? '';
        if (
          hasBoardListChrome(lines)
            ? row23.includes('任意鍵')
            : bottom.includes('任意鍵') || full.includes('請按任意鍵')
        ) {
          const snap = this.screen.getPlainText();
          this.sendRaw(' ');
          await this.waitForScreenUpdate(snap, 1_200);
          continue;
        }
        await this.delay(180);
      }

      if (
        !returnedToBoard &&
        !isBoardListScreen(this.getScreenLines()) &&
        !isMainMenuScreen(this.getScreenLines())
      ) {
        throw new Error('修改標題後未收到看板更新回應，請重新確認');
      }
    } else if (!isBoardListScreen(afterTitle) && !isMainMenuScreen(afterTitle)) {
      if (isEditTitlePrompt(afterTitle)) {
        this.sendRaw(`${KEY_CTRL_Y}\r`);
      }
      throw new Error('無法修改標題，請確認您為該篇文章作者');
    }
  }

  private async unwindEditTitlePrompt(opEpoch: number): Promise<void> {
    if (!this.isEpochActive(opEpoch)) return;
    const curLines = this.getScreenLines();
    if (isEditTitleConfirmPrompt(curLines)) {
      this.sendRaw('n\r', opEpoch);
      await this.delay(150).catch(() => {});
    } else if (isEditTitlePrompt(curLines)) {
      this.sendRaw(`${KEY_CTRL_Y}\r`, opEpoch);
      await this.delay(150).catch(() => {});
    }
  }

  private async unwindEditBodyEditor(opEpoch: number): Promise<void> {
    if (!this.isEpochActive(opEpoch)) return;
    const curLines = this.getScreenLines();
    if (isEditorScreen(curLines)) {
      this.sendRaw(`${KEY_CTRL_X}a\r`, opEpoch);
      await this.delay(180).catch(() => {});
    } else if (isVeditSaveMenuScreen(curLines)) {
      this.sendRaw('a\r', opEpoch);
      await this.delay(180).catch(() => {});
    }
  }

  /**
   * Edit the title of an article authored by the logged-in user via `#AID` + `T`.
   * Live-verified on 2026 pttbbs:
   * - `T` opens `標題：<oldTitle>` on row 22 (board footer stays on row 23).
   * - `Ctrl-Y` (`\x19`) clears prefilled text cleanly (never `Ctrl-U`, which opens 【休閒聊天】).
   * - Submitting `<newTitle>\r` prompts `確定(Y/N)?[n]` on row 22 -> `y\r` commits to board list.
   */
  async editArticleTitle(params: EditArticleTitleParams): Promise<void> {
    const cleanBoard = params.board.trim();
    const cleanAid = params.aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法修改標題');
    }
    const cleanTitle = this.normalizeAndValidateEditTitle(params.title);

    return this.runQueuedOp(`正在修改 ${cleanBoard} 板文章標題...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        const normalizedAid = await this.jumpToAid(cleanBoard, cleanAid);
        await this.verifyArticleAidViaQ(cleanBoard, normalizedAid);
        await this.performEditArticleTitleOnBoard(cleanTitle, opEpoch);

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已更新 ${cleanBoard} 板文章標題`);
        }
      } catch (err) {
        await this.unwindEditTitlePrompt(opEpoch);
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  private async performEditArticleBodyOnBoard(
    body: string,
    originalBody?: string,
    normalizedAid?: string,
  ): Promise<void> {
    const beforeE = this.screen.getPlainText();
    this.sendRaw('E');

    // pttbbs edit_post() silently returns DONOTHING if user is not author, OR prompts
    // `編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ` when OP also has own comments on the post.
    let afterE = await this.waitForLines(
      (l) =>
        isEditorScreen(l) ||
        isEditChoicePrompt(l) ||
        isMyCommentsListScreen(l) ||
        Boolean(detectEditRejection(l)) ||
        Boolean(detectBbsRestriction(l)) ||
        !isBoardListScreen(l) ||
        this.screen.getPlainText() !== beforeE,
      2_500,
    ).catch(this.catchWaitTimeoutLines(this.authEpoch));

    if (isEditChoicePrompt(afterE)) {
      this.sendRaw('1\r');
      afterE = await this.waitForLines(
        (l) =>
          isEditorScreen(l) ||
          Boolean(detectEditRejection(l)) ||
          Boolean(detectBbsRestriction(l)),
        5_000,
        '開啟文章編輯器',
      );
    } else if (isMyCommentsListScreen(afterE)) {
      this.sendRaw('q');
      await this.waitForLines((l) => isBoardListScreen(l), 2_000).catch(() => {});
      throw new Error('無法編輯內文，請確認您為該篇文章作者');
    }

    const rejection = detectEditRejection(afterE);
    if (rejection) {
      this.sendRaw(' ');
      throw new Error(rejection);
    }
    const restriction = detectBbsRestriction(afterE);
    if (restriction && restriction !== 'RATE_LIMIT') {
      this.sendRaw(' ');
      throw new Error(restriction);
    }

    if (!isEditorScreen(afterE)) {
      if (isBoardListScreen(afterE) && this.screen.getPlainText() === beforeE) {
        throw new Error('無法編輯內文，請確認您為該篇文章作者');
      }
      let settled = await this.waitForLines(
        (l) =>
          isEditorScreen(l) ||
          isEditChoicePrompt(l) ||
          Boolean(detectEditRejection(l)) ||
          Boolean(detectBbsRestriction(l)),
        1_200,
      ).catch(this.catchWaitTimeoutLines(this.authEpoch));
      if (isEditChoicePrompt(settled)) {
        this.sendRaw('1\r');
        settled = await this.waitForLines(
          (l) =>
            isEditorScreen(l) ||
            Boolean(detectEditRejection(l)) ||
            Boolean(detectBbsRestriction(l)),
          5_000,
          '開啟文章編輯器',
        );
      }
      const settledRejection = detectEditRejection(settled);
      if (settledRejection) {
        this.sendRaw(' ');
        throw new Error(settledRejection);
      }
      const settledRestriction = detectBbsRestriction(settled);
      if (settledRestriction && settledRestriction !== 'RATE_LIMIT') {
        this.sendRaw(' ');
        throw new Error(settledRestriction);
      }
      if (!isEditorScreen(settled)) {
        throw new Error('無法編輯內文，請確認您為該篇文章作者');
      }
    }

    // Wait until header lines (作者/標題/時間) arrive or the buffer settles quietly
    // instead of blindly relying on a fixed delay before inspecting row 0..2.
    const hasFullHeader = (l: string[]) =>
      /^作者\s*[:：]/.test(stripVeditAnsiEscapes(l[0] ?? '').trim()) &&
      /^標題\s*[:：]/.test(stripVeditAnsiEscapes(l[1] ?? '').trim()) &&
      /^時間\s*[:：]/.test(stripVeditAnsiEscapes(l[2] ?? '').trim());
    const hasAnyBufferContent = (l: string[]) =>
      l.slice(0, 23).some((row) => row.trim() !== '');

    if (!hasFullHeader(this.getScreenLines())) {
      await this.waitForLines(
        (l) => !isEditorScreen(l) || hasFullHeader(l) || hasAnyBufferContent(l),
        1_200,
      ).catch(() => {});
      if (isEditorScreen(this.getScreenLines()) && !hasFullHeader(this.getScreenLines())) {
        await this.waitForVeditQuietSettle(120, 600);
      } else if (isEditorScreen(this.getScreenLines())) {
        await this.waitForVeditQuietSettle(60, 400);
      }
    } else {
      await this.waitForVeditQuietSettle(60, 400);
    }

    const initialEditorLines = this.getScreenLines();
    if (!isEditorScreen(initialEditorLines)) {
      throw new Error('編輯文章時意外離開編輯器，已取消修改');
    }
    const bodyStartRow = detectVeditBodyStartRow(initialEditorLines);

    // Step down strictly past header lines (作者/標題/時間 + optional blank line),
    // confirming cursor row or row-23 status-bar line number actually incremented on each KEY_DOWN.
    for (let step = 0; step < bodyStartRow + 2; step++) {
      const curLines = this.getScreenLines();
      if (!isEditorScreen(curLines)) {
        throw new Error('編輯文章時意外離開編輯器，已取消修改');
      }
      const curRow = this.getEditorCursorRow(curLines, 0);
      if (curRow >= bodyStartRow) {
        break;
      }
      if (isVeditOriginBoundary(curLines, curRow) || isVeditEofTilde(curLines, curRow)) {
        break;
      }
      const prevStatusLine = parseVeditStatusPosition(curLines)?.line ?? null;
      const expectedRow = curRow + 1;
      this.sendRaw(KEY_DOWN);
      const movedLines = await this.waitForLines(
        (l) => {
          if (!isEditorScreen(l)) return true;
          const nextRow = this.screen.getCursor().row;
          if (nextRow >= 0 && nextRow <= 22 && nextRow >= expectedRow) {
            return true;
          }
          const nextStatusLine = parseVeditStatusPosition(l)?.line ?? null;
          if (nextStatusLine !== null) {
            if (prevStatusLine !== null && nextStatusLine >= prevStatusLine + 1) return true;
            if (prevStatusLine === null && nextStatusLine >= expectedRow + 1) return true;
          }
          return false;
        },
        1_500,
        '移動編輯器游標',
      );
      if (!isEditorScreen(movedLines)) {
        throw new Error('編輯文章時意外離開編輯器，已取消修改');
      }
    }

    const afterHeaderLines = this.getScreenLines();
    if (!isEditorScreen(afterHeaderLines)) {
      throw new Error('編輯文章時意外離開編輯器，已取消修改');
    }
    const afterHeaderRow = this.getEditorCursorRow(afterHeaderLines, 0);
    if (
      afterHeaderRow < bodyStartRow &&
      !isVeditOriginBoundary(afterHeaderLines, afterHeaderRow) &&
      !isVeditEofTilde(afterHeaderLines, afterHeaderRow)
    ) {
      throw new Error('無法移動編輯器游標至內文起點，已取消編輯以保護標頭');
    }

    const isVeditEmptyEofLine = (lines: string[], row: number): boolean =>
      row >= 0 &&
      row <= 21 &&
      (lines[row] ?? '').trim() === '' &&
      isVeditEofTilde(lines, row + 1);

    // Delete ONLY body lines strictly BEFORE the protected origin/footer/push boundary.
    // Skip only in-body quoted boundary lines whose stripped text matches `originalBody` in order,
    // and never skip the article's own `※ 文章網址:` line.
    const expectedBoundaries = originalBody
      ? extractVeditOriginBoundariesInBody(originalBody)
      : [];
    const ownArticleId = normalizedAid ? aidToArticleId(normalizedAid) : null;
    let nextBoundaryIdx = 0;
    const remainingSkipCount = () => expectedBoundaries.length - nextBoundaryIdx;
    const matchesExpectedBoundary = (lines: string[], row: number): boolean => {
      const expected = expectedBoundaries[nextBoundaryIdx];
      if (expected === undefined) return false;
      const curNorm = stripVeditAnsiEscapes(lines[row] ?? '').trim();
      if (ownArticleId && curNorm.startsWith('※ 文章網址:') && curNorm.includes(ownArticleId)) {
        return false;
      }
      const lineMatches = (actual: string, target: string) =>
        actual === target || (actual.length >= 40 && target.startsWith(actual));
      if (!lineMatches(curNorm, expected)) return false;
      // When skipping `--`, require the paired following origin line to match too so a deleted
      // quoted origin block cannot cause the real trailing `--` to be removed.
      if (curNorm === '--') {
        const expectedNext = expectedBoundaries[nextBoundaryIdx + 1];
        if (expectedNext === undefined || row + 1 > 22) return false;
        const nextNorm = stripVeditAnsiEscapes(lines[row + 1] ?? '').trim();
        if (!lineMatches(nextNorm, expectedNext)) return false;
      }
      return true;
    };
    let totalDeleted = 0;
    let noResponseRounds = 0;
    let steppedUpOntoPrevAtEof = false;

    const didStepUpOntoPrevAtEof = (beforeRow: number, beforeIsLastLine: boolean): boolean => {
      if (!beforeIsLastLine) return false;
      const afterLines = this.getScreenLines();
      if (!isEditorScreen(afterLines)) return false;
      const afterRow = this.getEditorCursorRow(afterLines, beforeRow);
      return (
        (afterRow < beforeRow && isVeditEofTilde(afterLines, afterRow + 1)) ||
        (beforeRow === 0 &&
          afterRow === 0 &&
          (afterLines[0] ?? '').trim() !== '' &&
          isVeditEofTilde(afterLines, 1))
      );
    };

    while (totalDeleted < MAX_EDIT_DELETE_LINES) {
      const curLines = this.getScreenLines();
      if (!isEditorScreen(curLines)) {
        throw new Error('編輯文章時意外離開編輯器，已取消修改');
      }
      const curRow = this.getEditorCursorRow(curLines, bodyStartRow);

      if (isVeditEofTilde(curLines, curRow)) {
        break;
      }
      if (remainingSkipCount() === 0 && isVeditEmptyEofLine(curLines, curRow)) {
        break;
      }
      if (isVeditOriginBoundary(curLines, curRow)) {
        if (remainingSkipCount() > 0 && matchesExpectedBoundary(curLines, curRow)) {
          // Delete 1 known in-body quoted origin/push boundary line at a time
          const snapBeforeDel = this.screen.getPlainText();
          const revBeforeDel = this.screenRevision;
          const deletedLineText = curLines[curRow] ?? '';
          const deletingLastLineBeforeEof = curRow <= 21 && isVeditEofTilde(curLines, curRow + 1);
          const nextRowText = curRow + 1 <= 22 ? (curLines[curRow + 1] ?? '') : null;
          const expectedAnchor =
            nextRowText !== null && nextRowText !== deletedLineText ? nextRowText : null;
          this.sendRaw(KEY_CTRL_Y);
          const ack = await this.waitForVeditDeleteAck({
            revBefore: revBeforeDel,
            curRow,
            expectedAnchor,
            deletedLineText,
            quietMs: 110,
            anchorSettleMs: 40,
            maxWaitMs: 2_000,
          });
          if (!ack.updated && this.screen.getPlainText() === snapBeforeDel) {
            noResponseRounds++;
            if (noResponseRounds >= 2) break;
          } else {
            if (expectedAnchor !== null && !ack.anchorMatched && isEditorScreen(this.getScreenLines())) {
              throw new Error('編輯器刪除回應逾時或不完整，已取消編輯以保護原文與推文');
            }
            noResponseRounds = 0;
            nextBoundaryIdx++;
            totalDeleted += 1;
            if (didStepUpOntoPrevAtEof(curRow, deletingLastLineBeforeEof)) {
              steppedUpOntoPrevAtEof = true;
              break;
            }
          }
          continue;
        }
        break;
      }

      let boundaryRow = -1;
      for (let r = curRow; r <= 22; r++) {
        if (
          isVeditOriginBoundary(curLines, r) ||
          isVeditEofTilde(curLines, r) ||
          // Never blindly delete `--` at bottom row 22 before its next line scrolls into view
          (r === 22 && stripVeditAnsiEscapes(curLines[22] ?? '').trim() === '--')
        ) {
          boundaryRow = r;
          break;
        }
      }

      const safeCount =
        boundaryRow !== -1 ? boundaryRow - curRow : Math.max(1, 22 - curRow);
      if (safeCount <= 0) {
        break;
      }

      const remainingCap = MAX_EDIT_DELETE_LINES - totalDeleted;
      let batch = Math.min(safeCount, VEDIT_DELETE_BATCH_SIZE, remainingCap);
      // Once a protected origin boundary, EOF tilde, or bottom-row `--` is visible on screen,
      // step 1 Ctrl-Y at a time so partial-batch rendering can never overshoot into pushes.
      if (boundaryRow !== -1) {
        batch = 1;
      }

      // For batched deletion, verify `curLines[curRow + batch]` is distinct from all deleted rows
      // so we can confirm the entire batch was rendered. Fall back to 1 Ctrl-Y when ambiguous
      // (e.g. repeated identical blank/divider lines) and rely on quiet-window settle.
      let expectedAnchor: string | null = null;
      if (batch > 1) {
        const anchorIdx = curRow + batch;
        if (anchorIdx <= 22) {
          const candidate = curLines[anchorIdx] ?? '';
          let isDistinct = true;
          for (let r = curRow; r < anchorIdx; r++) {
            if ((curLines[r] ?? '') === candidate) {
              isDistinct = false;
              break;
            }
          }
          if (isDistinct) {
            expectedAnchor = candidate;
          } else {
            batch = 1;
            if (curRow + 1 <= 22 && (curLines[curRow + 1] ?? '') !== (curLines[curRow] ?? '')) {
              expectedAnchor = curLines[curRow + 1] ?? '';
            }
          }
        } else {
          batch = 1;
        }
      } else if (curRow + 1 <= 22) {
        const candidate = curLines[curRow + 1] ?? '';
        if (candidate !== (curLines[curRow] ?? '')) {
          expectedAnchor = candidate;
        }
      }
      if (batch <= 0) break;

      const snapBeforeDel = this.screen.getPlainText();
      const revBeforeDel = this.screenRevision;
      const deletedLineText = curLines[curRow] ?? '';
      const deletingLastLineBeforeEof =
        batch === 1 && curRow <= 21 && isVeditEofTilde(curLines, curRow + 1);
      this.sendRaw(KEY_CTRL_Y.repeat(batch));
      const ack = await this.waitForVeditDeleteAck({
        revBefore: revBeforeDel,
        curRow,
        expectedAnchor,
        deletedLineText,
        quietMs: 110,
        anchorSettleMs: 40,
        maxWaitMs: 2_000,
      });

      if (!ack.updated && this.screen.getPlainText() === snapBeforeDel) {
        noResponseRounds++;
        if (noResponseRounds >= 2) {
          break;
        }
      } else {
        if (expectedAnchor !== null && !ack.anchorMatched && isEditorScreen(this.getScreenLines())) {
          throw new Error('編輯器刪除回應逾時或不完整，已取消編輯以保護原文與推文');
        }
        noResponseRounds = 0;
        totalDeleted += batch;
        if (didStepUpOntoPrevAtEof(curRow, deletingLastLineBeforeEof)) {
          steppedUpOntoPrevAtEof = true;
          break;
        }
      }
    }

    // Mandatory post-delete boundary check: NEVER insert unless cursor is verified at the real
    // protected origin boundary, EOF tilde, trailing empty line immediately above EOF tildes,
    // or `prev` directly above EOF tildes after deleting the final non-empty line.
    const preInsertLines = this.getScreenLines();
    if (!isEditorScreen(preInsertLines)) {
      throw new Error('編輯文章時意外離開編輯器，已取消修改');
    }
    const preInsertRow = this.getEditorCursorRow(preInsertLines, bodyStartRow);
    const reachedBoundary =
      (remainingSkipCount() === 0 && isVeditOriginBoundary(preInsertLines, preInsertRow)) ||
      isVeditEofTilde(preInsertLines, preInsertRow) ||
      (remainingSkipCount() === 0 && isVeditEmptyEofLine(preInsertLines, preInsertRow)) ||
      (remainingSkipCount() === 0 &&
        steppedUpOntoPrevAtEof &&
        isVeditEofTilde(preInsertLines, preInsertRow + 1));
    if (!reachedBoundary) {
      throw new Error(
        totalDeleted >= MAX_EDIT_DELETE_LINES
          ? '文章內容過長或無法定位結尾，已取消編輯以保護推文'
          : '無法確認編輯器已抵達文章結尾，已取消編輯以保護原文與推文',
      );
    }

    // Guarantee insert mode (插入) and auto-indent OFF (`i`, not `I`) before splitting/typing.
    // Per upstream pttbbs `mbbsd/edit.c` `edit_msg()`, row 23 renders `║插入│aipr║` where:
    //   pos 0: `A`/`a` = ansimode, pos 1: `I`/`i` = indent_mode (toggled via ESC + 'I').
    if ((this.getScreenLines()[23] ?? '').includes('取代')) {
      const snap = this.screen.getPlainText();
      this.sendRaw(KEY_INSERT);
      await this.waitForScreenUpdate(snap, 400);
    }
    if (/[║│]\s*(?:插入|取代)\s*[│|][Aa]I[Pp][Rr]?[║│]/.test(this.getScreenLines()[23] ?? '')) {
      const snap = this.screen.getPlainText();
      this.sendRaw(KEY_ESC_INDENT);
      await this.waitForScreenUpdate(snap, 400);
    }
    if (steppedUpOntoPrevAtEof) {
      // do_delete_current_line (mbbsd/edit.c:4442-4464) moved cursor up onto `prev` (with
      // currpnt = 0). Jump to end of `prev` (Ctrl-E) and press Enter to open a clean blank
      // line below without overwriting or splitting `prev`.
      const prevRow = this.getEditorCursorRow(this.getScreenLines(), preInsertRow);
      const prevLine = this.getScreenLines()[prevRow] ?? '';
      if (prevLine.length > 0) {
        this.sendRaw(KEY_CTRL_E);
      }
      const beforeSplitRev = this.screenRevision;
      this.sendRaw('\r');
      const afterSplit = await this.waitForLines(
        (l) => {
          if (!isEditorScreen(l)) return true;
          if (this.screenRevision === beforeSplitRev) return false;
          return this.getEditorCursorRow(l, prevRow) >= prevRow + 1;
        },
        1_500,
      ).catch(this.catchWaitTimeoutLines(this.authEpoch));
      if (
        !isEditorScreen(afterSplit) ||
        this.getEditorCursorRow(afterSplit, prevRow) < prevRow + 1
      ) {
        throw new Error('無法於內文起點建立新行，已取消編輯以保護標頭');
      }
    }
    if (this.screen.getCursor().col > 0) {
      const snap = this.screen.getPlainText();
      this.sendRaw(KEY_CTRL_A);
      await this.waitForScreenUpdate(snap, 400);
    }

    const normalizedBody = body.replace(/\r\n?/g, '\n');
    const bodyLines = normalizedBody.split('\n');
    for (let i = 0; i < bodyLines.length; i++) {
      const safeLine = sanitizeBbsLine(bodyLines[i]);
      this.sendBytes(encodeUtf8Bytes(`${safeLine}\r`));
      if (i % 8 === 7) {
        await this.delay(55);
      }
    }
    await this.delay(160);

    await this.commitVeditSave({
      mode: 'edit',
      openLabel: '開啟存檔確認',
      incompleteErrorMessage: '編輯文章存檔後未收到看板更新回應，請重新確認',
    });
  }

  /**
   * Edit the body of an article authored by the logged-in user via `#AID` + `E` (`vedit`).
   *
   * ABSOLUTE SAFETY INVARIANT:
   * - Steps strictly past header lines (`作者:`, `標題:`, `時間:` + optional blank separator).
   * - Deletes ONLY body lines strictly before the origin/footer/push boundary (`--` + `※ 發信站:`,
   *   or fallback `※ 發信站:` / `※ 文章網址:` / `※ 編輯:` / push lines) in anchor-verified batches,
   *   stepping 1 line at a time when a boundary is visible or adjacent lines are ambiguous.
   * - Inserts the new body cleanly ABOVE `--`, leaving header, origin footer, URL, and ALL pushes
   *   100% intact.
   */
  async editArticleBody(params: EditArticleBodyParams): Promise<void> {
    const cleanBoard = params.board.trim();
    const cleanAid = params.aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法編輯內文');
    }

    return this.runQueuedOp(`正在編輯 ${cleanBoard} 板文章內文...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        const normalizedAid = await this.jumpToAid(cleanBoard, cleanAid);
        await this.verifyArticleAidViaQ(cleanBoard, normalizedAid);
        await this.performEditArticleBodyOnBoard(params.body, params.originalBody, normalizedAid);

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已更新 ${cleanBoard} 板文章內文`);
        }
      } catch (err) {
        await this.unwindEditBodyEditor(opEpoch);
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  /**
   * Edit an article's body (`E`) and/or title (`T`).
   * Validates title constraints up front before mutating body so invalid title input
   * never leaves a partially edited article. When both body and title are updated, executes
   * inside a single queued operation (single board entry + AID jump) and throws
   * `EditPartialError` (`bodyUpdated: true, titleUpdated: false`) if title fails after body saves.
   */
  async editArticle(params: EditArticleParams): Promise<void> {
    const hasBody = params.body !== undefined;
    const hasTitle = params.title !== undefined;
    if (!hasBody && !hasTitle) {
      throw new Error('請提供要修改的標題或內文');
    }
    const cleanBoard = params.board.trim();
    const cleanAid = params.aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法編輯文章');
    }
    const cleanTitle = hasTitle ? this.normalizeAndValidateEditTitle(params.title!) : undefined;

    if (!hasBody) {
      await this.editArticleTitle({
        board: cleanBoard,
        aid: cleanAid,
        title: params.title!,
      });
      return;
    }
    if (!hasTitle) {
      await this.editArticleBody({
        board: cleanBoard,
        aid: cleanAid,
        body: params.body!,
        ...(params.originalBody !== undefined ? { originalBody: params.originalBody } : {}),
      });
      return;
    }

    return this.runQueuedOp(`正在編輯 ${cleanBoard} 板文章...`, async (opEpoch) => {
      let bodyUpdated = false;
      try {
        await this.enterBoard(cleanBoard);
        const normalizedAid = await this.jumpToAid(cleanBoard, cleanAid);
        await this.verifyArticleAidViaQ(cleanBoard, normalizedAid);

        try {
          await this.performEditArticleBodyOnBoard(params.body!, params.originalBody, normalizedAid);
          bodyUpdated = true;
        } catch (bodyErr) {
          throw bodyErr;
        }

        try {
          if (!isBoardListScreen(this.getScreenLines())) {
            await this.enterBoard(cleanBoard);
            const reNormalizedAid = await this.jumpToAid(cleanBoard, normalizedAid);
            await this.verifyArticleAidViaQ(cleanBoard, reNormalizedAid);
          } else {
            try {
              await this.verifyArticleAidViaQ(cleanBoard, normalizedAid);
            } catch (verifyErr) {
              const msg = verifyErr instanceof Error ? verifyErr.message : '';
              if (!msg.includes('無法確認')) {
                throw verifyErr;
              }
              if (!isBoardListScreen(this.getScreenLines())) {
                await this.enterBoard(cleanBoard);
              }
              const reNormalizedAid = await this.jumpToAid(cleanBoard, normalizedAid);
              await this.verifyArticleAidViaQ(cleanBoard, reNormalizedAid);
            }
          }
          await this.performEditArticleTitleOnBoard(cleanTitle!, opEpoch);
        } catch (titleErr) {
          const detail =
            titleErr instanceof Error && titleErr.message ? titleErr.message : '修改標題失敗';
          throw new EditPartialError(`內文已更新，但標題修改失敗：${detail}`, {
            bodyUpdated: true,
            titleUpdated: false,
            cause: titleErr,
          });
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已更新 ${cleanBoard} 板文章`);
        }
      } catch (err) {
        if (bodyUpdated) {
          await this.unwindEditTitlePrompt(opEpoch);
        } else {
          await this.unwindEditBodyEditor(opEpoch);
        }
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  /**
   * Streams a `CONFIG_NEST` `vtextarea` payload in bounded, code-point-safe UTF-8 chunks with
   * short inter-chunk pacing so large comments do not overflow `pttbbs` input buffers before `^X`.
   */
  private async sendNestVtextareaPayload(paragraphs: readonly string[]): Promise<void> {
    const payload = paragraphs.map((p) => sanitizeBbsLine(p).replace(/\t/g, '')).join('\r');
    if (payload.length > 0) {
      const chunks: Uint8Array[] = [];
      let current = '';
      let currentBytes = 0;
      for (const ch of payload) {
        const cp = ch.codePointAt(0) ?? 0;
        const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
        if (current.length > 0 && currentBytes + chBytes > NEST_VTEXTAREA_CHUNK_BYTES) {
          chunks.push(encodeUtf8Bytes(current));
          current = ch;
          currentBytes = chBytes;
        } else {
          current += ch;
          currentBytes += chBytes;
        }
      }
      if (current.length > 0) {
        chunks.push(encodeUtf8Bytes(current));
      }
      for (let i = 0; i < chunks.length; i++) {
        this.sendBytes(chunks[i]);
        if (i + 1 < chunks.length) {
          await this.delay(NEST_VTEXTAREA_CHUNK_DELAY_MS);
        }
      }
      await this.delay(NEST_VTEXTAREA_PRE_SUBMIT_DELAY_MS);
    }
    this.sendRaw(KEY_CTRL_X);
  }

  /**
   * Probes `mbbsd` `b_config` (`i` key on the board list) once per board per session to read
   * authoritative `BRD_COMMENT_SHOWIP` / `BRD_ALIGNEDCMT` flags. Always unwinds back to the
   * board list (never sending `q` if the server never left the board list) and returns `null`
   * on timeout, restriction, or unrecognized layout so callers safely fall back to 33 cols.
   */
  private async readBoardPushAttrs(
    board: string,
    opEpoch: number,
    opWsUrl: string,
    signal?: AbortSignal,
  ): Promise<BoardPushAttrs | null> {
    if (!this.isEpochActive(opEpoch)) {
      throw new Error('與 PTT 的連線已中斷');
    }
    const initialLines = this.getScreenLines();
    if (!isBoardListScreen(initialLines)) {
      return null;
    }
    const detectRow23Restriction = (l: string[]): string | null => {
      const row23 = l[23] ?? '';
      if (!row23.trim()) return null;
      const row23Only = Array.from({ length: 24 }, (_, idx) => (idx === 23 ? row23 : ''));
      return detectBbsRestriction(row23Only) ?? extractUnexpectedRow23Vmsg(l);
    };
    const before = this.screen.getPlainText();
    const beforeRev = this.screenRevision;
    const beforeRow23 = initialLines[23] ?? '';
    this.sendRaw('i', opEpoch);
    let probeLines: string[];
    try {
      probeLines = await this.waitForLines(
        (l) => {
          if (this.screenRevision === beforeRev && this.screen.getPlainText() === before) {
            return false;
          }
          if (parseBoardPushAttrs(l, board) !== null) return true;
          if (
            (l[23] ?? '') !== beforeRow23 &&
            !hasBoardListFooter(l) &&
            Boolean(detectRow23Restriction(l))
          ) {
            return true;
          }
          if (hasBoardConfigPostCommentMarker(l, board)) return true;
          return false;
        },
        BOARD_CONFIG_PROBE_TIMEOUT_MS,
      );
    } catch (err) {
      if (!this.isEpochActive(opEpoch)) throw err;
      probeLines = this.getScreenLines();
    }

    if (!this.isEpochActive(opEpoch)) {
      throw new Error('與 PTT 的連線已中斷');
    }

    const parsed = parseBoardPushAttrs(probeLines, board);
    if (this.endpoint.wsUrl === opWsUrl) {
      if (parsed) {
        this.setCachedBoardPushAttrs(board, parsed);
      } else if (hasBoardConfigPostCommentMarker(probeLines, board)) {
        this.setCachedBoardPushAttrs(board, 'unsupported');
      }
    }

    // Unified unwind back to the board list (never sending `q` if the server never left it).
    let current = this.getScreenLines();
    if (!isBoardListScreen(current) && Boolean(detectRow23Restriction(current))) {
      await this.dismissVmsgAndWait(opEpoch);
      if (!this.isEpochActive(opEpoch)) {
        throw new Error('與 PTT 的連線已中斷');
      }
      current = this.getScreenLines();
    }
    if (isBoardConfigScreen(current)) {
      this.sendRaw('q', opEpoch);
      const afterQ = await this.waitForLines(
        (l) => isBoardListScreen(l) || isMainMenuScreen(l),
        1_200,
      ).catch(this.catchWaitTimeoutLines(opEpoch));
      if (isBoardConfigScreen(afterQ)) {
        this.sendRaw(KEY_LEFT, opEpoch);
        await this.waitForLines(
          (l) => isBoardListScreen(l) || isMainMenuScreen(l),
          1_000,
        ).catch(this.catchWaitTimeoutLines(opEpoch));
      }
      if (!this.isEpochActive(opEpoch)) {
        throw new Error('與 PTT 的連線已中斷');
      }
      current = this.getScreenLines();
    }
    if (!isBoardListScreen(current) && !isMainMenuScreen(current)) {
      this.sendRaw(KEY_LEFT, opEpoch);
      await this.waitForLines((l) => isBoardListScreen(l) || isMainMenuScreen(l), 800).catch(
        this.catchWaitTimeoutLines(opEpoch),
      );
      if (!this.isEpochActive(opEpoch)) {
        throw new Error('與 PTT 的連線已中斷');
      }
      current = this.getScreenLines();
    }
    if (signal?.aborted) {
      return null;
    }
    if (isMainMenuScreen(current)) {
      await this.enterBoard(board);
      if (!this.isEpochActive(opEpoch)) {
        throw new Error('與 PTT 的連線已中斷');
      }
      if (signal?.aborted) {
        return null;
      }
      current = this.getScreenLines();
    }
    if (!isBoardListScreen(current)) {
      throw new Error('無法返回看板列表，請稍候再試');
    }

    return parsed;
  }

  /**
   * Push comment(s) to an article. Supports BOTH classic PTT single-line push (dynamically
   * sized from `b_config` `BRD_COMMENT_SHOWIP` / `BRD_ALIGNEDCMT` with fail-safe 33-col fallback
   * and pre-confirm truncation recovery) AND PTT's 2026 multiline comment system, matching strictly
   * on bottom prompt lines (22..23) so board article titles can never cause false confirmations.
   */
  async pushArticle(
    board: string,
    aid: string,
    type: PushType,
    text: string,
    onProgress?: (sent: number, total: number, info?: PushProgressInfo) => void,
    options?: PushArticleOptions,
  ): Promise<number> {
    const normalizedText = text
      .replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');
    const rawTrimmed = normalizedText.trim();
    if (!rawTrimmed) {
      throw new Error('推文內容不可為空');
    }
    let activeMaxBytes = CLASSIC_PUSH_MAX_BYTES;
    let classicChunks = splitPushText(rawTrimmed, activeMaxBytes);
    const boardKey = this.normalizeBoardCacheKey(board);
    const signal = options?.signal;
    const maxAutoCooldownSec = Math.max(
      0,
      Math.floor(options?.maxAutoCooldownSec ?? DEFAULT_MAX_AUTO_COOLDOWN_SEC),
    );
    const maxLines = Math.max(
      1,
      Math.floor(options?.maxLines ?? DEFAULT_CLASSIC_PUSH_MAX_LINES),
    );

    const makePartialDetails = (
      sentCount: number,
      extra?: Pick<PushPartialErrorDetails, 'cooldownSeconds' | 'cancelled'>,
    ): PushPartialErrorDetails => ({
      sentCount,
      totalCount: classicChunks.length,
      remainingText: sentCount === 0 ? rawTrimmed : classicChunks.slice(sentCount).join('\n'),
      ...(sentCount > 0 ? { sentLines: classicChunks.slice(0, sentCount) } : {}),
      ...extra,
    });

    const makeCancelledPartialError = (sentCount: number): PushPartialError =>
      new PushPartialError(
        sentCount > 0
          ? `已送出前 ${sentCount}/${classicChunks.length} 行，已取消剩餘推文並保留內容`
          : '已取消推文並保留內容',
        makePartialDetails(sentCount, { cancelled: true }),
      );

    return this.runQueuedOp(`正在前往 ${board} 板推文...`, async (opEpoch) => {
      try {
        const opWsUrl = this.endpoint.wsUrl;
        await this.enterBoard(board);
        if (!this.isEpochActive(opEpoch)) {
          throw new Error('與 PTT 的連線已中斷');
        }
        if (signal?.aborted) {
          throw makeCancelledPartialError(0);
        }

        const cachedEntry = boardKey ? this.cachedBoardPushAttrs.get(boardKey) : undefined;
        let resolvedAttrs: BoardPushAttrs | null =
          cachedEntry && cachedEntry !== 'unsupported' ? cachedEntry : null;
        if (cachedEntry === undefined && hasPushLineExceeding(rawTrimmed, CLASSIC_PUSH_MAX_BYTES)) {
          resolvedAttrs = await this.readBoardPushAttrs(board, opEpoch, opWsUrl, signal);
          if (!this.isEpochActive(opEpoch)) {
            throw new Error('與 PTT 的連線已中斷');
          }
          if (signal?.aborted) {
            throw makeCancelledPartialError(0);
          }
        }
        if (resolvedAttrs) {
          activeMaxBytes = calcClassicPushMaxBytes(resolvedAttrs, this.getEffectiveUser());
          classicChunks = splitPushText(rawTrimmed, activeMaxBytes);
        }

        await this.jumpToAid(board, aid);

        let sentLinesTotal = 0;
        let didFallbackToSafeWidth = false;
        let lastReportedChunks: string[] | null = null;
        let pushResult: PushArticleResult = {
          mode: 'legacy',
          sentLines: [...classicChunks],
          truncated: false,
        };

        const throwClassicRestriction = async (
          screenLines: string[],
          restriction: 'RATE_LIMIT' | string,
          idx: number,
        ): Promise<never> => {
          await this.dismissVmsgAndWait(opEpoch);
          if (restriction === 'RATE_LIMIT') {
            const sec = extractBbsCooldownSeconds(screenLines);
            if (idx > 0) {
              throw new PushPartialError(
                sec !== null
                  ? `已送出前 ${idx}/${classicChunks.length} 行，此板推文冷卻需 ${sec} 秒，剩餘內容已保留`
                  : `已送出前 ${idx}/${classicChunks.length} 行，後續推文觸發看板冷卻限制，剩餘內容已保留`,
                makePartialDetails(idx, sec !== null ? { cooldownSeconds: sec } : undefined),
              );
            }
            throw new Error(
              sec !== null
                ? `推文冷卻中，請再等 ${sec} 秒後再試`
                : '推文冷卻時間尚未結束，請稍候幾秒再試',
            );
          }
          if (idx > 0) {
            throw new PushPartialError(
              `已送出前 ${idx}/${classicChunks.length} 行，後續推文失敗（${restriction}），剩餘內容已保留`,
              makePartialDetails(idx),
            );
          }
          throw new Error(restriction);
        };

        for (let idx = 0; idx < classicChunks.length; idx++) {
          let handledAsNest = false;
          let restartedForFallback = false;
          try {
          if (idx > 0) {
            if (signal?.aborted) {
              throw makeCancelledPartialError(idx);
            }
            const pacingDone = await this.delayAbortable(
              CLASSIC_PUSH_INTER_LINE_PACING_MS,
              signal,
            );
            if (signal?.aborted) {
              throw makeCancelledPartialError(idx);
            }
            if (!pacingDone) {
              throw new PushPartialError(
                `已送出前 ${idx}/${classicChunks.length} 行，與 PTT 的連線已中斷，剩餘內容已保留`,
                makePartialDetails(idx),
              );
            }
          } else if (signal?.aborted) {
            throw makeCancelledPartialError(0);
          }

          const chunk = classicChunks[idx];
          const lineType: PushType = idx === 0 ? type : 'arrow';
          const shouldEmitChunks = lastReportedChunks !== classicChunks;
          if (shouldEmitChunks) {
            lastReportedChunks = classicChunks;
          }
          onProgress?.(idx + 1, classicChunks.length, {
            sent: idx,
            total: classicChunks.length,
            currentLine: idx + 1,
            phase: 'sending',
            ...(shouldEmitChunks ? { chunks: [...classicChunks] } : {}),
          });
          if (signal?.aborted) {
            throw makeCancelledPartialError(idx);
          }
          if (classicChunks.length > 1) {
            this.setStatus('busy', `正在送出第 ${idx + 1}/${classicChunks.length} 行推文...`);
          }

          let sent = false;

          for (let attempt = 0; attempt <= 2 && !sent; attempt++) {
            if (idx > 0 && !isBoardListScreen(this.getScreenLines())) {
              // Ensure any partial post-commit redraw or dismissed vmsg banner has settled back
              // onto the board list before sending `'X'`, avoiding stale-prompt matches.
              const settled = await this.waitForLines((l) => isBoardListScreen(l), 2_000).catch(
                this.catchWaitTimeoutLines(opEpoch),
              );
              if (signal?.aborted) {
                throw makeCancelledPartialError(idx);
              }
              if (detectBbsRestriction(settled)) {
                throw new Error('推文限制提示尚未清除，請稍候重試');
              }
            }
            const beforeX = this.screen.getPlainText();
            this.sendRaw('X', opEpoch);
            let promptLines: string[];
            try {
              promptLines = await this.waitForLines(
                (l) =>
                  this.screen.getPlainText() !== beforeX &&
                  (isNewCommentSingleLinePrompt(l) ||
                    isNewCommentMultilinePrompt(l) ||
                    isLegacyCompatVotePrompt(l) ||
                    isLegacyPushTypePrompt(l) ||
                    isPushTextInputPrompt(l) ||
                    Boolean(detectPushYesNoAbortPrompt(l)) ||
                    Boolean(detectBbsRestriction(l)) ||
                    Boolean(extractUnexpectedRow23Vmsg(l))),
                6_000,
                '開啟推文提示',
              );
            } catch (waitErr) {
              if (this.isEpochActive(opEpoch) && !signal?.aborted) {
                const cur = this.getScreenLines();
                const timedOutVmsg =
                  this.screen.getPlainText() !== beforeX
                    ? extractUnexpectedRow23Vmsg(cur, true)
                    : null;
                if (timedOutVmsg) {
                  await throwClassicRestriction(cur, timedOutVmsg, idx);
                }
              }
              throw waitErr;
            }

            const yesNoAbort = detectPushYesNoAbortPrompt(promptLines);
            if (yesNoAbort) {
              this.sendRaw('n\r', opEpoch);
              await this.waitForLines((l) => isBoardListScreen(l), 800).catch(() => {});
              if (idx > 0) {
                throw new PushPartialError(
                  `已送出前 ${idx}/${classicChunks.length} 行，後續推文失敗（${yesNoAbort}），剩餘內容已保留`,
                  makePartialDetails(idx),
                );
              }
              throw new Error(yesNoAbort);
            }

            const restriction = detectBbsRestriction(promptLines);
            if (restriction === 'RATE_LIMIT') {
              const beforeDismiss = this.screen.getPlainText();
              this.sendRaw(' ', opEpoch);
              const extractedSec = extractBbsCooldownSeconds(promptLines);
              if (idx === 0) {
                throw new Error(
                  extractedSec !== null
                    ? `推文冷卻中，請再等 ${extractedSec} 秒後再試`
                    : '推文冷卻時間尚未結束，請稍候幾秒再試',
                );
              }
              const parsedSec = extractedSec ?? 5;
              if (parsedSec > maxAutoCooldownSec) {
                throw new PushPartialError(
                  `已送出前 ${idx}/${classicChunks.length} 行，此板推文冷卻需 ${parsedSec} 秒，剩餘內容已保留`,
                  makePartialDetails(idx, { cooldownSeconds: parsedSec }),
                );
              }
              if (attempt < 2) {
                // Wait for the dismissed vmsgf cooldown prompt to clear back to the board list
                // before sleeping and retrying `'X'`, so `'X'` never gets consumed by `vkey_any()`.
                await this.waitForLines(
                  (l) =>
                    isBoardListScreen(l) ||
                    (this.screen.getPlainText() !== beforeDismiss &&
                      !detectBbsRestriction(l) &&
                      !isIncompleteDiamondVmsg(l[23] ?? '')),
                  1_500,
                ).catch(this.catchWaitTimeoutLines(opEpoch));
                for (let remaining = parsedSec; remaining >= 1; remaining--) {
                  if (signal?.aborted) {
                    throw makeCancelledPartialError(idx);
                  }
                  this.setStatus(
                    'busy',
                    `等待看板冷卻 ${remaining} 秒後繼續（第 ${idx + 1}/${classicChunks.length} 行）...`,
                  );
                  onProgress?.(idx, classicChunks.length, {
                    sent: idx,
                    total: classicChunks.length,
                    currentLine: idx + 1,
                    cooldownRemainingSec: remaining,
                    cooldownSeconds: parsedSec,
                    phase: 'cooldown',
                  });
                  const ticked = await this.delayAbortable(1_000, signal);
                  if (signal?.aborted) {
                    throw makeCancelledPartialError(idx);
                  }
                  if (!ticked) {
                    throw new PushPartialError(
                      `已送出前 ${idx}/${classicChunks.length} 行，與 PTT 的連線已中斷，剩餘內容已保留`,
                      makePartialDetails(idx),
                    );
                  }
                }
                const marginDone = await this.delayAbortable(
                  CLASSIC_PUSH_COOLDOWN_MARGIN_MS,
                  signal,
                );
                if (signal?.aborted) {
                  throw makeCancelledPartialError(idx);
                }
                if (!marginDone) {
                  throw new PushPartialError(
                    `已送出前 ${idx}/${classicChunks.length} 行，與 PTT 的連線已中斷，剩餘內容已保留`,
                    makePartialDetails(idx),
                  );
                }
                this.setStatus('busy', `正在送出第 ${idx + 1}/${classicChunks.length} 行推文...`);
                onProgress?.(idx + 1, classicChunks.length, {
                  sent: idx,
                  total: classicChunks.length,
                  currentLine: idx + 1,
                  phase: 'sending',
                });
                if (signal?.aborted) {
                  throw makeCancelledPartialError(idx);
                }
                continue;
              }
              throw new PushPartialError(
                `已送出前 ${idx}/${classicChunks.length} 行，後續推文觸發看板冷卻限制，剩餘內容已保留`,
                makePartialDetails(idx, { cooldownSeconds: parsedSec }),
              );
            }
            if (restriction) {
              await this.dismissVmsgAndWait(opEpoch);
              if (idx > 0) {
                throw new PushPartialError(
                  `已送出前 ${idx}/${classicChunks.length} 行，後續推文失敗（${restriction}），剩餘內容已保留`,
                  makePartialDetails(idx),
                );
              }
              throw new Error(restriction);
            }
            const unexpectedAfterX = extractUnexpectedRow23Vmsg(promptLines);
            if (unexpectedAfterX) {
              await throwClassicRestriction(promptLines, unexpectedAfterX, idx);
            }

            // Path A: PTT CONFIG_NEST new comment flow (vta_line / vtextarea / UF_LEGACY_RECOMMEND 3.只留言)
            if (
              isLegacyCompatVotePrompt(promptLines) ||
              isNewCommentSingleLinePrompt(promptLines) ||
              isNewCommentMultilinePrompt(promptLines)
            ) {
              if (this.isEpochActive(opEpoch) && this.endpoint.wsUrl === opWsUrl) {
                this.setCachedBoardPushAttrs(board, 'unsupported');
              }
              let commentLines = promptLines;
              if (isLegacyCompatVotePrompt(commentLines)) {
                const choice = choosePushOptionKey(lineType, getBottomPromptText(commentLines));
                const beforeNestChoiceRev = this.screenRevision;
                this.sendRaw(choice);
                commentLines = await this.waitForLines(
                  (l) =>
                    isNewCommentSingleLinePrompt(l) ||
                    isNewCommentMultilinePrompt(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    (this.screenRevision !== beforeNestChoiceRev &&
                      Boolean(extractUnexpectedRow23Vmsg(l))),
                  5_000,
                  '開啟留言輸入',
                );
                const postChoiceRestriction =
                  detectBbsRestriction(commentLines) ?? extractUnexpectedRow23Vmsg(commentLines);
                if (postChoiceRestriction === 'RATE_LIMIT') {
                  await this.dismissVmsgAndWait(opEpoch);
                  const sec = extractBbsCooldownSeconds(commentLines);
                  throw new Error(
                    sec !== null
                      ? `推文冷卻中，請再等 ${sec} 秒後再試`
                      : '推文冷卻時間尚未結束，請稍候幾秒再試',
                  );
                }
                if (postChoiceRestriction) {
                  await this.dismissVmsgAndWait(opEpoch);
                  throw new Error(postChoiceRestriction);
                }
              }

              const wrapped = wrapCommentForNest(rawTrimmed);
              const singleClean = rawTrimmed.replace(/[\x00-\x1f\x7f]/g, '').trim();
              const useSingleLine =
                isNewCommentSingleLinePrompt(commentLines) &&
                !rawTrimmed.includes('\n') &&
                wrapped.rowCount <= 1 &&
                getBig5ByteLength(singleClean) <= 58;

              if (useSingleLine) {
                const beforeSingleRev = this.screenRevision;
                this.sendBytes(encodeUtf8Bytes(`${singleClean}\r`));
                const confirmLines = await this.waitForLines(
                  (l) =>
                    isNewCommentSingleLineSubmitConfirmPrompt(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    (this.screenRevision !== beforeSingleRev &&
                      Boolean(extractUnexpectedRow23Vmsg(l))),
                  5_000,
                  '確認送出留言',
                );
                const confirmRestriction =
                  detectBbsRestriction(confirmLines) ?? extractUnexpectedRow23Vmsg(confirmLines);
                if (confirmRestriction) {
                  await this.dismissVmsgAndWait(opEpoch);
                  throw new Error(
                    confirmRestriction === 'RATE_LIMIT'
                      ? '推文冷卻時間尚未結束，請稍候幾秒再試'
                      : confirmRestriction,
                  );
                }
                const beforeCommitRev = this.screenRevision;
                const isRow23PressAnyKey = (l: string[]) => {
                  if (this.screenRevision === beforeCommitRev) return false;
                  if (isBoardListScreen(l) || isPushConfirmPrompt(l)) return false;
                  const r23 = (l[23] ?? '').trim();
                  return r23 !== '' && r23.includes('任意鍵') && !isPushOrCommentInputRow(r23);
                };
                this.sendRaw('y\r');
                const afterCommit = await this.waitForLines(
                  (l) =>
                    isBoardListScreen(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    isRow23PressAnyKey(l) ||
                    (this.screenRevision !== beforeCommitRev &&
                      Boolean(extractUnexpectedRow23Vmsg(l))),
                  5_000,
                  '等待留言完成',
                );
                const commitRestriction =
                  detectBbsRestriction(afterCommit) ?? extractUnexpectedRow23Vmsg(afterCommit);
                if (commitRestriction) {
                  await this.dismissVmsgAndWait(opEpoch);
                  throw new Error(
                    commitRestriction === 'RATE_LIMIT'
                      ? '推文冷卻時間尚未結束，請稍候幾秒再試'
                      : commitRestriction,
                  );
                }
                if (!isBoardListScreen(afterCommit) && isRow23PressAnyKey(afterCommit)) {
                  const banner = (afterCommit[23] ?? '')
                    .replace(/\[?請?按任意鍵繼續\]?/g, '')
                    .trim();
                  this.sendRaw(' ');
                  throw new Error(banner || '留言未完成，請稍候再試');
                }
                sentLinesTotal = 1;
                pushResult = {
                  mode: 'nest',
                  sentLines: [singleClean],
                  truncated: wrapped.truncated,
                };
              } else {
                if (isNewCommentSingleLinePrompt(commentLines)) {
                  const beforeNestTabRev = this.screenRevision;
                  this.sendRaw('\t');
                  const multiLines = await this.waitForLines(
                    (l) =>
                      isNewCommentMultilinePrompt(l) ||
                      Boolean(detectBbsRestriction(l)) ||
                      (this.screenRevision !== beforeNestTabRev &&
                        Boolean(extractUnexpectedRow23Vmsg(l))),
                    5_000,
                    '切換多行留言編輯器',
                  );
                  const multiRestriction =
                    detectBbsRestriction(multiLines) ?? extractUnexpectedRow23Vmsg(multiLines);
                  if (multiRestriction) {
                    await this.dismissVmsgAndWait(opEpoch);
                    throw new Error(
                      multiRestriction === 'RATE_LIMIT'
                        ? '推文冷卻時間尚未結束，請稍候幾秒再試'
                        : multiRestriction,
                    );
                  }
                }

                const beforeNestConfirmRev = this.screenRevision;
                await this.sendNestVtextareaPayload(wrapped.paragraphs);

                const confirmLines = await this.waitForLines(
                  (l) =>
                    isNewCommentMultilineSubmitConfirmPrompt(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    (this.screenRevision !== beforeNestConfirmRev &&
                      Boolean(extractUnexpectedRow23Vmsg(l))),
                  5_000,
                  '確認送出多行留言',
                );
                const confirmRestriction =
                  detectBbsRestriction(confirmLines) ?? extractUnexpectedRow23Vmsg(confirmLines);
                if (confirmRestriction) {
                  await this.dismissVmsgAndWait(opEpoch);
                  throw new Error(
                    confirmRestriction === 'RATE_LIMIT'
                      ? '推文冷卻時間尚未結束，請稍候幾秒再試'
                      : confirmRestriction,
                  );
                }

                const beforeCommitRev = this.screenRevision;
                const isRow23PressAnyKey = (l: string[]) => {
                  if (this.screenRevision === beforeCommitRev) return false;
                  if (isBoardListScreen(l) || isPushConfirmPrompt(l)) return false;
                  const r23 = (l[23] ?? '').trim();
                  return r23 !== '' && r23.includes('任意鍵') && !isPushOrCommentInputRow(r23);
                };
                // pttbbs vtextarea Ctrl-X uses vans(), which calls vgets(buf, 3) and requires '\r'
                this.sendRaw('y\r');
                const afterCommit = await this.waitForLines(
                  (l) =>
                    isBoardListScreen(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    isRow23PressAnyKey(l) ||
                    (this.screenRevision !== beforeCommitRev &&
                      Boolean(extractUnexpectedRow23Vmsg(l))),
                  5_000,
                  '等待留言完成',
                );
                const commitRestriction =
                  detectBbsRestriction(afterCommit) ?? extractUnexpectedRow23Vmsg(afterCommit);
                if (commitRestriction) {
                  await this.dismissVmsgAndWait(opEpoch);
                  throw new Error(
                    commitRestriction === 'RATE_LIMIT'
                      ? '推文冷卻時間尚未結束，請稍候幾秒再試'
                      : commitRestriction,
                  );
                }
                if (!isBoardListScreen(afterCommit) && isRow23PressAnyKey(afterCommit)) {
                  const banner = (afterCommit[23] ?? '')
                    .replace(/\[?請?按任意鍵繼續\]?/g, '')
                    .trim();
                  this.sendRaw(' ');
                  throw new Error(banner || '留言未完成，請稍候再試');
                }
                sentLinesTotal = Math.max(1, wrapped.rowCount);
                pushResult = {
                  mode: 'nest',
                  sentLines: wrapped.rows.length > 0 ? [...wrapped.rows] : [rawTrimmed],
                  truncated: wrapped.truncated,
                };
              }

              sent = true;
              handledAsNest = true;
              break;
            }

            // Path B: Classic PTT1 single-line push (bottom line 23 prompt strictly matched).
            // Cap classic multi-line pushes cleanly so accidental paste bombs never flood a board,
            // while keeping CONFIG_NEST 15-row single-shot comments above completely unaffected.
            if (idx === 0 && classicChunks.length > maxLines) {
              this.sendRaw(isPushTextInputPrompt(promptLines) ? '\r' : KEY_CTRL_C);
              throw new Error(`單次推文最多自動分段 ${maxLines} 行，請精簡內容或改用回文`);
            }

            // Note: only send 1/2/3 when PTT explicitly asks `您覺得這篇`; when PTT auto-forces
            // `作者本人/時間太近, 使用 → 加註方式`, it jumps straight to the text input prompt.
            const bottomLine = getBottomPromptText(promptLines);
            if (isLegacyPushTypePrompt(promptLines)) {
              const choice = choosePushOptionKey(lineType, bottomLine);
              const beforeChoice = this.screen.getPlainText();
              const beforeChoiceRev = this.screenRevision;
              this.sendRaw(choice, opEpoch);
              // Wait until PTT actually transitions to the `推/噓/→ id: ` input line!
              const afterChoice = await this.waitForLines(
                (l) =>
                  this.screen.getPlainText() !== beforeChoice &&
                  (isPushTextInputPrompt(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    (this.screenRevision !== beforeChoiceRev &&
                      Boolean(extractUnexpectedRow23Vmsg(l)))),
                4_000,
                '輸入推文內容',
              );
              const choiceRestriction =
                detectBbsRestriction(afterChoice) ?? extractUnexpectedRow23Vmsg(afterChoice);
              if (choiceRestriction) {
                await throwClassicRestriction(afterChoice, choiceRestriction, idx);
              }
            }

            const beforeChunkRev = this.screenRevision;
            this.sendRaw(`${chunk}\r`, opEpoch);
            const confirmLines = await this.waitForLines(
              (l) => {
                if (isPushConfirmPrompt(l)) {
                  // Wait for the trailing `確定[y/N]:` / `?` EOL punctuation so split packets
                  // (before `:` or after literal `確定[y/N]` inside user text) never bypass Layer 3.
                  if (
                    !didFallbackToSafeWidth &&
                    activeMaxBytes > CLASSIC_PUSH_MAX_BYTES &&
                    isIncompleteClassicPushConfirm(l)
                  ) {
                    return false;
                  }
                  return true;
                }
                return (
                  Boolean(detectBbsRestriction(l)) ||
                  (this.screenRevision !== beforeChunkRev &&
                    Boolean(extractUnexpectedRow23Vmsg(l)))
                );
              },
              5_000,
              '確認送出推文',
            );
            const confirmRestriction =
              detectBbsRestriction(confirmLines) ?? extractUnexpectedRow23Vmsg(confirmLines);
            if (confirmRestriction) {
              await throwClassicRestriction(confirmLines, confirmRestriction, idx);
            }

            // Safety net: if a board moderator enabled IP logging or alignment after our cache
            // populated, `mbbsd` echoes a truncated prefix before `確定[y/N]:`. Abort this line
            // with `n\r`, invalidate the board cache, and re-split the remaining text at 33 cols.
            if (!didFallbackToSafeWidth && activeMaxBytes > CLASSIC_PUSH_MAX_BYTES) {
              const echoed = extractClassicPushConfirmText(confirmLines);
              if (echoed !== null && isClassicPushConfirmTruncated(chunk, echoed)) {
                didFallbackToSafeWidth = true;
                if (boardKey && this.isEpochActive(opEpoch) && this.endpoint.wsUrl === opWsUrl) {
                  const prev = this.cachedBoardPushAttrs.get(boardKey);
                  if (this.cachedBoardPushAttrs.delete(boardKey) && prev && prev !== 'unsupported') {
                    this.emit();
                  }
                }
                this.sendRaw('n\r', opEpoch);
                const afterAbort = await this.waitForLines(
                  (l) =>
                    isBoardListScreen(l) ||
                    Boolean(detectBbsRestriction(l)) ||
                    Boolean(extractUnexpectedRow23Vmsg(l)),
                  1_500,
                ).catch(this.catchWaitTimeoutLines(opEpoch));
                if (!this.isEpochActive(opEpoch)) {
                  throw new Error('與 PTT 的連線已中斷');
                }
                if (signal?.aborted) {
                  throw makeCancelledPartialError(idx);
                }
                const abortRestriction =
                  detectBbsRestriction(afterAbort) ?? extractUnexpectedRow23Vmsg(afterAbort);
                if (abortRestriction) {
                  await throwClassicRestriction(afterAbort, abortRestriction, idx);
                }
                activeMaxBytes = CLASSIC_PUSH_MAX_BYTES;
                const remainingRaw = idx === 0 ? rawTrimmed : classicChunks.slice(idx).join('\n');
                const resplitRemaining = splitPushText(remainingRaw, CLASSIC_PUSH_MAX_BYTES);
                if (resplitRemaining.length > 0) {
                  classicChunks = [...classicChunks.slice(0, idx), ...resplitRemaining];
                  pushResult.sentLines = [...classicChunks];
                }
                if (!isBoardListScreen(this.getScreenLines())) {
                  if (idx > 0) {
                    throw new PushPartialError(
                      `已送出前 ${idx}/${classicChunks.length} 行，取消截斷推文後無法返回看板列表，剩餘內容已保留`,
                      makePartialDetails(idx),
                    );
                  }
                  throw new Error('取消截斷推文後無法返回看板列表，請稍候再試');
                }
                if (classicChunks.length > maxLines) {
                  if (idx > 0) {
                    throw new PushPartialError(
                      `已送出前 ${idx} 行，看板寬度變更後總計 ${classicChunks.length} 行超過單次 ${maxLines} 行上限，剩餘內容已保留`,
                      makePartialDetails(idx),
                    );
                  }
                  throw new Error(`單次推文最多自動分段 ${maxLines} 行，請精簡內容或改用回文`);
                }
                restartedForFallback = true;
                break;
              }
            }

            const beforeCommitRev = this.screenRevision;
            const isRow23PressAnyKey = (l: string[]) => {
              if (this.screenRevision === beforeCommitRev) return false;
              if (isBoardListScreen(l) || isPushConfirmPrompt(l)) return false;
              const r23 = (l[23] ?? '').trim();
              return r23 !== '' && r23.includes('任意鍵') && !isPushOrCommentInputRow(r23);
            };
            this.sendRaw('y\r', opEpoch);
            // Wait until PTT actually commits and returns to the board list footer (never resolve
            // on a transiently cleared row 23 before a rejection vmsg arrives in the next packet).
            const afterCommit = await this.waitForLines(
              (l) =>
                isBoardListScreen(l) ||
                Boolean(detectBbsRestriction(l)) ||
                isRow23PressAnyKey(l) ||
                (this.screenRevision !== beforeCommitRev &&
                  Boolean(extractUnexpectedRow23Vmsg(l))) ||
                isNewCommentMultilinePrompt(l),
              5_000,
              '等待推文完成',
            );
            const commitRestriction =
              detectBbsRestriction(afterCommit) ?? extractUnexpectedRow23Vmsg(afterCommit);
            if (commitRestriction) {
              await throwClassicRestriction(afterCommit, commitRestriction, idx);
            }
            if (!isBoardListScreen(afterCommit) && isRow23PressAnyKey(afterCommit)) {
              const banner = (afterCommit[23] ?? '')
                .replace(/\[?請?按任意鍵繼續\]?/g, '')
                .trim();
              await throwClassicRestriction(afterCommit, banner || '推文未完成，請稍候再試', idx);
            }

            sentLinesTotal++;
            sent = true;
          }
          } catch (err) {
            if (err instanceof PushPartialError) {
              throw err;
            }
            if (idx > 0) {
              const detail = err instanceof Error && err.message ? err.message : '發生未知錯誤';
              throw new PushPartialError(
                `已送出前 ${idx}/${classicChunks.length} 行，後續推文失敗（${detail}），剩餘內容已保留`,
                makePartialDetails(idx),
              );
            }
            throw err;
          }

          if (restartedForFallback) {
            idx--;
            continue;
          }
          if (handledAsNest) break;
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `推文已送出至 ${board}`);
        }
        options?.onResult?.(pushResult);
        return sentLinesTotal;
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  private async submitIndependentRatingChoice(
    promptLines: string[],
    vote: 1 | -1 | 0,
  ): Promise<{ message: string; vote: 1 | -1 | 0 }> {
    const bottom = getBottomPromptText(promptLines);
    if (vote === -1 && !bottom.includes('不喜歡')) {
      const snap = this.screen.getPlainText();
      this.sendRaw(KEY_CTRL_C);
      await this.waitForScreenUpdate(snap, 1_000);
      throw new Error('本板不開放噓文');
    }

    const key = vote === 1 ? '1' : vote === -1 ? '2' : '0';
    const beforeKey = this.screen.getPlainText();
    this.sendRaw(key);

    const afterVote = await this.waitForLines(
      (l) => {
        const row23 = l[23] ?? '';
        return (
          Boolean(detectBbsRestriction(l)) ||
          row23.includes('已推') ||
          row23.includes('已噓') ||
          row23.includes('已取消評分') ||
          row23.includes('已評分過') ||
          row23.includes('任意鍵') ||
          (!isIndependentRatingPrompt(l) &&
            this.screen.getPlainText() !== beforeKey &&
            !isIncompleteDiamondVmsg(row23))
        );
      },
      5_000,
      '送出文章評分',
    );

    const restriction = detectBbsRestriction(afterVote);
    if (restriction) {
      const snap = this.screen.getPlainText();
      this.sendRaw(' ');
      await this.waitForScreenUpdate(snap, 1_000);
      throw new Error(
        restriction === 'RATE_LIMIT' ? '評分操作過於頻繁，請稍候再試' : restriction,
      );
    }

    const row23 = (afterVote[23] ?? '').trim();
    let message: string;
    if (row23.includes('已評分過')) {
      message = '已評分過，未重覆計分';
    } else if (row23.includes('已取消評分')) {
      message = '已取消評分';
    } else if (row23.includes('已推')) {
      message = '已推';
    } else if (row23.includes('已噓')) {
      message = '已噓';
    } else {
      message = vote === 1 ? '已推' : vote === -1 ? '已噓' : '已取消評分';
    }

    const hasVmsg =
      row23.includes('已推') ||
      row23.includes('已噓') ||
      row23.includes('已取消評分') ||
      row23.includes('已評分過') ||
      row23.includes('任意鍵');
    if (hasVmsg) {
      const snap = this.screen.getPlainText();
      this.sendRaw(' ');
      await this.waitForScreenUpdate(snap, 1_200);
    }

    return { message, vote };
  }

  /**
   * Independent article rating (`%` / `vote_post`) for `CONFIG_NEST` + `BRD_SCORE`:
   * - `vote`: `1` (推), `-1` (噓), or `0` (取消評分).
   * - Cleanly cancels with `Ctrl-C` and reports `本板未開放評分` (`BRD_SCORE` OFF) or
   *   `本站尚不支援單獨評分` (legacy PTT1) or `本板不開放噓文` (`BRD_NO_DOWNVOTE`).
   * - Automatically falls back via `Q -> V -> %` when user has `UF_LEGACY_RECOMMEND` enabled.
   */
  async rateArticle(
    board: string,
    aid: string,
    vote: 1 | -1 | 0,
  ): Promise<{ message: string; vote: 1 | -1 | 0 }> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法評分');
    }

    return this.runQueuedOp(`正在對 ${cleanBoard} 板文章評分...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        await this.jumpToAid(cleanBoard, cleanAid);

        const beforePercentRev = this.screenRevision;
        this.sendRaw('%');
        let afterPercent: string[];
        try {
          afterPercent = await this.waitForLines(
            (l) =>
              isIndependentRatingPrompt(l) ||
              isNewCommentSingleLinePrompt(l) ||
              isNewCommentMultilinePrompt(l) ||
              isLegacyCompatVotePrompt(l) ||
              isLegacyPushTypePrompt(l) ||
              isPushTextInputPrompt(l) ||
              Boolean(detectPushYesNoAbortPrompt(l)) ||
              Boolean(detectBbsRestriction(l)) ||
              (this.screenRevision !== beforePercentRev &&
                Boolean(extractUnexpectedRow23Vmsg(l))),
            5_000,
            '開啟文章評分',
          );
        } catch (waitErr) {
          if (this.isEpochActive(opEpoch) && this.screenRevision !== beforePercentRev) {
            const timedOutVmsg = extractUnexpectedRow23Vmsg(this.getScreenLines(), true);
            if (timedOutVmsg) {
              await this.dismissVmsgAndWait(opEpoch);
              throw new Error(timedOutVmsg);
            }
          }
          throw waitErr;
        }

        const percentYesNoAbort = detectPushYesNoAbortPrompt(afterPercent);
        if (percentYesNoAbort) {
          this.sendRaw('n\r', opEpoch);
          await this.waitForLines((l) => isBoardListScreen(l), 800).catch(() => {});
          throw new Error(percentYesNoAbort);
        }

        const restriction =
          detectBbsRestriction(afterPercent) ?? extractUnexpectedRow23Vmsg(afterPercent);
        if (restriction) {
          await this.dismissVmsgAndWait(opEpoch);
          throw new Error(
            restriction === 'RATE_LIMIT' ? '評分操作過於頻繁，請稍候再試' : restriction,
          );
        }

        if (isIndependentRatingPrompt(afterPercent)) {
          const result = await this.submitIndependentRatingChoice(afterPercent, vote);
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            this.setStatus('logged_in', `已完成評分：${result.message}`);
          }
          return result;
        }

        const fromCommentFallback =
          isNewCommentSingleLinePrompt(afterPercent) ||
          isNewCommentMultilinePrompt(afterPercent);
        if (fromCommentFallback || isLegacyCompatVotePrompt(afterPercent)) {
          // `%` enters comment() both when BRD_SCORE is OFF and when a UF_LEGACY_RECOMMEND user
          // already voted (mbbsd/bbs.c:2909-2916, 3423-3424). Cancel and probe Q -> V -> % so
          // legacy already-voted users can still change/cancel their rating while BRD_SCORE OFF
          // still throws 本板未開放評分 cleanly.
          this.sendRaw(KEY_CTRL_C);
          await this.waitForLines((l) => isBoardListScreen(l), 2_500).catch(() => {});
          if (fromCommentFallback && !isBoardListScreen(this.getScreenLines())) {
            throw new Error('本板未開放評分');
          }

          const beforeQRev = this.screenRevision;
          this.sendRaw('Q');
          const qLines = await this.waitForLines(
            (l) =>
              this.screenRevision !== beforeQRev &&
              (Boolean(parsePostInfoRating(l)) ||
                Boolean(parseArticleInfoFromScreen(l)) ||
                isPostInfoOverlayScreen(l) ||
                Boolean(detectBbsRestriction(l))),
            5_000,
            '開啟文章資訊',
          );
          const qRestriction = detectBbsRestriction(qLines);
          if (qRestriction) {
            this.sendRaw(' ');
            throw new Error(qRestriction);
          }
          const qRow23 = qLines[23] ?? '';
          if (
            fromCommentFallback &&
            qRow23.includes('文章資訊') &&
            !qRow23.includes('(V)') &&
            !qRow23.includes('推噓明細')
          ) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(snap, 1_200);
            throw new Error('本板未開放評分');
          }

          const beforeVRev = this.screenRevision;
          this.sendRaw('V');
          const afterV = await this.waitForLines(
            (l) => {
              if (this.screenRevision === beforeVRev) return false;
              const row23 = l[23] ?? '';
              return (
                isVoteDetailsScreen(l) ||
                row23.includes('此文章尚無評分紀錄') ||
                row23.includes('無法取得評分資料') ||
                Boolean(detectBbsRestriction(l)) ||
                isBoardListScreen(l)
              );
            },
            4_500,
            '開啟評分明細',
          ).catch((err) => {
            if (fromCommentFallback && this.isTransportOpen()) {
              return this.getScreenLines();
            }
            throw err;
          });

          const vRestriction = detectBbsRestriction(afterV);
          if (vRestriction) {
            this.sendRaw(' ');
            throw new Error(vRestriction);
          }
          const afterVRow23 = afterV[23] ?? '';
          if (afterVRow23.includes('此文章尚無評分紀錄')) {
            this.sendRaw(' ');
            await this.delay(100);
            throw new Error(
              fromCommentFallback
                ? '本板未開放評分'
                : '此文章尚無評分紀錄，無法於傳統模式明細頁評分',
            );
          }
          if (afterVRow23.includes('無法取得評分資料')) {
            this.sendRaw(' ');
            await this.delay(100);
            throw new Error(fromCommentFallback ? '本板未開放評分' : '無法取得評分資料');
          }
          if (!isVoteDetailsScreen(afterV)) {
            if (!isBoardListScreen(this.getScreenLines())) {
              const snap = this.screen.getPlainText();
              this.sendRaw(' ');
              await this.waitForScreenUpdate(snap, 1_200);
            }
            throw new Error('本板未開放評分');
          }

          const beforeVotePromptRev = this.screenRevision;
          this.sendRaw('%');
          const votePromptLines = await this.waitForLines(
            (l) =>
              this.screenRevision !== beforeVotePromptRev &&
              (isIndependentRatingPrompt(l) || Boolean(detectBbsRestriction(l))),
            4_500,
            '開啟評分選項',
          );
          const promptRestriction = detectBbsRestriction(votePromptLines);
          if (promptRestriction) {
            this.sendRaw(' ');
            throw new Error(promptRestriction);
          }

          const result = await this.submitIndependentRatingChoice(votePromptLines, vote);

          // Exit V (`q`) and Q (` `) cleanly back to board list
          if (isVoteDetailsScreen(this.getScreenLines())) {
            const snap = this.screen.getPlainText();
            this.sendRaw('q');
            await this.waitForScreenUpdate(snap, 1_500);
          }
          const afterExitVLines = this.getScreenLines();
          if (
            !isBoardListScreen(afterExitVLines) &&
            (Boolean(parseArticleInfoFromScreen(afterExitVLines)) ||
              Boolean(parsePostInfoRating(afterExitVLines)) ||
              isPostInfoOverlayScreen(afterExitVLines))
          ) {
            const snap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(snap, 1_200);
          }

          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            this.setStatus('logged_in', `已完成評分：${result.message}`);
          }
          return result;
        }

        // Legacy PTT1 push prompt (`只加→註解` / `使用 → 加註方式`): cancel cleanly
        this.sendRaw(KEY_CTRL_C);
        await this.waitForLines((l) => isBoardListScreen(l), 2_000).catch(() => {});
        throw new Error('本站尚不支援單獨評分');
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  /**
   * Fetches article rating summary (`Q` `view_postinfo`) and full voter detail records
   * (`V` `view_post_votes` PSB screen, paginated). Handles `此文章尚無評分紀錄` cleanly.
   */
  async fetchArticleRatingDetails(
    board: string,
    aid: string,
  ): Promise<{ summary: ArticleRatingInfo | null; items: VoteDetailItem[] }> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法讀取評分明細');
    }

    return this.runQueuedOp(`正在讀取 ${cleanBoard} 板文章評分明細...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        await this.jumpToAid(cleanBoard, cleanAid);

        const beforeQRev = this.screenRevision;
        this.sendRaw('Q');
        const qLines = await this.waitForLines(
          (l) =>
            this.screenRevision !== beforeQRev &&
            (Boolean(parsePostInfoRating(l)) ||
              Boolean(parseArticleInfoFromScreen(l)) ||
              isPostInfoOverlayScreen(l) ||
              Boolean(detectBbsRestriction(l))),
          5_000,
          '讀取文章資訊',
        );

        const qRestriction = detectBbsRestriction(qLines);
        if (qRestriction) {
          this.sendRaw(' ');
          throw new Error(qRestriction);
        }

        const qSummary = parsePostInfoRating(qLines);
        let summary: ArticleRatingInfo | null = qSummary;
        const itemsByIndex = new Map<number, VoteDetailItem>();

        const beforeV = this.screen.getPlainText();
        this.sendRaw('V');
        const afterV = await this.waitForLines(
          (l) => {
            const row23 = l[23] ?? '';
            return (
              isVoteDetailsScreen(l) ||
              row23.includes('此文章尚無評分紀錄') ||
              Boolean(detectBbsRestriction(l)) ||
              isBoardListScreen(l) ||
              (row23.includes('任意鍵') && this.screen.getPlainText() !== beforeV)
            );
          },
          4_000,
          '讀取評分明細',
        ).catch(this.catchWaitTimeoutLines(opEpoch));

        const vRestriction = detectBbsRestriction(afterV);
        if (vRestriction) {
          this.sendRaw(' ');
          throw new Error(vRestriction);
        }

        if ((afterV[23] ?? '').includes('此文章尚無評分紀錄')) {
          const snap = this.screen.getPlainText();
          this.sendRaw(' ');
          await this.waitForScreenUpdate(snap, 1_000);
          if (
            !isBoardListScreen(this.getScreenLines()) &&
            (Boolean(parseArticleInfoFromScreen(this.getScreenLines())) ||
              Boolean(parsePostInfoRating(this.getScreenLines())))
          ) {
            const qSnap = this.screen.getPlainText();
            this.sendRaw(' ');
            await this.waitForScreenUpdate(qSnap, 1_000);
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
          return { summary, items: [] };
        }

        if (isVoteDetailsScreen(afterV)) {
          let currentLines = afterV;
          for (let page = 0; page < 20; page++) {
            const parsed = parseVoteDetailsScreen(currentLines);
            if (parsed.summary) {
              summary = {
                ...parsed.summary,
                ...(qSummary?.commentCount !== undefined
                  ? { commentCount: qSummary.commentCount }
                  : {}),
              };
            }
            const prevSize = itemsByIndex.size;
            for (const item of parsed.items) {
              itemsByIndex.set(item.index, item);
            }
            if (page > 0 && itemsByIndex.size === prevSize) {
              break;
            }
            if (parsed.items.length < 18) {
              break;
            }
            const beforePage = this.screen.getPlainText();
            this.sendRaw(KEY_PAGE_DOWN);
            const afterPageText = await this.waitForScreenUpdate(beforePage, 1_200);
            if (afterPageText === beforePage) break;
            currentLines = this.getScreenLines();
            if (!isVoteDetailsScreen(currentLines)) break;
          }

          if (isVoteDetailsScreen(this.getScreenLines())) {
            const snap = this.screen.getPlainText();
            this.sendRaw('q');
            await this.waitForScreenUpdate(snap, 1_500);
          }
        }

        if (
          !isBoardListScreen(this.getScreenLines()) &&
          (Boolean(parseArticleInfoFromScreen(this.getScreenLines())) ||
            Boolean(parsePostInfoRating(this.getScreenLines())))
        ) {
          const qSnap = this.screen.getPlainText();
          this.sendRaw(' ');
          await this.waitForScreenUpdate(qSnap, 1_000);
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        const items = Array.from(itemsByIndex.values()).sort((a, b) => a.index - b.index);
        return { summary, items };
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  private async enterMyCommentsScreen(): Promise<string[]> {
    this.sendRaw('E');
    let afterE = await this.waitForLines(
      (l) =>
        isMyCommentsListScreen(l) ||
        isEditChoicePrompt(l) ||
        isEditorScreen(l) ||
        Boolean(detectBbsRestriction(l)) ||
        Boolean(detectEditRejection(l)),
      4_000,
      '開啟我的留言',
    ).catch(this.catchWaitTimeoutLines(this.authEpoch));

    const restriction = detectBbsRestriction(afterE);
    if (restriction) {
      this.sendRaw(' ');
      throw new Error(restriction);
    }
    const editRejection = detectEditRejection(afterE);
    if (editRejection) {
      this.sendRaw(' ');
      throw new Error(editRejection);
    }

    if (isEditChoicePrompt(afterE)) {
      this.sendRaw('2\r');
      afterE = await this.waitForLines(
        (l) =>
          isMyCommentsListScreen(l) ||
          Boolean(detectBbsRestriction(l)) ||
          Boolean(detectEditRejection(l)),
        5_000,
        '開啟我的留言列表',
      );
      const afterChoiceRestriction = detectBbsRestriction(afterE);
      if (afterChoiceRestriction) {
        this.sendRaw(' ');
        throw new Error(afterChoiceRestriction);
      }
      const afterChoiceRejection = detectEditRejection(afterE);
      if (afterChoiceRejection) {
        this.sendRaw(' ');
        throw new Error(afterChoiceRejection);
      }
    } else if (isEditorScreen(afterE)) {
      // Article author with no own comments on this post: E opened vedit directly
      this.sendRaw(`${KEY_CTRL_X}a\r`);
      await this.waitForLines((l) => isBoardListScreen(l), 2_500).catch(() => {});
      throw new Error('您在此文章沒有留言');
    }

    if (!isMyCommentsListScreen(afterE)) {
      throw new Error('您在此文章沒有留言');
    }

    return afterE;
  }

  private async focusMyCommentFloor(floor: number): Promise<MyCommentEntry> {
    const seenPageSigs = new Set<string>();

    for (let page = 0; page < 15; page++) {
      const lines = this.getScreenLines();
      if (!isMyCommentsListScreen(lines)) {
        throw new Error('讀取我的留言列表時畫面異常');
      }
      const rows = parseMyCommentsScreenRows(lines);
      const target = rows.find((r) => r.floor === floor);
      if (target) {
        if (!target.isCursor) {
          const cursorRow = rows.find((r) => r.isCursor)?.row ?? rows[0]?.row ?? target.row;
          const delta = target.row - cursorRow;
          if (delta !== 0) {
            const snap = this.screen.getPlainText();
            this.sendRaw(delta > 0 ? 'j'.repeat(delta) : 'k'.repeat(-delta));
            await this.waitForLines(
              (l) =>
                parseMyCommentsScreenRows(l).some((r) => r.isCursor && r.floor === floor),
              2_500,
            ).catch(() => this.waitForScreenUpdate(snap, 400));
          }
        }
        const verified = parseMyCommentsScreenRows(this.getScreenLines()).find(
          (r) => r.isCursor && r.floor === floor,
        );
        if (!verified) {
          throw new Error(`無法定位第 ${floor} 樓留言`);
        }
        return {
          floor: verified.floor,
          userId: verified.userId,
          preview: verified.preview,
          ...(verified.isDeleted ? { isDeleted: true } : {}),
          ...(verified.isRemoved ? { isRemoved: true } : {}),
        };
      }

      const sig = rows.map((r) => r.floor).join(',');
      if (page > 0 && seenPageSigs.has(sig)) break;
      seenPageSigs.add(sig);
      if (rows.length < 18) break;

      const beforePage = this.screen.getPlainText();
      this.sendRaw(KEY_PAGE_DOWN);
      const afterPage = await this.waitForScreenUpdate(beforePage, 1_200);
      if (afterPage === beforePage) break;
    }

    throw new Error(`找不到第 ${floor} 樓的留言`);
  }

  /**
   * Lists the logged-in user's own comments on an article via `E` -> (`[2] 我的留言`) -> PSB screen.
   */
  async listMyComments(board: string, aid: string): Promise<MyCommentEntry[]> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法讀取我的留言');
    }

    return this.runQueuedOp(`正在讀取 ${cleanBoard} 板我的留言...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        await this.jumpToAid(cleanBoard, cleanAid);

        let lines: string[];
        try {
          lines = await this.enterMyCommentsScreen();
        } catch (err) {
          if (err instanceof Error && err.message === '您在此文章沒有留言') {
            if (this.isEpochActive(opEpoch)) {
              await this.ensureMainMenu().catch(() => {});
            }
            return [];
          }
          throw err;
        }

        const byFloor = new Map<number, MyCommentEntry>();
        for (let page = 0; page < 15; page++) {
          const entries = parseMyCommentsScreen(lines);
          const prevSize = byFloor.size;
          for (const entry of entries) {
            byFloor.set(entry.floor, entry);
          }
          if (page > 0 && byFloor.size === prevSize) break;
          if (entries.length < 18) break;

          const beforePage = this.screen.getPlainText();
          this.sendRaw(KEY_PAGE_DOWN);
          const afterPage = await this.waitForScreenUpdate(beforePage, 1_200);
          if (afterPage === beforePage) break;
          lines = this.getScreenLines();
          if (!isMyCommentsListScreen(lines)) break;
        }

        if (isMyCommentsListScreen(this.getScreenLines())) {
          const snap = this.screen.getPlainText();
          this.sendRaw('q');
          await this.waitForScreenUpdate(snap, 1_200);
        }
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        return Array.from(byFloor.values()).sort((a, b) => a.floor - b.floor);
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  /**
   * Edits one of the logged-in user's own comments on an article via `E` -> `[2]` -> `e`.
   */
  async editMyComment(
    board: string,
    aid: string,
    floor: number,
    newText: string,
  ): Promise<void> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    const normalizedText = newText
      .replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');
    const rawTrimmed = normalizedText.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法修改留言');
    }
    if (!Number.isInteger(floor) || floor <= 0) {
      throw new Error('無效的留言樓層');
    }
    if (!rawTrimmed) {
      throw new Error('留言內容不可為空');
    }

    return this.runQueuedOp(`正在修改第 ${floor} 樓留言...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        await this.jumpToAid(cleanBoard, cleanAid);
        await this.enterMyCommentsScreen();

        const entry = await this.focusMyCommentFloor(floor);
        if (entry.isDeleted || entry.isRemoved) {
          throw new Error('已刪除或移除的留言無法修改');
        }

        this.sendRaw('e');
        const editPromptLines = await this.waitForLines(
          (l) =>
            isNewCommentSingleLinePrompt(l) ||
            isNewCommentMultilinePrompt(l) ||
            Boolean(detectBbsRestriction(l)),
          5_000,
          '開啟留言編輯器',
        );

        const openRestriction = detectBbsRestriction(editPromptLines);
        if (openRestriction) {
          this.sendRaw(' ');
          throw new Error(openRestriction);
        }

        const wrapped = wrapCommentForNest(rawTrimmed);
        const singleClean = rawTrimmed.replace(/[\x00-\x1f\x7f]/g, '').trim();
        const wantMultiline =
          rawTrimmed.includes('\n') ||
          wrapped.rowCount > 1 ||
          getBig5ByteLength(singleClean) > 58;

        let beforeCommitRev = this.screenRevision;
        if (isNewCommentSingleLinePrompt(editPromptLines)) {
          if (!isNewCommentSingleLineEditorEmpty(this.getScreenLines())) {
            const beforeClear = this.screen.getPlainText();
            const beforeClearRev = this.screenRevision;
            this.sendRaw(KEY_CTRL_Y);
            await this.waitForScreenUpdate(beforeClear, EDIT_COMMENT_CLEAR_WAIT_MS, beforeClearRev);
            if (!isNewCommentSingleLineEditorEmpty(this.getScreenLines())) {
              this.sendRaw(KEY_CTRL_C, opEpoch);
              await this.delay(100).catch(() => {});
              throw new Error('無法確認舊留言內容已清除，已取消修改以避免內容重複');
            }
          }

          if (!wantMultiline) {
            this.sendBytes(encodeUtf8Bytes(`${singleClean}\r`));
            const confirmLines = await this.waitForLines(
              (l) =>
                isNewCommentSingleLineSubmitConfirmPrompt(l) ||
                Boolean(detectBbsRestriction(l)),
              5_000,
              '確認送出修改留言',
            );
            const confirmRestriction = detectBbsRestriction(confirmLines);
            if (confirmRestriction) {
              this.sendRaw(' ');
              throw new Error(confirmRestriction);
            }
            beforeCommitRev = this.screenRevision;
            this.sendRaw('y\r');
          } else {
            this.sendRaw('\t');
            const multiPrompt = await this.waitForLines(
              (l) => isNewCommentMultilinePrompt(l) || Boolean(detectBbsRestriction(l)),
              5_000,
              '切換多行留言編輯器',
            );
            const multiRestriction = detectBbsRestriction(multiPrompt);
            if (multiRestriction) {
              this.sendRaw(' ');
              throw new Error(multiRestriction);
            }
            await this.sendNestVtextareaPayload(wrapped.paragraphs);

            const confirmLines = await this.waitForLines(
              (l) =>
                isNewCommentMultilineSubmitConfirmPrompt(l) ||
                Boolean(detectBbsRestriction(l)),
              5_000,
              '確認送出修改留言',
            );
            const confirmRestriction = detectBbsRestriction(confirmLines);
            if (confirmRestriction) {
              this.sendRaw(' ');
              throw new Error(confirmRestriction);
            }
            beforeCommitRev = this.screenRevision;
            this.sendRaw('y\r');
          }
        } else {
          // Started directly in vtextarea multiline mode: clear existing rows with bounded ^Y loop
          // and verify the editable area is actually blank before writing the replacement text.
          for (let i = 0; i < NEST_COMMENT_MAX_ROWS + 2; i++) {
            if (isNewCommentMultilineEditorEmpty(this.getScreenLines(), this.screen.getRows())) {
              break;
            }
            const beforeDel = this.screen.getPlainText();
            const beforeRev = this.screenRevision;
            this.sendRaw(KEY_CTRL_Y);
            const afterDel = await this.waitForScreenUpdate(
              beforeDel,
              EDIT_COMMENT_CLEAR_WAIT_MS,
              beforeRev,
            );
            if (afterDel === beforeDel) break;
          }

          if (!isNewCommentMultilineEditorEmpty(this.getScreenLines(), this.screen.getRows())) {
            this.sendRaw(KEY_CTRL_C, opEpoch);
            const afterAbort = await this.waitForLines(
              (l) =>
                isNewCommentDiscardConfirmPrompt(l) ||
                isMyCommentsListScreen(l) ||
                isBoardListScreen(l) ||
                isMainMenuScreen(l),
              1_000,
            ).catch(() => this.getScreenLines());
            if (isNewCommentDiscardConfirmPrompt(afterAbort)) {
              this.sendRaw('y\r', opEpoch);
              await this.delay(100).catch(() => {});
            }
            throw new Error('無法確認舊留言內容已清除，已取消修改以避免內容重複');
          }

          await this.sendNestVtextareaPayload(wrapped.paragraphs);

          const confirmLines = await this.waitForLines(
            (l) =>
              isNewCommentMultilineSubmitConfirmPrompt(l) ||
              Boolean(detectBbsRestriction(l)),
            5_000,
            '確認送出修改留言',
          );
          const confirmRestriction = detectBbsRestriction(confirmLines);
          if (confirmRestriction) {
            this.sendRaw(' ');
            throw new Error(confirmRestriction);
          }
          beforeCommitRev = this.screenRevision;
          this.sendRaw('y\r');
        }

        const isEditSuccessRow = (r23: string) =>
          !isPushOrCommentInputRow(r23) &&
          (r23.includes('留言已修改') || r23.includes('推文已修改'));
        const afterSubmit = await this.waitForLines(
          (l) => {
            if (this.screenRevision === beforeCommitRev) return false;
            if (
              isNewCommentSingleLineSubmitConfirmPrompt(l) ||
              isNewCommentMultilineSubmitConfirmPrompt(l)
            ) {
              return false;
            }
            const row23 = (l[23] ?? '').trim();
            return (
              isEditSuccessRow(row23) ||
              Boolean(detectBbsRestriction(l)) ||
              (isMyCommentsListScreen(l) && !isPushOrCommentInputRow(row23)) ||
              (!isPushOrCommentInputRow(row23) && row23.includes('任意鍵'))
            );
          },
          5_000,
          '等待留言修改完成',
        );

        const submitRestriction = detectBbsRestriction(afterSubmit);
        if (submitRestriction) {
          this.sendRaw(' ');
          throw new Error(submitRestriction);
        }

        const row23 = (afterSubmit[23] ?? '').trim();
        const isEditSuccess = isEditSuccessRow(row23);
        if (!isEditSuccess && !isPushOrCommentInputRow(row23) && row23.includes('任意鍵')) {
          const banner = row23.replace(/\[?請?按任意鍵繼續\]?/g, '').trim();
          this.sendRaw(' ');
          throw new Error(banner || '留言修改未完成，請稍候再試');
        }
        if (isEditSuccess) {
          const snap = this.screen.getPlainText();
          this.sendRaw(' ');
          await this.waitForScreenUpdate(snap, 1_200);
        }

        if (isMyCommentsListScreen(this.getScreenLines())) {
          const snap = this.screen.getPlainText();
          this.sendRaw('q');
          await this.waitForScreenUpdate(snap, 1_200);
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已修改第 ${floor} 樓留言`);
        }
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  /**
   * Deletes one of the logged-in user's own comments on an article via `E` -> `[2]` -> `d` -> `y`.
   */
  async deleteMyComment(board: string, aid: string, floor: number): Promise<void> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法刪除留言');
    }
    if (!Number.isInteger(floor) || floor <= 0) {
      throw new Error('無效的留言樓層');
    }

    return this.runQueuedOp(`正在刪除第 ${floor} 樓留言...`, async (opEpoch) => {
      try {
        await this.enterBoard(cleanBoard);
        await this.jumpToAid(cleanBoard, cleanAid);
        await this.enterMyCommentsScreen();

        await this.focusMyCommentFloor(floor);

        this.sendRaw('d');
        const confirmLines = await this.waitForLines(
          (l) =>
            isDeleteMyCommentConfirmPrompt(l) || Boolean(detectBbsRestriction(l)),
          5_000,
          '確認刪除留言',
        );

        const openRestriction = detectBbsRestriction(confirmLines);
        if (openRestriction) {
          this.sendRaw(' ');
          throw new Error(openRestriction);
        }

        // pttbbs psb_comment_editor delete uses vans("確定要刪除此留言嗎？[y/N] "), which calls vgets(buf, 3) and requires '\r'
        const beforeDeleteRev = this.screenRevision;
        this.sendRaw('y\r');
        const isDeleteSuccessRow = (r23: string) =>
          !isPushOrCommentInputRow(r23) &&
          (r23.includes('留言已刪除') || r23.includes('推文已刪除'));
        const afterDelete = await this.waitForLines(
          (l) => {
            if (this.screenRevision === beforeDeleteRev) return false;
            if (isDeleteMyCommentConfirmPrompt(l)) return false;
            const row23 = (l[23] ?? '').trim();
            return (
              isDeleteSuccessRow(row23) ||
              Boolean(detectBbsRestriction(l)) ||
              isMyCommentsListScreen(l) ||
              (!isPushOrCommentInputRow(row23) && row23.includes('任意鍵'))
            );
          },
          5_000,
          '等待留言刪除完成',
        );

        const delRestriction = detectBbsRestriction(afterDelete);
        if (delRestriction) {
          this.sendRaw(' ');
          throw new Error(delRestriction);
        }

        const row23 = (afterDelete[23] ?? '').trim();
        const isDeleteSuccess = isDeleteSuccessRow(row23);
        if (!isDeleteSuccess && !isPushOrCommentInputRow(row23) && row23.includes('任意鍵')) {
          const banner = row23.replace(/\[?請?按任意鍵繼續\]?/g, '').trim();
          this.sendRaw(' ');
          throw new Error(banner || '留言刪除未完成，請稍候再試');
        }
        if (isDeleteSuccess) {
          const snap = this.screen.getPlainText();
          this.sendRaw(' ');
          await this.waitForScreenUpdate(snap, 1_200);
        }

        if (isMyCommentsListScreen(this.getScreenLines())) {
          const snap = this.screen.getPlainText();
          this.sendRaw('q');
          await this.waitForScreenUpdate(snap, 1_200);
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `已刪除第 ${floor} 樓留言`);
        }
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  private async enterMailInbox(): Promise<boolean> {
    let alreadyInMailSubmenu = false;
    try {
      await this.ensureMainMenu();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const curLines = this.getScreenLines();
      if (msg.includes('無法離開電子郵件選單')) {
        if (isMailInboxScreen(curLines)) {
          await this.delay(100);
          return true;
        }
        const curText = curLines.join('\n');
        if (
          curText.includes('(R)ead') &&
          (curText.includes('【電子郵件】') || curText.includes('【私人信件區】'))
        ) {
          alreadyInMailSubmenu = true;
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    if (!alreadyInMailSubmenu) {
      this.sendRaw('m\r');
      await this.waitForCondition(
        (t) => t.includes('【電子郵件】') || t.includes('(R)ead') || t.includes('讀取信件'),
        6_000,
        '進入電子郵件',
      );
    }
    const isEmptyInboxBanner = (lines: string[]): boolean => {
      const bottom = getBottomPromptText(lines);
      return bottom.includes('您沒有來信') || bottom.includes('沒有任何信件');
    };
    const beforeInboxRev = this.screenRevision;
    this.sendRaw('r\r');
    await this.waitForCondition(
      (t) => {
        if (this.screenRevision === beforeInboxRev) return false;
        const lines = this.getScreenLines();
        if (isEmptyInboxBanner(lines)) return true;
        // Real pttbbs Mail submenu draws `【私人信件區】` with `(R)ead` (mbbsd/menu.c:993,1312);
        // never accept the submenu itself as the `m_read()` inbox (mbbsd/mail.c:2160,2169,2812).
        const isMailSubmenu =
          t.includes('(R)ead') && (t.includes('【私人信件區】') || t.includes('【電子郵件】'));
        if (isMailSubmenu) return false;
        return (
          t.includes('【郵件選單】') ||
          t.includes('信  件  標  題') ||
          t.includes('信件列表') ||
          t.includes('信 件 標 題')
        );
      },
      6_000,
      '讀取信件列表',
    );
    if (isEmptyInboxBanner(this.getScreenLines())) {
      this.sendRaw(' ');
      await this.delay(120);
      await this.ensureMainMenu().catch(() => {});
      return false;
    }
    await this.delay(100);
    return true;
  }

  private invalidateShiftedMailDetails(
    freshByIndex: ReadonlyMap<number, MailSummary>,
    minFetchedIdx: number,
    reachesNewest: boolean,
  ): boolean {
    if (this.cachedMailOwner && !this.isSameUser(this.cachedMailOwner, this.username)) {
      this.cachedMailDetails.clear();
      return true;
    }

    let shifted = false;
    if (this.isSameUser(this.cachedMailOwner, this.username)) {
      for (const prev of this.cachedMailList) {
        const fresh = freshByIndex.get(prev.index);
        if (fresh) {
          if (
            normalizeMailTitleForCompare(prev.title) !==
              normalizeMailTitleForCompare(fresh.title) ||
            normalizeMailAuthorId(prev.author) !== normalizeMailAuthorId(fresh.author) ||
            prev.date !== fresh.date
          ) {
            shifted = true;
            break;
          }
        } else if (reachesNewest && Number.isFinite(minFetchedIdx) && prev.index >= minFetchedIdx) {
          shifted = true;
          break;
        }
      }
    }

    if (!shifted && this.cachedMailDetails.size > 0) {
      for (const [idx, fresh] of freshByIndex) {
        if (!this.cachedMailDetails.has(idx)) continue;
        const cached = this.cachedMailDetails.get(idx);
        if (!cached) continue;
        if (!matchesCachedMailDetail(cached, { author: fresh.author, title: fresh.title })) {
          shifted = true;
          break;
        }
      }
    }

    if (shifted) {
      this.cachedMailDetails.clear();
    }
    return shifted;
  }

  private async focusMailRow(
    index: number,
    expected?: MailRowExpectation,
  ): Promise<MailListScreenRow> {
    let lines = this.getScreenLines();
    let parsed = parseMailListScreen(lines);

    if (parsed.cursorEntry?.index !== index) {
      const beforeJump = this.screen.getPlainText();
      const beforeJumpRev = this.screenRevision;
      this.sendRaw(`${index}\r`);
      lines = await this.waitForLines(
        (l) => parseMailListScreen(l).cursorEntry?.index === index,
        2_500,
      ).catch(async () => {
        await this.waitForScreenUpdate(beforeJump, 400, beforeJumpRev);
        return this.getScreenLines();
      });
      parsed = parseMailListScreen(lines);
    }

    const cursor = parsed.cursorEntry;
    if (!cursor || cursor.index !== index) {
      throw new Error(
        `無法將游標定位至第 ${index} 封信件，請重新整理信箱後再試（${formatScreenDebugSnippet(lines)}）`,
      );
    }
    if (cursor.isDeleted) {
      throw new Error(`第 ${index} 封信件已標記刪除`);
    }
    if (!matchesMailExpectation(cursor, expected)) {
      throw new Error(
        `第 ${index} 封信件內容已變更（可能已有信件被刪除或新增），已取消操作，請重新整理信箱`,
      );
    }
    return cursor;
  }

  /**
   * Fetch latest mail list quickly (default 1 page = 20 newest mails in ~350ms,
   * cached in memory so tab switches are instant and concurrent callers share the same fetch).
   */
  async fetchMailList(pages = 1): Promise<MailSummary[]> {
    const maxPages = Math.max(1, Math.min(5, pages));
    const existingInFlight = this.inFlightMailLists.get(maxPages);
    if (existingInFlight) {
      return existingInFlight;
    }

    const promise = this.runQueuedOp('正在同步站內信...', async (opEpoch) => {
      try {
        const hasMail = await this.enterMailInbox();
        if (!hasMail) {
          if (this.isEpochActive(opEpoch)) {
            this.cachedMailList = [];
            this.cachedMailUpdatedAt = Date.now();
            this.cachedMailDetails.clear();
            this.cachedMailOwner = this.username;
          }
          return [];
        }

        const beforeEnd = this.screen.getPlainText();
        this.sendRaw('$');
        await this.waitForScreenUpdate(beforeEnd, 450);

        const byIndex = new Map<number, MailSummary>();
        let minIdx = Infinity;

        for (let p = 0; p < maxPages; p++) {
          const rows: string[] = [];
          for (let r = 3; r <= 22; r++) {
            rows.push(this.screen.getLineText(r));
          }
          const parsed = parseMailListLines(rows);
          for (const item of parsed) {
            byIndex.set(item.index, item);
            if (item.index < minIdx) minIdx = item.index;
          }
          if (p + 1 >= maxPages || minIdx <= 1) {
            break;
          }
          const beforePage = this.screen.getPlainText();
          this.sendRaw(KEY_PAGE_UP);
          const afterPage = await this.waitForScreenUpdate(beforePage, 900);
          if (afterPage === beforePage) break;
        }

        const freshByIndex = new Map(byIndex);
        let shifted = false;
        if (this.isEpochActive(opEpoch)) {
          shifted = this.invalidateShiftedMailDetails(freshByIndex, minIdx, true);
        }

        // Preserve previously loaded older mails strictly below the newly fetched range,
        // and never resurrect stale entries if cache was invalidated by deleteMail() or shifted.
        if (
          !shifted &&
          this.isSameUser(this.cachedMailOwner, this.username) &&
          this.cachedMailUpdatedAt > 0 &&
          Number.isFinite(minIdx)
        ) {
          for (const existing of this.cachedMailList) {
            if (existing.index < minIdx && !byIndex.has(existing.index)) {
              byIndex.set(existing.index, existing);
            }
          }
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        const list = Array.from(byIndex.values()).sort((a, b) => b.index - a.index);
        if (this.isEpochActive(opEpoch)) {
          this.cachedMailList = list;
          this.cachedMailUpdatedAt = Date.now();
          this.cachedMailOwner = this.username;
        }
        return list;
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    }).finally(() => {
      if (this.inFlightMailLists.get(maxPages) === promise) {
        this.inFlightMailLists.delete(maxPages);
      }
    });

    this.inFlightMailLists.set(maxPages, promise);
    return promise;
  }

  /**
   * Load the next older page of mails right before `beforeIndex`.
   */
  async fetchOlderMails(beforeIndex: number): Promise<MailSummary[]> {
    const target = Math.max(1, beforeIndex - 1);
    if (beforeIndex <= 1) {
      return this.isSameUser(this.cachedMailOwner, this.getEffectiveUser())
        ? this.cachedMailList
        : [];
    }

    return this.runQueuedOp('正在載入更早信件...', async (opEpoch) => {
      try {
        const hasMail = await this.enterMailInbox();
        if (!hasMail) {
          if (this.isEpochActive(opEpoch)) {
            this.clearMailCache();
          }
          return [];
        }

        const snap = this.screen.getPlainText();
        this.sendRaw(`${target}\r`);
        await this.waitForScreenUpdate(snap, 700);

        const screenLines = this.getScreenLines();
        const screenState = parseMailListScreen(screenLines);
        const parsed: MailSummary[] = screenState.rows.map((r) => ({
          index: r.index,
          date: r.date,
          author: r.author,
          title: r.title,
          isUnread: r.isUnread,
          isReplied: r.isReplied,
          isMarked: r.isMarked,
          isReply: r.isReply,
        }));
        const freshByIndex = new Map<number, MailSummary>();
        let minIdx = Infinity;
        for (const item of parsed) {
          freshByIndex.set(item.index, item);
          if (item.index < minIdx) minIdx = item.index;
        }
        const sameOwner = this.isSameUser(this.cachedMailOwner, this.username);
        let shifted = false;
        if (this.isEpochActive(opEpoch)) {
          shifted = this.invalidateShiftedMailDetails(freshByIndex, minIdx, false);
          // Detect disjoint inbox shrink (e.g. external client deleted enough mail that
          // pttbbs clamped `target` to a smaller max index with zero overlap against cache).
          if (
            !shifted &&
            sameOwner &&
            parsed.length > 0 &&
            screenState.maxSeenIndex > 0 &&
            screenState.maxSeenIndex < target &&
            this.cachedMailList.some((existing) => existing.index > screenState.maxSeenIndex)
          ) {
            shifted = true;
            this.cachedMailDetails.clear();
          }
        }

        const prevValidUpdatedAt =
          sameOwner && this.cachedMailUpdatedAt > 0 ? this.cachedMailUpdatedAt : 0;
        const byIndex = new Map<number, MailSummary>();
        if (!shifted && sameOwner) {
          for (const existing of this.cachedMailList) {
            byIndex.set(existing.index, existing);
          }
        }
        for (const item of parsed) {
          byIndex.set(item.index, item);
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        const list = Array.from(byIndex.values()).sort((a, b) => b.index - a.index);
        if (this.isEpochActive(opEpoch)) {
          this.cachedMailList = list;
          this.cachedMailUpdatedAt = shifted ? 0 : prevValidUpdatedAt;
          this.cachedMailOwner = this.username;
        }
        return list;
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  async fetchMailDetail(
    index: number,
    fallback: { author?: string; title?: string; date?: string } = {},
    refresh = false,
    expected?: MailRowExpectation,
  ): Promise<MailDetail> {
    if (!Number.isInteger(index) || index <= 0) {
      throw new Error('無效的信件編號');
    }
    if (!refresh) {
      const cached = this.getCachedMailDetail(index);
      if (cached) {
        if (matchesCachedMailDetail(cached, expected)) {
          this.markCachedMailRead(index);
          return cached;
        }
        this.cachedMailDetails.delete(index);
      }
    }

    return this.runQueuedOp(`正在讀取第 ${index} 封信件...`, async (opEpoch) => {
      if (!refresh) {
        const cachedAfterQueue = this.getCachedMailDetail(index);
        if (cachedAfterQueue) {
          if (matchesCachedMailDetail(cachedAfterQueue, expected)) {
            this.markCachedMailRead(index);
            return cachedAfterQueue;
          }
          this.cachedMailDetails.delete(index);
        }
      }
      try {
        const hasMail = await this.enterMailInbox();
        if (!hasMail) {
          throw new Error('信箱目前沒有信件');
        }

        await this.focusMailRow(index, expected);
        this.sendRaw('\r');

        const openedLines = await this.waitForLines(
          (l) => {
            if (isMailReaderScreen(l)) return true;
            if (detectBbsRestriction(l)) return true;
            const row23 = l[23] ?? '';
            return (
              row23.includes('無法讀取') ||
              row23.includes('已不存在') ||
              row23.includes('已被刪除') ||
              (!hasMailListChrome(l) && row23.includes('任意鍵'))
            );
          },
          6_000,
          '讀取信件內容',
        );
        const openRestriction = detectBbsRestriction(openedLines);
        if (openRestriction) {
          this.sendRaw(' ');
          throw new Error(
            openRestriction === 'RATE_LIMIT' ? '操作過於頻繁，請稍後再試' : openRestriction,
          );
        }
        if (!isMailReaderScreen(openedLines)) {
          const row23 = openedLines[23] ?? '';
          if (row23.includes('任意鍵')) this.sendRaw(' ');
          throw new Error(`無法開啟信件內容（${formatScreenDebugSnippet(openedLines)}）`);
        }
        if (!isArticleReaderScreen(openedLines)) {
          await this.waitForScreenQuietSettle(
            120,
            800,
            (l) => isArticleReaderScreen(l) || !isMailReaderScreen(l),
          ).catch((err) => {
            this.rethrowIfDisconnected(err, opEpoch);
          });
          if (isMailReaderScreen(this.getScreenLines())) {
            // Brief trailing settle when `stopEarly` exits mid-footer before body/line-range finishes.
            await this.waitForScreenQuietSettle(65, 200).catch((err) => {
              this.rethrowIfDisconnected(err, opEpoch);
            });
          }
        } else {
          await this.waitForScreenQuietSettle(65, 200).catch((err) => {
            this.rethrowIfDisconnected(err, opEpoch);
          });
        }

        let accumulated: RawMailScreenLine[] = [];
        let prevEndLine: number | null = null;
        let truncated = false;

        for (let page = 0; page < MAX_MAIL_DETAIL_PAGES; page++) {
          const curLines = this.getScreenLines();
          if (!isMailReaderScreen(curLines)) {
            throw new Error('讀取信件時意外離開閱讀畫面，請重新開啟');
          }
          const pageLines = curLines.slice(0, 23);
          const pageEntries: RawMailScreenLine[] = Array.from({ length: 23 }, (_, r) => ({
            text: curLines[r] ?? '',
            runs: this.screen.getLineRuns(r),
          }));
          const footer = curLines[23] ?? '';
          const status = parseMailPagerFooter(footer);

          accumulated = mergePagerPageEntries(
            accumulated,
            pageEntries,
            prevEndLine,
            status.startLine,
            (entry) => entry.text,
          );
          if (status.endLine !== null) {
            prevEndLine = status.endLine;
          }

          if (
            status.isEnd ||
            (!isArticleReaderScreen(curLines) &&
              status.percent === null &&
              status.startLine === null &&
              status.endLine === null)
          ) {
            break;
          }

          if (page === MAX_MAIL_DETAIL_PAGES - 1) {
            truncated = true;
            break;
          }

          let advanced = false;
          const beforePageText = this.screen.getPlainText();
          const beforeBody = pageLines.join('\n');
          const beforeRev = this.screenRevision;
          const hasFooterAdvanced = (l: string[]): boolean => {
            if (!isMailReaderScreen(l)) return false;
            const candidateFooter = l[23] ?? '';
            if (candidateFooter === footer) return false;
            const candidateStatus = parseMailPagerFooter(candidateFooter);
            if (status.endLine !== null) {
              return (
                (candidateStatus.endLine !== null && candidateStatus.endLine > status.endLine) ||
                (candidateStatus.endLine === null &&
                  (candidateStatus.isEnd ||
                    (candidateStatus.percent !== null &&
                      status.percent !== null &&
                      candidateStatus.percent > status.percent)))
              );
            }
            return candidateFooter.trim().length > 0;
          };
          const isKnownNonReader = (l: string[]): boolean =>
            !isMailReaderScreen(l) &&
            (hasMailListChrome(l) ||
              isMailSubmenuScreen(l) ||
              isMainMenuScreen(l) ||
              isBoardListScreen(l) ||
              (l[23] ?? '').includes('任意鍵'));

          for (let retry = 0; retry < 2; retry++) {
            const screenChangedSinceSend =
              retry > 0 &&
              (this.screenRevision !== beforeRev || this.screen.getPlainText() !== beforePageText);
            if (!screenChangedSinceSend) {
              // Avoid sending a second Space if a partial redraw is already in flight (would skip a page or exit).
              this.sendRaw(' ');
            }
            await this.waitForLines(
              (l) =>
                (hasFooterAdvanced(l) && l.slice(0, 23).join('\n') !== beforeBody) ||
                (status.endLine === null &&
                  isMailReaderScreen(l) &&
                  this.screen.getPlainText() !== beforePageText) ||
                isKnownNonReader(l),
              1_200,
              '信件翻頁',
            ).catch(this.catchWaitTimeoutLines(opEpoch));
            if (isMailReaderScreen(this.getScreenLines())) {
              // Let trailing in-place ANSI body/footer chunks settle before merging or caching.
              await this.waitForScreenQuietSettle(65, 250).catch((err) => {
                this.rethrowIfDisconnected(err, opEpoch);
              });
            }
            const nextLines = this.getScreenLines();
            const afterNext = this.screen.getPlainText();
            const nextFooter = nextLines[23] ?? '';
            if (afterNext !== beforePageText || nextFooter !== footer) {
              if (!isMailReaderScreen(nextLines)) {
                if (retry === 0 && !isKnownNonReader(nextLines)) {
                  continue;
                }
                throw new Error('讀取信件翻頁時意外離開閱讀畫面，請重新開啟');
              }
              const progressed =
                status.endLine !== null
                  ? hasFooterAdvanced(nextLines)
                  : nextFooter !== footer || afterNext !== beforePageText;
              if (progressed) {
                advanced = true;
                break;
              }
            }
          }
          if (!advanced) {
            throw new Error('讀取信件翻頁逾時，內容不完整，請重試');
          }
        }

        if (isMailReaderScreen(this.getScreenLines())) {
          this.sendRaw(KEY_LEFT);
          await this.delay(100);
        }
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }

        const parsed = parseMailContent(
          accumulated.map((entry) => entry.text),
          fallback,
          accumulated.map((entry) => entry.runs),
        );
        const detail: MailDetail = {
          index,
          author: parsed.author,
          authorId: parsed.authorId,
          title: parsed.title,
          date: parsed.date,
          lines: parsed.bodyLines,
          richLines: parsed.richLines,
          ...(truncated ? { truncated: true } : {}),
        };
        if (this.isEpochActive(opEpoch)) {
          if (this.cachedMailOwner && !this.isSameUser(this.cachedMailOwner, this.username)) {
            this.cachedMailList = [];
            this.cachedMailUpdatedAt = 0;
            this.cachedMailDetails.clear();
          }
          if (truncated) {
            this.cachedMailDetails.delete(index);
          } else {
            this.setCachedMailDetail(index, detail);
          }
          this.cachedMailOwner = this.username;
          this.markCachedMailRead(index);
        }
        return detail;
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  async sendMail(params: {
    to: string;
    subject: string;
    body: string;
    saveCopy?: boolean;
  }): Promise<void> {
    const rawTrimmedTo = params.to.trim();
    if (/[\x00-\x1f\x7f]/.test(rawTrimmedTo)) {
      throw new Error('收件人包含無效字元，請輸入有效的 PTT ID 或電子郵件地址');
    }
    const recipient = sanitizeBbsSingleLine(rawTrimmedTo);
    const subject = sanitizeBbsSingleLine(params.subject);
    const body = params.body
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(sanitizeBbsLine)
      .join('\n');
    if (!recipient) throw new Error('請輸入收件人 PTT ID');
    if (!PTT_MAIL_RECIPIENT_RE.test(recipient)) {
      throw new Error('收件人格式不正確，請輸入有效的 PTT ID 或電子郵件地址');
    }
    if (!subject) throw new Error('請輸入信件主旨');
    if (getBig5ByteLength(subject) > MAX_MAIL_SUBJECT_BYTES) {
      throw new Error('信件主旨過長（PTT 上限為 32 個中文字／64 Bytes），請稍微精簡主旨');
    }

    return this.runQueuedOp(`正在寄信給 ${recipient}...`, async (opEpoch) => {
      try {
        await this.ensureMainMenu();
        this.sendRaw('m\r');
        await this.waitForLines(
          (l) =>
            isMailSubmenuScreen(l) ||
            l.join('\n').includes('(S)end') ||
            l.join('\n').includes('站內寄信'),
          6_000,
          '進入電子郵件',
        );
        this.sendRaw('s\r');
        const composeLines = await this.waitForLines(
          (l) => {
            const area = `${l.slice(0, 4).join('\n')}\n${l.slice(21, 24).join('\n')}`;
            return (
              area.includes('收信人') ||
              area.includes('使用者代號') ||
              Boolean(detectMailSendRejection(l))
            );
          },
          5_000,
          '開啟寫信表單',
        );
        const openRej = detectMailSendRejection(composeLines);
        if (openRej) {
          this.sendRaw(' ');
          throw new Error(openRej);
        }

        this.sendRaw(`${recipient}\r`);

        const afterToLines = await this.waitForLines(
          (l) => {
            const area = `${l.slice(0, 4).join('\n')}\n${l.slice(21, 24).join('\n')}`;
            return (
              area.includes('主題') ||
              area.includes('無此使用者') ||
              area.includes('拒絕') ||
              area.includes('信箱已滿') ||
              area.includes('無法寄信') ||
              isMailSubmenuScreen(l) ||
              Boolean(detectMailSendRejection(l))
            );
          },
          5_000,
          '確認收件者',
        );
        const afterToArea = `${afterToLines.slice(0, 4).join('\n')}\n${afterToLines.slice(21, 24).join('\n')}`;
        if (!afterToArea.includes('主題')) {
          const rej = detectMailSendRejection(afterToLines);
          if (rej) {
            this.sendRaw(' ');
            throw new Error(rej);
          }
          if (afterToArea.includes('信箱已滿')) throw new Error('對方信箱已滿，無法寄出');
          if (afterToArea.includes('拒絕')) throw new Error('對方目前拒收站內信');
          throw new Error(`找不到使用者「${recipient}」或無法寄信`);
        }

        this.sendRaw(`${subject}\r`);
        await this.waitForLines(
          (l) => isEditorScreen(l) || (l[23] ?? '').includes('第 1 行'),
          5_000,
          '進入寫信編輯器',
        );
        await this.delay(140);

        const lines = body.split('\n');
        for (let i = 0; i < lines.length; i++) {
          this.sendRaw(`${sanitizeBbsLine(lines[i])}\r`);
          if (i % 8 === 7) {
            await this.delay(60);
          }
        }
        await this.delay(140);

        await this.commitVeditSave({
          mode: 'mail',
          saveCopy: params.saveCopy,
          openLabel: '確認寄出站內信',
          incompleteErrorMessage: '寄信存檔後未收到完成回應，請重新確認信件是否已寄出',
        });

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        if (this.isEpochActive(opEpoch)) {
          this.setStatus('logged_in', `信件已寄出給 ${recipient}`);
        }
      } catch (err) {
        await this.unwindEditBodyEditor(opEpoch);
        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
        throw err;
      }
    });
  }

  async deleteMail(index: number, expected?: MailRowExpectation): Promise<void> {
    if (!Number.isInteger(index) || index <= 0) {
      throw new Error('無效的信件編號');
    }

    return this.runQueuedOp('正在刪除信件...', async (opEpoch) => {
      try {
        const hasMail = await this.enterMailInbox();
        if (!hasMail) return;

        const targetRow = await this.focusMailRow(index, expected);
        if (targetRow.isMarked) {
          throw new Error('此信件已被標記保留（m），無法刪除');
        }

        const preFingerprint: MailRowExpectation = {
          author: expected?.author ?? targetRow.author,
          title: expected?.title ?? targetRow.title,
        };

        this.sendRaw('d');
        const promptLines = await this.waitForLines(
          (l) =>
            isMailDeleteConfirmPrompt(l) ||
            Boolean(detectDeleteRejection(l)) ||
            (!hasMailListChrome(l) && (l[23] ?? '').includes('任意鍵')),
          4_000,
          '確認刪除信件',
        );

        const openRejection = detectDeleteRejection(promptLines);
        if (openRejection) {
          this.sendRaw(' ');
          throw new Error(openRejection);
        }
        if (!isMailDeleteConfirmPrompt(promptLines)) {
          if ((promptLines[23] ?? '').includes('任意鍵')) this.sendRaw(' ');
          throw new Error(`無法開啟刪除信件確認畫面（${formatScreenDebugSnippet(promptLines)}）`);
        }

        // Re-verify target row on the confirmation screen (when cursor glyph is rendered, it MUST
        // still sit on `index`; when hidden, verify row `index` itself if visible still matches).
        const confirmParsed = parseMailListScreen(promptLines);
        const confirmRow =
          confirmParsed.cursorEntry ??
          confirmParsed.rows.find((r) => r.index === index) ??
          null;
        if (confirmParsed.cursorEntry && confirmParsed.cursorEntry.index !== index) {
          this.sendRaw('n\r');
          await this.waitForLines((l) => !isMailDeleteConfirmPrompt(l), 1_500).catch(() => {});
          throw new Error(`刪除確認時游標位置異常，已取消刪除第 ${index} 封信件`);
        }
        if (
          confirmRow &&
          (confirmRow.isMarked || !matchesMailExpectation(confirmRow, preFingerprint))
        ) {
          this.sendRaw('n\r');
          await this.waitForLines((l) => !isMailDeleteConfirmPrompt(l), 1_500).catch(() => {});
          throw new Error(
            confirmRow.isMarked
              ? '此信件已被標記保留（m），無法刪除'
              : `刪除確認時第 ${index} 封信件內容已變更，已取消刪除`,
          );
        }

        const beforeDel = this.screen.getPlainText();
        this.sendRaw('y\r');
        const afterDel = await this.waitForLines(
          (l) =>
            Boolean(detectDeleteRejection(l)) ||
            isMainMenuScreen(l) ||
            isMailSubmenuScreen(l) ||
            (!isMailDeleteConfirmPrompt(l) && this.screen.getPlainText() !== beforeDel),
          4_000,
          '等待刪除信件完成',
        );

        const delRejection = detectDeleteRejection(afterDel);
        if (delRejection) {
          this.sendRaw(' ');
          throw new Error(delRejection);
        }
        if (isMailDeleteConfirmPrompt(afterDel)) {
          throw new Error('刪除信件未收到完成回應，請重新確認信箱');
        }

        // pttbbs compacts .DIR upon leaving the mailbox, decrementing every mail index > deleted index by 1.
        // Clear cached mail details and re-index cachedMailList so subsequent opens never hit off-by-1 letters.
        if (this.isEpochActive(opEpoch)) {
          this.cachedMailDetails.clear();
          this.cachedMailList = this.cachedMailList
            .filter((m) => m.index !== index)
            .map((m) => (m.index > index ? { ...m, index: m.index - 1 } : m));
          this.cachedMailUpdatedAt = 0;
        }

        if (this.isEpochActive(opEpoch)) {
          await this.ensureMainMenu().catch(() => {});
        }
      } catch (err) {
        if (this.isEpochActive(opEpoch)) {
          if (isMailDeleteConfirmPrompt(this.getScreenLines())) {
            this.sendRaw('n\r', opEpoch);
            await this.delay(150).catch(() => {});
          }
          if (this.isEpochActive(opEpoch)) {
            await this.ensureMainMenu().catch(() => {});
          }
        }
        throw err;
      }
    });
  }

  /**
   * Deduplicates overlapping rows between `prevPage` (earlier lines captured via `'b'`)
   * and `bottomPage` (final page captured via `'G'`) using `more.c` `startLine`/`endLine`
   * when available, falling back to exact suffix/prefix line overlap.
   */
  private mergeTailViewerPages(
    prevPage: string[],
    bottomPage: string[],
    prevInfo: ArticleViewerPageInfo | null,
    bottomInfo: ArticleViewerPageInfo | null,
  ): string[] {
    if (
      prevInfo?.startLine !== undefined &&
      bottomInfo?.startLine !== undefined &&
      prevInfo.startLine > 0 &&
      bottomInfo.startLine > 0
    ) {
      const uniqueCount = bottomInfo.startLine - prevInfo.startLine;
      if (uniqueCount <= 0) {
        return [...bottomPage];
      }
      if (uniqueCount >= prevPage.length) {
        return [...prevPage, ...bottomPage];
      }
      return [...prevPage.slice(0, uniqueCount), ...bottomPage];
    }

    const maxOverlap = Math.min(prevPage.length, bottomPage.length);
    for (let k = maxOverlap; k > 0; k--) {
      let matches = true;
      for (let i = 0; i < k; i++) {
        if (prevPage[prevPage.length - k + i].trimEnd() !== bottomPage[i].trimEnd()) {
          matches = false;
          break;
        }
      }
      if (matches) {
        return [...prevPage.slice(0, prevPage.length - k), ...bottomPage];
      }
    }

    return [...prevPage, ...bottomPage];
  }

  /**
   * Ultra-lightweight BBS tail push sync: opens an article directly at its bottom via
   * `G` (and at most 1 `'b'` PageUp when multi-page) to capture the last 1–2 BBS pages
   * without paging the full thread, bypassing `www.ptt.cc`'s static HTML cache window.
   */
  async fetchArticleTailPushes(
    board: string,
    aid: string,
    authorId?: string,
  ): Promise<FetchArticleTailPushesResult> {
    const cleanBoard = board.trim();
    const cleanAid = aid.trim();
    if (!cleanBoard || !cleanAid) {
      throw new Error('缺少看板或文章代碼，無法同步推文');
    }

    return this.runQueuedOp(`正在從 BBS 同步 ${cleanBoard} 板最新推文...`, async (opEpoch) => {
      let inArticleViewer = false;
      let caughtError = false;
      try {
        await this.enterBoard(cleanBoard);
        await this.jumpToAid(cleanBoard, cleanAid);

        const beforeOpen = this.screen.getPlainText();
        const beforeOpenRev = this.screenRevision;
        this.sendRaw('\r');
        const openedLines = await this.waitForLines(
          (l) => {
            if (isArticleReaderScreen(l)) return true;
            if (detectBbsRestriction(l)) return true;
            const hasChanged =
              this.screenRevision !== beforeOpenRev || this.screen.getPlainText() !== beforeOpen;
            if (!hasChanged) return false;
            const bottom = getBottomPromptText(l);
            const row23 = l[23] ?? '';
            const hasChrome = hasBoardListChrome(l);
            const errArea = hasChrome
              ? !isBoardListScreen(l) && row23.includes('任意鍵')
                ? bottom
                : isBoardListScreen(l)
                  ? ''
                  : row23
              : bottom;
            if (
              errArea.includes('文章已被刪除') ||
              errArea.includes('文章已不存在') ||
              errArea.includes('本文已被刪除') ||
              errArea.includes('無法讀取') ||
              errArea.includes('沒有權限')
            ) {
              return true;
            }
            if (
              !isBoardListScreen(l) &&
              (hasChrome ? row23.includes('任意鍵') : bottom.includes('任意鍵'))
            ) {
              return true;
            }
            return false;
          },
          5_000,
          '開啟文章',
        );

        const openRestriction = detectBbsRestriction(openedLines);
        if (openRestriction) {
          this.sendRaw(' ');
          throw new Error(
            openRestriction === 'RATE_LIMIT' ? '操作過於頻繁，請稍後再試' : openRestriction,
          );
        }
        if (!isArticleReaderScreen(openedLines)) {
          const bottom = getBottomPromptText(openedLines);
          this.sendRaw(' ');
          if (bottom.includes('刪除') || bottom.includes('不存在')) {
            throw new Error('文章已不存在或已被刪除');
          }
          throw new Error(`無法開啟文章（${formatScreenDebugSnippet(openedLines)}）`);
        }

        inArticleViewer = true;
        const openedInfo = parseArticleViewerPageInfo(openedLines);

        // Jump straight to 100% bottom when article has more below the initial viewport
        if (!openedInfo || openedInfo.percent < 100) {
          const beforeJump = this.screen.getPlainText();
          const beforeJumpRev = this.screenRevision;
          this.sendRaw('G');
          await this.waitForLines(
            (l) => {
              if (!isArticleReaderScreen(l)) return false;
              const info = parseArticleViewerPageInfo(l);
              return info !== null && info.percent === 100;
            },
            2_500,
            '跳至文章底部',
          ).catch(() => this.waitForScreenUpdate(beforeJump, 500, beforeJumpRev));
          await this.delay(40);
        }

        const bottomScreen = this.getScreenLines();
        const bottomInReader = isArticleReaderScreen(bottomScreen);
        const bottomPage = bottomScreen.slice(0, 23);
        const bottomInfo = bottomInReader ? parseArticleViewerPageInfo(bottomScreen) : null;

        let rawLines = bottomInReader ? bottomPage : openedLines.slice(0, 23);
        let hasGap = !bottomInReader
          ? !openedInfo ||
            openedInfo.percent < 100 ||
            openedInfo.currentPage < openedInfo.totalPages
          : bottomInfo !== null && bottomInfo.percent < 100;

        if (!bottomInReader) {
          inArticleViewer = false;
        }

        const hasPrevPage =
          bottomInReader &&
          bottomInfo !== null &&
          (bottomInfo.currentPage > 1 ||
            (bottomInfo.startLine !== undefined && bottomInfo.startLine > 1));

        if (hasPrevPage && bottomInfo) {
          const beforePrev = this.screen.getPlainText();
          const beforePrevRev = this.screenRevision;
          this.sendRaw('b');
          await this.waitForLines(
            (l) => {
              if (!isArticleReaderScreen(l)) return true;
              const info = parseArticleViewerPageInfo(l);
              if (!info) return false;
              if (
                bottomInfo.startLine !== undefined &&
                info.startLine !== undefined &&
                info.startLine < bottomInfo.startLine
              ) {
                return true;
              }
              if (info.currentPage < bottomInfo.currentPage) {
                return true;
              }
              if (info.percent < bottomInfo.percent) {
                return true;
              }
              return false;
            },
            2_000,
          ).catch(() => this.waitForScreenUpdate(beforePrev, 400, beforePrevRev));
          await this.delay(35);

          const prevScreen = this.getScreenLines();
          if (isArticleReaderScreen(prevScreen)) {
            const prevInfo = parseArticleViewerPageInfo(prevScreen);
            const prevPage = prevScreen.slice(0, 23);
            rawLines = this.mergeTailViewerPages(prevPage, bottomPage, prevInfo, bottomInfo);
            if (!prevInfo) {
              hasGap = true;
            } else {
              const reachedTop =
                prevInfo.startLine !== undefined
                  ? prevInfo.startLine <= 1
                  : prevInfo.currentPage <= 1;
              const pagesDisjoint =
                prevInfo.endLine !== undefined &&
                bottomInfo.startLine !== undefined &&
                prevInfo.endLine + 1 < bottomInfo.startLine;
              if (!reachedTop || pagesDisjoint) {
                hasGap = true;
              }
            }
          } else {
            // Exited reader while paging back — never merge non-reader rows into rawLines
            inArticleViewer = false;
            hasGap = true;
          }
        }

        const pushes = parseBbsTailLines(rawLines, authorId);
        return { pushes, rawLines, hasGap };
      } catch (err) {
        caughtError = true;
        throw err;
      } finally {
        if (
          this.isEpochActive(opEpoch) &&
          (inArticleViewer || isArticleReaderScreen(this.getScreenLines()))
        ) {
          const beforeLeave = this.screen.getPlainText();
          this.sendRaw(KEY_LEFT, opEpoch);
          await this.waitForLines(
            (l) => isBoardListScreen(l) || isMainMenuScreen(l),
            1_500,
          ).catch(() =>
            this.isEpochActive(opEpoch)
              ? this.waitForScreenUpdate(beforeLeave, 350).catch(() => '')
              : '',
          );
        }
        if (
          this.isEpochActive(opEpoch) &&
          (caughtError ||
            (!isBoardListScreen(this.getScreenLines()) && !isMainMenuScreen(this.getScreenLines())))
        ) {
          await this.ensureMainMenu().catch(() => {});
        }
      }
    });
  }
}

export const pttBbsSession = new PttBbsSession();

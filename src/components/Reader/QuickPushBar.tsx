import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ImagePlus,
  Link2,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type { PushTag, PushType } from '../../../shared/types';
import {
  calcClassicPushMaxBytes,
  CLASSIC_PUSH_MAX_BYTES,
  getBig5ByteLength,
  splitPushText,
} from '../../../shared/aid';
import { extractShortenableUrls } from '../../../shared/mediaTools';
import {
  getUtf8ByteLength,
  NEST_COMMENT_LINE_COLS,
  NEST_COMMENT_MAX_BYTES,
  NEST_COMMENT_MAX_ROWS,
  wrapCommentForNest,
} from '../../../shared/nestComments';
import { shortenUrlsInText, uploadImageFile } from '../../api/mediaTools';
import { isAbortError } from '../../api/http';
import type { ReaderDockSide } from '../../store/useAppStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { pttBbsSession } from '../../backend';
import type { PushArticleResult, PushProgressInfo } from '../../bbs/session';
import { DEMO_APP_DOWNLOAD_URL, isDemoMode } from '../../lib/demoMode';
import { mergeShortenedUrlsIntoLiveText } from '../../lib/urlReplacements';
import { getReaderMobileDockClusterClass } from '../../lib/pushColorClasses';
import {
  CLASSIC_PUSH_MAX_LINES,
  isPushPartialError,
  makePushDraftKey,
  notifySettledPushDraft,
  readPushDraft,
  subscribeSettledPushDraft,
  writePushDraft,
  type PushColorStyle,
  type QuickPushProgressState,
} from './readerUtils';

export interface QuickPushBarHandle {
  insertFloorQuote: (floor: number) => void;
}

export interface QuickPushBarProps {
  board: string;
  articleId: string;
  aid: string | null;
  articleKey: string;
  authorId: string;
  commentMode?: 'legacy' | 'nest';
  /** Conservative preview hint inferred from the article's latest parsed push (`true` = IP logged, `false` = no IP, `null` = unknown). */
  inferredPushShowIp?: boolean | null;
  pushColorStyle?: PushColorStyle;
  readerDockSide?: ReaderDockSide;
  readerWidthClass?: string;
  preferCompactDock?: boolean;
  isVisible?: boolean;
  onOpenLogin: () => void;
  onScrollTop: () => void;
  onScrollToPushes: () => void;
  onScrollToLatest: () => void;
  mobileRefreshLoading?: boolean;
  mobileMoreOpen?: boolean;
  mobileJump?: {
    kind: 'top' | 'pushes' | 'latest';
    label: string;
  } | null;
  onMobileRefresh?: () => void;
  onMobileToggleMore?: () => void;
  onPushingChange?: (pushing: boolean) => void;
  onPushCommitted: (payload: {
    articleKey: string;
    board: string;
    articleId: string;
    chunks: string[];
    primaryTag: PushTag;
    userId: string;
    isNest?: boolean;
  }) => void;
}

interface PendingPushContext {
  articleKey: string;
  draftKey: string;
  board: string;
  articleId: string;
  content: string;
  chunks: string[];
  isNest: boolean;
  sentCount: number;
  committedCount: number;
  primaryTag: PushTag;
  resolvedUser: string;
  settled: boolean;
  flushedDraft?: string;
}

export const QuickPushBar = React.memo(
  React.forwardRef<QuickPushBarHandle, QuickPushBarProps>(function QuickPushBar(
    {
      board,
      articleId,
      aid,
      articleKey,
      authorId,
      commentMode,
      inferredPushShowIp = null,
      pushColorStyle = 'modern',
      readerDockSide = 'right',
      readerWidthClass = 'max-w-3xl',
      preferCompactDock = false,
      isVisible = true,
      onOpenLogin,
      onScrollTop,
      onScrollToPushes,
      onScrollToLatest,
      mobileRefreshLoading = false,
      mobileMoreOpen = false,
      mobileJump = null,
      onMobileRefresh,
      onMobileToggleMore,
      onPushingChange,
      onPushCommitted,
    },
    ref,
  ) {
    const bbs = useBbsSessionSelector((s) => {
      const cachedAttrs =
        commentMode === 'nest' ? null : (pttBbsSession.getCachedBoardPushAttrs?.(board) ?? null);
      return {
        accountState: resolveBbsAccountState(s),
        isAuthenticated: s.isAuthenticated,
        username: s.username,
        savedUsername: s.savedUsername,
        effectiveUsername: s.effectiveUsername,
        cachedPushShowIp: cachedAttrs?.showIp ?? null,
        cachedPushAligned: cachedAttrs?.aligned ?? null,
      };
    });
    const draftOwner = (bbs.effectiveUsername || bbs.username || bbs.savedUsername || '').trim().toLowerCase() || '_anon';
    const draftKey = makePushDraftKey(draftOwner, articleKey);
    const activeDraftKeyRef = useRef(draftKey);
    activeDraftKeyRef.current = draftKey;
    const prevDraftKeyRef = useRef(draftKey);
    const [pushType, setPushType] = useState<PushType>('push');
    const [pushText, setPushText] = useState(() => readPushDraft(draftKey));
    const [isComposerFocused, setIsComposerFocused] = useState(false);
    const [pushing, setPushing] = useState(false);
    const pushingRef = useRef(false);
    const pendingPushRef = useRef<PendingPushContext | null>(null);
    const onPushingChangeRef = useRef(onPushingChange);
    onPushingChangeRef.current = onPushingChange;
    const onPushCommittedRef = useRef(onPushCommitted);
    onPushCommittedRef.current = onPushCommitted;
    const [pushProgress, setPushProgress] = useState<QuickPushProgressState | null>(null);
    const [pushFeedback, setPushFeedback] = useState<{
      kind: 'ok' | 'info' | 'err';
      text: string;
    } | null>(null);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [shorteningUrls, setShorteningUrls] = useState(false);
    const pushInputRef = useRef<HTMLTextAreaElement | null>(null);
    const pushTextRef = useRef(pushText);
    pushTextRef.current = pushText;
    const lastSelectionRef = useRef<{ start: number; end: number } | null>(null);
    const pendingCaretRef = useRef<number | null>(null);
    const imageInputRef = useRef<HTMLInputElement | null>(null);
    const pushAbortRef = useRef<AbortController | null>(null);
    const mediaAbortRef = useRef<AbortController | null>(null);
    const shortenAbortRef = useRef<AbortController | null>(null);
    const pushFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeArticleKeyRef = useRef(articleKey);
    activeArticleKeyRef.current = articleKey;
    const mountedRef = useRef(true);
    const isNestMode = commentMode === 'nest';
    const demoMode = isDemoMode();
    const expanded =
      isNestMode ||
      isComposerFocused ||
      pushText.length > 0 ||
      uploadingImage ||
      shorteningUrls;
    const mobileComposerActive =
      isComposerFocused || pushText.length > 0 || uploadingImage || shorteningUrls;
    const hasMobileDockActions = Boolean(onMobileRefresh || onMobileToggleMore || mobileJump);
    const mobileIdle = !mobileComposerActive && hasMobileDockActions;
    const showMobileDock = mobileIdle;

    const updatePushText = useCallback((next: string) => {
      pushTextRef.current = next;
      setPushText(next);
    }, []);

    const prevTextareaValueRef = useRef<string | null>(null);
    const prevTextareaWidthRef = useRef<number>(0);
    const syncTextareaHeight = useCallback((el: HTMLTextAreaElement | null) => {
      if (!el) return;
      const width = el.clientWidth;
      if (
        prevTextareaValueRef.current === el.value &&
        prevTextareaWidthRef.current === width &&
        el.style.height
      ) {
        return;
      }
      prevTextareaValueRef.current = el.value;
      prevTextareaWidthRef.current = width;
      if (!el.value) {
        if (el.style.height) el.style.height = '';
        return;
      }
      const prevHeight = el.style.height;
      el.style.height = 'auto';
      if (el.scrollHeight > 0) {
        const nextHeight = `${Math.min(el.scrollHeight, 112)}px`;
        if (nextHeight !== prevHeight || el.style.height !== nextHeight) {
          el.style.height = nextHeight;
        }
      } else if (prevHeight) {
        el.style.height = prevHeight;
      }
    }, []);

    const captureSelection = useCallback((el: HTMLTextAreaElement) => {
      if (
        document.activeElement === el &&
        typeof el.selectionStart === 'number' &&
        typeof el.selectionEnd === 'number'
      ) {
        lastSelectionRef.current = {
          start: el.selectionStart,
          end: el.selectionEnd,
        };
      }
    }, []);

    const clearFeedbackTimer = useCallback(() => {
      if (pushFeedbackTimerRef.current) {
        clearTimeout(pushFeedbackTimerRef.current);
        pushFeedbackTimerRef.current = null;
      }
    }, []);

    const showPushFeedback = useCallback(
      (kind: 'ok' | 'info' | 'err', text: string, autoHideMs?: number) => {
        clearFeedbackTimer();
        setPushFeedback({ kind, text });
        if (autoHideMs && autoHideMs > 0) {
          pushFeedbackTimerRef.current = setTimeout(() => {
            setPushFeedback(null);
            pushFeedbackTimerRef.current = null;
          }, autoHideMs);
        }
      },
      [clearFeedbackTimer],
    );

    useImperativeHandle(
      ref,
      () => ({
        insertFloorQuote(floor: number) {
          if (pushingRef.current) return;
          const token = `>>${floor} `;
          const prev = pushTextRef.current;
          const next = !prev ? token : `${prev}${!/\s$/.test(prev) ? ' ' : ''}${token}`;
          const nextPos = next.length;
          pendingCaretRef.current = nextPos;
          lastSelectionRef.current = { start: nextPos, end: nextPos };
          updatePushText(next);
          setIsComposerFocused(true);
          pushInputRef.current?.focus();
          requestAnimationFrame(() => {
            if (!mountedRef.current) return;
            const targetEl = pushInputRef.current;
            if (!targetEl) return;
            targetEl.focus();
            try {
              targetEl.setSelectionRange(nextPos, nextPos);
            } catch {
              // ignore selection errors on detached or non-selectable inputs
            }
            syncTextareaHeight(targetEl);
            targetEl.scrollTop = targetEl.scrollHeight;
          });
        },
      }),
      [syncTextareaHeight, updatePushText],
    );

    const flushPendingOrDraft = useCallback((targetDraftKey: string) => {
      const ctx = pendingPushRef.current;
      if (pushingRef.current && ctx && !ctx.settled && ctx.draftKey === targetDraftKey) {
        if (!ctx.isNest && ctx.sentCount > ctx.committedCount) {
          const deltaChunks = ctx.chunks.slice(ctx.committedCount, ctx.sentCount);
          const isFirstChunk = ctx.committedCount === 0;
          ctx.committedCount = ctx.sentCount;
          if (deltaChunks.length > 0) {
            onPushCommittedRef.current({
              articleKey: ctx.articleKey,
              board: ctx.board,
              articleId: ctx.articleId,
              chunks: deltaChunks,
              primaryTag: isFirstChunk ? ctx.primaryTag : '→',
              userId: ctx.resolvedUser,
              isNest: false,
            });
          }
        }
        const remaining =
          !ctx.isNest && ctx.sentCount > 0
            ? ctx.chunks.slice(ctx.sentCount).join('\n')
            : ctx.content;
        ctx.flushedDraft = remaining.trim();
        writePushDraft(ctx.draftKey, remaining);
      } else if (!pushingRef.current) {
        writePushDraft(targetDraftKey, pushTextRef.current);
      }
    }, []);

    useEffect(() => {
      onPushingChangeRef.current?.(pushing);
      return () => {
        if (pushing) {
          onPushingChangeRef.current?.(false);
        }
      };
    }, [pushing]);

    useEffect(() => {
      if (pushingRef.current || prevDraftKeyRef.current !== draftKey) return;
      const key = draftKey;
      const text = pushText;
      if (!text.trim()) {
        writePushDraft(key, '');
        return;
      }
      const timer = setTimeout(() => {
        if (!pushingRef.current && activeDraftKeyRef.current === key) {
          writePushDraft(key, text);
        }
      }, 250);
      return () => clearTimeout(timer);
    }, [draftKey, pushText]);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        flushPendingOrDraft(
          (pushingRef.current ? pendingPushRef.current?.draftKey : null) ??
            activeDraftKeyRef.current,
        );
        pushingRef.current = false;
        onPushingChangeRef.current?.(false);
        pushAbortRef.current?.abort();
        pushAbortRef.current = null;
        mediaAbortRef.current?.abort();
        mediaAbortRef.current = null;
        shortenAbortRef.current?.abort();
        shortenAbortRef.current = null;
        clearFeedbackTimer();
      };
    }, [clearFeedbackTimer, flushPendingOrDraft]);

    // Reload owner-scoped draft when switching accounts on the same article
    // (article switches remount QuickPushBar via `key={articleKey}`).
    useEffect(() => {
      if (prevDraftKeyRef.current === draftKey) return;
      mediaAbortRef.current?.abort();
      mediaAbortRef.current = null;
      shortenAbortRef.current?.abort();
      shortenAbortRef.current = null;
      setUploadingImage(false);
      setShorteningUrls(false);
      if (!pushingRef.current) {
        writePushDraft(prevDraftKeyRef.current, pushTextRef.current);
        updatePushText(readPushDraft(draftKey));
      }
      prevDraftKeyRef.current = draftKey;
    }, [draftKey, updatePushText]);

    useEffect(() => {
      return subscribeSettledPushDraft(draftKey, (expectedText, nextText) => {
        if (!mountedRef.current || activeDraftKeyRef.current !== draftKey) return;
        if (!pushingRef.current && pushTextRef.current.trim() === expectedText) {
          updatePushText(nextText ?? '');
          lastSelectionRef.current = null;
          pendingCaretRef.current = null;
        }
      });
    }, [draftKey, updatePushText]);

    useEffect(() => {
      if (!isVisible) {
        setIsComposerFocused(false);
        pushInputRef.current?.blur();
      }
    }, [isVisible]);

    useLayoutEffect(() => {
      const el = pushInputRef.current;
      if (!el) return;
      if (expanded && isVisible) {
        syncTextareaHeight(el);
      } else if (!expanded) {
        el.style.height = '';
      }
      if (pendingCaretRef.current !== null) {
        const pos = Math.max(0, Math.min(pendingCaretRef.current, el.value.length));
        pendingCaretRef.current = null;
        try {
          el.setSelectionRange(pos, pos);
        } catch {
          // ignore selection errors on detached or non-selectable inputs
        }
        el.scrollTop = el.scrollHeight;
      }
    }, [pushText, expanded, isVisible, readerWidthClass, isNestMode, syncTextareaHeight]);

    const accountState = bbs.accountState;
    const isSignedIn = accountState !== 'logged_out';
    const displayUser = bbs.effectiveUsername || bbs.username || bbs.savedUsername;
    const byteLimit = useMemo(() => {
      if (isNestMode) return CLASSIC_PUSH_MAX_BYTES;
      if (bbs.cachedPushShowIp !== null && bbs.cachedPushAligned !== null) {
        return calcClassicPushMaxBytes(
          { showIp: bbs.cachedPushShowIp, aligned: bbs.cachedPushAligned },
          displayUser,
        );
      }
      if (inferredPushShowIp !== null) {
        return calcClassicPushMaxBytes({ showIp: inferredPushShowIp, aligned: true }, displayUser);
      }
      return CLASSIC_PUSH_MAX_BYTES;
    }, [isNestMode, bbs.cachedPushShowIp, bbs.cachedPushAligned, inferredPushShowIp, displayUser]);
    const splitLines = useMemo(
      () => (!isNestMode && pushText.trim() ? splitPushText(pushText, byteLimit) : []),
      [isNestMode, pushText, byteLimit],
    );
    const splitLineCount = Math.max(1, splitLines.length);
    const lastLineBytes = useMemo(() => {
      if (isNestMode || !pushText) return 0;
      if (/\n$/.test(pushText)) return 0;
      if (splitLines.length > 0) {
        return getBig5ByteLength(splitLines[splitLines.length - 1]);
      }
      return getBig5ByteLength(pushText);
    }, [isNestMode, pushText, splitLines]);
    const nestWrap = useMemo(
      () => (isNestMode ? wrapCommentForNest(pushText, NEST_COMMENT_LINE_COLS) : null),
      [isNestMode, pushText],
    );
    const nestRawBytes = useMemo(
      () => (isNestMode ? getUtf8ByteLength(pushText) : 0),
      [isNestMode, pushText],
    );
    const isNestOverLimit = Boolean(
      isNestMode && (nestWrap?.truncated || nestRawBytes > NEST_COMMENT_MAX_BYTES),
    );
    const shortenableUrls = useMemo(
      () => extractShortenableUrls(pushText, 28),
      [pushText],
    );

    const insertUrlIntoPushText = useCallback(
      (url: string) => {
        const cleanUrl = url.trim();
        if (!cleanUrl) return;
        const el = pushInputRef.current;
        const current = pushTextRef.current;
        const hasLiveSelection =
          el != null &&
          typeof el.selectionStart === 'number' &&
          typeof el.selectionEnd === 'number' &&
          (document.activeElement === el ||
            el.selectionStart !== el.selectionEnd ||
            el.selectionStart > 0);
        const savedSel = lastSelectionRef.current;

        let rawStart: number;
        let rawEnd: number;
        if (hasLiveSelection && el) {
          rawStart = el.selectionStart!;
          rawEnd = el.selectionEnd!;
        } else if (savedSel) {
          rawStart = savedSel.start;
          rawEnd = savedSel.end;
        } else {
          rawStart = current.length;
          rawEnd = current.length;
        }

        const start = Math.max(0, Math.min(rawStart, current.length));
        const end = Math.max(start, Math.min(rawEnd, current.length));
        const before = current.slice(0, start);
        const after = current.slice(end);
        const needSpaceBefore = before.length > 0 && !/\s$/.test(before);
        const needSpaceAfter = after.length > 0 && !/^\s/.test(after);
        const inserted = `${needSpaceBefore ? ' ' : ''}${cleanUrl}${needSpaceAfter ? ' ' : ''}`;
        const nextText = `${before}${inserted}${after}`;
        const nextCaretPos = before.length + inserted.length;

        pendingCaretRef.current = nextCaretPos;
        lastSelectionRef.current = { start: nextCaretPos, end: nextCaretPos };
        updatePushText(nextText);
        setIsComposerFocused(true);

        if (el) {
          el.focus();
        }
        requestAnimationFrame(() => {
          if (!mountedRef.current) return;
          const targetEl = pushInputRef.current;
          if (!targetEl) return;
          targetEl.focus();
          try {
            targetEl.setSelectionRange(nextCaretPos, nextCaretPos);
          } catch {
            // ignore selection errors on detached or non-selectable inputs
          }
          syncTextareaHeight(targetEl);
          targetEl.scrollTop = targetEl.scrollHeight;
        });
      },
      [syncTextareaHeight, updatePushText],
    );

    const handleUploadImage = useCallback(
      async (file: File) => {
        if (pushingRef.current || pushing || uploadingImage || demoMode) return;
        const targetArticleKey = articleKey;
        const targetDraftKey = draftKey;
        const controller = new AbortController();
        mediaAbortRef.current?.abort();
        mediaAbortRef.current = controller;
        setUploadingImage(true);
        try {
          const result = await uploadImageFile(file, { signal: controller.signal });
          if (
            !mountedRef.current ||
            pushingRef.current ||
            controller.signal.aborted ||
            activeArticleKeyRef.current !== targetArticleKey ||
            activeDraftKeyRef.current !== targetDraftKey
          ) {
            return;
          }
          insertUrlIntoPushText(result.url);
          showPushFeedback('ok', '已上傳圖片', 3000);
        } catch (err) {
          if (
            !mountedRef.current ||
            controller.signal.aborted ||
            activeArticleKeyRef.current !== targetArticleKey ||
            activeDraftKeyRef.current !== targetDraftKey ||
            isAbortError(err)
          ) {
            return;
          }
          showPushFeedback(
            'err',
            err instanceof Error ? err.message : '圖片上傳失敗，請稍後重試',
            5000,
          );
        } finally {
          if (mediaAbortRef.current === controller) {
            mediaAbortRef.current = null;
          }
          if (
            mountedRef.current &&
            !controller.signal.aborted &&
            activeArticleKeyRef.current === targetArticleKey &&
            activeDraftKeyRef.current === targetDraftKey
          ) {
            setUploadingImage(false);
          }
        }
      },
      [articleKey, demoMode, draftKey, insertUrlIntoPushText, pushing, showPushFeedback, uploadingImage],
    );

    const handleImageFileChange = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        void handleUploadImage(file);
      },
      [handleUploadImage],
    );

    const handleInputPaste = useCallback(
      (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const items = Array.from(e.clipboardData?.items ?? []);
        let imageFile: File | null = null;
        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            imageFile = item.getAsFile();
            if (imageFile) break;
          }
        }
        if (!imageFile) {
          const files = Array.from(e.clipboardData?.files ?? []);
          imageFile = files.find((f) => f.type.startsWith('image/')) ?? null;
        }
        if (!imageFile) return;
        e.preventDefault();
        if (pushingRef.current || pushing || uploadingImage || demoMode) return;
        void handleUploadImage(imageFile);
      },
      [demoMode, handleUploadImage, pushing, uploadingImage],
    );

    const handleShortenPushUrls = useCallback(async () => {
      if (pushingRef.current || pushing || shorteningUrls || demoMode) return;
      const sourceText = pushTextRef.current;
      if (extractShortenableUrls(sourceText, 28).length === 0) {
        showPushFeedback('ok', '輸入框內沒有需要縮短的長網址', 2500);
        return;
      }
      const targetArticleKey = articleKey;
      const targetDraftKey = draftKey;
      const controller = new AbortController();
      shortenAbortRef.current?.abort();
      shortenAbortRef.current = controller;
      setShorteningUrls(true);
      try {
        const result = await shortenUrlsInText(sourceText, 28, { signal: controller.signal });
        if (
          !mountedRef.current ||
          pushingRef.current ||
          controller.signal.aborted ||
          activeArticleKeyRef.current !== targetArticleKey ||
          activeDraftKeyRef.current !== targetDraftKey
        ) {
          return;
        }
        if (result.shortenedCount > 0) {
          const liveText = pushTextRef.current;
          if (liveText === sourceText) {
            updatePushText(result.text);
            if (result.failedCount > 0) {
              showPushFeedback(
                'ok',
                `已縮短 ${result.shortenedCount} 個網址（${result.failedCount} 個失敗）`,
                4000,
              );
            } else {
              showPushFeedback('ok', '已縮短網址', 3000);
            }
          } else {
            const merged = mergeShortenedUrlsIntoLiveText(sourceText, result.text, liveText);
            if (merged.changed) {
              updatePushText(merged.text);
              if (result.failedCount > 0) {
                showPushFeedback(
                  'ok',
                  `已縮短 ${result.shortenedCount} 個網址（${result.failedCount} 個失敗）`,
                  4000,
                );
              } else {
                showPushFeedback('ok', '已縮短網址', 3000);
              }
            } else {
              showPushFeedback('info', '輸入內容已變更，未套用縮網址', 3500);
            }
          }
        } else if (result.failedCount > 0) {
          showPushFeedback('err', '縮短網址失敗，請稍後重試', 5000);
        } else {
          showPushFeedback('ok', '輸入框內沒有需要縮短的長網址', 2500);
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          activeArticleKeyRef.current !== targetArticleKey ||
          activeDraftKeyRef.current !== targetDraftKey ||
          isAbortError(err)
        ) {
          return;
        }
        showPushFeedback(
          'err',
          err instanceof Error ? err.message : '縮短網址失敗，請稍後重試',
          5000,
        );
      } finally {
        if (shortenAbortRef.current === controller) {
          shortenAbortRef.current = null;
        }
        if (
          mountedRef.current &&
          !controller.signal.aborted &&
          activeArticleKeyRef.current === targetArticleKey &&
          activeDraftKeyRef.current === targetDraftKey
        ) {
          setShorteningUrls(false);
        }
      }
    }, [articleKey, demoMode, draftKey, pushing, shorteningUrls, showPushFeedback, updatePushText]);

    const handleCancelRemainingPush = useCallback(() => {
      pushAbortRef.current?.abort();
    }, []);

    const submitComment = async () => {
      if (pushingRef.current || pushing || uploadingImage || shorteningUrls) return;
      if (isDemoMode() || !isSignedIn) {
        onOpenLogin();
        return;
      }
      if (!aid) {
        showPushFeedback('err', '此文章無法換算文章代碼，暫不支援快速推文', 4500);
        return;
      }
      const content = pushTextRef.current.trim();
      if (!content) return;
      if (isNestMode) {
        const checkWrap = wrapCommentForNest(pushTextRef.current, NEST_COMMENT_LINE_COLS);
        const checkBytes = getUtf8ByteLength(pushTextRef.current);
        if (checkWrap.truncated || checkBytes > NEST_COMMENT_MAX_BYTES) {
          showPushFeedback(
            'err',
            `留言超出上限（最多 ${NEST_COMMENT_MAX_ROWS} 行 / ${NEST_COMMENT_MAX_BYTES} 位元組）`,
            5000,
          );
          return;
        }
      }

      pushingRef.current = true;
      onPushingChangeRef.current?.(true);
      const classicChunks = isNestMode ? [content] : splitPushText(content, byteLimit);
      const submitArticleKey = articleKey;
      const submitDraftKey = draftKey;
      const submitBoard = board;
      const submitArticleId = articleId;
      const chosenType: PushType = isNestMode ? 'arrow' : pushType;
      const controller = new AbortController();
      pushAbortRef.current?.abort();
      pushAbortRef.current = controller;

      const initialSnap = pttBbsSession.getSnapshot();
      const submitFallbackUser =
        initialSnap.effectiveUsername ||
        initialSnap.username ||
        bbs.effectiveUsername ||
        bbs.username ||
        bbs.savedUsername ||
        '';
      const resolveCommitMeta = () => {
        const snap = pttBbsSession.getSnapshot();
        const resolvedUser =
          activeDraftKeyRef.current !== submitDraftKey && submitFallbackUser
            ? submitFallbackUser
            : snap.effectiveUsername || snap.username || bbs.effectiveUsername || bbs.username || '';
        const isOp = Boolean(
          authorId && resolvedUser && authorId.toLowerCase() === resolvedUser.toLowerCase(),
        );
        const primaryTag: PushTag = isNestMode
          ? '→'
          : isOp
            ? '→'
            : chosenType === 'push'
              ? '推'
              : chosenType === 'boo'
                ? '噓'
                : '→';
        return { resolvedUser, primaryTag };
      };

      const initialMeta = resolveCommitMeta();
      const submitCtx: PendingPushContext = {
        articleKey: submitArticleKey,
        draftKey: submitDraftKey,
        board: submitBoard,
        articleId: submitArticleId,
        content,
        chunks: classicChunks,
        isNest: isNestMode,
        sentCount: 0,
        committedCount: 0,
        primaryTag: initialMeta.primaryTag,
        resolvedUser: initialMeta.resolvedUser,
        settled: false,
      };
      pendingPushRef.current = submitCtx;

      setPushing(true);
      setPushFeedback(null);
      setPushProgress(
        !isNestMode && classicChunks.length > 1
          ? { sent: 0, current: 1, total: classicChunks.length, phase: 'sending' }
          : null,
      );
      try {
        const onProgress = (curOrSent: number, total: number, info?: PushProgressInfo) => {
          if (!isNestMode) {
            if (Array.isArray(info?.chunks) && info.chunks.length > 0) {
              submitCtx.chunks = [...info.chunks];
            }
            const observedSent =
              info?.phase === 'cooldown'
                ? info.sent
                : info?.sent ?? Math.max(0, curOrSent - 1);
            if (observedSent > submitCtx.sentCount) {
              submitCtx.sentCount = observedSent;
            }
          }
          if (!mountedRef.current || activeArticleKeyRef.current !== submitArticleKey) return;
          if (isNestMode) return;
          if (info?.phase === 'cooldown') {
            setPushProgress({
              sent: info.sent,
              current: info.currentLine,
              total: info.total,
              phase: 'cooldown',
              cooldownRemainingSec: info.cooldownRemainingSec,
            });
          } else if (total > 1) {
            setPushProgress({
              sent: info?.sent ?? Math.max(0, curOrSent - 1),
              current: info?.currentLine ?? curOrSent,
              total,
              phase: 'sending',
            });
          } else {
            setPushProgress(null);
          }
        };
        let reportedPushResult: PushArticleResult | null = null;
        const rawRes = (await pttBbsSession.pushArticle(
          submitBoard,
          aid,
          chosenType,
          content,
          onProgress,
          {
            signal: controller.signal,
            onResult: (result) => {
              reportedPushResult = result;
            },
          },
        )) as number | Partial<PushArticleResult> | void;

        submitCtx.settled = true;
        const storedBeforeClear = readPushDraft(submitDraftKey).trim();
        if (
          storedBeforeClear === content ||
          (submitCtx.flushedDraft !== undefined && storedBeforeClear === submitCtx.flushedDraft)
        ) {
          writePushDraft(submitDraftKey, '');
        }

        const structured: Partial<PushArticleResult> | null =
          reportedPushResult ?? (rawRes && typeof rawRes === 'object' ? rawRes : null);
        const resolvedMode: 'legacy' | 'nest' =
          structured?.mode === 'nest' || structured?.mode === 'legacy'
            ? structured.mode
            : isNestMode
              ? 'nest'
              : 'legacy';
        const resolvedIsNest = resolvedMode === 'nest';
        const sentCountNum =
          structured && Array.isArray(structured.sentLines)
            ? structured.sentLines.length
            : typeof rawRes === 'number'
              ? rawRes
              : resolvedIsNest
                ? 1
                : submitCtx.chunks.length;
        const actualChunks =
          structured && Array.isArray(structured.sentLines) && structured.sentLines.length > 0
            ? structured.sentLines
            : resolvedIsNest
              ? [content]
              : sentCountNum === submitCtx.chunks.length
                ? submitCtx.chunks
                : wrapCommentForNest(content, NEST_COMMENT_LINE_COLS).rows.slice(
                    0,
                    Math.max(1, sentCountNum),
                  );
        const wasTruncated = Boolean(structured?.truncated);
        const { resolvedUser, primaryTag } = resolveCommitMeta();

        const finalChunks = actualChunks.length > 0 ? actualChunks : [content];
        if (resolvedIsNest || submitCtx.committedCount === 0) {
          onPushCommittedRef.current({
            articleKey: submitArticleKey,
            board: submitBoard,
            articleId: submitArticleId,
            chunks: finalChunks,
            primaryTag: resolvedIsNest ? '→' : primaryTag,
            userId: resolvedUser,
            isNest: resolvedIsNest,
          });
        } else if (finalChunks.length > submitCtx.committedCount) {
          onPushCommittedRef.current({
            articleKey: submitArticleKey,
            board: submitBoard,
            articleId: submitArticleId,
            chunks: finalChunks.slice(submitCtx.committedCount),
            primaryTag: '→',
            userId: resolvedUser,
            isNest: false,
          });
        }
        submitCtx.committedCount = finalChunks.length;
        notifySettledPushDraft(submitDraftKey, content);
        if (submitCtx.flushedDraft !== undefined && submitCtx.flushedDraft !== content) {
          notifySettledPushDraft(submitDraftKey, submitCtx.flushedDraft);
        }

        if (
          !mountedRef.current ||
          activeArticleKeyRef.current !== submitArticleKey ||
          activeDraftKeyRef.current !== submitDraftKey
        ) {
          return;
        }
        updatePushText('');
        lastSelectionRef.current = null;
        pendingCaretRef.current = null;
        setIsComposerFocused(false);
        pushInputRef.current?.blur();

        showPushFeedback(
          'ok',
          resolvedIsNest
            ? wasTruncated
              ? '留言已送出（超出上限部分已截斷）'
              : '留言已送出'
            : sentCountNum > 1
              ? wasTruncated
                ? `已送出 ${sentCountNum} 行（超出上限部分已截斷）`
                : `已自動拆成 ${sentCountNum} 行送出`
              : '推文已送出',
          wasTruncated ? 5000 : 3000,
        );
      } catch (err) {
        submitCtx.settled = true;
        if (isPushPartialError(err)) {
          if (err.sentCount > submitCtx.committedCount) {
            const { resolvedUser, primaryTag } = resolveCommitMeta();
            const isFirstChunk = submitCtx.committedCount === 0;
            const sentSource =
              Array.isArray(err.sentLines) && err.sentLines.length >= err.sentCount
                ? err.sentLines
                : submitCtx.chunks;
            const sentChunks = sentSource.slice(submitCtx.committedCount, err.sentCount);
            submitCtx.committedCount = err.sentCount;
            if (sentChunks.length > 0) {
              onPushCommittedRef.current({
                articleKey: submitArticleKey,
                board: submitBoard,
                articleId: submitArticleId,
                chunks: sentChunks,
                primaryTag: isFirstChunk ? primaryTag : '→',
                userId: resolvedUser,
                isNest: false,
              });
            }
          }
          if (
            !mountedRef.current ||
            activeArticleKeyRef.current !== submitArticleKey ||
            activeDraftKeyRef.current !== submitDraftKey
          ) {
            const expected = submitCtx.flushedDraft ?? content;
            const currentStored = readPushDraft(submitDraftKey).trim();
            if (currentStored === expected || (submitCtx.flushedDraft === undefined && currentStored === '')) {
              writePushDraft(submitDraftKey, err.remainingText);
              notifySettledPushDraft(submitDraftKey, expected, err.remainingText);
            }
            return;
          }
          writePushDraft(submitDraftKey, err.remainingText);
          updatePushText(err.remainingText);
          const nextCaret = err.remainingText.length;
          pendingCaretRef.current = nextCaret;
          lastSelectionRef.current = { start: nextCaret, end: nextCaret };
          setIsComposerFocused(true);
          showPushFeedback(err.cancelled ? 'ok' : 'err', err.message, 8000);
        } else {
          if (
            !mountedRef.current ||
            activeArticleKeyRef.current !== submitArticleKey ||
            activeDraftKeyRef.current !== submitDraftKey
          ) {
            if (!isNestMode && submitCtx.sentCount > submitCtx.committedCount) {
              const { resolvedUser, primaryTag } = resolveCommitMeta();
              const isFirstChunk = submitCtx.committedCount === 0;
              const sentChunks = submitCtx.chunks.slice(
                submitCtx.committedCount,
                submitCtx.sentCount,
              );
              submitCtx.committedCount = submitCtx.sentCount;
              if (sentChunks.length > 0) {
                onPushCommittedRef.current({
                  articleKey: submitArticleKey,
                  board: submitBoard,
                  articleId: submitArticleId,
                  chunks: sentChunks,
                  primaryTag: isFirstChunk ? primaryTag : '→',
                  userId: resolvedUser,
                  isNest: false,
                });
              }
            }
            const remaining =
              !isNestMode && submitCtx.sentCount > 0
                ? submitCtx.chunks.slice(submitCtx.sentCount).join('\n')
                : content;
            const expected = submitCtx.flushedDraft ?? content;
            const currentStored = readPushDraft(submitDraftKey).trim();
            if (currentStored === expected || (submitCtx.flushedDraft === undefined && currentStored === '')) {
              writePushDraft(submitDraftKey, remaining);
              notifySettledPushDraft(submitDraftKey, expected, remaining);
            }
            return;
          }
          showPushFeedback(
            'err',
            err instanceof Error
              ? err.message
              : isNestMode
                ? '留言失敗，請稍後重試'
                : '推文失敗，請稍後重試',
            6000,
          );
        }
      } finally {
        if (pendingPushRef.current === submitCtx) {
          pendingPushRef.current = null;
        }
        if (pushAbortRef.current === controller) {
          pushAbortRef.current = null;
          pushingRef.current = false;
          onPushingChangeRef.current?.(false);
          if (mountedRef.current && activeArticleKeyRef.current === submitArticleKey) {
            setPushing(false);
            setPushProgress(null);
            if (activeDraftKeyRef.current !== submitDraftKey) {
              updatePushText(readPushDraft(activeDraftKeyRef.current));
              lastSelectionRef.current = null;
              pendingCaretRef.current = null;
            }
          }
        }
      }
    };

    const handlePushSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      await submitComment();
    };

    return (
      <div className="@container/reader pb-safe-nav border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 pt-2 backdrop-blur-md">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          data-testid="quick-push-image-input"
          disabled={pushing || uploadingImage || demoMode}
          onChange={handleImageFileChange}
          className="hidden"
        />

        {pushing && (
          <div
            role="status"
            data-testid="quick-push-progress"
            className={`mb-2 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              !bbs.isAuthenticated || pushProgress?.phase === 'cooldown'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
            }`}
          >
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="min-w-0 flex-1">
              {!bbs.isAuthenticated
                ? '等待自動重連 PTT…'
                : isNestMode
                  ? '送出留言中…'
                  : pushProgress?.phase === 'cooldown'
                    ? `等待看板冷卻 ${pushProgress.cooldownRemainingSec ?? 0} 秒後繼續（第 ${pushProgress.sent + 1}/${pushProgress.total} 則）`
                    : pushProgress && pushProgress.total > 1
                      ? `正在送出第 ${pushProgress.current}/${pushProgress.total} 則推文…`
                      : '送出推文中…'}
            </span>
            {bbs.isAuthenticated &&
              !isNestMode &&
              pushProgress &&
              (pushProgress.phase === 'cooldown' ||
                (pushProgress.phase === 'sending' && pushProgress.total > 1)) && (
                <button
                  type="button"
                  data-testid="quick-push-cancel-remaining-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleCancelRemainingPush}
                  className={`ml-auto inline-flex min-h-[1.75rem] shrink-0 items-center rounded-md border px-2 py-0.5 text-xs font-semibold transition active:scale-95 ${
                    pushProgress.phase === 'cooldown'
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  }`}
                >
                  取消剩餘
                </button>
              )}
          </div>
        )}

        {!pushing && pushFeedback && (
          <div
            role={pushFeedback.kind === 'err' ? 'alert' : 'status'}
            data-testid="quick-push-feedback"
            className={`mb-2 flex items-center justify-between gap-2 rounded-lg pl-2.5 pr-1 py-1 text-xs ${
              pushFeedback.kind === 'ok'
                ? 'bg-emerald-500/15 text-emerald-300'
                : pushFeedback.kind === 'info'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            <span>{pushFeedback.text}</span>
            <button
              type="button"
              aria-label="關閉推文通知"
              onClick={() => {
                clearFeedbackTimer();
                setPushFeedback(null);
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition hover:bg-black/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!demoMode && !pushing && shortenableUrls.length > 0 && (
          <div className={`mx-auto mb-2 flex ${readerWidthClass} items-center`}>
            <button
              type="button"
              data-testid="quick-push-shorten-pill"
              disabled={pushing || shorteningUrls}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleShortenPushUrls()}
              className="inline-flex min-h-[2rem] items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 text-xs font-semibold text-[var(--accent-strong)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
            >
              {shorteningUrls ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <Link2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {shorteningUrls
                  ? '縮短網址中…'
                  : shortenableUrls.length > 1
                    ? `縮短 ${shortenableUrls.length} 個長網址`
                    : '偵測到長網址 · 一鍵縮短'}
              </span>
            </button>
          </div>
        )}

        <div
          className={`mx-auto flex ${readerWidthClass} ${
            preferCompactDock ? 'gap-1.5' : 'gap-1.5 @[30rem]/reader:gap-2'
          } ${
            expanded && !mobileIdle
              ? 'items-end'
              : expanded
                ? preferCompactDock
                  ? 'items-center'
                  : 'items-center @[30rem]/reader:items-end'
                : 'items-center'
          }`}
        >
          {/* Desktop Quick Jump Utilities (shown only when Reader container is wide enough and not in single-pane compact dock) */}
          <div
            data-testid="reader-desktop-jump-actions"
            className={
              preferCompactDock
                ? 'hidden'
                : 'hidden shrink-0 items-center gap-1 @[30rem]/reader:flex'
            }
          >
            <button
              type="button"
              onClick={onScrollTop}
              title="回到頂部"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onScrollToPushes}
              title="跳至推文區 (g)"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onScrollToLatest}
              title="跳至最底最新推文"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowDownToLine className="h-4 w-4" />
            </button>
          </div>

          {demoMode ? (
            <div
              className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs ${
                preferCompactDock ? '' : '@[30rem]/reader:rounded-xl @[30rem]/reader:bg-[var(--bg-app)]'
              }`}
            >
              <span className="truncate text-[var(--text-secondary)]">
                {preferCompactDock ? (
                  '試用版 · 推文請下載'
                ) : (
                  <>
                    <span className="@[30rem]/reader:hidden">試用版 · 推文請下載</span>
                    <span className="hidden @[30rem]/reader:inline">
                      網頁試用版僅供純瀏覽；推文與互動請下載 App
                    </span>
                  </>
                )}
              </span>
              <a
                href={DEMO_APP_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={`shrink-0 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[0.6875rem] font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 ${
                  preferCompactDock ? '' : '@[30rem]/reader:rounded-lg'
                }`}
              >
                下載 App
              </a>
            </div>
          ) : (
            /* Unified 1-row idle -> 2-row spacious expanding composer (never unmounts textarea on expand) */
            <form
              onSubmit={handlePushSubmit}
              onFocusCapture={() => setIsComposerFocused(true)}
              onBlurCapture={(e) => {
                const nextTarget = e.relatedTarget as Node | null;
                if (!nextTarget || !e.currentTarget.contains(nextTarget)) {
                  setIsComposerFocused(false);
                }
              }}
              data-testid={isNestMode ? 'nest-comment-form' : 'quick-push-form'}
              data-expanded={expanded ? 'true' : 'false'}
              className={
                expanded && !mobileIdle
                  ? 'flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1.5 @[30rem]/reader:gap-x-2'
                  : expanded
                    ? preferCompactDock
                      ? 'flex min-w-0 flex-1 flex-nowrap items-center gap-1.5'
                      : 'flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 @[30rem]/reader:flex-wrap @[30rem]/reader:gap-x-2 @[30rem]/reader:gap-y-1.5'
                    : 'flex min-w-0 flex-1 flex-nowrap items-center gap-1.5'
              }
            >
              {/* Toolbar Left: [推|噓|→] (legacy) + expanded media tools (Upload Image & Shorten URL) */}
              <div
                className={
                  expanded && !mobileIdle
                    ? 'order-2 flex shrink-0 items-center gap-1 @[30rem]/reader:gap-1.5'
                    : expanded
                      ? preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-1.5 @[30rem]/reader:order-2 @[30rem]/reader:flex'
                      : preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-1.5 @[30rem]/reader:order-1 @[30rem]/reader:flex'
                }
              >
                {!isNestMode && (
                  <div
                    data-testid="legacy-push-type-selector"
                    className="flex shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5 text-xs font-bold"
                  >
                    {(pushColorStyle === 'classic'
                      ? ([
                          {
                            id: 'push',
                            label: '推',
                            activeCls:
                              'segment-active bg-[var(--bg-segment-active)] text-[var(--ansi-hl)] ring-1 ring-inset ring-[var(--border-strong)] shadow-xs',
                            inactiveCls: 'text-[var(--ansi-hl)] opacity-75 hover:opacity-100',
                          },
                          {
                            id: 'boo',
                            label: '噓',
                            activeCls:
                              'segment-active bg-[var(--bg-segment-active)] text-[var(--ansi-f1-hl)] ring-1 ring-inset ring-[var(--border-strong)] shadow-xs',
                            inactiveCls: 'text-[var(--ansi-f1-hl)] opacity-75 hover:opacity-100',
                          },
                          {
                            id: 'arrow',
                            label: '→',
                            activeCls:
                              'segment-active bg-[var(--bg-segment-active)] text-[var(--ansi-f1-hl)] ring-1 ring-inset ring-[var(--border-strong)] shadow-xs',
                            inactiveCls: 'text-[var(--ansi-f1-hl)] opacity-75 hover:opacity-100',
                          },
                        ] as const)
                      : ([
                          {
                            id: 'push',
                            label: '推',
                            activeCls: 'bg-emerald-500 text-[var(--accent-fg)]',
                            inactiveCls: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          },
                          {
                            id: 'boo',
                            label: '噓',
                            activeCls: 'bg-rose-600 text-white',
                            inactiveCls: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          },
                          {
                            id: 'arrow',
                            label: '→',
                            activeCls: 'bg-slate-500 text-white',
                            inactiveCls: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          },
                        ] as const)
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setPushType(opt.id)}
                        className={`min-h-[2rem] min-w-[1.8125rem] rounded-lg px-1.5 py-1 transition @[30rem]/reader:min-w-[2rem] @[30rem]/reader:px-2 ${
                          pushType === opt.id ? opt.activeCls : opt.inactiveCls
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}

                {expanded && (
                  <>
                    <button
                      type="button"
                      data-testid="quick-push-upload-btn"
                      aria-label="上傳圖片"
                      title="上傳圖片"
                      disabled={pushing || uploadingImage || demoMode}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (pushInputRef.current) {
                          captureSelection(pushInputRef.current);
                        }
                        imageInputRef.current?.click();
                      }}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-45"
                    >
                      {uploadingImage ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
                      ) : (
                        <ImagePlus className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      data-testid="quick-push-shorten-btn"
                      aria-label="縮網址"
                      title="縮短輸入框中的長網址"
                      disabled={pushing || shorteningUrls || demoMode}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleShortenPushUrls()}
                      className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border bg-[var(--bg-app)] transition active:scale-95 disabled:opacity-45 ${
                        shortenableUrls.length > 0
                          ? 'border-emerald-500/50 text-emerald-400 hover:border-emerald-400'
                          : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {shorteningUrls ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
                      ) : (
                        <Link2 className="h-4 w-4" />
                      )}
                      {!shorteningUrls && shortenableUrls.length > 0 && (
                        <span
                          data-testid="quick-push-shorten-badge"
                          aria-hidden="true"
                          className="absolute -right-1 -top-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono-num text-[0.625rem] font-bold leading-none text-[var(--accent-fg)]"
                        >
                          {shortenableUrls.length}
                        </span>
                      )}
                    </button>
                  </>
                )}
              </div>

              {/* Stable Full-Width Auto-Expanding Textarea */}
              <div
                className={
                  mobileIdle
                    ? expanded && !preferCompactDock
                      ? 'relative order-2 min-w-0 flex-1 @[30rem]/reader:order-1 @[30rem]/reader:w-full @[30rem]/reader:flex-none'
                      : 'relative order-2 min-w-0 flex-1'
                    : 'relative order-1 w-full'
                }
              >
                {mobileIdle && (
                  <MessageSquare
                    aria-hidden="true"
                    className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--accent-strong)] ${
                      preferCompactDock ? '' : '@[30rem]/reader:hidden'
                    }`}
                  />
                )}
                <textarea
                  ref={pushInputRef}
                  data-testid={isNestMode ? 'nest-comment-input' : 'quick-push-input'}
                  aria-label={isNestMode ? '輸入留言內容' : '輸入推文內容'}
                  rows={1}
                  readOnly={pushing}
                  value={pushText}
                  onChange={(e) => {
                    updatePushText(e.target.value);
                    captureSelection(e.target);
                  }}
                  onSelect={(e) => captureSelection(e.currentTarget)}
                  onKeyUp={(e) => captureSelection(e.currentTarget)}
                  onClick={(e) => captureSelection(e.currentTarget)}
                  onPaste={handleInputPaste}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (isNestMode) {
                      if (e.metaKey || e.ctrlKey) {
                        e.preventDefault();
                        if (
                          !pushing &&
                          !uploadingImage &&
                          !shorteningUrls &&
                          !isNestOverLimit &&
                          (!isSignedIn || pushTextRef.current.trim())
                        ) {
                          void submitComment();
                        }
                      }
                      return;
                    }
                    if (e.metaKey || e.ctrlKey) {
                      e.preventDefault();
                      if (
                        !pushing &&
                        !uploadingImage &&
                        !shorteningUrls &&
                        (!isSignedIn || pushTextRef.current.trim())
                      ) {
                        void submitComment();
                      }
                      return;
                    }
                    const isTouchPrimary =
                      typeof window !== 'undefined' &&
                      typeof window.matchMedia === 'function' &&
                      window.matchMedia('(pointer: coarse)').matches;
                    if (!e.shiftKey && !isTouchPrimary) {
                      e.preventDefault();
                      if (
                        !pushing &&
                        !uploadingImage &&
                        !shorteningUrls &&
                        (!isSignedIn || pushTextRef.current.trim())
                      ) {
                        void submitComment();
                      }
                    }
                  }}
                  placeholder={
                    isNestMode
                      ? accountState === 'connected' && displayUser
                        ? `以 ${displayUser} 留言（Enter 換行，Cmd/Ctrl+Enter 送出）...`
                        : accountState === 'reconnecting'
                          ? '自動重連中，可先輸入留言…'
                          : accountState === 'offline_ready'
                            ? displayUser
                              ? `以 ${displayUser} 留言...`
                              : '輸入留言...'
                            : '輸入留言...'
                      : accountState === 'connected' && displayUser
                        ? `以 ${displayUser} 推文...`
                        : accountState === 'reconnecting'
                          ? '自動重連中，可先輸入推文…'
                          : accountState === 'offline_ready'
                            ? displayUser
                              ? `以 ${displayUser} 推文...`
                              : '輸入推文...'
                            : '輸入推文...'
                  }
                  className={`block w-full resize-none border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ${
                    mobileIdle
                      ? preferCompactDock
                        ? 'h-9 overflow-hidden whitespace-nowrap rounded-full bg-[var(--bg-elevated)] py-0 pl-9 pr-3 text-[0.9375rem] leading-[calc(2.25rem-2px)] placeholder:truncate'
                        : `h-9 overflow-hidden whitespace-nowrap rounded-full bg-[var(--bg-elevated)] py-0 pl-9 pr-3 text-[0.9375rem] leading-[calc(2.25rem-2px)] placeholder:truncate @[30rem]/reader:rounded-xl @[30rem]/reader:bg-[var(--bg-app)] @[30rem]/reader:px-3 @[30rem]/reader:text-sm ${
                            expanded
                              ? '@[30rem]/reader:h-auto @[30rem]/reader:max-h-28 @[30rem]/reader:overflow-y-auto @[30rem]/reader:whitespace-normal @[30rem]/reader:py-2 @[30rem]/reader:leading-snug'
                              : ''
                          }`
                      : `max-h-28 overflow-y-auto rounded-xl bg-[var(--bg-app)] py-2 pl-3 text-[0.9375rem] leading-snug ${
                          preferCompactDock ? '' : '@[30rem]/reader:text-sm'
                        } ${
                          !pushing && (pushText.length > 0 || isComposerFocused)
                            ? preferCompactDock || pushText.length > 0
                              ? 'pr-9'
                              : 'pr-9 @[30rem]/reader:pr-3'
                            : 'pr-3'
                        }`
                  }`}
                />
                {!mobileIdle && pushText.length > 0 && !pushing && (
                  <button
                    type="button"
                    data-testid="quick-push-clear-btn"
                    aria-label={isNestMode ? '清空留言文字' : '清空推文文字'}
                    title="清空文字"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      updatePushText('');
                      writePushDraft(draftKey, '');
                      lastSelectionRef.current = null;
                      pendingCaretRef.current = 0;
                      pushInputRef.current?.focus();
                    }}
                    className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
                {!mobileIdle && isComposerFocused && !pushing && !pushText && (
                  <button
                    type="button"
                    data-testid="quick-push-collapse-btn"
                    aria-label="收合推文輸入框"
                    title="收合"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      pushInputRef.current?.blur();
                      setIsComposerFocused(false);
                    }}
                    className={`absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 ${
                      preferCompactDock ? '' : '@[30rem]/reader:hidden'
                    }`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Toolbar Right: Crisp Counter + Send */}
              <div
                className={
                  expanded && !mobileIdle
                    ? 'order-3 ml-auto flex min-w-0 shrink-0 items-center gap-1.5 @[30rem]/reader:gap-2'
                    : expanded
                      ? preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-2 @[30rem]/reader:order-3 @[30rem]/reader:ml-auto @[30rem]/reader:flex'
                      : preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-1.5 @[30rem]/reader:order-3 @[30rem]/reader:flex'
                }
              >
                {isNestMode ? (
                  <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap @[30rem]/reader:gap-1.5">
                    <span
                      data-testid="nest-row-counter"
                      className={`font-mono-num text-[0.625rem] tracking-tight @[30rem]/reader:text-[0.6875rem] @[30rem]/reader:tracking-normal ${
                        nestWrap?.truncated && nestRawBytes <= NEST_COMMENT_MAX_BYTES
                          ? 'font-bold text-rose-400'
                          : isNestOverLimit
                            ? 'font-bold text-rose-400'
                            : (nestWrap?.rowCount ?? 0) >= NEST_COMMENT_MAX_ROWS - 2
                              ? 'font-semibold text-amber-400'
                              : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {nestWrap?.rowCount ?? 0}/{NEST_COMMENT_MAX_ROWS} 行
                    </span>
                    <span
                      data-testid="nest-byte-counter"
                      className={`font-mono-num text-[0.625rem] tracking-tight @[30rem]/reader:text-[0.6875rem] @[30rem]/reader:tracking-normal ${
                        nestRawBytes > NEST_COMMENT_MAX_BYTES
                          ? 'font-bold text-rose-400'
                          : nestRawBytes >= NEST_COMMENT_MAX_BYTES - 100
                            ? 'font-semibold text-amber-400'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {nestRawBytes}/{NEST_COMMENT_MAX_BYTES} B
                    </span>
                    {isNestOverLimit && (
                      <span
                        data-testid="nest-limit-warning"
                        role="alert"
                        className="text-[0.625rem] font-bold text-rose-400 @[30rem]/reader:text-[0.6875rem]"
                      >
                        超出上限
                      </span>
                    )}
                  </span>
                ) : expanded ? (
                  <span
                    data-testid="quick-push-counter"
                    className={`whitespace-nowrap font-mono-num text-[0.625rem] tracking-tight @[30rem]/reader:text-[0.6875rem] @[30rem]/reader:tracking-normal ${
                      splitLineCount > CLASSIC_PUSH_MAX_LINES
                        ? 'font-semibold text-amber-400'
                        : splitLineCount > 1
                          ? 'font-semibold text-[var(--accent-strong)]'
                          : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {pushProgress ? (
                      pushProgress.phase === 'cooldown' ? (
                        `冷卻 ${pushProgress.cooldownRemainingSec ?? 0}s`
                      ) : (
                        `${pushProgress.current}/${pushProgress.total}`
                      )
                    ) : splitLineCount > 1 ? (
                      <>
                        <span className={preferCompactDock ? 'sr-only' : 'sr-only @[30rem]/reader:not-sr-only'}>
                          共{' '}
                        </span>
                        {splitLineCount}
                        <span className={preferCompactDock ? 'sr-only' : 'sr-only @[30rem]/reader:not-sr-only'}>
                          {' '}
                        </span>
                        則
                        <span className={preferCompactDock ? 'sr-only' : 'sr-only @[30rem]/reader:not-sr-only'}>
                          {' '}
                        </span>
                        ·
                        <span className={preferCompactDock ? 'sr-only' : 'sr-only @[30rem]/reader:not-sr-only'}>
                          {' 末行 '}
                        </span>
                        {lastLineBytes}/{byteLimit}B
                      </>
                    ) : (
                      `${lastLineBytes}/${byteLimit}B`
                    )}
                  </span>
                ) : null}

                <button
                  type="submit"
                  data-testid={isNestMode ? 'nest-comment-submit' : 'quick-push-submit'}
                  aria-label={isNestMode ? '送出留言' : '送出推文'}
                  disabled={
                    pushing ||
                    uploadingImage ||
                    shorteningUrls ||
                    isNestOverLimit ||
                    (isSignedIn && !pushText.trim())
                  }
                  className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-2.5 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-45 @[30rem]/reader:px-3"
                >
                  {pushing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span
                    className={
                      expanded
                        ? 'inline'
                        : preferCompactDock
                          ? 'hidden'
                          : 'hidden @[38rem]/reader:inline'
                    }
                  >
                    {pushing ? (!bbs.isAuthenticated ? '重連中' : '送出中') : '送出'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* Compact Thumb Action Cluster (Refresh / Smart Jump / More) when composer is idle */}
          {showMobileDock && (
            <div
              data-testid="reader-mobile-bottom-actions"
              data-dock-side={readerDockSide}
              className={`flex shrink-0 items-center gap-0.5 ${
                preferCompactDock ? '' : '@[30rem]/reader:hidden'
              } ${getReaderMobileDockClusterClass(readerDockSide)}`}
            >
              {onMobileRefresh && (
                <button
                  type="button"
                  data-testid="reader-bottom-refresh"
                  onClick={onMobileRefresh}
                  title="重新整理推文"
                  aria-label="重新整理推文"
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${
                      mobileRefreshLoading ? 'animate-spin text-[var(--accent-strong)]' : ''
                    }`}
                  />
                </button>
              )}
              {mobileJump && (
                <button
                  type="button"
                  data-testid="reader-bottom-jump"
                  onClick={
                    mobileJump.kind === 'top'
                      ? onScrollTop
                      : mobileJump.kind === 'pushes'
                        ? onScrollToPushes
                        : onScrollToLatest
                  }
                  title={mobileJump.label}
                  aria-label={mobileJump.label}
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {mobileJump.kind === 'top' ? (
                    <ArrowUp className="h-4 w-4" />
                  ) : mobileJump.kind === 'pushes' ? (
                    <ArrowDown className="h-4 w-4" />
                  ) : (
                    <ArrowDownToLine className="h-4 w-4" />
                  )}
                </button>
              )}
              {onMobileToggleMore && (
                <button
                  type="button"
                  data-testid="reader-bottom-more"
                  onClick={onMobileToggleMore}
                  title="更多功能"
                  aria-label="更多功能"
                  aria-haspopup="dialog"
                  aria-expanded={mobileMoreOpen}
                  className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                    mobileMoreOpen
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <MoreHorizontal className="h-4.5 w-4.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }),
);

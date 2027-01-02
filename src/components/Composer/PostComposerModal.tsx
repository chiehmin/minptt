import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Download,
  ImagePlus,
  Link2,
  Loader2,
  LogIn,
  Pencil,
  PenSquare,
  RefreshCw,
  Reply,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { extractShortenableUrls } from '../../../shared/mediaTools';
import { shortenUrlsInText, uploadImageFile } from '../../api/mediaTools';
import { fetchArticleDetail } from '../../api/pttApi';
import { isAnonymousRequiredError, isEditPartialError, pttBbsSession } from '../../backend';
import { aidToArticleId, articleIdToAid, getBig5ByteLength } from '../../../shared/aid';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { ToggleSwitch } from '../UI/ToggleSwitch';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { extractEditableBody } from '../../lib/articleEditUtils';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { mergeShortenedUrlsIntoLiveText } from '../../lib/urlReplacements';
import { useKeyboardOpen } from '../../lib/keyboardInset';
import {
  DEMO_APP_DOWNLOAD_URL,
  DEMO_READONLY_NOTICE,
  isDemoMode,
} from '../../lib/demoMode';
import {
  appendPostSignature,
  getCachedDeviceSignatureLine,
  resolveDeviceSignatureLine,
  SIGNATURE_SEPARATOR,
} from '../../lib/deviceSignature';
import { useAppSettings } from '../../store/useAppStore';

export type PostComposerTarget =
  | { kind: 'post'; board: string }
  | { kind: 'reply'; board: string; aid: string; originalTitle: string }
  | {
      kind: 'edit';
      board: string;
      aid: string;
      articleId: string;
      originalTitle: string;
      originalBody?: string;
    };

export interface PublishedArticleInfo {
  board: string;
  title: string;
  author: string;
  body?: string;
  aid?: string;
  articleId?: string;
}

export interface EditedArticleInfo {
  board: string;
  articleId: string;
  aid: string;
  title: string;
  titleChanged: boolean;
  body?: string;
  bodyChanged: boolean;
}

interface PostComposerModalProps {
  target: PostComposerTarget | null;
  onClose: () => void;
  onOpenLogin: () => void;
  onPublished: (info: PublishedArticleInfo) => void;
  onEdited?: (info: EditedArticleInfo) => void;
}

const QUICK_CATEGORIES = ['閒聊', '討論', '問題', '心得', '情報', '新聞', '分享'];

export { extractEditableBody as extractEditableArticleBody } from '../../lib/articleEditUtils';

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

interface DraftPayload {
  category: string;
  title?: string;
  body?: string;
  quoteOriginal: boolean;
}

function normalizeDraftOwner(username?: string | null): string {
  return (username || '').trim().toLowerCase() || 'guest';
}

function getDraftKey(target: PostComposerTarget, username?: string | null): string {
  const owner = normalizeDraftOwner(username);
  if (target.kind === 'edit') {
    return `minptt_draft_${owner}_edit_${target.board.toLowerCase()}_${target.aid}`;
  }
  return target.kind === 'reply'
    ? `minptt_draft_${owner}_reply_${target.board.toLowerCase()}_${target.aid}`
    : `minptt_draft_${owner}_post_${target.board.toLowerCase()}`;
}

export function PostComposerModal({
  target,
  onClose,
  onOpenLogin,
  onPublished,
  onEdited,
}: PostComposerModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, Boolean(target));
  const bbs = useBbsSessionSelector((s) => ({
    accountState: resolveBbsAccountState(s),
    isAuthenticated: s.isAuthenticated,
    username: s.username,
    savedUsername: s.savedUsername,
    effectiveUsername: s.effectiveUsername,
  }));
  const settings = useAppSettings();
  const keyboardOpen = useKeyboardOpen();
  const accountState = bbs.accountState;
  const draftOwner = normalizeDraftOwner(
    bbs.isAuthenticated
      ? bbs.username
      : accountState === 'logged_out'
        ? null
        : bbs.savedUsername,
  );
  const [hydratedDraftKey, setHydratedDraftKey] = useState('');
  const [hydratedTargetKey, setHydratedTargetKey] = useState('');
  const [draftHydrationSeq, setDraftHydrationSeq] = useState(0);
  const [category, setCategory] = useState('閒聊');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [quoteOriginal, setQuoteOriginal] = useState(false);
  const [signatureLine, setSignatureLine] = useState(() => getCachedDeviceSignatureLine());
  const [includeSignature, setIncludeSignature] = useState(() => settings.appendPostSignature);
  const [loadedOriginalBody, setLoadedOriginalBody] = useState('');
  const [bodyReady, setBodyReady] = useState(true);
  const [loadingBody, setLoadingBody] = useState(false);
  const [bodyLoadError, setBodyLoadError] = useState<string | null>(null);
  const [bodyRetryTick, setBodyRetryTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [anonymousPromptPending, setAnonymousPromptPending] = useState(false);
  const [confirmCloseDraft, setConfirmCloseDraft] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [shorteningUrls, setShorteningUrls] = useState(false);
  const [mediaFeedback, setMediaFeedback] = useState<{
    kind: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const isEdit = target?.kind === 'edit';
  const isReply = target?.kind === 'reply';
  const editBoard = target?.kind === 'edit' ? target.board : '';
  const editArticleId = target?.kind === 'edit' ? target.articleId : '';
  const editOriginalBody = target?.kind === 'edit' ? target.originalBody : undefined;

  const targetIdentityKey = useMemo(() => {
    if (!target) return '';
    if (target.kind === 'edit') {
      return `edit:${target.board}:${target.aid}:${target.articleId}`;
    }
    if (target.kind === 'reply') {
      return `reply:${target.board}:${target.aid}:${target.originalTitle}`;
    }
    return `post:${target.board}`;
  }, [target]);

  const defaultReplyTitle = useMemo(() => {
    if (!target || target.kind !== 'reply') return '';
    return /^Re:/i.test(target.originalTitle)
      ? target.originalTitle
      : `Re: ${target.originalTitle}`;
  }, [target]);

  const skipFlushOnUnmountRef = useRef(false);
  const restoredEditDraftBodyRef = useRef(false);
  const hydratedDraftKeyRef = useRef('');
  const hydratedDraftOwnerRef = useRef('');
  const hydratedTargetKeyRef = useRef('');
  const migratedDraftKeyRef = useRef<{ from: string; to: string } | null>(null);
  if (migratedDraftKeyRef.current && migratedDraftKeyRef.current.to === hydratedDraftKey) {
    migratedDraftKeyRef.current = null;
  }
  const bodyReadyRef = useRef(bodyReady);
  bodyReadyRef.current = bodyReady;
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const mediaFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaOpGenRef = useRef(0);
  const mediaAbortRef = useRef<AbortController | null>(null);
  const mediaBusyRef = useRef(false);
  const submittingRef = useRef(false);
  const submitSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const targetRef = useRef<PostComposerTarget | null>(target);
  targetRef.current = target;
  const flushDraftRef = useRef<() => void>(() => {});
  const flushDraftToKeyRef = useRef<
    (key: string, opts?: { preserveUnchangedRestoredBody?: boolean }) => boolean
  >(() => false);
  const hasDraftContentRef = useRef(false);

  const abortActiveMediaOp = useCallback(() => {
    mediaOpGenRef.current += 1;
    mediaBusyRef.current = false;
    if (mediaAbortRef.current) {
      mediaAbortRef.current.abort();
      mediaAbortRef.current = null;
    }
  }, []);

  const clearMediaFeedback = useCallback(() => {
    if (mediaFeedbackTimerRef.current !== null) {
      clearTimeout(mediaFeedbackTimerRef.current);
      mediaFeedbackTimerRef.current = null;
    }
    setMediaFeedback(null);
  }, []);

  const showMediaFeedback = useCallback(
    (kind: 'success' | 'info' | 'error', message: string, autoClearMs?: number) => {
      if (mediaFeedbackTimerRef.current !== null) {
        clearTimeout(mediaFeedbackTimerRef.current);
        mediaFeedbackTimerRef.current = null;
      }
      setMediaFeedback({ kind, message });
      if (autoClearMs && autoClearMs > 0) {
        mediaFeedbackTimerRef.current = setTimeout(() => {
          mediaFeedbackTimerRef.current = null;
          setMediaFeedback(null);
        }, autoClearMs);
      }
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveMediaOp();
      if (mediaFeedbackTimerRef.current !== null) {
        clearTimeout(mediaFeedbackTimerRef.current);
        mediaFeedbackTimerRef.current = null;
      }
    };
  }, [abortActiveMediaOp]);

  const insertTextAtCursor = useCallback((snippet: string) => {
    const trimmed = snippet.trim();
    if (!trimmed) return;
    const el = bodyTextareaRef.current;
    const currentBody = bodyRef.current;
    const rawStart =
      el && typeof el.selectionStart === 'number' ? el.selectionStart : currentBody.length;
    const rawEnd = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : rawStart;
    const start = Math.max(0, Math.min(rawStart, currentBody.length));
    const end = Math.max(start, Math.min(rawEnd, currentBody.length));
    const before = currentBody.slice(0, start);
    const after = currentBody.slice(end);
    const prefix = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
    const suffix = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
    const nextBody = `${before}${prefix}${trimmed}${suffix}${after}`;
    const nextCaret = start + prefix.length + trimmed.length;

    skipFlushOnUnmountRef.current = false;
    bodyRef.current = nextBody;
    setBody(nextBody);

    const restoreCursor = () => {
      const textarea = bodyTextareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(nextCaret, nextCaret);
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restoreCursor);
    } else {
      restoreCursor();
    }
  }, []);

  const shortenableUrls = useMemo(() => extractShortenableUrls(body), [body]);
  const shortenableCount = shortenableUrls.length;

  // Restore saved draft before paint whenever composer opens for a new target or switches signed-in account owner
  useLayoutEffect(() => {
    const activeTarget = targetRef.current;
    if (!activeTarget || !targetIdentityKey) {
      abortActiveMediaOp();
      hydratedDraftKeyRef.current = '';
      hydratedDraftOwnerRef.current = '';
      hydratedTargetKeyRef.current = '';
      migratedDraftKeyRef.current = null;
      setHydratedDraftKey('');
      setHydratedTargetKey('');
      return;
    }
    const draftKey = getDraftKey(activeTarget, draftOwner);
    const prevTargetKey = hydratedTargetKeyRef.current;
    const prevOwner = hydratedDraftOwnerRef.current;
    const prevKey = hydratedDraftKeyRef.current;

    if (prevTargetKey === targetIdentityKey && prevOwner) {
      if (prevOwner === draftOwner) {
        return;
      }
      // Passive disconnect (user -> guest): flush to the original owner's key and stay anchored
      // so trailing edits within the debounce window are never lost or leaked into guest storage.
      if (prevOwner !== 'guest' && draftOwner === 'guest') {
        flushDraftRef.current();
        return;
      }
      // Inline login (guest -> user): migrate any in-memory guest draft into the new user's key
      // and keep the composer state intact without stranding or resetting the user's typing.
      if (prevOwner === 'guest' && draftOwner !== 'guest') {
        const hasPendingRestoredEditBody =
          activeTarget.kind === 'edit' && !bodyReadyRef.current && restoredEditDraftBodyRef.current;
        if (hasDraftContentRef.current || hasPendingRestoredEditBody) {
          const saved = flushDraftToKeyRef.current(draftKey, {
            preserveUnchangedRestoredBody: hasPendingRestoredEditBody,
          });
          if (saved && prevKey && prevKey !== draftKey) {
            try {
              window.localStorage.removeItem(prevKey);
            } catch {
              // ignore storage errors
            }
          }
          if (prevKey && prevKey !== draftKey) {
            migratedDraftKeyRef.current = { from: prevKey, to: draftKey };
          }
          hydratedDraftKeyRef.current = draftKey;
          hydratedDraftOwnerRef.current = draftOwner;
          setHydratedDraftKey(draftKey);
          return;
        }
      }
      // Switching between two different signed-in accounts: flush previous owner's draft to its
      // own key before clearing state and re-hydrating the new owner.
      if (prevOwner !== 'guest' && draftOwner !== 'guest') {
        flushDraftRef.current();
        setDraftHydrationSeq((n) => n + 1);
      } else if (
        prevOwner === 'guest' &&
        draftOwner !== 'guest' &&
        activeTarget.kind === 'edit' &&
        activeTarget.originalBody === undefined
      ) {
        setDraftHydrationSeq((n) => n + 1);
      }
    }

    skipFlushOnUnmountRef.current = false;
    restoredEditDraftBodyRef.current = false;
    abortActiveMediaOp();
    setUploadingImage(false);
    setShorteningUrls(false);
    clearMediaFeedback();
    setError(null);
    setAnonymousPromptPending(false);
    submitSeqRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
    setConfirmCloseDraft(false);
    setBodyLoadError(null);
    setBodyRetryTick(0);
    migratedDraftKeyRef.current = null;
    hydratedDraftKeyRef.current = draftKey;
    hydratedDraftOwnerRef.current = draftOwner;
    hydratedTargetKeyRef.current = targetIdentityKey;
    setHydratedDraftKey(draftKey);
    setHydratedTargetKey(targetIdentityKey);

    if (activeTarget.kind === 'edit') {
      const hasInlineBody = activeTarget.originalBody !== undefined;
      const normalizedOrigBody = hasInlineBody
        ? normalizeLineEndings(activeTarget.originalBody!)
        : '';
      setLoadedOriginalBody(normalizedOrigBody);
      setBodyReady(hasInlineBody);
      setLoadingBody(!hasInlineBody);
      setCategory('');
      setQuoteOriginal(false);
      try {
        const raw = window.localStorage.getItem(draftKey);
        if (raw) {
          const draft = JSON.parse(raw) as Partial<DraftPayload>;
          setTitle(typeof draft.title === 'string' ? draft.title : activeTarget.originalTitle);
          if (typeof draft.body === 'string') {
            setBody(normalizeLineEndings(draft.body));
            restoredEditDraftBodyRef.current = true;
          } else {
            setBody(normalizedOrigBody);
          }
          return;
        }
      } catch {
        // ignore corrupted draft
      }
      setTitle(activeTarget.originalTitle);
      setBody(normalizedOrigBody);
      return;
    }

    setLoadedOriginalBody('');
    setBodyReady(true);
    setLoadingBody(false);
    try {
      const raw = window.localStorage.getItem(draftKey);
      if (raw) {
        const draft = JSON.parse(raw) as Partial<DraftPayload>;
        setCategory(typeof draft.category === 'string' ? draft.category : '閒聊');
        setTitle(
          typeof draft.title === 'string'
            ? draft.title
            : activeTarget.kind === 'reply'
              ? defaultReplyTitle
              : '',
        );
        setBody(typeof draft.body === 'string' ? draft.body : '');
        setQuoteOriginal(Boolean(draft.quoteOriginal));
        return;
      }
    } catch {
      // ignore corrupted draft
    }
    setCategory('閒聊');
    setTitle(activeTarget.kind === 'reply' ? defaultReplyTitle : '');
    setBody('');
    setQuoteOriginal(false);
  }, [targetIdentityKey, draftOwner, defaultReplyTitle, clearMediaFeedback, abortActiveMediaOp]);

  // Fetch existing article body when edit mode is opened from ArticleList without originalBody
  useEffect(() => {
    if (!isEdit || editOriginalBody !== undefined || !editBoard || !editArticleId) return;
    const controller = new AbortController();
    setLoadingBody(true);
    setBodyLoadError(null);
    setBodyReady(false);

    void fetchArticleDetail({
      board: editBoard,
      articleId: editArticleId,
      over18: true,
      refresh: true,
      signal: controller.signal,
    })
      .then((detail) => {
        if (controller.signal.aborted) return;
        const extracted = normalizeLineEndings(extractEditableBody(detail.lines));
        setLoadedOriginalBody(extracted);
        if (!restoredEditDraftBodyRef.current) {
          setBody(extracted);
        }
        setBodyReady(true);
        setLoadingBody(false);
        setBodyLoadError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLoadingBody(false);
        setBodyReady(false);
        setBodyLoadError(err instanceof Error ? err.message : '無法載入文章內文');
      });

    return () => {
      controller.abort();
    };
  }, [isEdit, editOriginalBody, editBoard, editArticleId, draftHydrationSeq, bodyRetryTick]);

  // Reset per-post signature toggle whenever composer opens or global setting changes
  useEffect(() => {
    if (!targetIdentityKey || isEdit) return;
    setIncludeSignature(settings.appendPostSignature);
  }, [targetIdentityKey, isEdit, settings.appendPostSignature]);

  // Resolve exact native device signature line when composer opens (post/reply only)
  useEffect(() => {
    if (!targetIdentityKey || isEdit) return;
    let active = true;
    setSignatureLine(getCachedDeviceSignatureLine());
    void resolveDeviceSignatureLine().then((line) => {
      if (active) setSignatureLine(line);
    });
    return () => {
      active = false;
    };
  }, [targetIdentityKey, isEdit]);

  const cleanEditTitle = title.replace(/\r?\n/g, ' ').trim();
  const originalEditTitle =
    target?.kind === 'edit' ? target.originalTitle.replace(/\r?\n/g, ' ').trim() : '';
  const normalizedBody = normalizeLineEndings(body);
  const baselineBody = normalizeLineEndings(loadedOriginalBody);
  const titleChanged = Boolean(isEdit && cleanEditTitle !== originalEditTitle);
  const bodyChanged = Boolean(isEdit && bodyReady && normalizedBody !== baselineBody);

  const hasDraftContent = Boolean(
    target &&
      (target.kind === 'edit'
        ? titleChanged || bodyChanged
        : body.trim().length > 0 ||
          (target.kind === 'post' && title.trim().length > 0) ||
          (target.kind === 'reply' && title.trim() !== defaultReplyTitle.trim())),
  );
  hasDraftContentRef.current = hasDraftContent;

  const resolveEffectiveHydratedKey = useCallback((): string => {
    const migrated = migratedDraftKeyRef.current;
    if (migrated && migrated.from === hydratedDraftKey) {
      return migrated.to;
    }
    return hydratedDraftKey;
  }, [hydratedDraftKey]);

  const flushDraftToKey = useCallback(
    (key: string, opts?: { preserveUnchangedRestoredBody?: boolean }): boolean => {
      if (!target || !key || skipFlushOnUnmountRef.current) return false;
      try {
        if (target.kind === 'edit' && !bodyReady) {
          const hasRestoredBody = restoredEditDraftBodyRef.current;
          if (!titleChanged && !(opts?.preserveUnchangedRestoredBody && hasRestoredBody)) {
            return false;
          }
          let preservedBody: string | undefined;
          const existingRaw = window.localStorage.getItem(hydratedDraftKey || key);
          if (existingRaw) {
            try {
              const existingDraft = JSON.parse(existingRaw) as Partial<DraftPayload>;
              if (typeof existingDraft.body === 'string') {
                preservedBody = existingDraft.body;
              }
            } catch {
              // ignore corrupted draft
            }
          }
          if (preservedBody === undefined && hasRestoredBody) {
            preservedBody = body;
          }
          const payload: DraftPayload = {
            category: '',
            ...(titleChanged ? { title } : {}),
            ...(preservedBody !== undefined ? { body: preservedBody } : {}),
            quoteOriginal: false,
          };
          window.localStorage.setItem(key, JSON.stringify(payload));
          return true;
        }

        if (hasDraftContent) {
          const payload: DraftPayload =
            target.kind === 'edit'
              ? {
                  category: '',
                  ...(titleChanged ? { title } : {}),
                  ...(bodyChanged ? { body } : {}),
                  quoteOriginal: false,
                }
              : { category, title, body, quoteOriginal };
          window.localStorage.setItem(key, JSON.stringify(payload));
          return true;
        }
        window.localStorage.removeItem(key);
        return false;
      } catch {
        // ignore storage quota errors
        return false;
      }
    },
    [
      target,
      hydratedDraftKey,
      hasDraftContent,
      titleChanged,
      bodyChanged,
      bodyReady,
      category,
      title,
      body,
      quoteOriginal,
    ],
  );
  flushDraftToKeyRef.current = flushDraftToKey;

  const flushDraftSync = useCallback(() => {
    if (!target || skipFlushOnUnmountRef.current) return;
    if (hydratedTargetKey !== targetIdentityKey) return;
    const key = resolveEffectiveHydratedKey();
    if (!key) return;
    flushDraftToKey(key);
  }, [target, hydratedTargetKey, targetIdentityKey, resolveEffectiveHydratedKey, flushDraftToKey]);
  flushDraftRef.current = flushDraftSync;

  // Persist draft automatically while typing
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(flushDraftSync, 300);
    return () => clearTimeout(timer);
  }, [target, flushDraftSync]);

  // Ensure any recent typing within 300ms is flushed synchronously if composer unmounts unexpectedly
  useEffect(() => {
    return () => {
      flushDraftRef.current();
    };
  }, []);

  const handleCloseKeepingDraft = useCallback(() => {
    flushDraftSync();
    abortActiveMediaOp();
    setConfirmCloseDraft(false);
    onClose();
  }, [flushDraftSync, abortActiveMediaOp, onClose]);

  const sheetSwipe = useSheetSwipeDismiss({
    enabled: Boolean(target) && !submitting && !keyboardOpen,
    onClose: handleCloseKeepingDraft,
    handleOnly: hasDraftContent,
    canDismiss: () => {
      if (hasDraftContent) {
        flushDraftSync();
        setConfirmCloseDraft(true);
        return false;
      }
      return true;
    },
  });

  // Android Back & Escape close
  useBackHandler(
    Boolean(target),
    () => {
      if (submitting) return;
      if (confirmCloseDraft) {
        setConfirmCloseDraft(false);
      } else {
        handleCloseKeepingDraft();
      }
    },
    BACK_LAYER.MODAL,
  );

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (submitting) return;
      if (confirmCloseDraft) setConfirmCloseDraft(false);
      else handleCloseKeepingDraft();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, submitting, confirmCloseDraft, handleCloseKeepingDraft]);

  if (!target) return null;

  const lineCount = body ? body.split('\n').length : 0;
  const charCount = body.trim().length;
  const trimmedTitle = title.trim();
  const isDefaultReplyTitle = Boolean(isReply && trimmedTitle === defaultReplyTitle.trim());
  const effectiveTitle = isEdit
    ? cleanEditTitle
    : !isReply && category && !trimmedTitle.startsWith('[')
      ? `[${category}] ${trimmedTitle}`
      : trimmedTitle;
  const titleMaxBytes = isEdit ? 64 : 44;
  const titleBytes = getBig5ByteLength(effectiveTitle);
  const titleTooLong = !isDefaultReplyTitle && titleBytes > titleMaxBytes;
  const isOverLimitDefaultReplyTitle = isDefaultReplyTitle && titleBytes > titleMaxBytes;
  const demoMode = isDemoMode();
  const isSignedIn = !demoMode && accountState !== 'logged_out';
  const needsLogin = !demoMode && accountState === 'logged_out';
  const effectiveUser = bbs.effectiveUsername || bbs.username;
  const displayUser = effectiveUser || 'PTT 帳號';

  const mediaBusy = uploadingImage || shorteningUrls;

  const handleClearDraft = () => {
    skipFlushOnUnmountRef.current = true;
    restoredEditDraftBodyRef.current = false;
    abortActiveMediaOp();
    setUploadingImage(false);
    setShorteningUrls(false);
    try {
      window.localStorage.removeItem(resolveEffectiveHydratedKey() || getDraftKey(target, draftOwner));
    } catch {
      // ignore
    }
    if (target.kind === 'edit') {
      setTitle(target.originalTitle);
      setBody(loadedOriginalBody);
    } else {
      setTitle(isReply ? defaultReplyTitle : '');
      setBody('');
      setQuoteOriginal(false);
    }
    setError(null);
    clearMediaFeedback();
  };

  const submitComposer = async (anonymousChoice?: boolean) => {
    if (submittingRef.current || submitting || mediaBusy || mediaBusyRef.current) return;
    if (demoMode || needsLogin) {
      onOpenLogin();
      return;
    }

    if (target.kind === 'edit') {
      if (!cleanEditTitle || titleTooLong || (!titleChanged && !bodyChanged)) return;
      const submitSeq = ++submitSeqRef.current;
      submittingRef.current = true;
      setError(null);
      setAnonymousPromptPending(false);
      setSubmitting(true);
      try {
        await pttBbsSession.editArticle({
          board: target.board,
          aid: target.aid,
          ...(titleChanged ? { title: cleanEditTitle } : {}),
          ...(bodyChanged ? { body: normalizedBody, originalBody: baselineBody } : {}),
        });
        if (submitSeq === submitSeqRef.current) {
          skipFlushOnUnmountRef.current = true;
        }
        try {
          const activeKey = resolveEffectiveHydratedKey() || getDraftKey(target, draftOwner);
          if (!bodyReady && restoredEditDraftBodyRef.current) {
            const preservedPayload: DraftPayload = {
              category: '',
              body,
              quoteOriginal: false,
            };
            window.localStorage.setItem(activeKey, JSON.stringify(preservedPayload));
          } else {
            window.localStorage.removeItem(activeKey);
          }
        } catch {
          // ignore
        }
        onEdited?.({
          board: target.board,
          articleId: target.articleId,
          aid: target.aid,
          title: cleanEditTitle,
          titleChanged,
          ...(bodyChanged ? { body: normalizedBody } : {}),
          bodyChanged,
        });
        if (mountedRef.current && submitSeq === submitSeqRef.current) {
          onClose();
        }
      } catch (err) {
        if (isEditPartialError(err) && err.bodyUpdated) {
          if (mountedRef.current && submitSeq === submitSeqRef.current) {
            setLoadedOriginalBody(normalizedBody);
            restoredEditDraftBodyRef.current = false;
          }
          try {
            const activeKey = resolveEffectiveHydratedKey() || getDraftKey(target, draftOwner);
            if (!err.titleUpdated && titleChanged) {
              const titleOnlyDraft: DraftPayload = {
                category: '',
                title,
                quoteOriginal: false,
              };
              window.localStorage.setItem(activeKey, JSON.stringify(titleOnlyDraft));
            } else {
              window.localStorage.removeItem(activeKey);
            }
          } catch {
            // ignore
          }
          onEdited?.({
            board: target.board,
            articleId: target.articleId,
            aid: target.aid,
            title: target.originalTitle,
            titleChanged: false,
            body: normalizedBody,
            bodyChanged: true,
          });
        }
        if (mountedRef.current && submitSeq === submitSeqRef.current) {
          setError(err instanceof Error ? err.message : '儲存修改失敗，請稍後再試');
        }
      } finally {
        if (submitSeq === submitSeqRef.current) {
          submittingRef.current = false;
          if (mountedRef.current) {
            setSubmitting(false);
          }
        }
      }
      return;
    }

    if ((!isReply && !trimmedTitle) || !body.trim() || titleTooLong) return;

    const submitSeq = ++submitSeqRef.current;
    submittingRef.current = true;
    setError(null);
    setAnonymousPromptPending(false);
    setSubmitting(true);
    try {
      const resolvedSignatureLine = includeSignature
        ? await resolveDeviceSignatureLine().catch(() => signatureLine)
        : signatureLine;
      if (!mountedRef.current || submitSeq !== submitSeqRef.current) return;
      const bodyToSubmit = appendPostSignature(body, {
        enabled: includeSignature,
        signatureLine: resolvedSignatureLine,
      });
      let publishedMeta: { aid?: string; articleId?: string } | undefined;
      let finalTitle: string;
      if (isReply) {
        const cleanTitle = trimmedTitle;
        const customTitle = cleanTitle && !isDefaultReplyTitle ? cleanTitle : undefined;
        finalTitle = cleanTitle || defaultReplyTitle.trim();
        publishedMeta = await pttBbsSession.replyArticle({
          board: target.board,
          aid: target.aid,
          title: customTitle,
          body: bodyToSubmit,
          quoteOriginal,
          ...(anonymousChoice !== undefined ? { anonymous: anonymousChoice } : {}),
        });
      } else {
        finalTitle = effectiveTitle;
        publishedMeta = await pttBbsSession.postArticle({
          board: target.board,
          category,
          title,
          body: bodyToSubmit,
          ...(anonymousChoice !== undefined ? { anonymous: anonymousChoice } : {}),
        });
      }
      if (submitSeq === submitSeqRef.current) {
        skipFlushOnUnmountRef.current = true;
      }
      try {
        window.localStorage.removeItem(resolveEffectiveHydratedKey() || getDraftKey(target, draftOwner));
      } catch {
        // ignore
      }
      const rawAid = publishedMeta?.aid?.trim();
      const rawArticleId = publishedMeta?.articleId?.trim();
      const resolvedAid = rawAid
        ? rawAid.startsWith('#')
          ? rawAid
          : `#${rawAid}`
        : rawArticleId
          ? articleIdToAid(rawArticleId) ?? undefined
          : undefined;
      const resolvedArticleId =
        rawArticleId || (resolvedAid ? aidToArticleId(resolvedAid) ?? undefined : undefined);
      const snap = pttBbsSession.getSnapshot();
      const resolvedAuthor =
        anonymousChoice === true
          ? 'Anonymous'
          : snap.effectiveUsername || snap.username || bbs.effectiveUsername || bbs.username || '';
      onPublished({
        board: target.board,
        title: finalTitle,
        author: resolvedAuthor,
        body: bodyToSubmit,
        ...(resolvedAid ? { aid: resolvedAid } : {}),
        ...(resolvedArticleId ? { articleId: resolvedArticleId } : {}),
      });
      if (mountedRef.current && submitSeq === submitSeqRef.current) {
        onClose();
      }
    } catch (err) {
      if (mountedRef.current && submitSeq === submitSeqRef.current) {
        if (isAnonymousRequiredError(err)) {
          setAnonymousPromptPending(true);
        } else {
          setError(
            err instanceof Error
              ? err.message
              : isReply
                ? '回文失敗，請稍後再試'
                : '發文失敗，請稍後再試',
          );
        }
      }
    } finally {
      if (submitSeq === submitSeqRef.current) {
        submittingRef.current = false;
        if (mountedRef.current) {
          setSubmitting(false);
        }
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitComposer();
  };

  const submitDisabled = isEdit
    ? demoMode || submitting || mediaBusy || !cleanEditTitle || titleTooLong || (!titleChanged && !bodyChanged)
    : demoMode || submitting || mediaBusy || (!isReply && !title.trim()) || !body.trim() || titleTooLong;

  const mediaToolsDisabled =
    submitting || demoMode || (isEdit && !bodyReady) || uploadingImage || shorteningUrls;

  const handleUploadImage = async (file: File) => {
    if (mediaToolsDisabled || mediaBusyRef.current) return;
    mediaBusyRef.current = true;
    mediaAbortRef.current?.abort();
    const controller = new AbortController();
    mediaAbortRef.current = controller;
    const opGen = mediaOpGenRef.current;
    setUploadingImage(true);
    clearMediaFeedback();
    try {
      const result = await uploadImageFile(file, { signal: controller.signal });
      if (mediaOpGenRef.current !== opGen || controller.signal.aborted || !mountedRef.current) return;
      insertTextAtCursor(result.url);
      showMediaFeedback('success', '已上傳圖片並插入連結', 3000);
    } catch (err) {
      if (mediaOpGenRef.current !== opGen || controller.signal.aborted || !mountedRef.current) return;
      const msg = err instanceof Error && err.message ? err.message : '圖片上傳失敗，請稍後再試';
      showMediaFeedback('error', msg);
    } finally {
      if (mediaAbortRef.current === controller) {
        mediaAbortRef.current = null;
      }
      if (mediaOpGenRef.current === opGen) {
        mediaBusyRef.current = false;
        if (mountedRef.current) {
          setUploadingImage(false);
        }
      }
    }
  };

  const handleTriggerImagePicker = () => {
    if (mediaToolsDisabled) return;
    const input = imageInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  };

  const handleImageInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void handleUploadImage(file);
  };

  const handleBodyPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (mediaToolsDisabled || mediaBusyRef.current) {
      return;
    }
    const items = e.clipboardData?.items;
    let imageFile: File | null = null;
    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type && item.type.toLowerCase().startsWith('image/')) {
          const file = item.getAsFile?.();
          if (file) {
            imageFile = file;
            break;
          }
        }
      }
    }
    if (!imageFile && e.clipboardData?.files && e.clipboardData.files.length > 0) {
      for (let i = 0; i < e.clipboardData.files.length; i++) {
        const file = e.clipboardData.files[i];
        if (file.type && file.type.toLowerCase().startsWith('image/')) {
          imageFile = file;
          break;
        }
      }
    }
    if (!imageFile) return;
    e.preventDefault();
    void handleUploadImage(imageFile);
  };

  const handleShortenUrls = async () => {
    if (mediaToolsDisabled || mediaBusyRef.current) return;
    if (shortenableCount === 0) {
      showMediaFeedback('info', '目前沒有需要縮短的長網址', 3000);
      return;
    }
    mediaBusyRef.current = true;
    mediaAbortRef.current?.abort();
    const controller = new AbortController();
    mediaAbortRef.current = controller;
    const opGen = mediaOpGenRef.current;
    const sourceText = bodyRef.current;
    setShorteningUrls(true);
    clearMediaFeedback();
    try {
      const result = await shortenUrlsInText(sourceText, undefined, { signal: controller.signal });
      if (mediaOpGenRef.current !== opGen || controller.signal.aborted || !mountedRef.current) return;
      if (result.shortenedCount > 0) {
        const liveBody = bodyRef.current;
        if (liveBody === sourceText) {
          skipFlushOnUnmountRef.current = false;
          bodyRef.current = result.text;
          setBody(result.text);
          if (result.failedCount > 0) {
            showMediaFeedback(
              'info',
              `已縮短 ${result.shortenedCount} 個網址（${result.failedCount} 個失敗）`,
              4000,
            );
          } else {
            showMediaFeedback('success', `已縮短 ${result.shortenedCount} 個網址`, 3000);
          }
        } else {
          const merged = mergeShortenedUrlsIntoLiveText(sourceText, result.text, liveBody);
          if (merged.changed) {
            const displayCount =
              merged.appliedCount > 0 ? merged.appliedCount : result.shortenedCount;
            skipFlushOnUnmountRef.current = false;
            bodyRef.current = merged.text;
            setBody(merged.text);
            if (result.failedCount > 0) {
              showMediaFeedback(
                'info',
                `已縮短 ${displayCount} 個網址（${result.failedCount} 個失敗）`,
                4000,
              );
            } else {
              showMediaFeedback('success', `已縮短 ${displayCount} 個網址`, 3000);
            }
          } else {
            showMediaFeedback('info', '內文已變更，略過套用縮網址', 3500);
          }
        }
      } else if (result.failedCount > 0) {
        showMediaFeedback('error', `縮網址失敗（${result.failedCount} 個網址無法縮短）`);
      } else {
        showMediaFeedback('info', '目前沒有需要縮短的長網址', 3000);
      }
    } catch (err) {
      if (mediaOpGenRef.current !== opGen || controller.signal.aborted || !mountedRef.current) return;
      const msg = err instanceof Error && err.message ? err.message : '縮網址失敗，請稍後再試';
      showMediaFeedback('error', msg);
    } finally {
      if (mediaAbortRef.current === controller) {
        mediaAbortRef.current = null;
      }
      if (mediaOpGenRef.current === opGen) {
        mediaBusyRef.current = false;
        if (mountedRef.current) {
          setShorteningUrls(false);
        }
      }
    }
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={
        isEdit
          ? `編輯文章 · ${target.board}`
          : isReply
            ? `回覆文章 · ${target.board}`
            : `發表文章 · ${target.board}`
      }
      className="fixed inset-x-0 top-0 keyboard-inset-overlay pl-safe pr-safe z-50 flex items-end justify-center focus:outline-none sm:items-center sm:pt-[max(1rem,env(safe-area-inset-top,0px))] sm:pb-[max(1rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] sm:pl-[max(1rem,env(safe-area-inset-left,0px))] sm:pr-[max(1rem,env(safe-area-inset-right,0px))]"
      onClick={() => {
        if (submitting) return;
        if (hasDraftContent) {
          flushDraftSync();
          setConfirmCloseDraft(true);
        } else {
          handleCloseKeepingDraft();
        }
      }}
    >
      <div
        aria-hidden="true"
        style={sheetSwipe.backdropStyle}
        className="minptt-fade-in pointer-events-none absolute inset-0 bg-black/70 sm:backdrop-blur-xs"
      />
      <form
        ref={sheetSwipe.sheetRef}
        style={sheetSwipe.sheetStyle}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="minptt-sheet-up relative z-10 flex h-full w-full flex-col bg-[var(--bg-surface)] sm:h-[85dvh] sm:max-h-[min(720px,100%)] sm:max-w-xl sm:overflow-hidden sm:rounded-2xl sm:border sm:border-[var(--border-strong)] sm:shadow-2xl"
      >
        {/* Sticky Top Header Wrapper (keeps Top Bar pinned right below Dynamic Island / status bar) */}
        <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] sm:pt-0">
          {/* Mobile Swipe-Down Grabber (kept mounted with fixed height so keyboard open never shifts header) */}
          <div
            {...(keyboardOpen ? {} : sheetSwipe.handleProps)}
            data-sheet-grabber={keyboardOpen ? undefined : 'true'}
            aria-hidden={keyboardOpen ? 'true' : undefined}
            className={`flex w-full shrink-0 items-center justify-center pt-2.5 pb-1.5 sm:hidden ${
              keyboardOpen
                ? 'pointer-events-none opacity-0'
                : 'cursor-grab touch-none active:cursor-grabbing'
            }`}
          >
            <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
          </div>

          {/* Top Bar */}
          <div
            {...(keyboardOpen ? {} : sheetSwipe.handleProps)}
            className={`flex shrink-0 items-center justify-between gap-2 pt-0.5 pr-3 pb-2.5 pl-2 select-none sm:py-2.5 sm:pr-4 sm:pl-3 ${
              keyboardOpen ? '' : 'cursor-grab active:cursor-grabbing'
            }`}
          >
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={handleCloseKeepingDraft}
              aria-label="關閉撰文視窗"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                {isEdit ? (
                  <Pencil className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                ) : isReply ? (
                  <Reply className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                ) : (
                  <PenSquare className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                )}
                <h2
                  className={`${isEdit ? 'shrink-0' : 'min-w-0'} truncate text-sm font-bold text-[var(--text-primary)]`}
                >
                  {isEdit
                    ? '編輯文章'
                    : isReply
                      ? `回覆文章 · ${target.board}`
                      : `發表文章 · ${target.board}`}
                </h2>
                {target.kind === 'edit' && (
                  <span className="font-mono-num min-w-0 truncate rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--text-secondary)]">
                    {target.board} · {target.aid}
                  </span>
                )}
              </div>
              {isSignedIn && (
                <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                  {isEdit
                    ? accountState === 'reconnecting'
                      ? '連線中，將自動儲存…'
                      : accountState === 'offline_ready'
                        ? '離線，點擊後自動重連並儲存'
                        : effectiveUser
                          ? `以 ${effectiveUser} 身份編輯`
                          : null
                    : accountState === 'reconnecting'
                      ? `以 ${displayUser} 身份送出（自動重連中）`
                      : accountState === 'offline_ready'
                        ? `以 ${displayUser} 身份送出（送出時將自動重連）`
                        : effectiveUser
                          ? `以 ${effectiveUser} 身份送出`
                          : null}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {(isEdit ? hasDraftContent : Boolean(body.trim() || (!isReply && title.trim()))) &&
              !submitting && (
                <button
                  type="button"
                  onClick={handleClearDraft}
                  title={isEdit ? '還原修改' : '清除草稿'}
                  aria-label={isEdit ? '還原修改' : '清除草稿'}
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/10 hover:text-rose-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            <button
              type="submit"
              disabled={submitDisabled}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-55"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {!bbs.isAuthenticated
                    ? '等待自動重連…'
                    : isEdit
                      ? '儲存中…'
                      : isReply
                        ? '回文中…'
                        : '發表中…'}
                </>
              ) : isEdit ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  儲存修改
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  發表
                </>
              )}
            </button>
          </div>
          </div>
        </div>

        {/* Unsaved Draft Close Confirmation Guard */}
        {confirmCloseDraft && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-300 sm:px-4">
            <span className="font-medium">
              {isEdit ? '修改草稿已暫存於本機，確定離開編輯？' : '草稿已暫存於本機，確定離開撰文？'}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmCloseDraft(false)}
                className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
              >
                繼續編輯
              </button>
              <button
                type="button"
                onClick={() => {
                  handleClearDraft();
                  setConfirmCloseDraft(false);
                  onClose();
                }}
                className="min-h-[2.125rem] rounded-lg bg-rose-500/18 px-2.5 py-1 text-xs font-semibold text-rose-400 transition active:scale-95 hover:bg-rose-500/25"
              >
                捨棄草稿
              </button>
              <button
                type="button"
                onClick={handleCloseKeepingDraft}
                className="min-h-[2.125rem] rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95"
              >
                保留並離開
              </button>
            </div>
          </div>
        )}

        {/* Body Area */}
        <div
          ref={sheetSwipe.scrollRef}
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-3 py-2.5 sm:px-4 sm:py-3"
        >
          {demoMode && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
              <span>{DEMO_READONLY_NOTICE}</span>
              <a
                href={DEMO_APP_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[0.75rem] font-bold text-[var(--accent-fg)]"
              >
                <Download className="h-3.5 w-3.5" />
                下載 App
              </a>
            </div>
          )}

          {needsLogin && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
              <span>{isEdit ? '編輯文章需要先登入 PTT 帳號' : '發表或回覆文章需要先登入 PTT 帳號'}</span>
              <button
                type="button"
                onClick={onOpenLogin}
                className="inline-flex min-h-[2.125rem] shrink-0 items-center gap-1 rounded-lg bg-amber-400 px-3 py-1.5 text-[0.75rem] font-bold text-[var(--accent-fg)] transition active:scale-95"
              >
                <LogIn className="h-3.5 w-3.5" />
                登入
              </button>
            </div>
          )}

          {submitting && (
            <div
              role="status"
              data-testid="composer-submitting-status"
              className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium ${
                !bbs.isAuthenticated
                  ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                  : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
              }`}
            >
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span>
                {!bbs.isAuthenticated
                  ? isEdit
                    ? '連線中，將自動儲存…'
                    : '等待自動重連 PTT，連線後自動送出…'
                  : isEdit
                    ? '正在儲存修改…'
                    : isReply
                      ? '正在送出回文至 PTT…'
                      : '正在發表文章至 PTT…'}
              </span>
            </div>
          )}

          {anonymousPromptPending && !submitting && (
            <div
              role="alert"
              data-testid="composer-anonymous-prompt"
              className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>此看板為匿名板，請選擇本次要使用的發表身分（為避免誤用真實 ID 已先取消送出）。</span>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setAnonymousPromptPending(false)}
                  className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 font-medium text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="composer-submit-real-id"
                  onClick={() => void submitComposer(false)}
                  className="min-h-[2rem] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 font-semibold text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                >
                  使用真實 ID
                </button>
                <button
                  type="button"
                  data-testid="composer-submit-anonymous"
                  onClick={() => void submitComposer(true)}
                  className="min-h-[2rem] rounded-lg bg-[var(--accent)] px-3 py-1 font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
                >
                  匿名發表
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Category Quick Chips (New Post only) */}
          {!isReply && !isEdit && (
            <div>
              <div className="no-scrollbar -mx-3 flex items-center gap-1.5 overflow-x-auto overscroll-x-contain px-3 pb-0.5 text-[0.75rem] sm:-mx-4 sm:px-4">
                {QUICK_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      if (submitting) return;
                      skipFlushOnUnmountRef.current = false;
                      setCategory((cur) => (cur === cat ? '' : cat));
                    }}
                    className={`inline-flex min-h-[2.125rem] shrink-0 items-center rounded-full px-2.5 py-1 font-medium transition disabled:opacity-50 ${
                      category === cat
                        ? 'bg-[var(--accent)] font-semibold text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    [{cat}]
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Title Input */}
          <div
            className={`flex items-center gap-2 rounded-xl border bg-[var(--bg-app)] px-3 py-2 focus-within:border-[var(--accent)] ${
              titleTooLong ? 'border-rose-500/60' : 'border-[var(--border-subtle)]'
            }`}
          >
            {!isReply && !isEdit && category && !title.trim().startsWith('[') && (
              <span className="shrink-0 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-xs font-semibold text-[var(--accent-strong)]">
                [{category}]
              </span>
            )}
            <input
              type="text"
              aria-label="文章標題"
              value={title}
              onChange={(e) => {
                skipFlushOnUnmountRef.current = false;
                setTitle(e.target.value);
              }}
              placeholder={isEdit || isReply ? '文章標題' : '輸入文章標題...'}
              disabled={submitting}
              className="min-w-0 flex-1 bg-transparent text-sm font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            <span
              className={`font-mono-num shrink-0 text-[0.6875rem] ${
                titleTooLong ? 'font-bold text-rose-400' : 'text-[var(--text-muted)]'
              }`}
            >
              {isEdit
                ? `${titleBytes} / 64 bytes`
                : isOverLimitDefaultReplyTitle
                  ? '沿用原標題'
                  : `${titleBytes}/44B`}
            </span>
          </div>
          {isOverLimitDefaultReplyTitle && (
            <p className="px-1 text-[0.6875rem] text-[var(--text-muted)]">
              將沿用 PTT 原預設回文標題（{titleBytes}B）；若自行修改須不超過 44B
            </p>
          )}

          {/* Reply Quote Toggle */}
          {isReply && (
            <div
              onClick={() => {
                if (submitting) return;
                skipFlushOnUnmountRef.current = false;
                setQuoteOriginal((v) => !v);
              }}
              className={`flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 px-3 py-2.5 transition ${
                submitting ? 'cursor-default opacity-60' : 'cursor-pointer active:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="text-xs text-[var(--text-secondary)]">
                送出時自動附加原文引文
              </span>
              <ToggleSwitch
                checked={quoteOriginal}
                disabled={submitting}
                ariaLabel="送出時自動附加原文引文"
                onChange={(next) => {
                  if (submitting) return;
                  skipFlushOnUnmountRef.current = false;
                  setQuoteOriginal(next);
                }}
              />
            </div>
          )}

          {/* Body Load Warning (Edit mode when opened from ArticleList and fetch fails) */}
          {isEdit && bodyLoadError && (
            <div
              role="alert"
              data-testid="edit-body-load-error"
              className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
            >
              <span className="min-w-0 flex-1">
                內文載入失敗（{bodyLoadError}），仍可單獨修改標題
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setBodyRetryTick((n) => n + 1)}
                className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1 text-[0.6875rem] font-semibold text-amber-200 transition active:scale-95 hover:bg-amber-500/30"
              >
                <RefreshCw className="h-3 w-3" />
                重試載入
              </button>
            </div>
          )}

          {/* Body Textarea (with loading overlay when fetching original body in edit mode) */}
          <div className="relative flex min-h-[8rem] flex-1 flex-col">
            <textarea
              ref={bodyTextareaRef}
              aria-label="文章內文"
              value={body}
              onChange={(e) => {
                skipFlushOnUnmountRef.current = false;
                setBody(e.target.value);
              }}
              onPaste={handleBodyPaste}
              placeholder={
                isEdit
                  ? loadingBody
                    ? '正在載入文章內文…'
                    : '輸入修改後的文章內文...'
                  : isReply
                    ? '寫下你的回文內容（支援自動保存草稿）...'
                    : '輸入文章內文（支援自動保存草稿）...'
              }
              disabled={submitting || (isEdit && !bodyReady)}
              className="min-h-[8rem] flex-1 resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 text-[0.9375rem] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
            />
            {isEdit && loadingBody && (
              <div
                role="status"
                data-testid="edit-body-loading"
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-[var(--bg-app)]/85 backdrop-blur-xs"
              >
                <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-strong)]" />
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  正在載入原始內文…
                </span>
              </div>
            )}
          </div>

          {/* Edit Mode Preservation Note (replaces device signature toggle) */}
          {isEdit && (
            <p className="px-1 text-[0.6875rem] text-[var(--text-muted)]">
              保留原有推文與發信站資訊，僅更新標題或內文
            </p>
          )}

          {/* Compact Device Signature Preview & Per-Post Toggle (Post / Reply only) */}
          {!isEdit && settings.appendPostSignature && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 px-3 py-2">
              <div
                title={`${SIGNATURE_SEPARATOR}\n${signatureLine}`}
                className={`font-mono-num min-w-0 flex-1 break-words text-[0.6875rem] leading-snug text-[var(--text-muted)] transition-opacity ${
                  includeSignature ? '' : 'line-through opacity-55'
                }`}
              >
                <span className="mr-1.5 opacity-70">{SIGNATURE_SEPARATOR}</span>
                <span>{signatureLine}</span>
              </div>
              <button
                type="button"
                disabled={submitting}
                aria-pressed={includeSignature}
                aria-label={includeSignature ? '本次發文省略裝置簽名檔' : '本次發文附上裝置簽名檔'}
                onClick={() => setIncludeSignature((v) => !v)}
                className={`inline-flex min-h-[2rem] shrink-0 items-center whitespace-nowrap rounded-lg px-2.5 py-1 text-[0.6875rem] font-semibold transition active:scale-95 disabled:opacity-50 ${
                  includeSignature
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)] hover:brightness-110'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {includeSignature ? '附上簽名檔' : '本次省略'}
              </button>
            </div>
          )}
        </div>

        {/* Footer media tools & status */}
        <div className="pb-safe shrink-0 border-t border-[var(--border-subtle)]">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            data-testid="composer-image-input"
            onChange={handleImageInputChange}
            className="hidden"
          />
          {mediaFeedback && (
            <div
              role={mediaFeedback.kind === 'error' ? 'alert' : 'status'}
              data-testid="composer-media-feedback"
              className={`flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-3 py-1.5 text-xs sm:px-4 ${
                mediaFeedback.kind === 'error'
                  ? 'bg-rose-500/10 text-rose-300'
                  : mediaFeedback.kind === 'success'
                    ? 'bg-emerald-500/10 text-emerald-300'
                    : 'bg-[var(--bg-elevated)]/70 text-[var(--text-secondary)]'
              }`}
            >
              {mediaFeedback.kind === 'error' && (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 truncate">{mediaFeedback.message}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-3 py-1.5 sm:px-4">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="composer-upload-image-btn"
                disabled={mediaToolsDisabled}
                onClick={handleTriggerImagePicker}
                aria-label="上傳圖片"
                className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-45"
              >
                {uploadingImage ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{uploadingImage ? '上傳中…' : '上傳圖片'}</span>
              </button>
              <button
                type="button"
                data-testid="composer-shorten-url-btn"
                disabled={mediaToolsDisabled}
                onClick={() => void handleShortenUrls()}
                aria-label="縮網址"
                className={`inline-flex min-h-[2rem] shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition active:scale-95 disabled:pointer-events-none disabled:opacity-45 ${
                  shortenableCount > 0 && !mediaToolsDisabled
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)] hover:brightness-110'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {shorteningUrls ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{shorteningUrls ? '縮短中…' : '縮網址'}</span>
                {shortenableCount > 0 && !shorteningUrls && (
                  <span
                    data-testid="composer-shorten-count-badge"
                    className="font-mono-num inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[0.625rem] font-bold text-[var(--accent-fg)]"
                  >
                    {shortenableCount}
                  </span>
                )}
              </button>
            </div>
            <span className="font-mono-num shrink-0 text-[0.6875rem] text-[var(--text-muted)]">
              {lineCount} 行 · {charCount} 字
            </span>
          </div>
        </div>
      </form>
    </div>
  );
}

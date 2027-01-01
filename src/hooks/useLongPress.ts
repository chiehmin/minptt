import type React from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { resolveTargetElement } from './gestureTargets';
import { clearWindowSelection } from './useGhostClickGuard';
import { tryVibrate } from '../lib/motion';

export const DEFAULT_LONG_PRESS_DELAY_MS = 450;
export const DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX = 10;
export const DEFAULT_LONG_PRESS_GHOST_CLICK_MS = 450;
const FIRE_SUPPRESS_WINDOW_MS = 700;

function matchesTargetSelector(target: EventTarget | null, selector: string): boolean {
  const el = resolveTargetElement(target);
  return Boolean(el?.closest(selector));
}

export interface UseLongPressOptions {
  /** Disables both touch long-press and contextmenu handling. */
  disabled?: boolean;
  /** Disables only the touch long-press timer while keeping contextmenu active. */
  touchDisabled?: boolean;
  delayMs?: number;
  moveThresholdPx?: number;
  ghostClickMs?: number;
  touchSkipSelector?: string;
  contextMenuSkipSelector?: string;
  /** Skip desktop right-click when the user currently has non-empty selected text. */
  ignoreDesktopTextSelection?: boolean;
  clearSelectionOnFire?: boolean;
  resetSuppressOnTouchStart?: boolean;
  /** Allow a touch-originated contextmenu before the timer expires to fire `onOpen('touch')`. */
  handleTouchContextMenu?: boolean;
  /** Additional external ghost-click guard checked on contextmenu and click suppression. */
  isExternalGhostClickSuppressed?: () => boolean;
  onOpen: (source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd?: () => void;
}

export interface UseLongPressResult {
  onTouchStart: (e: React.TouchEvent) => void;
  onTouchMove: (e: React.TouchEvent) => void;
  onTouchEnd: (e: React.TouchEvent) => void;
  onTouchCancel: (e: React.TouchEvent) => void;
  onClickCapture: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  /** Returns true (and resets internal suppression) when a trailing click should be ignored. */
  consumeSuppressedClick: () => boolean;
}

/**
 * Shared touch long-press (default 450ms, 10px cancel, ghost-click guard) and
 * desktop right-click (`contextmenu`) handler used across list rows.
 */
export function useLongPress({
  disabled = false,
  touchDisabled = false,
  delayMs = DEFAULT_LONG_PRESS_DELAY_MS,
  moveThresholdPx = DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX,
  ghostClickMs = DEFAULT_LONG_PRESS_GHOST_CLICK_MS,
  touchSkipSelector,
  contextMenuSkipSelector,
  ignoreDesktopTextSelection = false,
  clearSelectionOnFire = true,
  resetSuppressOnTouchStart = false,
  handleTouchContextMenu = true,
  isExternalGhostClickSuppressed,
  onOpen,
  onLongPressTouchEnd,
}: UseLongPressOptions): UseLongPressResult {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const touchActiveRef = useRef(false);
  const longPressFiredRef = useRef(false);
  const suppressClickUntilRef = useRef(0);

  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const onLongPressTouchEndRef = useRef(onLongPressTouchEnd);
  onLongPressTouchEndRef.current = onLongPressTouchEnd;
  const isExternalSuppressedRef = useRef(isExternalGhostClickSuppressed);
  isExternalSuppressedRef.current = isExternalGhostClickSuppressed;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    touchActiveRef.current = false;
    clearTimer();
    startPosRef.current = null;
  }, [disabled, touchDisabled, clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (resetSuppressOnTouchStart) {
        suppressClickUntilRef.current = 0;
        if (e.touches.length === 1) {
          longPressFiredRef.current = false;
        }
      }
      if (disabled || e.touches.length !== 1) {
        touchActiveRef.current = false;
        clearTimer();
        startPosRef.current = null;
        return;
      }
      if (touchDisabled) {
        // Still mark touch active (without starting a long-press timer) so a subsequent
        // mobile `contextmenu` event is not misclassified as a desktop right-click.
        touchActiveRef.current = true;
        clearTimer();
        startPosRef.current = null;
        return;
      }
      if (touchSkipSelector && matchesTargetSelector(e.target, touchSkipSelector)) {
        touchActiveRef.current = false;
        clearTimer();
        startPosRef.current = null;
        return;
      }
      const touch = e.touches[0];
      touchActiveRef.current = true;
      startPosRef.current = { x: touch.clientX, y: touch.clientY };
      longPressFiredRef.current = false;
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        longPressFiredRef.current = true;
        suppressClickUntilRef.current = Date.now() + FIRE_SUPPRESS_WINDOW_MS;
        if (clearSelectionOnFire) {
          clearWindowSelection();
        }
        tryVibrate(12);
        onOpenRef.current('touch');
      }, delayMs);
    },
    [
      resetSuppressOnTouchStart,
      disabled,
      touchDisabled,
      touchSkipSelector,
      clearSelectionOnFire,
      delayMs,
      clearTimer,
    ],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (timerRef.current === null || !startPosRef.current) return;
      if (e.touches.length !== 1) {
        clearTimer();
        startPosRef.current = null;
        return;
      }
      const dx = e.touches[0].clientX - startPosRef.current.x;
      const dy = e.touches[0].clientY - startPosRef.current.y;
      if (dx * dx + dy * dy > moveThresholdPx * moveThresholdPx) {
        clearTimer();
        startPosRef.current = null;
      }
    },
    [moveThresholdPx, clearTimer],
  );

  const onTouchEndOrCancel = useCallback(
    (e: React.TouchEvent) => {
      touchActiveRef.current = false;
      clearTimer();
      startPosRef.current = null;
      if (longPressFiredRef.current) {
        if (e.cancelable) {
          e.preventDefault();
        }
        suppressClickUntilRef.current = Date.now() + ghostClickMs;
        longPressFiredRef.current = false;
        onLongPressTouchEndRef.current?.();
      }
    },
    [ghostClickMs, clearTimer],
  );

  const consumeSuppressedClick = useCallback((): boolean => {
    if (
      longPressFiredRef.current ||
      Date.now() < suppressClickUntilRef.current ||
      Boolean(isExternalSuppressedRef.current?.())
    ) {
      longPressFiredRef.current = false;
      suppressClickUntilRef.current = 0;
      return true;
    }
    return false;
  }, []);

  const onClickCapture = useCallback(
    (e: React.MouseEvent) => {
      if (longPressFiredRef.current || Date.now() < suppressClickUntilRef.current) {
        e.preventDefault();
        e.stopPropagation();
        longPressFiredRef.current = false;
        suppressClickUntilRef.current = 0;
      }
    },
    [],
  );

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (disabled) return;
      if (contextMenuSkipSelector && matchesTargetSelector(e.target, contextMenuSkipSelector)) {
        if (touchActiveRef.current) {
          clearTimer();
          startPosRef.current = null;
        }
        return;
      }
      if ((e.nativeEvent as { pointerType?: string }).pointerType === 'mouse') {
        touchActiveRef.current = false;
      }
      const isTouch = touchActiveRef.current;
      const hadActiveTouchGesture = isTouch && startPosRef.current !== null;
      const alreadyHandled =
        longPressFiredRef.current ||
        Date.now() < suppressClickUntilRef.current ||
        Boolean(isExternalSuppressedRef.current?.());
      if (isTouch && (touchDisabled || !handleTouchContextMenu)) {
        e.preventDefault();
        if (!hadActiveTouchGesture) {
          clearTimer();
        }
        return;
      }
      if (isTouch && !hadActiveTouchGesture && !alreadyHandled) {
        return;
      }
      if (!isTouch && ignoreDesktopTextSelection) {
        const selectedText =
          typeof window !== 'undefined' ? (window.getSelection()?.toString().trim() ?? '') : '';
        if (selectedText.length > 0) return;
      }
      e.preventDefault();
      clearTimer();
      startPosRef.current = null;
      if (alreadyHandled) {
        return;
      }
      if (isTouch && handleTouchContextMenu) {
        longPressFiredRef.current = true;
        suppressClickUntilRef.current = Date.now() + FIRE_SUPPRESS_WINDOW_MS;
        if (clearSelectionOnFire) {
          clearWindowSelection();
        }
        onOpenRef.current('touch');
        return;
      }
      onOpenRef.current('contextmenu');
    },
    [
      disabled,
      touchDisabled,
      contextMenuSkipSelector,
      handleTouchContextMenu,
      ignoreDesktopTextSelection,
      clearSelectionOnFire,
      clearTimer,
    ],
  );

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd: onTouchEndOrCancel,
    onTouchCancel: onTouchEndOrCancel,
    onClickCapture,
    onContextMenu,
    consumeSuppressedClick,
  };
}

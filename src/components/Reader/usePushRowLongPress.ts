import {
  DEFAULT_LONG_PRESS_DELAY_MS,
  DEFAULT_LONG_PRESS_GHOST_CLICK_MS,
  DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX,
  useLongPress,
  type UseLongPressResult,
} from '../../hooks/useLongPress';

export const PUSH_LONG_PRESS_DELAY_MS = DEFAULT_LONG_PRESS_DELAY_MS;
export const PUSH_LONG_PRESS_MOVE_THRESHOLD_PX = DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX;
export const PUSH_LONG_PRESS_GHOST_CLICK_MS = DEFAULT_LONG_PRESS_GHOST_CLICK_MS;

const TOUCH_SKIP_SELECTOR = 'button, input, textarea, [data-no-long-press]';
const CONTEXT_MENU_SKIP_SELECTOR = `a, img, ${TOUCH_SKIP_SELECTOR}`;

export interface UsePushRowLongPressOptions {
  disabled?: boolean;
  onOpen: (source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd?: () => void;
}

export type PushRowLongPressHandlers = Pick<
  UseLongPressResult,
  'onTouchStart' | 'onTouchMove' | 'onTouchEnd' | 'onTouchCancel' | 'onClickCapture' | 'onContextMenu'
>;

/**
 * Touch long-press (450ms, 10px cancel, ghost-click guard) and desktop right-click
 * handler for a push row, matching ArticleList's `useRowLongPress` UX contract.
 */
export function usePushRowLongPress({
  disabled = false,
  onOpen,
  onLongPressTouchEnd,
}: UsePushRowLongPressOptions): PushRowLongPressHandlers {
  const {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onClickCapture,
    onContextMenu,
  } = useLongPress({
    disabled,
    delayMs: PUSH_LONG_PRESS_DELAY_MS,
    moveThresholdPx: PUSH_LONG_PRESS_MOVE_THRESHOLD_PX,
    ghostClickMs: PUSH_LONG_PRESS_GHOST_CLICK_MS,
    touchSkipSelector: TOUCH_SKIP_SELECTOR,
    contextMenuSkipSelector: CONTEXT_MENU_SKIP_SELECTOR,
    ignoreDesktopTextSelection: true,
    resetSuppressOnTouchStart: true,
    onOpen,
    onLongPressTouchEnd,
  });

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onClickCapture,
    onContextMenu,
  };
}

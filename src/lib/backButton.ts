import { useEffect, useRef } from 'react';

export type BackHandler = () => boolean;

/**
 * Priority layers for Android hardware/gesture Back dispatch.
 * Higher layers always win over lower layers (so a background view toggling `active` while
 * a modal/sheet is open can never steal Back); entries in the same layer run strictly LIFO.
 */
export const BACK_LAYER = {
  VIEW: 10,
  MODE: 20,
  SHEET: 30,
  MODAL: 40,
  LIGHTBOX: 50,
} as const;

export type BackHandlerLayer = number;

interface BackHandlerEntry {
  handler: BackHandler;
  layer: BackHandlerLayer;
  seq: number;
}

const entries: BackHandlerEntry[] = [];
let nextSeq = 0;

/**
 * Registers a layered LIFO back-button handler (default `BACK_LAYER.SHEET`).
 * Return `true` to consume the back event, or `false` to let the next lower handler process it.
 */
export function registerBackHandler(
  handler: BackHandler,
  layer: BackHandlerLayer = BACK_LAYER.SHEET,
): () => void {
  const entry: BackHandlerEntry = { handler, layer, seq: ++nextSeq };
  entries.push(entry);
  return () => {
    const idx = entries.indexOf(entry);
    if (idx !== -1) entries.splice(idx, 1);
  };
}

/**
 * Dispatches a back-button press through registered handlers in descending `(layer, seq)` order.
 * Returns `true` if a handler consumed the press.
 */
export function dispatchBackButton(): boolean {
  const snapshot = [...entries].sort((a, b) => b.layer - a.layer || b.seq - a.seq);
  for (let i = 0; i < snapshot.length; i++) {
    const entry = snapshot[i];
    if (!entries.includes(entry)) continue;
    try {
      if (entry.handler()) return true;
    } catch {
      // Ignore faulty handler and continue down the stack
    }
  }
  return false;
}

/**
 * React hook that intercepts Android hardware/gesture Back presses while `active` is true.
 * Higher `layer` always runs first; within the same layer the most recently activated handler
 * wins (LIFO). Returning `false` delegates to lower handlers.
 */
export function useBackHandler(
  active: boolean,
  handler: () => boolean | void,
  layer: BackHandlerLayer = BACK_LAYER.SHEET,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!active) return;
    return registerBackHandler(() => {
      const res = handlerRef.current();
      return res !== false;
    }, layer);
  }, [active, layer]);
}

export function clearAllBackHandlers(): void {
  entries.length = 0;
}

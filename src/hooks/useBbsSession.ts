import { useRef, useSyncExternalStore } from 'react';
import { pttBbsSession } from '../backend';
import type {
  BbsAccountState,
  BbsSessionSnapshot,
  BbsSnapshot,
} from '../bbs/session';

export type { BbsAccountState, BbsSessionSnapshot, BbsSnapshot };
export { resolveBbsAccountState, type BbsAccountStateInput } from '../lib/bbsAccountState';

const subscribe = (onStoreChange: () => void) => pttBbsSession.subscribe(() => onStoreChange());
const getSnapshot = () => pttBbsSession.getSnapshot();

function defaultSliceEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    a === null ||
    typeof b !== 'object' ||
    b === null ||
    Array.isArray(a) ||
    Array.isArray(b)
  ) {
    return false;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(recB, key) || !Object.is(recA[key], recB[key])) {
      return false;
    }
  }
  return true;
}

export function useBbsSession(): BbsSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to a derived slice of `pttBbsSession` and skips re-renders while the
 * selected value stays equal (defaults to `Object.is` for primitives/arrays and
 * shallow own-property `Object.is` for plain objects). Prevents callers that ignore
 * `status: 'busy'` / `statusMessage` from re-rendering twice per queued BBS op.
 */
export function useBbsSessionSelector<T>(
  selector: (snapshot: BbsSnapshot) => T,
  isEqual: (prev: T, next: T) => boolean = defaultSliceEqual,
): T {
  const cacheRef = useRef<{
    has: boolean;
    snap?: BbsSnapshot;
    selector?: (snapshot: BbsSnapshot) => T;
    value?: T;
  }>({ has: false });

  const getSelected = () => {
    const snap = getSnapshot();
    const cache = cacheRef.current;
    if (cache.has && Object.is(cache.snap, snap) && Object.is(cache.selector, selector)) {
      return cache.value as T;
    }
    const next = selector(snap);
    if (cache.has && isEqual(cache.value as T, next)) {
      cache.snap = snap;
      cache.selector = selector;
      return cache.value as T;
    }
    cacheRef.current = { has: true, snap, selector, value: next };
    return next;
  };

  return useSyncExternalStore(subscribe, getSelected, getSelected);
}

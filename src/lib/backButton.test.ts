import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACK_LAYER,
  clearAllBackHandlers,
  dispatchBackButton,
  registerBackHandler,
} from './backButton';

describe('Android backButton LIFO handler stack', () => {
  beforeEach(() => {
    clearAllBackHandlers();
  });

  it('returns false when no handlers are registered', () => {
    expect(dispatchBackButton()).toBe(false);
  });

  it('dispatches in LIFO order and stops at the first consuming handler', () => {
    const calls: string[] = [];
    registerBackHandler(() => {
      calls.push('bottom');
      return true;
    });
    registerBackHandler(() => {
      calls.push('top');
      return true;
    });

    expect(dispatchBackButton()).toBe(true);
    expect(calls).toEqual(['top']);
  });

  it('falls through when a higher handler returns false', () => {
    const calls: string[] = [];
    registerBackHandler(() => {
      calls.push('bottom');
      return true;
    });
    registerBackHandler(() => {
      calls.push('top-pass');
      return false;
    });

    expect(dispatchBackButton()).toBe(true);
    expect(calls).toEqual(['top-pass', 'bottom']);
  });

  it('removes unregistered handlers cleanly', () => {
    const calls: string[] = [];
    const unsubA = registerBackHandler(() => {
      calls.push('a');
      return true;
    });
    const unsubB = registerBackHandler(() => {
      calls.push('b');
      return true;
    });

    unsubB();
    expect(dispatchBackButton()).toBe(true);
    expect(calls).toEqual(['a']);

    unsubA();
    expect(dispatchBackButton()).toBe(false);
  });

  it('iterates over a snapshot so self-unregistering handlers do not skip lower entries', () => {
    const called: string[] = [];
    registerBackHandler(() => {
      called.push('bottom');
      return true;
    });
    registerBackHandler(() => {
      called.push('middle');
      return false;
    });
    let unregTop: (() => void) | null = null;
    unregTop = registerBackHandler(() => {
      called.push('top');
      unregTop?.();
      return false;
    });

    expect(dispatchBackButton()).toBe(true);
    expect(called).toEqual(['top', 'middle', 'bottom']);
  });

  it('skips handlers explicitly unregistered by a higher handler during dispatch', () => {
    const called: string[] = [];
    const unregLower = registerBackHandler(() => {
      called.push('lower');
      return true;
    });
    registerBackHandler(() => {
      called.push('upper');
      unregLower();
      return false;
    });

    expect(dispatchBackButton()).toBe(false);
    expect(called).toEqual(['upper']);
  });

  it('continues dispatching when a handler throws an error', () => {
    const bottom = vi.fn(() => true);
    registerBackHandler(bottom);
    registerBackHandler(() => {
      throw new Error('boom');
    });

    expect(dispatchBackButton()).toBe(true);
    expect(bottom).toHaveBeenCalledTimes(1);
  });

  it('dispatches higher BACK_LAYER before more-recently registered lower layers while preserving same-layer LIFO', () => {
    const calls: string[] = [];
    registerBackHandler(() => {
      calls.push('sheet-old');
      return true;
    }, BACK_LAYER.SHEET);
    registerBackHandler(() => {
      calls.push('modal');
      return true;
    }, BACK_LAYER.MODAL);
    registerBackHandler(() => {
      calls.push('mode-late');
      return true;
    }, BACK_LAYER.MODE);
    registerBackHandler(() => {
      calls.push('view-late');
      return true;
    }, BACK_LAYER.VIEW);
    registerBackHandler(() => {
      calls.push('sheet-new');
      return true;
    }, BACK_LAYER.SHEET);

    expect(dispatchBackButton()).toBe(true);
    expect(calls).toEqual(['modal']);
  });

  it('falls through from a non-consuming higher layer to the newest lower-layer handler', () => {
    const calls: string[] = [];
    registerBackHandler(() => {
      calls.push('sheet-1');
      return true;
    }, BACK_LAYER.SHEET);
    registerBackHandler(() => {
      calls.push('sheet-2');
      return true;
    }, BACK_LAYER.SHEET);
    registerBackHandler(() => {
      calls.push('lightbox-pass');
      return false;
    }, BACK_LAYER.LIGHTBOX);
    registerBackHandler(() => {
      calls.push('modal-pass');
      return false;
    }, BACK_LAYER.MODAL);

    expect(dispatchBackButton()).toBe(true);
    expect(calls).toEqual(['lightbox-pass', 'modal-pass', 'sheet-2']);
  });
});

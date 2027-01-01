// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_BLOCKED_BOARDS, STORAGE_KEY } from './appStorePersistence';
import { AppStoreProvider, useAppModeration, useAppStoreActions } from './useAppStore';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    key: (i) => Array.from(map.keys())[i] ?? null,
    removeItem: (k) => map.delete(k),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

describe('blockedBoards store persistence & guards (#79)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  it('adds, deduplicates case-insensitively, validates, caps, persists, and removes blockedBoards', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        blockedBoards: ['Gossiping', 'gossiping', '../evil', 'bad board', 'C_Chat', ''],
      }),
    );

    let mod!: ReturnType<typeof useAppModeration>;
    let actions!: ReturnType<typeof useAppStoreActions>;
    function Harness() {
      mod = useAppModeration();
      actions = useAppStoreActions();
      return null;
    }

    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => {
      root.render(
        <AppStoreProvider>
          <Harness />
        </AppStoreProvider>,
      );
    });

    expect(mod.blockedBoards).toEqual(['Gossiping', 'C_Chat']);
    expect(mod.isBlockedBoard('gossiping')).toBe(true);
    expect(mod.isBlockedBoard('NBA')).toBe(false);

    act(() => {
      actions.addBlockedBoard('   ');
      actions.addBlockedBoard('has space');
      actions.addBlockedBoard('../etc');
      actions.addBlockedBoard('GOSSIPING');
      actions.addBlockedBoard('Boy-Girl');
    });
    expect(mod.blockedBoards).toEqual(['Boy-Girl', 'Gossiping', 'C_Chat']);
    expect(mod.isBlockedBoard('boy-girl')).toBe(true);

    act(() => {
      actions.removeBlockedBoard('gossiping');
    });
    expect(mod.blockedBoards).toEqual(['Boy-Girl', 'C_Chat']);
    expect(mod.isBlockedBoard('Gossiping')).toBe(false);

    // Enforces MAX_BLOCKED_BOARDS cap.
    act(() => {
      for (let i = 0; i < MAX_BLOCKED_BOARDS + 10; i++) {
        actions.addBlockedBoard(`Board${i}`);
      }
    });
    expect(mod.blockedBoards).toHaveLength(MAX_BLOCKED_BOARDS);

    act(() => root.unmount());
    el.remove();
  });
});

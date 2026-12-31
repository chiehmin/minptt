// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useMultiSelect, type UseMultiSelectResult } from './useMultiSelect';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mountMultiSelect(initialValidKeys?: readonly string[]) {
  let latest!: UseMultiSelectResult;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  function Probe({ validKeys }: { validKeys?: readonly string[] }) {
    latest = useMultiSelect(validKeys);
    return null;
  }

  act(() => {
    root.render(<Probe validKeys={initialValidKeys} />);
  });

  return {
    get state() {
      return latest;
    },
    rerender(nextValidKeys?: readonly string[]) {
      act(() => {
        root.render(<Probe validKeys={nextValidKeys} />);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('useMultiSelect', () => {
  it('supports enter (empty or pre-selected), toggle, clearSelection, and exit', () => {
    const keys = ['nba:1', 'nba:2', 'nba:3'];
    const mounted = mountMultiSelect(keys);
    try {
      expect(mounted.state.active).toBe(false);
      expect(mounted.state.selectedCount).toBe(0);

      act(() => mounted.state.enter('nba:2'));
      expect(mounted.state.active).toBe(true);
      expect(mounted.state.selectedCount).toBe(1);
      expect(mounted.state.isSelected('nba:2')).toBe(true);
      expect(mounted.state.isSelected('nba:1')).toBe(false);

      act(() => mounted.state.toggle('nba:1'));
      expect(mounted.state.selectedCount).toBe(2);
      expect(mounted.state.isSelected('nba:1')).toBe(true);

      act(() => mounted.state.toggle('nba:2'));
      expect(mounted.state.selectedCount).toBe(1);
      expect(mounted.state.isSelected('nba:2')).toBe(false);

      act(() => mounted.state.clearSelection());
      expect(mounted.state.active).toBe(true);
      expect(mounted.state.selectedCount).toBe(0);

      act(() => mounted.state.selectAll(['nba:1', 'nba:3']));
      const setRef = mounted.state.selectedKeys;
      act(() => mounted.state.selectAll(['nba:1']));
      expect(mounted.state.selectedKeys).toBe(setRef);
      act(() => mounted.state.deselect('nba:missing'));
      expect(mounted.state.selectedKeys).toBe(setRef);
      act(() => mounted.state.deselect('nba:1'));
      expect(Array.from(mounted.state.selectedKeys)).toEqual(['nba:3']);

      act(() => mounted.state.exit());
      expect(mounted.state.active).toBe(false);
      expect(mounted.state.selectedCount).toBe(0);
    } finally {
      mounted.unmount();
    }
  });

  it('toggles selection for visible subsets without discarding hidden selections', () => {
    const allKeys = ['nba:1', 'nba:2', 'c_chat:3'];
    const mounted = mountMultiSelect(allKeys);
    try {
      act(() => mounted.state.enter('c_chat:3'));

      const visibleNba = ['nba:1', 'nba:2'];
      expect(mounted.state.areAllSelected(visibleNba)).toBe(false);
      expect(mounted.state.areAllSelected([])).toBe(false);

      // Select all visible NBA items while keeping hidden c_chat:3 selected
      act(() => mounted.state.toggleSelectAll(visibleNba));
      expect(mounted.state.areAllSelected(visibleNba)).toBe(true);
      expect(mounted.state.selectedCount).toBe(3);
      expect(mounted.state.isSelected('c_chat:3')).toBe(true);

      // Deselect only the visible NBA subset
      act(() => mounted.state.toggleSelectAll(visibleNba));
      expect(mounted.state.areAllSelected(visibleNba)).toBe(false);
      expect(Array.from(mounted.state.selectedKeys)).toEqual(['c_chat:3']);

      // Empty visible array is a no-op
      act(() => mounted.state.toggleSelectAll([]));
      expect(Array.from(mounted.state.selectedKeys)).toEqual(['c_chat:3']);
    } finally {
      mounted.unmount();
    }
  });

  it('prunes vanished keys when validKeys shrinks and avoids reallocating when unchanged', () => {
    const mounted = mountMultiSelect(['nba:1', 'nba:2', 'nba:3']);
    try {
      act(() => {
        mounted.state.enter();
        mounted.state.selectAll(['nba:1', 'nba:3']);
      });
      const prevSet = mounted.state.selectedKeys;

      // New array containing both selected keys -> preserves Set identity
      mounted.rerender(['nba:1', 'nba:3', 'nba:4']);
      expect(mounted.state.selectedKeys).toBe(prevSet);

      // Remove nba:1 -> pruned cleanly, nba:3 preserved
      mounted.rerender(['nba:3', 'nba:4']);
      expect(Array.from(mounted.state.selectedKeys)).toEqual(['nba:3']);
      expect(mounted.state.selectedCount).toBe(1);
    } finally {
      mounted.unmount();
    }
  });
});

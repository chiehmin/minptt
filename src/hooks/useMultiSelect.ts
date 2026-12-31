import { useCallback, useEffect, useState } from 'react';

export interface UseMultiSelectResult {
  active: boolean;
  selectedKeys: ReadonlySet<string>;
  selectedCount: number;
  isSelected: (key: string) => boolean;
  enter: (initialKey?: string) => void;
  exit: () => void;
  toggle: (key: string) => void;
  selectAll: (keys: readonly string[]) => void;
  clearSelection: () => void;
  areAllSelected: (keys: readonly string[]) => boolean;
  toggleSelectAll: (keys: readonly string[]) => void;
}

/**
 * Reusable string-keyed multi-select state for list views (e.g. bookmarks, reading history).
 * Automatically prunes selections whose keys disappear from `validKeys` without reallocating
 * state when nothing changed.
 */
export function useMultiSelect(validKeys?: readonly string[]): UseMultiSelectResult {
  const [active, setActive] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!validKeys) return;
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const validSet = new Set(validKeys);
      let changed = false;
      for (const key of prev) {
        if (!validSet.has(key)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const key of prev) {
        if (validSet.has(key)) {
          next.add(key);
        }
      }
      return next;
    });
  }, [validKeys]);

  const enter = useCallback((initialKey?: string) => {
    setActive(true);
    setSelectedKeys(initialKey !== undefined ? new Set([initialKey]) : new Set());
  }, []);

  const exit = useCallback(() => {
    setActive(false);
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const toggle = useCallback((key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const selectAll = useCallback((keys: readonly string[]) => {
    setSelectedKeys((prev) => {
      let added = false;
      for (const key of keys) {
        if (!prev.has(key)) {
          added = true;
          break;
        }
      }
      if (!added) return prev;
      const next = new Set(prev);
      for (const key of keys) {
        next.add(key);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const isSelected = useCallback((key: string) => selectedKeys.has(key), [selectedKeys]);

  const areAllSelected = useCallback(
    (keys: readonly string[]) => keys.length > 0 && keys.every((key) => selectedKeys.has(key)),
    [selectedKeys],
  );

  const toggleSelectAll = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    setSelectedKeys((prev) => {
      const all = keys.every((key) => prev.has(key));
      const next = new Set(prev);
      if (all) {
        for (const key of keys) {
          next.delete(key);
        }
      } else {
        for (const key of keys) {
          next.add(key);
        }
      }
      return next;
    });
  }, []);

  return {
    active,
    selectedKeys,
    selectedCount: selectedKeys.size,
    isSelected,
    enter,
    exit,
    toggle,
    selectAll,
    clearSelection,
    areAllSelected,
    toggleSelectAll,
  };
}

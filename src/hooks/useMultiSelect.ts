import { useCallback, useEffect, useState } from 'react';

export interface UseMultiSelectResult<T extends string | number = string> {
  active: boolean;
  selectedKeys: ReadonlySet<T>;
  selectedCount: number;
  isSelected: (key: T) => boolean;
  enter: (initialKey?: T) => void;
  exit: () => void;
  toggle: (key: T) => void;
  deselect: (key: T) => void;
  selectAll: (keys: readonly T[]) => void;
  clearSelection: () => void;
  areAllSelected: (keys: readonly T[]) => boolean;
  toggleSelectAll: (keys: readonly T[]) => void;
}

/**
 * Reusable multi-select state for list views (e.g. bookmarks, reading history, mail inbox).
 * Automatically prunes selections whose keys disappear from `validKeys` without reallocating
 * state when nothing changed.
 */
export function useMultiSelect<T extends string | number = string>(
  validKeys?: readonly T[],
): UseMultiSelectResult<T> {
  const [active, setActive] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<T>>(() => new Set());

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
      const next = new Set<T>();
      for (const key of prev) {
        if (validSet.has(key)) {
          next.add(key);
        }
      }
      return next;
    });
  }, [validKeys]);

  const enter = useCallback((initialKey?: T) => {
    setActive(true);
    setSelectedKeys(initialKey !== undefined ? new Set([initialKey]) : new Set());
  }, []);

  const exit = useCallback(() => {
    setActive(false);
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const toggle = useCallback((key: T) => {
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

  const deselect = useCallback((key: T) => {
    setSelectedKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const selectAll = useCallback((keys: readonly T[]) => {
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

  const isSelected = useCallback((key: T) => selectedKeys.has(key), [selectedKeys]);

  const areAllSelected = useCallback(
    (keys: readonly T[]) => keys.length > 0 && keys.every((key) => selectedKeys.has(key)),
    [selectedKeys],
  );

  const toggleSelectAll = useCallback((keys: readonly T[]) => {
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
    deselect,
    selectAll,
    clearSelection,
    areAllSelected,
    toggleSelectAll,
  };
}

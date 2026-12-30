import { describe, expect, it } from 'vitest';
import type { FavoriteTreeNode } from '../../shared/types';
import {
  addTopLevelBoardToTree,
  applyBoardMove,
  getTopLevelBoardIndex,
  moveTopLevelBoardByIndex,
  reconcileTopLevelBoardsInTree,
  removeTopLevelBoardFromTree,
  sanitizeFavoriteTree,
} from './favoriteTreeOps';

describe('favoriteTreeOps', () => {
  it('sanitizes invalid inputs and rejects trees exceeding max nesting depth', () => {
    expect(sanitizeFavoriteTree(null)).toBeNull();
    expect(sanitizeFavoriteTree('bad')).toBeNull();
    expect(sanitizeFavoriteTree([])).toEqual([]);
    expect(sanitizeFavoriteTree([{ kind: 'board', board: 'NBA' }], 9)).toBeNull();

    const cleaned = sanitizeFavoriteTree([
      { kind: 'board', board: 'NBA' },
      { kind: 'separator' },
      { kind: 'folder', title: 'Tech', items: [{ kind: 'board', board: 'Soft_Job' }] },
      { kind: 'unknown' },
    ]);
    expect(cleaned).toEqual([
      { kind: 'board', board: 'NBA' },
      { kind: 'separator' },
      { kind: 'folder', title: 'Tech', items: [{ kind: 'board', board: 'Soft_Job' }] },
    ]);
  });

  it('moves, adds, removes, and reconciles top-level boards while preserving folders and separators', () => {
    const base: FavoriteTreeNode[] = [
      { kind: 'board', board: 'Gossiping' },
      { kind: 'separator' },
      { kind: 'folder', title: 'Games', items: [{ kind: 'board', board: 'Steam' }] },
      { kind: 'board', board: 'NBA' },
      { kind: 'board', board: 'Stock' },
    ];

    expect(getTopLevelBoardIndex(base, 'nba')).toBe(1);
    expect(getTopLevelBoardIndex(base, 'steam')).toBe(-1);

    const moved = moveTopLevelBoardByIndex(base, 2, 0);
    expect(moved[0]).toEqual({ kind: 'board', board: 'Stock' });
    expect(moved.some((n) => n.kind === 'folder' && n.title === 'Games')).toBe(true);
    expect(moved.some((n) => n.kind === 'separator')).toBe(true);

    // Out-of-bounds or no-op returns same reference
    expect(moveTopLevelBoardByIndex(base, -1, 0)).toBe(base);
    expect(moveTopLevelBoardByIndex(base, 1, 1)).toBe(base);

    const added = addTopLevelBoardToTree(base, 'Baseball');
    expect(added).not.toBeNull();
    expect(getTopLevelBoardIndex(added!, 'baseball')).toBeGreaterThanOrEqual(0);
    const removed = removeTopLevelBoardFromTree(added, 'Baseball');
    expect(removed).not.toBeNull();
    expect(getTopLevelBoardIndex(removed!, 'baseball')).toBe(-1);

    // Reconcile drops removed top-level boards (leaving leading separator/folder anchored),
    // keeps folder-only Steam nested, and appends new top-level boards
    const reconciled = reconcileTopLevelBoardsInTree(base, ['NBA', 'Steam', 'C_Chat']);
    expect(reconciled).toEqual([
      { kind: 'separator' },
      { kind: 'folder', title: 'Games', items: [{ kind: 'board', board: 'Steam' }] },
      { kind: 'board', board: 'NBA' },
      { kind: 'board', board: 'C_Chat' },
    ]);

    expect(applyBoardMove(['A', 'B', 'C'], 'c', 0)).toEqual(['C', 'A', 'B']);
    expect(applyBoardMove(['A', 'B'], 'Missing', 0)).toEqual(['A', 'B']);
  });
});

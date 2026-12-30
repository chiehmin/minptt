import {
  flattenFavoriteBoards,
  type FavoriteBoardItem,
  type FavoriteTreeNode,
} from '../../shared/types';
import type { PendingFavoriteOp, PendingMoveOp } from './appStoreTypes';

export function sanitizeFavoriteTree(raw: unknown, depth = 0): FavoriteTreeNode[] | null {
  if (!Array.isArray(raw) || depth > 8) return null;
  const out: FavoriteTreeNode[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const pttIndex =
      typeof rec.pttIndex === 'number' && Number.isInteger(rec.pttIndex) && rec.pttIndex >= 0
        ? rec.pttIndex
        : undefined;
    if (rec.kind === 'board') {
      const board = typeof rec.board === 'string' ? rec.board.trim() : '';
      if (!board) continue;
      out.push(
        pttIndex !== undefined ? { kind: 'board', board, pttIndex } : { kind: 'board', board },
      );
    } else if (rec.kind === 'folder') {
      const title = typeof rec.title === 'string' ? rec.title.trim() : '';
      if (!title) continue;
      const items = Array.isArray(rec.items)
        ? (sanitizeFavoriteTree(rec.items, depth + 1) ?? [])
        : [];
      out.push(
        pttIndex !== undefined
          ? { kind: 'folder', title, pttIndex, items }
          : { kind: 'folder', title, items },
      );
    } else if (rec.kind === 'separator') {
      out.push(pttIndex !== undefined ? { kind: 'separator', pttIndex } : { kind: 'separator' });
    }
  }
  if (raw.length > 0 && out.length === 0) return null;
  return out;
}

export function addTopLevelBoardToTree(
  tree: FavoriteTreeNode[] | null,
  board: string,
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const lower = board.toLowerCase();
  if (tree.some((node) => node.kind === 'board' && node.board.toLowerCase() === lower)) {
    return tree;
  }
  return [...tree, { kind: 'board', board }];
}

export function removeTopLevelBoardFromTree(
  tree: FavoriteTreeNode[] | null,
  board: string,
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const lower = board.toLowerCase();
  const next = tree.filter(
    (node) => !(node.kind === 'board' && node.board.toLowerCase() === lower),
  );
  return next.length === tree.length ? tree : next;
}

export function restoreTopLevelBoardInTree(
  tree: FavoriteTreeNode[] | null,
  board: string,
  topLevelIdx: number,
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const lower = board.toLowerCase();
  if (tree.some((node) => node.kind === 'board' && node.board.toLowerCase() === lower)) {
    return tree;
  }
  const next = [...tree];
  let seenTopBoards = 0;
  let insertAt = next.length;
  for (let i = 0; i < next.length; i++) {
    if (next[i].kind === 'board') {
      if (seenTopBoards === topLevelIdx) {
        insertAt = i;
        break;
      }
      seenTopBoards++;
    }
  }
  next.splice(insertAt, 0, { kind: 'board', board });
  return next;
}

export function syncTreeTopLevelOrderFromBoards(
  tree: FavoriteTreeNode[] | null,
  orderedBoards: readonly string[],
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const topBoardByLower = new Map<string, FavoriteBoardItem>();
  const topBoardsInOrigOrder: FavoriteBoardItem[] = [];
  for (const node of tree) {
    if (node.kind === 'board') {
      const lower = node.board.toLowerCase();
      if (!topBoardByLower.has(lower)) {
        topBoardByLower.set(lower, node);
        topBoardsInOrigOrder.push(node);
      }
    }
  }
  if (topBoardsInOrigOrder.length <= 1) return tree;

  const reorderedTopBoards: FavoriteBoardItem[] = [];
  const used = new Set<string>();
  for (const board of orderedBoards) {
    const lower = board.toLowerCase();
    const node = topBoardByLower.get(lower);
    if (node && !used.has(lower)) {
      used.add(lower);
      reorderedTopBoards.push(node);
    }
  }
  for (const node of topBoardsInOrigOrder) {
    const lower = node.board.toLowerCase();
    if (!used.has(lower)) {
      used.add(lower);
      reorderedTopBoards.push(node);
    }
  }

  let cursor = 0;
  let changed = false;
  const nextTree = tree.map((node) => {
    if (node.kind !== 'board') return node;
    const replacement = reorderedTopBoards[cursor++] ?? node;
    if (replacement !== node) changed = true;
    return replacement;
  });
  return changed ? nextTree : tree;
}

export function hasTopLevelBoard(tree: readonly FavoriteTreeNode[], lower: string): boolean {
  return tree.some((node) => node.kind === 'board' && node.board.toLowerCase() === lower);
}

export function getTopLevelBoardIndex(tree: readonly FavoriteTreeNode[], lower: string): number {
  let idx = 0;
  for (const node of tree) {
    if (node.kind === 'board') {
      if (node.board.toLowerCase() === lower) return idx;
      idx++;
    }
  }
  return -1;
}

export function sameTopLevelBoardOrder(
  tree: readonly FavoriteTreeNode[],
  expectedBoards: readonly string[],
): boolean {
  let idx = 0;
  for (const node of tree) {
    if (node.kind !== 'board') continue;
    if (idx >= expectedBoards.length) return false;
    if (node.board.toLowerCase() !== expectedBoards[idx].toLowerCase()) return false;
    idx++;
  }
  return idx === expectedBoards.length;
}

export function moveTopLevelBoardByIndex(
  tree: FavoriteTreeNode[],
  fromTopIndex: number,
  toTopIndex: number,
): FavoriteTreeNode[] {
  const topBoardTreeIndices: number[] = [];
  for (let i = 0; i < tree.length; i++) {
    if (tree[i].kind === 'board') {
      topBoardTreeIndices.push(i);
    }
  }
  if (
    topBoardTreeIndices.length <= 1 ||
    fromTopIndex < 0 ||
    fromTopIndex >= topBoardTreeIndices.length
  ) {
    return tree;
  }
  const clampedTo = Math.max(0, Math.min(topBoardTreeIndices.length - 1, toTopIndex));
  if (fromTopIndex === clampedTo) return tree;
  const treeFromIdx = topBoardTreeIndices[fromTopIndex];
  const treeToIdx = topBoardTreeIndices[clampedTo];
  const next = [...tree];
  const [moved] = next.splice(treeFromIdx, 1);
  next.splice(treeToIdx, 0, moved);
  return next;
}

export function moveTopLevelBoardInTree(
  tree: FavoriteTreeNode[],
  board: string,
  toTopIndex: number,
): FavoriteTreeNode[] {
  const lower = board.toLowerCase();
  const curIdx = getTopLevelBoardIndex(tree, lower);
  if (curIdx < 0) return tree;
  return moveTopLevelBoardByIndex(tree, curIdx, toTopIndex);
}

export function reconcileTopLevelBoardsInTree(
  prevTree: FavoriteTreeNode[],
  incomingBoards: readonly string[],
): FavoriteTreeNode[] {
  const prevTopLowers = new Set<string>();
  const prevTopNodesByLower = new Map<string, FavoriteBoardItem>();
  for (const node of prevTree) {
    if (node.kind === 'board') {
      const lower = node.board.toLowerCase();
      prevTopLowers.add(lower);
      if (!prevTopNodesByLower.has(lower)) {
        prevTopNodesByLower.set(lower, node);
      }
    }
  }
  const folderBoardLowers = new Set(
    flattenFavoriteBoards(prevTree.filter((node) => node.kind === 'folder')).map((b) =>
      b.toLowerCase(),
    ),
  );

  const desiredTopBoards: FavoriteBoardItem[] = [];
  const desiredTopSet = new Set<string>();
  for (const rawBoard of incomingBoards) {
    const clean = rawBoard.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (desiredTopSet.has(lower)) continue;
    if (prevTopLowers.has(lower) || !folderBoardLowers.has(lower)) {
      desiredTopSet.add(lower);
      const prevNode = prevTopNodesByLower.get(lower);
      desiredTopBoards.push(
        prevNode?.pttIndex !== undefined
          ? { kind: 'board', board: clean, pttIndex: prevNode.pttIndex }
          : { kind: 'board', board: clean },
      );
    }
  }

  const keptNodes = prevTree.filter(
    (node) => node.kind !== 'board' || desiredTopSet.has(node.board.toLowerCase()),
  );
  let cursor = 0;
  const rebuilt = keptNodes.map((node) => {
    if (node.kind !== 'board') return node;
    return desiredTopBoards[cursor++] ?? node;
  });
  while (cursor < desiredTopBoards.length) {
    rebuilt.push(desiredTopBoards[cursor++]);
  }
  return rebuilt;
}

export function applyPendingToggleOpsToTree(
  tree: FavoriteTreeNode[] | null,
  ownerLower: string,
  pendingOps: Map<string, PendingFavoriteOp>,
): FavoriteTreeNode[] | null {
  if (!tree || pendingOps.size === 0) return tree;
  let next: FavoriteTreeNode[] | null = tree;
  for (const [, op] of pendingOps.entries()) {
    if (op.owner !== ownerLower) continue;
    if (op.action === 'add') {
      next = addTopLevelBoardToTree(next, op.board);
    } else if (op.action === 'remove') {
      next = removeTopLevelBoardFromTree(next, op.board);
    }
  }
  return next;
}

export function applyPendingToggleOps(
  boards: string[],
  ownerLower: string,
  pendingOps: Map<string, PendingFavoriteOp>,
): string[] {
  if (pendingOps.size === 0) return boards;
  const merged = [...boards];
  for (const [lower, op] of pendingOps.entries()) {
    if (op.owner !== ownerLower) continue;
    const idx = merged.findIndex((b) => b.toLowerCase() === lower);
    if (op.action === 'add' && idx < 0) {
      merged.push(op.board);
    } else if (op.action === 'remove' && idx >= 0) {
      merged.splice(idx, 1);
    }
  }
  return merged;
}

export function markPendingMovesAfterToggle(
  pendingMoves: readonly PendingMoveOp[],
  ownerLower: string,
): void {
  for (const moveOp of pendingMoves) {
    if (moveOp.owner === ownerLower) {
      moveOp.hadToggleAfter = true;
    }
  }
}

export function applyBoardMove(list: readonly string[], board: string, toIndex: number): string[] {
  if (list.length <= 1) return [...list];
  const lower = board.toLowerCase();
  const curIdx = list.findIndex((b) => b.toLowerCase() === lower);
  if (curIdx < 0) return [...list];
  const clampedTo = Math.max(0, Math.min(list.length - 1, toIndex));
  if (curIdx === clampedTo) return [...list];
  const next = [...list];
  const [moved] = next.splice(curIdx, 1);
  next.splice(clampedTo, 0, moved);
  return next;
}

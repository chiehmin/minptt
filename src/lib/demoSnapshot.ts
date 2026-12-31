import type {
  ArticleDetail,
  ArticleSummary,
  BoardClassEntry,
  BoardClassResponse,
  BoardInfo,
  BoardPageResponse,
  HotArticlesResponse,
} from '../../shared/types';
import { PTT_ROOT_CLASS_ID } from '../../shared/pttParserCore';
import {
  DEMO_SNAPSHOT_MISSING_NOTICE,
  getDemoSnapshotUrl,
} from './demoMode';

export interface DemoSnapshot {
  version: 1;
  generatedAt: string;
  hotBoards: BoardInfo[];
  hotArticles: HotArticlesResponse;
  boards: Record<string, BoardPageResponse>;
  articles: Record<string, ArticleDetail>;
  stats?: {
    boardCount: number;
    hotArticleCount: number;
    articleDetailCount: number;
    pinnedCount?: number;
  };
}

export interface DemoSnapshotMeta {
  generatedAt: string;
  boardCount: number;
  articleDetailCount: number;
}

let cachedSnapshot: DemoSnapshot | null = null;
let inflightSnapshot: Promise<DemoSnapshot> | null = null;
const metaListeners = new Set<(meta: DemoSnapshotMeta | null) => void>();

function extractMeta(snapshot: DemoSnapshot | null): DemoSnapshotMeta | null {
  if (!snapshot) return null;
  return {
    generatedAt: snapshot.generatedAt,
    boardCount: snapshot.stats?.boardCount ?? Object.keys(snapshot.boards || {}).length,
    articleDetailCount:
      snapshot.stats?.articleDetailCount ?? Object.keys(snapshot.articles || {}).length,
  };
}

function notifyMetaListeners(): void {
  const meta = extractMeta(cachedSnapshot);
  for (const listener of metaListeners) {
    try {
      listener(meta);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getLoadedDemoSnapshot(): DemoSnapshot | null {
  return cachedSnapshot;
}

export function getLoadedDemoSnapshotMeta(): DemoSnapshotMeta | null {
  return extractMeta(cachedSnapshot);
}

export function subscribeDemoSnapshotMeta(
  listener: (meta: DemoSnapshotMeta | null) => void,
): () => void {
  metaListeners.add(listener);
  return () => {
    metaListeners.delete(listener);
  };
}

export function setDemoSnapshotForTests(snapshot: DemoSnapshot | null): void {
  cachedSnapshot = snapshot;
  inflightSnapshot = null;
  notifyMetaListeners();
}

export function clearDemoSnapshotCacheForTests(): void {
  cachedSnapshot = null;
  inflightSnapshot = null;
  notifyMetaListeners();
}

export async function loadDemoSnapshot(): Promise<DemoSnapshot> {
  if (cachedSnapshot) return cachedSnapshot;
  if (inflightSnapshot) return inflightSnapshot;

  const url = getDemoSnapshotUrl();
  const req = (async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15_000) : null;
    try {
      const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (!res.ok) {
        throw new Error(`無法載入試用快照 (${res.status})`);
      }
      const data = (await res.json()) as DemoSnapshot;
      if (!data || typeof data !== 'object' || !Array.isArray(data.hotBoards)) {
        throw new Error('試用快照格式無效');
      }
      cachedSnapshot = data;
      notifyMetaListeners();
      return data;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  })();

  const tracked = req.finally(() => {
    if (inflightSnapshot === tracked) inflightSnapshot = null;
  });
  inflightSnapshot = tracked;
  return tracked;
}

function normalizeThreadTitle(raw: string): string {
  return raw
    .replace(/^(?:(?:Re|Fw|R)\s*:\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function filterArticlesByQuery(articles: ArticleSummary[], rawQuery: string): ArticleSummary[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return articles;

  const threadMatch = /^thread:(.+)$/i.exec(trimmed);
  if (threadMatch) {
    const needle = normalizeThreadTitle(threadMatch[1]);
    if (!needle) return articles;
    return articles.filter((a) => normalizeThreadTitle(a.title).includes(needle));
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return articles.filter((a) => {
    const titleLower = a.title.toLowerCase();
    const authorLower = a.author.toLowerCase();
    for (const token of tokens) {
      const authorMatch = /^author:(.+)$/i.exec(token);
      if (authorMatch) {
        const target = authorMatch[1].trim().toLowerCase();
        if (target && authorLower !== target) return false;
        continue;
      }
      const recMatch = /^recommend:(-?\d+)$/i.exec(token);
      if (recMatch) {
        const minScore = Number.parseInt(recMatch[1], 10);
        if (Number.isFinite(minScore) && a.pushScore < minScore) return false;
        continue;
      }
      const q = token.toLowerCase();
      const bracketCat = /^\[([^\]]+)\]$/.exec(q);
      if (
        bracketCat &&
        a.category &&
        a.category.trim().toLowerCase() === bracketCat[1].trim()
      ) {
        continue;
      }
      if (!titleLower.includes(q) && !authorLower.includes(q)) {
        return false;
      }
    }
    return true;
  });
}

function collectBoardArticlesFromSnapshot(
  snapshot: DemoSnapshot,
  boardLower: string,
): {
  boardName: string;
  boardPage: BoardPageResponse | null;
  allArticles: ArticleSummary[];
} {
  const boardPage =
    snapshot.boards && Object.prototype.hasOwnProperty.call(snapshot.boards, boardLower)
      ? snapshot.boards[boardLower] ?? null
      : null;
  const seen = new Set<string>();
  const allArticles: ArticleSummary[] = [];

  const pushUnique = (art: ArticleSummary) => {
    if (seen.has(art.id)) return;
    seen.add(art.id);
    allArticles.push(art);
  };

  if (boardPage) {
    for (const art of boardPage.articles) pushUnique(art);
    for (const art of boardPage.pinnedArticles) pushUnique(art);
  }
  for (const art of snapshot.hotArticles?.articles ?? []) {
    if (art.board.toLowerCase() === boardLower) {
      pushUnique(art);
    }
  }

  const boardName =
    boardPage?.board ||
    allArticles[0]?.board ||
    snapshot.hotBoards.find((b) => b.name.toLowerCase() === boardLower)?.name ||
    boardLower;

  return { boardName, boardPage, allArticles };
}

export async function getDemoHotBoards(): Promise<BoardInfo[]> {
  const snapshot = await loadDemoSnapshot();
  return snapshot.hotBoards;
}

const DEMO_CLASS_BASE_ID = 10_001;

export async function getDemoBoardClass(
  classId: number = PTT_ROOT_CLASS_ID,
): Promise<BoardClassResponse> {
  const snapshot = await loadDemoSnapshot();
  const grouped = new Map<string, BoardInfo[]>();
  for (const board of snapshot.hotBoards) {
    const label = board.className.trim() || '其他';
    const list = grouped.get(label);
    if (list) list.push(board);
    else grouped.set(label, [board]);
  }

  const orderedGroups = Array.from(grouped.entries()).sort((a, b) => b[1].length - a[1].length);

  if (classId === PTT_ROOT_CLASS_ID) {
    const entries: BoardClassEntry[] = orderedGroups.map(([label, boards], idx) => ({
      kind: 'class',
      classId: DEMO_CLASS_BASE_ID + idx,
      name: `Demo_${idx + 1}`,
      className: label,
      title: `${label}分類 → ${boards
        .slice(0, 3)
        .map((b) => b.name)
        .join(' / ')}（共 ${boards.length} 板）`,
    }));
    return { classId, entries };
  }

  const groupIdx = classId - DEMO_CLASS_BASE_ID;
  if (groupIdx >= 0 && groupIdx < orderedGroups.length) {
    const [, boards] = orderedGroups[groupIdx];
    const entries: BoardClassEntry[] = boards.map((b) => ({
      kind: 'board',
      name: b.name,
      nuser: b.nuser,
      nuserRaw: b.nuserRaw,
      className: b.className,
      title: b.title,
    }));
    return { classId, entries };
  }

  throw new Error(`找不到分類目錄 (#${classId})`);
}

export async function getDemoHotArticles(): Promise<HotArticlesResponse> {
  const snapshot = await loadDemoSnapshot();
  return snapshot.hotArticles;
}

export async function getDemoBoardPage(params: {
  board: string;
  page?: number | null;
  query?: string | null;
}): Promise<BoardPageResponse> {
  const snapshot = await loadDemoSnapshot();
  const boardLower = params.board.trim().toLowerCase();
  const { boardName, boardPage, allArticles } = collectBoardArticlesFromSnapshot(
    snapshot,
    boardLower,
  );

  if (!boardPage && allArticles.length === 0) {
    throw new Error(DEMO_SNAPSHOT_MISSING_NOTICE);
  }

  const trimmedQuery = params.query?.trim() || null;
  if (trimmedQuery) {
    const matched = filterArticlesByQuery(allArticles, trimmedQuery);
    return {
      board: boardName,
      page: 1,
      prevPage: null,
      nextPage: null,
      query: trimmedQuery,
      articles: matched,
      pinnedArticles: [],
    };
  }

  if (params.page && params.page > 1) {
    return {
      board: boardName,
      page: params.page,
      prevPage: null,
      nextPage: null,
      query: null,
      articles: [],
      pinnedArticles: [],
    };
  }

  if (boardPage) {
    return {
      ...boardPage,
      prevPage: null,
      nextPage: null,
      query: null,
    };
  }

  return {
    board: boardName,
    page: 1,
    prevPage: null,
    nextPage: null,
    query: null,
    articles: allArticles,
    pinnedArticles: [],
  };
}

export async function getDemoArticleDetail(params: {
  board: string;
  articleId: string;
}): Promise<ArticleDetail> {
  const snapshot = await loadDemoSnapshot();
  const boardLower = params.board.trim().toLowerCase();
  const cleanId = params.articleId.replace(/\.html$/i, '').trim();
  const exactKey = `${boardLower}:${cleanId}`;
  const detail =
    snapshot.articles && Object.prototype.hasOwnProperty.call(snapshot.articles, exactKey)
      ? snapshot.articles[exactKey]
      : undefined;
  if (!detail) {
    throw new Error(DEMO_SNAPSHOT_MISSING_NOTICE);
  }
  return detail;
}

export async function getDemoArticlePreviewDetail(params: {
  board: string;
  articleId: string;
}): Promise<ArticleDetail> {
  return getDemoArticleDetail(params);
}

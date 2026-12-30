// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectHasAnsiArt } from '../../shared/pttParserCore';
import type { ArticleDetail } from '../../shared/types';
import { parseArticle, parseBoardPage } from '../../server/pttParser';
import { parseArticleDom, parseBoardPageDom } from './pttHtmlParser';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const GOLDEN_DIR = join(REPO_ROOT, 'scripts/fixtures/ui-golden');
const DEMO_SNAPSHOT_PATH = join(REPO_ROOT, 'site/demo-snapshot.json');

interface GoldenArticleSpec {
  id: string;
  kind: 'real-snapshot' | 'synthetic';
  articleKey: string;
  board: string;
  articleId: string;
  title: string;
  capturedAt: string;
  purpose: string;
  expected: {
    hasAnsiArt: boolean;
    commentMode: 'legacy' | 'nest';
    minPushes: number;
    exactPushes?: number;
    hasMedia?: boolean;
    hasRating?: boolean;
  };
}

interface GoldenHtmlSpec {
  id: string;
  file: string;
  kind: 'article' | 'board';
  board: string;
  articleId?: string;
  over18Confirmed: boolean;
  includeInGoldenArticles?: boolean;
  purpose: string;
  expected: Record<string, unknown>;
}

interface GoldenManifest {
  version: number;
  pttFormatVersion: number;
  capturedAt: string;
  articles: GoldenArticleSpec[];
  htmlFixtures: GoldenHtmlSpec[];
}

const manifest = JSON.parse(
  readFileSync(join(GOLDEN_DIR, 'manifest.json'), 'utf8'),
) as GoldenManifest;
const goldenArticles = JSON.parse(
  readFileSync(join(GOLDEN_DIR, 'articles.json'), 'utf8'),
) as Record<string, ArticleDetail>;

describe('Deterministic UI golden corpus (scripts/fixtures/ui-golden)', () => {
  beforeAll(() => {
    const happyDom = (
      window as unknown as {
        happyDOM?: { settings?: { handleDisabledFileLoadingAsSuccess?: boolean } };
      }
    ).happyDOM;
    if (happyDom?.settings) {
      happyDom.settings.handleDisabledFileLoadingAsSuccess = true;
    }
  });
  it('has valid schema metadata and every manifest article present', () => {
    expect(manifest.version).toBe(1);
    expect(manifest.pttFormatVersion).toBeGreaterThanOrEqual(1);
    expect(manifest.articles.length).toBeGreaterThanOrEqual(9);
    expect(manifest.htmlFixtures.length).toBeGreaterThanOrEqual(12);

    const registeredHtmlFiles = new Set(manifest.htmlFixtures.map((fx) => fx.file));
    const diskHtmlFiles = readdirSync(join(GOLDEN_DIR, 'html'))
      .filter((f) => f.endsWith('.html'))
      .map((f) => `html/${f}`);
    for (const rel of diskHtmlFiles) {
      expect(registeredHtmlFiles.has(rel), `Unregistered HTML fixture on disk: ${rel}`).toBe(true);
    }

    for (const fx of manifest.htmlFixtures) {
      if (fx.kind === 'article' && fx.includeInGoldenArticles && fx.articleId) {
        const key = `${fx.board.toLowerCase()}:${fx.articleId}`;
        expect(goldenArticles[key], `Missing injected HTML fixture ${key} in articles.json`).toBeDefined();
      }
    }

    for (const spec of manifest.articles) {
      expect(spec.purpose.trim().length).toBeGreaterThan(10);
      expect(goldenArticles[spec.articleKey]).toBeDefined();
    }
  });

  for (const spec of manifest.articles) {
    it(`article [${spec.id}] (${spec.board}/${spec.articleId}) matches expected contract`, () => {
      const article = goldenArticles[spec.articleKey];
      expect(article.board).toBe(spec.board);
      expect(article.id).toBe(spec.articleId);

      // Recompute detectHasAnsiArt directly from stored ANSI lines so changes
      // to shared/pttParserCore.ts are always verified even against static JSON.
      expect(detectHasAnsiArt(article.lines)).toBe(spec.expected.hasAnsiArt);
      expect(Boolean(article.hasAnsiArt)).toBe(spec.expected.hasAnsiArt);
      expect(article.commentMode ?? 'legacy').toBe(spec.expected.commentMode);
      expect(article.pushes.length).toBeGreaterThanOrEqual(spec.expected.minPushes);
      if (typeof spec.expected.exactPushes === 'number') {
        expect(article.pushes.length).toBe(spec.expected.exactPushes);
      }
      if (typeof spec.expected.hasMedia === 'boolean') {
        expect((article.media?.length ?? 0) > 0).toBe(spec.expected.hasMedia);
      }
      if (spec.expected.hasRating) {
        expect(article.rating?.enabled).toBe(true);
        expect(typeof article.rating?.score).toBe('number');
      }
    });
  }

  for (const fx of manifest.htmlFixtures) {
    it(`HTML fixture [${fx.id}] parses identically on client DOMParser and server Cheerio`, () => {
      const html = readFileSync(join(GOLDEN_DIR, fx.file), 'utf8');
      if (fx.kind === 'article') {
        const domRes = parseArticleDom(html, fx.board, fx.articleId ?? 'M.1.A.001', fx.over18Confirmed);
        const srvRes = parseArticle(html, fx.board, fx.articleId ?? 'M.1.A.001', fx.over18Confirmed);
        expect(domRes).toEqual(srvRes);

        const exp = fx.expected;
        expect(Boolean(domRes.hasAnsiArt)).toBe(exp.hasAnsiArt);
        expect(domRes.commentMode ?? 'legacy').toBe(exp.commentMode);
        if (typeof exp.requiresOver18 === 'boolean') {
          expect(Boolean(domRes.requiresOver18)).toBe(exp.requiresOver18);
        }
        if (typeof exp.pushCount === 'number') {
          expect(domRes.pushes).toHaveLength(exp.pushCount);
        }
        if (typeof exp.score === 'number') {
          expect(domRes.stats.score).toBe(exp.score);
        }
        if (typeof exp.imageCount === 'number') {
          expect(domRes.media).toHaveLength(exp.imageCount);
        }
        if (Array.isArray(exp.includesMediaUrls)) {
          const mediaUrls = domRes.media.map((m) => m.url);
          for (const url of exp.includesMediaUrls as string[]) {
            expect(mediaUrls, `Missing expected media URL ${url}`).toContain(url);
          }
        }
        if (typeof exp.youtubeCount === 'number') {
          const ytSegs = domRes.lines.flatMap((l) => l.segments).filter((s) => s.type === 'youtube');
          expect(ytSegs).toHaveLength(exp.youtubeCount);
        }
        if (typeof exp.includesUrl === 'string') {
          const allUrls = domRes.lines
            .flatMap((l) => l.segments)
            .filter((s) => s.type === 'link')
            .map((s) => s.url);
          expect(allUrls).toContain(exp.includesUrl);
        }
        if (typeof exp.ratingScore === 'number') {
          expect(domRes.rating?.score).toBe(exp.ratingScore);
          expect(domRes.rating?.upvotes).toBe(exp.ratingUpvotes);
          expect(domRes.rating?.downvotes).toBe(exp.ratingDownvotes);
        }
        if (typeof exp.firstPushUserId === 'string') {
          expect(domRes.pushes[0]?.userId).toBe(exp.firstPushUserId);
        }
        if (Array.isArray(exp.forbiddenPushUserIds)) {
          const pushUsers = new Set(domRes.pushes.map((p) => p.userId));
          for (const u of exp.forbiddenPushUserIds as string[]) {
            expect(pushUsers.has(u), `Forbidden pre-origin push userId leaked: ${u}`).toBe(false);
          }
        }
        if (typeof exp.minSignatureLines === 'number') {
          expect(domRes.lines.filter((l) => l.isSignature).length).toBeGreaterThanOrEqual(
            exp.minSignatureLines,
          );
        }
        if (typeof exp.inlineReplyCount === 'number') {
          const totalInline = domRes.pushes.reduce((n, p) => n + (p.inlineReplies?.length ?? 0), 0);
          expect(totalInline).toBe(exp.inlineReplyCount);
        }
        if (typeof exp.titleNotContains === 'string') {
          expect(domRes.title).not.toContain(exp.titleNotContains);
        }
        if (exp.category === null) {
          expect(domRes.category).toBeNull();
        }
        if (typeof exp.maxFloor === 'number') {
          const actualMax = domRes.pushes.reduce((m, p) => Math.max(m, p.floor), 0);
          expect(actualMax).toBe(exp.maxFloor);
        }
      } else {
        const domRes = parseBoardPageDom(html, fx.board, null, null, fx.over18Confirmed);
        const srvRes = parseBoardPage(html, fx.board, null, null, fx.over18Confirmed);
        expect(domRes).toEqual(srvRes);

        const exp = fx.expected;
        expect(Boolean(domRes.requiresOver18)).toBe(exp.requiresOver18);
        if (typeof exp.articleCount === 'number') {
          expect(domRes.articles).toHaveLength(exp.articleCount);
        }
        if (typeof exp.pinnedCount === 'number') {
          expect(domRes.pinnedArticles).toHaveLength(exp.pinnedCount);
        }
        if (typeof exp.deletedCount === 'number') {
          expect(domRes.articles.filter((a) => a.isDeleted)).toHaveLength(exp.deletedCount);
        }
        if (typeof exp.prevPage === 'number') {
          expect(domRes.prevPage).toBe(exp.prevPage);
        }
      }
    });
  }
});

describe('Full site/demo-snapshot.json conservative ANSI invariant', () => {
  it('detects ANSI art on the pinned NBA/Baseball tables without mass false positives across all snapshot articles', () => {
    const demo = JSON.parse(readFileSync(DEMO_SNAPSHOT_PATH, 'utf8')) as {
      articles: Record<string, ArticleDetail>;
    };
    const entries = Object.entries(demo.articles);
    expect(entries.length).toBeGreaterThanOrEqual(50);

    const detectedKeys: string[] = [];
    for (const [key, article] of entries) {
      if (detectHasAnsiArt(article.lines)) {
        detectedKeys.push(key);
      }
    }

    // Pinned real boxscore & stats table must always be detected as ANSI art.
    if (demo.articles['nba:M.1798265140.A.C62']) {
      expect(detectedKeys).toContain('nba:M.1798265140.A.C62');
    }
    if (demo.articles['baseball:M.1798338503.A.67B']) {
      expect(detectedKeys).toContain('baseball:M.1798338503.A.67B');
    }
    // Real prose with ANSI background highlight & photo-heavy post must stay Reading Mode.
    expect(detectedKeys).not.toContain('gossiping:M.1798332486.A.0F7');
    expect(detectedKeys).not.toContain('c_chat:M.1798340569.A.F34');
    expect(detectedKeys).not.toContain('soft_job:M.1797814677.A.688');

    // Guardrail: conservative detector should never classify > 15% of general hot articles as ANSI art.
    expect(detectedKeys.length).toBeGreaterThanOrEqual(2);
    expect(detectedKeys.length / entries.length).toBeLessThanOrEqual(0.15);
  });
});

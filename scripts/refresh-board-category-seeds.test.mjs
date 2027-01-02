import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkSeedAge,
  extractBoardCategorySeeds,
  formatSeedsFile,
  parseArgs,
  parseExistingSeeds,
  SEEDS_FILE_PATH,
  shouldSkipDynamicCategoryBoard,
} from './refresh-board-category-seeds.mjs';

describe('refresh-board-category-seeds', () => {
  it('parses CLI flags with safe bounds', () => {
    expect(parseArgs([])).toMatchObject({ top: 64, pages: 3, maxBoards: 80, dryRun: false, checkAgeDays: null });
    expect(parseArgs(['--dry-run', '--top', '999', '--pages', '2', '--check-age', '7'])).toMatchObject({
      dryRun: true,
      top: 128,
      pages: 2,
      checkAgeDays: 7,
    });
  });

  it('skips boards dominated by slash-encoded dynamic categories (e.g. trade boards)', () => {
    const trade = [
      { category: '賣/台北/皆可' },
      { category: '賣/全國/寄送' },
      { category: '徵/高雄/面交' },
      { category: '估價' },
    ];
    expect(shouldSkipDynamicCategoryBoard(trade)).toBe(true);
    expect(extractBoardCategorySeeds(trade)).toEqual([]);
  });

  it('extracts ranked non-moderator categories and drops one-off noise when >= 3 recur', () => {
    const articles = [
      ...Array.from({ length: 6 }, () => ({ category: '討論' })),
      ...Array.from({ length: 4 }, () => ({ category: '情報' })),
      ...Array.from({ length: 3 }, () => ({ category: '心得' })),
      ...Array.from({ length: 5 }, () => ({ category: '公告' })),
      ...Array.from({ length: 4 }, () => ({ category: '水桶' })),
      ...Array.from({ length: 4 }, () => ({ category: '其他' })),
      ...Array.from({ length: 4 }, () => ({ category: '其它' })),
      ...Array.from({ length: 3 }, () => ({ category: 'CONSTRUCTOR' })),
      { category: '一次性雜訊' },
      { category: '超長奇怪的分類標籤文字' },
      { category: '賣/台北' },
      { category: '已刪', isDeleted: true },
    ];
    expect(extractBoardCategorySeeds(articles)).toEqual(['討論', '情報', '心得']);

    // Case-insensitive deduplication preserves the most frequent casing
    const mixed = [
      { category: 'Live' },
      { category: 'Live' },
      { category: 'LIVE' },
      { category: '討論' },
      { category: '討論' },
    ];
    expect(extractBoardCategorySeeds(mixed)).toEqual(['Live', '討論']);

    // Self-referential board-name tags (e.g. from `Fw: [LoL]`) are excluded case-insensitively.
    const selfRef = [
      ...Array.from({ length: 5 }, () => ({ category: 'LoL' })),
      ...Array.from({ length: 3 }, () => ({ category: 'lol' })),
      ...Array.from({ length: 4 }, () => ({ category: '閒聊' })),
      ...Array.from({ length: 3 }, () => ({ category: '情報' })),
    ];
    expect(extractBoardCategorySeeds(selfRef, 6, 'LoL')).toEqual(['閒聊', '情報']);
  });

  it('round-trips formatted seed output through parseExistingSeeds and parses repo seed file', () => {
    const src = formatSeedsFile(
      [
        ['iOS', ['討論', '情報', '問題']],
        ['NBA', ['BOX', '情報']],
      ],
      '2027-01-01',
    );
    const parsed = parseExistingSeeds(src);
    expect(parsed.updatedAt).toBe('2027-01-01');
    expect(parsed.entries.get('ios')).toEqual({ board: 'iOS', categories: ['討論', '情報', '問題'] });
    expect(parsed.entries.get('nba')).toEqual({ board: 'NBA', categories: ['BOX', '情報'] });

    const repoParsed = parseExistingSeeds(readFileSync(SEEDS_FILE_PATH, 'utf8'));
    expect(repoParsed.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(repoParsed.entries.size).toBeGreaterThanOrEqual(40);
  });

  it('evaluates seed freshness against maxAgeDays', () => {
    const now = Date.parse('2027-01-10T00:00:00Z');
    expect(checkSeedAge('2027-01-09', 7, now).fresh).toBe(true);
    expect(checkSeedAge('2027-01-01', 7, now).fresh).toBe(false);
    expect(checkSeedAge(null, 7, now).fresh).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLEAN_FAVORITES,
  isScreenshotSafeContent,
  isScreenshotSafeTitle,
  selectSafeShowcaseBoards,
} from './capture-appstore-screenshots.mjs';

describe('App Store screenshot 4+ compliance filters (Guideline 2.3.8 / 2.3.9)', () => {
  it('excludes 18+ boards and Stock from default clean showcase favorites', () => {
    const lower = new Set(DEFAULT_CLEAN_FAVORITES.map((b) => b.toLowerCase()));
    for (const forbidden of ['gossiping', 'c_chat', 'hatepolitics', 'sex', 'beauty', 'ac_in', 'stock']) {
      expect(lower.has(forbidden)).toBe(false);
    }
    expect(DEFAULT_CLEAN_FAVORITES.length).toBeGreaterThanOrEqual(6);
  });

  it('rejects military, violent, adult/18+, profane, and removed post titles while keeping clean titles', () => {
    const unsafe = [
      '[新聞] 美軍最快1月打擊古巴',
      '[花邊] 球員對攝影機比中指遭聯盟罰款',
      '(本文已被移除) [user]',
      '已略過 Gossiping 等 4 個 18+ 看板 · 滿 18 歲並納入',
      '[討論] 這隻股票真是靠北',
      '[公告] 水桶名單',
      '[廣宣] 咖啡豆 82 折賣貨便優惠',
      '[販售] 二手磨豆機出清',
      '[新聞] 親曝練球抽菸習慣',
    ];
    for (const title of unsafe) {
      expect(isScreenshotSafeTitle(title), `expected unsafe: ${title}`).toBe(false);
    }

    const safe = [
      '[BOX ] Nuggets 116:108 Warriors',
      '[請益] 如何讓AI撰寫的程式符合內部規範',
      '[情報] iOS 系統更新省電實測分享',
      '[心得] 手沖淺焙衣索比亞咖啡豆紀錄',
      '[省錢] 超商咖啡買一送一活動整理',
    ];
    for (const title of safe) {
      expect(isScreenshotSafeTitle(title), `expected safe: ${title}`).toBe(true);
    }
  });

  it('rejects short or profane/violent body snippets in reader showcase verification', () => {
    expect(isScreenshotSafeContent('太短了')).toBe(false);
    expect(
      isScreenshotSafeContent('這是一篇很長的技術分享文章，討論開發流程與架構設計。'.repeat(6) + '結果坐在椅子上屁股很痛。'),
    ).toBe(false);
    expect(
      isScreenshotSafeContent('這是一篇很長的技術分享文章，討論開發流程與架構設計，包含程式碼審查、自動化測試與持續整合實務經驗。'.repeat(4)),
    ).toBe(true);
  });

  it('excludes boards with unsafe recent/hot headlines and falls back to a clean showcase board', () => {
    const entries = new Map([
      [
        'NBA',
        [
          { id: '1', title: '[BOX ] Nuggets 116:108 Warriors', score: 100 },
          { id: '2', title: '[花邊] 球員比中指遭罰款', score: 45 },
        ],
      ],
      [
        'iOS',
        Array.from({ length: 8 }, (_, idx) => ({
          id: `ios-${idx}`,
          title: `[心得] iOS 實用技巧分享 ${idx + 1}`,
          score: 30,
        })),
      ],
      [
        'Soft_Job',
        Array.from({ length: 8 }, (_, idx) => ({
          id: `sj-${idx}`,
          title: `[請益] 軟體工程職涯與團隊開發討論 ${idx + 1}`,
          score: 25,
        })),
      ],
      [
        'Tech_Job',
        Array.from({ length: 8 }, (_, idx) => ({
          id: `tj-${idx}`,
          title: `[討論] 科技業面試與工作心得 ${idx + 1}`,
          score: 20,
        })),
      ],
      [
        'Coffee',
        Array.from({ length: 8 }, (_, idx) => ({
          id: `cf-${idx}`,
          title: `[心得] 居家義式與手沖器具比較 ${idx + 1}`,
          score: 18,
        })),
      ],
    ]);

    const result = selectSafeShowcaseBoards(entries, ['NBA', 'iOS', 'Soft_Job', 'Tech_Job', 'Coffee']);
    expect(result.activeFavorites).not.toContain('NBA');
    expect(result.activeFavorites).toEqual(['iOS', 'Soft_Job', 'Tech_Job', 'Coffee']);
    expect(result.showcaseBoard).toBe('iOS');
    expect(result.excluded).toHaveLength(1);
    expect(result.excluded[0].board).toBe('NBA');
  });
});

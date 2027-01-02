import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  APPSTORE_DISPLAY_TARGETS,
  buildDisplayProbeCandidates,
  DEFAULT_CLEAN_FAVORITES,
  findReusableSimulatorDevice,
  formatManagedSimulatorName,
  isExpectedScreenshotSize,
  isScreenshotSafeContent,
  isScreenshotSafeTitle,
  parseArgs,
  parseSimctlDisplayList,
  resolveDisplayTarget,
  selectSafeShowcaseBoards,
  selectSimulatorDisplayArg,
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

describe('findReusableSimulatorDevice (avoids duplicate App Store simulators)', () => {
  it('reuses an existing managed simulator when the stock device name is absent', () => {
    const managed = {
      udid: 'managed-17pm',
      name: formatManagedSimulatorName('iPhone 17 Pro Max'),
      isAvailable: true,
      state: 'Shutdown',
    };
    const fallbackStock = {
      udid: 'stock-16pm',
      name: 'iPhone 16 Pro Max',
      isAvailable: true,
      state: 'Shutdown',
    };
    expect(findReusableSimulatorDevice([fallbackStock, managed], null)).toBe(managed);
    expect(findReusableSimulatorDevice([fallbackStock, managed], 'iPhone 17 Pro Max')).toBe(managed);
  });

  it('prefers exact stock match over managed for the same candidate and honors preferredName', () => {
    const stock17 = { udid: 'stock-17pm', name: 'iPhone 17 Pro Max', isAvailable: true, state: 'Shutdown' };
    const managed17 = {
      udid: 'managed-17pm',
      name: formatManagedSimulatorName('iPhone 17 Pro Max'),
      isAvailable: true,
      state: 'Shutdown',
    };
    const stock18 = { udid: 'stock-18pm', name: 'iPhone 18 Pro Max', isAvailable: true, state: 'Shutdown' };
    expect(findReusableSimulatorDevice([managed17, stock17], null)).toBe(stock17);
    expect(findReusableSimulatorDevice([managed17, stock17, stock18], null)).toBe(stock18);
    expect(findReusableSimulatorDevice([managed17, stock17, stock18], 'iPhone 17 Pro Max')).toBe(stock17);
    expect(findReusableSimulatorDevice([managed17, stock17], managed17.name)).toBe(managed17);
  });

  it('skips unavailable devices, prefers a booted duplicate, and returns null when none match', () => {
    const unavailable = {
      udid: 'bad-17pm',
      name: formatManagedSimulatorName('iPhone 17 Pro Max'),
      isAvailable: false,
      state: 'Shutdown',
    };
    const shutdown = {
      udid: 'off-17pm',
      name: formatManagedSimulatorName('iPhone 17 Pro Max'),
      isAvailable: true,
      state: 'Shutdown',
    };
    const booted = {
      udid: 'on-17pm',
      name: formatManagedSimulatorName('iPhone 17 Pro Max'),
      isAvailable: true,
      state: 'Booted',
    };
    expect(findReusableSimulatorDevice([unavailable], null)).toBeNull();
    expect(findReusableSimulatorDevice([unavailable, shutdown, booted], null)).toBe(booted);
    expect(findReusableSimulatorDevice([], null)).toBeNull();
  });
});

describe('iPhone Duo & multi-display App Store screenshot targets', () => {
  it('defines exact 3x App Store Connect resolutions for iPhone Duo outer and inner displays', () => {
    const outer = resolveDisplayTarget('iphone-duo-outer');
    const inner = resolveDisplayTarget('iphone-duo-inner');
    expect(outer.outDirRel).toBe('docs/screenshots/appstore/iphone-duo-outer');
    expect(inner.outDirRel).toBe('docs/screenshots/appstore/iphone-duo-inner');
    expect(outer.multiDisplay).toBe(true);
    expect(inner.multiDisplay).toBe(true);

    expect(isExpectedScreenshotSize({ width: 1398, height: 2034 }, outer)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 2034, height: 1398 }, outer)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 2007, height: 2853 }, outer)).toBe(false);

    expect(isExpectedScreenshotSize({ width: 2007, height: 2853 }, inner)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 2853, height: 2007 }, inner)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 1902, height: 1338 }, inner)).toBe(false);

    expect(resolveDisplayTarget().id).toBe('iphone-6.9');
    expect(APPSTORE_DISPLAY_TARGETS['iphone-6.9'].multiDisplay).toBe(false);

    const ipad = resolveDisplayTarget('ipad-13');
    expect(ipad.outDirRel).toBe('docs/screenshots/appstore/ipad-13');
    expect(ipad.multiDisplay).toBe(false);
    expect(ipad.preferredDevices[0]).toBe('iPad Pro 13-inch (M5)');
    expect(ipad.preferredDevices).toContain('iPad Air 13-inch (M3)');
    expect(isExpectedScreenshotSize({ width: 2064, height: 2752 }, ipad)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 2752, height: 2064 }, ipad)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 2048, height: 2732 }, ipad)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 2732, height: 2048 }, ipad)).toBe(true);
    expect(isExpectedScreenshotSize({ width: 1320, height: 2868 }, ipad)).toBe(false);

    const stockIpadPro = { udid: 'ipad-m5', name: 'iPad Pro 13-inch (M5)', isAvailable: true, state: 'Shutdown' };
    const stockIpadAir = { udid: 'ipad-m3', name: 'iPad Air 13-inch (M3)', isAvailable: true, state: 'Shutdown' };
    expect(findReusableSimulatorDevice([stockIpadAir, stockIpadPro], null, ipad.preferredDevices)).toBe(stockIpadPro);
    expect(findReusableSimulatorDevice([stockIpadAir], null, ipad.preferredDevices)).toBe(stockIpadAir);
    expect(() => resolveDisplayTarget('unknown-device')).toThrow(/Unknown App Store display target/);
  });

  it('parses CLI target, shorthand, display, and list flags', () => {
    expect(parseArgs([])).toMatchObject({
      targetId: 'iphone-6.9',
      displayArg: null,
      skipBuild: false,
      keepBooted: false,
      allowSizeMismatch: false,
      listTargets: false,
    });
    expect(parseArgs(['--duo-outer', '--keep-booted'])).toMatchObject({
      targetId: 'iphone-duo-outer',
      keepBooted: true,
    });
    expect(parseArgs(['--duo-inner', '--skip-build', '--display=primary-1'])).toMatchObject({
      targetId: 'iphone-duo-inner',
      skipBuild: true,
      displayArg: 'primary-1',
    });
    expect(parseArgs(['--ipad-13', '--skip-build'])).toMatchObject({
      targetId: 'ipad-13',
      skipBuild: true,
    });
    expect(parseArgs(['--target', 'iphone-duo-inner', '--only=01,04', '--list-targets'])).toMatchObject({
      targetId: 'iphone-duo-inner',
      only: ['01', '04'],
      listTargets: true,
    });
  });

  it('selects matching iPhone Duo display from simctl io enumerate output or explicit override', () => {
    const sampleEnum = `
Port:
\tUUID: 11111111-1111-1111-1111-111111111111
\tScreen Device Name: primary
\tScreen ID: 1
\tResolution: 1398x2034
\tPower State: on

Port:
\tUUID: 22222222-2222-2222-2222-222222222222
\tScreen Device Name: primary-1
\tScreen ID: 2
\tResolution: 2007x2853
\tPower State: off
`;
    const parsed = parseSimctlDisplayList(sampleEnum);
    expect(parsed).toHaveLength(2);
    expect(selectSimulatorDisplayArg('iphone-duo-outer', sampleEnum)).toBe(
      '11111111-1111-1111-1111-111111111111',
    );
    expect(selectSimulatorDisplayArg('iphone-duo-inner', sampleEnum)).toBe(
      '22222222-2222-2222-2222-222222222222',
    );
    expect(selectSimulatorDisplayArg('iphone-duo-inner', sampleEnum, 'Internal-2')).toBe('Internal-2');
    expect(selectSimulatorDisplayArg('iphone-6.9', sampleEnum)).toBeNull();

    const probes = buildDisplayProbeCandidates('iphone-duo-inner', sampleEnum);
    expect(probes[0]).toBe('22222222-2222-2222-2222-222222222222');
    expect(probes).toContain('primary-1');
    expect(buildDisplayProbeCandidates('iphone-6.9', sampleEnum)).toEqual([null]);
  });

  it('falls back to display name matching when enumerate output omits resolution', () => {
    const nameOnlyEnum = `
Display:
\tScreen Device Name: primary
\tUUID: AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA
Display:
\tScreen Device Name: primary-1
\tUUID: BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB
`;
    expect(selectSimulatorDisplayArg('iphone-duo-outer', nameOnlyEnum)).toBe(
      'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
    );
    expect(selectSimulatorDisplayArg('iphone-duo-inner', nameOnlyEnum)).toBe(
      'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB',
    );
  });

  it('removes stray Xcode swiftpm directory in a finally block after building', () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'capture-appstore-screenshots.mjs'),
      'utf8',
    );
    expect(src).toContain('ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm');
    expect(src).toMatch(
      /const hadSwiftpmBefore = existsSync\(swiftpmDir\);\s*try\s*\{[\s\S]*?['"]cap:sync:ios['"][\s\S]*?['"]xcodebuild['"][\s\S]*?\}\s*finally\s*\{\s*if\s*\(!hadSwiftpmBefore\s*&&\s*existsSync\(swiftpmDir\)\)\s*\{\s*rmSync\(swiftpmDir,\s*\{\s*recursive:\s*true,\s*force:\s*true\s*\}\);/,
    );
  });
});

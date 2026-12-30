// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, PushItem } from '../../../shared/types';
import {
  classifyBoardChar,
  getBoardSvgRects,
  isBoardSvgCodePoint,
  isBoardWideCodePoint,
  measureBoardModeColumns,
  renderBoardModeText,
  segmentBoardGraphemes,
} from './boardModeCells';

const mocks = vi.hoisted(() => ({
  demoMode: false,
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusText: '未登入',
    username: null as string | null,
    isAuthenticated: false,
    hasSavedCredentials: false,
    lastError: null as string | null,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    pushArticle: vi.fn(async () => 1),
    deleteArticle: vi.fn(async () => {}),
    tryAutoLogin: vi.fn(async () => {}),
    handleAppResume: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/demoMode', () => ({
  IS_DEMO_BUILD: false,
  CAN_USE_DEMO_SNAPSHOT: true,
  isDemoMode: () => mocks.demoMode,
  DEMO_APP_DOWNLOAD_URL: 'https://github.com/example/minptt/releases',
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    openExternalUrl: vi.fn(async () => {}),
    shareArticleNative: vi.fn(async () => 'copied' as const),
  };
});

import { AppStoreProvider } from '../../store/useAppStore';
import { ArticleReader } from './ArticleReader';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function renderNode(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(ui);
  });
  return {
    container,
    rerender(nextUi: React.ReactElement) {
      act(() => {
        root.render(nextUi);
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

function makePush(floor: number, text = `推文內容 ${floor}`): PushItem {
  return {
    floor,
    tag: '推',
    userId: `user${floor}`,
    content: text,
    segments: [{ type: 'text', text }],
    ipDatetime: '12/27 10:30',
    isOp: false,
    media: [],
  };
}

function makeArticle(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1798338673.A.B35',
    board: 'NBA',
    aid: '#1hC0p1sr',
    author: 'jason911152 (你這麼說我就不懂了)',
    authorId: 'jason911152',
    title: '[BOX ] Raptors 84:94 Magic',
    category: 'BOX ',
    cleanTitle: '[BOX ] Raptors 84:94 Magic',
    date: 'Sun Dec 27 10:31:00 2026',
    url: 'https://www.ptt.cc/bbs/NBA/M.1798338673.A.B35.html',
    hasAnsiArt: true,
    lines: [
      {
        segments: [
          { type: 'text', text: '┌─────────┬──────┬──────┐', colorClass: 'f4' },
        ],
      },
      {
        segments: [
          { type: 'text', text: '│', colorClass: 'f4' },
          { type: 'text', text: ' Team  Statistic  ', colorClass: 'hl' },
          { type: 'text', text: '│', colorClass: 'f4' },
          { type: 'text', text: '    TOR     ', colorClass: 'f3 hl' },
          { type: 'text', text: '│', colorClass: 'f4' },
          { type: 'text', text: '    ORL     ', colorClass: 'f2 hl' },
          { type: 'text', text: '│', colorClass: 'f4' },
        ],
      },
      {
        segments: [
          { type: 'text', text: '├─────────┼──────┼──────┤', colorClass: 'f4' },
        ],
      },
      {
        segments: [
          { type: 'text', text: '└─────────┴──────┴──────┘', colorClass: 'f4' },
        ],
      },
      {
        segments: [
          { type: 'text', text: '◤', colorClass: 'f0 b1' },
          { type: 'text', text: '    ╱', colorClass: 'f1 b1 hl' },
          { type: 'text', text: '   ' },
          { type: 'text', text: '☆ 臺灣 NBA ★', colorClass: 'f1 hl' },
        ],
      },
    ],
    pushes: [makePush(1), makePush(2), makePush(3)],
    media: [],
    stats: { total: 3, push: 3, boo: 0, arrow: 0, score: 3 },
    ...overrides,
  };
}

describe('boardModeCells character classification & 80-col Big5 math', () => {
  it('keeps pure ASCII runs as untouched raw text nodes (zero wrapper spans)', () => {
    const plain = ' Team  Statistic   100% (29-50) +13 ';
    const out = renderBoardModeText(plain);
    expect(out).toBe(plain);

    const { container, unmount } = renderNode(
      <span className="ptt-board-seg">{renderBoardModeText(plain)}</span>,
    );
    expect(container.querySelectorAll('svg').length).toBe(0);
    expect(container.querySelectorAll('.ptt-board-wide').length).toBe(0);
    expect(container.firstElementChild?.childNodes.length).toBe(1);
    expect(container.textContent).toBe(plain);
    unmount();
  });

  it('classifies all box-drawing, block elements, and corner triangles as svg 2ch cells', () => {
    const svgChars = '─│┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬╭╮╰╯╥╧╩╱╲╳━┃█▉▊▋▌▍▎▏▄▀▆▇▅▃▂▁▓▒░◢◣◤◥▖▟';
    for (const ch of svgChars) {
      const cp = ch.codePointAt(0)!;
      expect(isBoardSvgCodePoint(cp), `expected svg for ${ch}`).toBe(true);
      expect(classifyBoardChar(ch), `expected svg kind for ${ch}`).toBe('svg');
      expect(measureBoardModeColumns(ch)).toBe(2);
    }
  });

  it('produces exact seamless edge geometry for box-drawing and block elements', () => {
    // Horizontal ─ spans exact x=0..20
    const horiz = getBoardSvgRects('─')!;
    expect(horiz).toHaveLength(1);
    expect(horiz[0].x).toBe(0);
    expect(horiz[0].w).toBe(20);

    // Vertical │ spans exact y=0..20
    const vert = getBoardSvgRects('│')!;
    expect(vert).toHaveLength(1);
    expect(vert[0].y).toBe(0);
    expect(vert[0].h).toBe(20);

    // Double horizontal ═ has 2 parallel full-width rails x=0..20
    const dblH = getBoardSvgRects('═')!;
    expect(dblH).toHaveLength(2);
    expect(dblH.every((r) => r.x === 0 && r.w === 20)).toBe(true);

    // Double vertical ║ has 2 parallel full-height rails y=0..20
    const dblV = getBoardSvgRects('║')!;
    expect(dblV).toHaveLength(2);
    expect(dblV.every((r) => r.y === 0 && r.h === 20)).toBe(true);

    // Mixed single/double ╥ (single horiz + double down) and ╧ (double horiz + single up)
    const tDownDbl = getBoardSvgRects('╥')!;
    expect(tDownDbl.some((r) => r.x === 0 && r.w === 20)).toBe(true);
    expect(tDownDbl.filter((r) => r.y + r.h === 20)).toHaveLength(2);

    const tUpSingle = getBoardSvgRects('╧')!;
    expect(tUpSingle.filter((r) => r.x === 0 && r.w === 20)).toHaveLength(2);
    expect(tUpSingle.some((r) => r.y === 0 && r.h < 10)).toBe(true);

    // Full block █ fills 0..20 × 0..20; half blocks ▄/▀ fill exact halves; ▉ is 7/8 width
    expect(getBoardSvgRects('█')).toEqual([{ x: 0, y: 0, w: 20, h: 20 }]);
    expect(getBoardSvgRects('▀')).toEqual([{ x: 0, y: 0, w: 20, h: 10 }]);
    expect(getBoardSvgRects('▄')).toEqual([{ x: 0, y: 10, w: 20, h: 10 }]);
    expect(getBoardSvgRects('▉')).toEqual([{ x: 0, y: 0, w: 17.5, h: 20 }]);
    expect(getBoardSvgRects('▁')).toEqual([{ x: 0, y: 17.5, w: 20, h: 2.5 }]);
    expect(getBoardSvgRects('░')).toEqual([{ x: 0, y: 0, w: 20, h: 20, opacity: 0.25 }]);
  });

  it('renders box-drawing, blocks, triangles, CJK, and Big5 symbols with exact DOM classes', () => {
    const sample = '│ Team │ 臺灣★☆●▲▼→※／ █▄▀◢◣◤◥ ╭╮';
    const { container, unmount } = renderNode(
      <span className="ptt-board-seg">{renderBoardModeText(sample)}</span>,
    );

    const svgs = Array.from(container.querySelectorAll('svg.ptt-board-svg'));
    expect(svgs.map((s) => s.getAttribute('data-char'))).toEqual([
      '│',
      '│',
      '█',
      '▄',
      '▀',
      '◢',
      '◣',
      '◤',
      '◥',
      '╭',
      '╮',
    ]);
    for (const svg of svgs) {
      expect(svg.getAttribute('viewBox')).toBe('0 0 20 20');
      expect(svg.getAttribute('preserveAspectRatio')).toBe('none');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    }

    // Triangles render <polygon> and rounded corners render <path>
    expect(container.querySelector('svg[data-char="◢"] polygon')?.getAttribute('points')).toBe(
      '20,0 20,20 0,20',
    );
    expect(container.querySelector('svg[data-char="◤"] polygon')?.getAttribute('points')).toBe(
      '0,0 20,0 0,20',
    );
    expect(container.querySelector('svg[data-char="╭"] path')).toBeTruthy();

    // CJK, fullwidth ／, and Big5 ambiguous symbols render inside .ptt-board-wide
    const wides = Array.from(container.querySelectorAll('span.ptt-board-wide'));
    expect(wides.map((w) => w.textContent)).toEqual([
      '臺',
      '灣',
      '★',
      '☆',
      '●',
      '▲',
      '▼',
      '→',
      '※',
      '／',
    ]);

    unmount();
  });

  it('keeps accented Latin letters 1ch and zero-width marks 0ch', () => {
    expect(classifyBoardChar('é')).toBe('ascii');
    expect(classifyBoardChar('ć')).toBe('ascii');
    expect(isBoardWideCodePoint('é'.codePointAt(0)!)).toBe(false);
    expect(measureBoardModeColumns('Jokić')).toBe(5);
    expect(classifyBoardChar('\uFE0F')).toBe('zero');
    expect(measureBoardModeColumns('★\uFE0F')).toBe(2);
  });

  it('keeps multi-codepoint graphemes (ZWJ emoji, flags, skin-tone, VS16, combining marks) intact without splitting across spans', () => {
    const sample = 'A👨‍💻B👍🏽C🇹🇼D★\uFE0FEe\u0301F';
    const graphemes = segmentBoardGraphemes(sample);
    expect(graphemes).toEqual(['A', '👨‍💻', 'B', '👍🏽', 'C', '🇹🇼', 'D', '★\uFE0F', 'E', 'e\u0301', 'F']);

    expect(measureBoardModeColumns('👨‍💻')).toBe(2);
    expect(measureBoardModeColumns('👍🏽')).toBe(2);
    expect(measureBoardModeColumns('🇹🇼')).toBe(2);
    expect(measureBoardModeColumns('★\uFE0F')).toBe(2);
    expect(measureBoardModeColumns('e\u0301')).toBe(1);

    const { container, unmount } = renderNode(
      <span className="ptt-board-seg">{renderBoardModeText(sample)}</span>,
    );
    const wides = Array.from(container.querySelectorAll('span.ptt-board-wide')).map(
      (el) => el.textContent,
    );
    expect(wides).toEqual(['👨‍💻', '👍🏽', '🇹🇼', '★\uFE0F']);
    expect(container.textContent).toBe(sample);
    unmount();
  });

  it('matches exact Big5 column widths on real Raptors vs Magic NBA Boxscore tables', () => {
    // Team Statistic table — every row MUST be exact 50 Big5 columns!
    const teamStatsRows = [
      '┌─────────┬──────┬──────┐',
      '│ Team  Statistic  │    TOR     │    ORL     │',
      '├─────────┼──────┼──────┤',
      '│ Fast Break Points│ 25  (10-21)│  5    (2-2)│',
      '└─────────┴──────┴──────┘',
    ];
    for (const row of teamStatsRows) {
      expect(measureBoardModeColumns(row), row).toBe(50);
    }

    // Team Info table — every row MUST be exact 78 Big5 columns!
    const teamInfoRows = [
      '┌─────────┬─────────────┬─────────────┐',
      '│    Team Info     │         Raptors          │          Magic           │',
      '├─────────┼─────────────┼─────────────┤',
      '│ Technical Fouls  │I. Quickley(Q1 0:23)      │                          │',
      '└─────────┴─────────────┴─────────────┘',
    ];
    for (const row of teamInfoRows) {
      expect(measureBoardModeColumns(row), row).toBe(78);
    }

    // Arena Stats + Officials + Scoreboard box — every row MUST be exact 78 Big5 columns!
    const arenaRows = [
      '╭──────────────┬──────────────────────╮',
      '│ARENA STATS                 │Raptors                                     │',
      '├──────────────┤                          ███▉ ▉    ▉ │',
      '┌─────┬────────╥──────────────────────┐',
      '│OFFICIALS │A. Nagy         ║Raptors         22    31    13    18     84 │',
      '└═════╧════════╩══════════════════════┘',
    ];
    for (const row of arenaRows) {
      expect(measureBoardModeColumns(row), row).toBe(78);
    }

    // Banner line — exact 80 Big5 columns!
    expect(
      measureBoardModeColumns(
        '                              ☆ NBA 2026/12/27 ★                              ',
      ),
    ).toBe(80);
  });
});

describe('ArticleReader Board Mode + Live-thread bottom refresh UX', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.demoMode = false;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('renders NBA Boxscore Board Mode with vector SVG borders, preserved ANSI bg classes, and wide cells', () => {
    const { container, unmount } = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle()}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const board = container.querySelector('.ptt-board-mode');
    expect(board).toBeTruthy();

    // Borders and ANSI art rendered as exact 2ch SVGs
    expect(board!.querySelectorAll('svg.ptt-board-svg[data-char="─"]').length).toBeGreaterThan(20);
    expect(board!.querySelectorAll('svg.ptt-board-svg[data-char="│"]').length).toBe(4);
    expect(board!.querySelector('svg.ptt-board-svg[data-char="◤"]')).toBeTruthy();
    expect(board!.querySelector('svg.ptt-board-svg[data-char="╱"]')).toBeTruthy();

    // ANSI background classes preserved on segment wrapper around SVG cells
    const redBgSeg = board!.querySelector('.ptt-board-seg.ptt-ansi-f0.ptt-ansi-b1');
    expect(redBgSeg?.querySelector('svg[data-char="◤"]')).toBeTruthy();

    // CJK and Big5 star symbols wrapped in .ptt-board-wide
    const wideChars = Array.from(board!.querySelectorAll('.ptt-board-wide')).map(
      (el) => el.textContent,
    );
    expect(wideChars).toEqual(['☆', '臺', '灣', '★']);

    unmount();
  });

  it('renders zero floating overlay pills and shows +N new / latest feedback via bottom live footer', () => {
    const onRefresh = vi.fn();
    const initial = makeArticle({ pushes: [makePush(1), makePush(2)] });
    const scrollToSpy = vi.fn();

    const { container, rerender, unmount } = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={initial}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement;
    expect(scroller).toBeTruthy();
    scroller.scrollTo = scrollToSpy;

    // 1. Scrolled near top -> zero floating overlay pills exist
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1800 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 100 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });

    expect(container.querySelector('button[aria-label="直接到底看最新推文"]')).toBeNull();
    expect(container.querySelector('.fixed.right-3')).toBeNull();

    // 2. Scrolled to bottom (within 48px) -> only the inline bottom live footer refresh button exists
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 1180 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });

    const refreshBtns = Array.from(container.querySelectorAll('button[aria-label="更新最新推文"]'));
    expect(refreshBtns.length).toBe(1);
    const footer = container.querySelector('[data-testid="live-bottom-footer"]')!;
    const footerRefreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;
    expect(footerRefreshBtn).toBe(refreshBtns[0]);

    // 3. Tapping bottom footer refresh triggers onRefresh() and transitions loading -> new pushes -> shows +2 則新推文 & scrolls down
    act(() => {
      footerRefreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(footer.textContent).toContain('更新推文中…');

    // Parent enters loading state
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={initial}
          loading={true}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    // Parent completes with 2 new pushes
    const updated = makeArticle({
      pushes: [makePush(1), makePush(2), makePush(3), makePush(4)],
      stats: { total: 4, push: 4, boo: 0, arrow: 0, score: 4 },
    });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={updated}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    expect(footer.textContent).toContain('+2 則新推文');

    // Auto-scrolls to reveal new pushes since user was at bottom
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ top: 1800, behavior: 'smooth' }),
    );

    // Feedback clears after 2.5s back to idle prompt
    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(footer.textContent).toContain('點擊或上拉更新推文');

    // 4. Refresh with no new pushes shows 已是最新推文
    act(() => {
      footerRefreshBtn.click();
    });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={updated}
          loading={true}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={updated}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    expect(footer.textContent).toContain('已是最新推文');

    unmount();
  });

  it('hides mobile bottom-dock jump chrome on short articles while showing inline 到底 whenever pushes exist', () => {
    const emptyArticle = makeArticle({
      hasAnsiArt: false,
      pushes: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    });
    const scrollToSpy = vi.fn();

    const { container, rerender, unmount } = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={emptyArticle}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement;
    scroller.scrollTo = scrollToSpy;
    const pushSection = container.querySelector('#minptt-pushes') as HTMLElement;
    const scrollIntoViewSpy = vi.fn();
    pushSection.scrollIntoView = scrollIntoViewSpy;

    // 0. Empty article (0 pushes): no inline 到底 button and no floating/dock jump chrome
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 980 }); // 1.4x <= 1.65x
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 0 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });

    expect(container.querySelector('[data-testid="reader-header-jump"]')).toBeNull();
    expect(container.querySelector('[data-testid="reader-bottom-jump"]')).toBeNull();
    expect(container.querySelector('button[title="捲動至最新推文"]')).toBeNull();
    expect(container.querySelector('.fixed.right-3')).toBeNull();

    // 1. Short article (scrollHeight <= clientHeight * 1.65) with 6 pushes:
    // ZERO floating pills, ZERO header/bottom-dock jump icon, inline 到底 IS visible, and 噓 0 stays muted
    const shortArticle = makeArticle({
      id: 'M.1798338674.A.B35',
      hasAnsiArt: false,
      pushes: Array.from({ length: 6 }, (_, i) => makePush(i + 1)),
      stats: { total: 6, push: 6, boo: 0, arrow: 0, score: 6 },
    });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={shortArticle}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    expect(container.querySelector('[data-testid="reader-header-jump"]')).toBeNull();
    expect(container.querySelector('[data-testid="reader-bottom-jump"]')).toBeNull();
    expect(container.querySelector('button[title="捲動至最新推文"]')).not.toBeNull();
    expect(container.querySelector('.fixed.right-3')).toBeNull();
    const booTab = Array.from(container.querySelectorAll('[role="tab"]')).find((el) =>
      el.textContent?.includes('噓'),
    );
    expect(booTab).toBeDefined();
    expect(booTab!.className).not.toContain('text-rose-400');

    // 2. Long article with 15 pushes: shows inline 到底 button AND smart Bottom Dock jump icon (Plan A)
    const longArticle = makeArticle({
      id: 'M.1798338674.A.B36',
      hasAnsiArt: false,
      pushes: Array.from({ length: 15 }, (_, i) => makePush(i + 1)),
      stats: { total: 15, push: 15, boo: 0, arrow: 0, score: 15 },
    });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={longArticle}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    expect(container.querySelector('button[title="捲動至最新推文"]')).not.toBeNull();

    // Measure as long article (2400 > 700 * 1.65) with push section at offsetTop=900
    Object.defineProperty(pushSection, 'offsetTop', { configurable: true, value: 900 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2400 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 0 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });

    // Stage A: Above push section -> 跳至推文區 (bottom dock, not header)
    expect(container.querySelector('[data-testid="reader-header-jump"]')).toBeNull();
    let jumpBtn = container.querySelector('[data-testid="reader-bottom-jump"]') as HTMLButtonElement;
    expect(jumpBtn).not.toBeNull();
    expect(jumpBtn.getAttribute('aria-label')).toBe('跳至推文區');
    expect(jumpBtn.getAttribute('title')).toBe('跳至推文區');
    act(() => {
      jumpBtn.click();
    });
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth' });

    // Stage B: Inside push section, not at bottom -> 跳至最新推文
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 900 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });
    jumpBtn = container.querySelector('[data-testid="reader-bottom-jump"]') as HTMLButtonElement;
    expect(jumpBtn.getAttribute('aria-label')).toBe('跳至最新推文');
    scrollToSpy.mockClear();
    act(() => {
      jumpBtn.click();
      vi.advanceTimersByTime(80);
    });
    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ top: 2400, behavior: 'smooth' }),
    );

    // Stage C: At bottom -> 回到頂部
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 1680 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });
    jumpBtn = container.querySelector('[data-testid="reader-bottom-jump"]') as HTMLButtonElement;
    expect(jumpBtn.getAttribute('aria-label')).toBe('回到頂部');
    scrollToSpy.mockClear();
    act(() => {
      jumpBtn.click();
    });
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });

    // 3. Long text-only article (0 pushes): 跳至底部 -> 回到頂部
    const longTextOnly = makeArticle({
      id: 'M.1798338675.A.B37',
      hasAnsiArt: false,
      pushes: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={longTextOnly}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 0 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });
    jumpBtn = container.querySelector('[data-testid="reader-bottom-jump"]') as HTMLButtonElement;
    expect(jumpBtn.getAttribute('aria-label')).toBe('跳至底部');

    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 1680 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });
    jumpBtn = container.querySelector('[data-testid="reader-bottom-jump"]') as HTMLButtonElement;
    expect(jumpBtn.getAttribute('aria-label')).toBe('回到頂部');

    unmount();
  });

  it('syncs bottom Live toggle with header Live mode and only auto-scrolls arriving pushes when at bottom', () => {
    const onRefresh = vi.fn();
    const initial = makeArticle({ pushes: [makePush(1), makePush(2)] });
    const scrollToSpy = vi.fn();

    const { container, rerender, unmount } = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={initial}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement;
    scroller.scrollTo = scrollToSpy;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });

    const footer = container.querySelector('[data-testid="live-bottom-footer"]')!;
    const bottomLiveBtn = footer.querySelector(
      'button[aria-label="開啟 Live 自動更新"]',
    ) as HTMLButtonElement;
    expect(bottomLiveBtn).toBeTruthy();

    act(() => {
      bottomLiveBtn.click();
    });

    // Both header and footer Live buttons reflect active state
    const pressedLiveBtns = Array.from(
      container.querySelectorAll('button[aria-pressed="true"]'),
    ).filter((btn) => btn.textContent?.includes('Live'));
    expect(pressedLiveBtns.length).toBe(2);

    // 1. User scrolled UP reading earlier floors -> new push arrives -> MUST NOT yank scroll!
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 200 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });
    scrollToSpy.mockClear();

    const withPush3 = makeArticle({ pushes: [makePush(1), makePush(2), makePush(3)] });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={withPush3}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // 2. User scrolls to bottom -> new push arrives -> gently auto-scrolls to bottom!
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 1390 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });

    const withPush4 = makeArticle({
      pushes: [makePush(1), makePush(2), makePush(3), makePush(4)],
    });
    rerender(
      <AppStoreProvider>
        <ArticleReader
          article={withPush4}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ top: 2000, behavior: 'smooth' }),
    );
    expect(footer.textContent).toContain('+1 則新推文');

    unmount();
  });

  it('handles bottom refresh gracefully in Demo mode without calling onRefresh', () => {
    mocks.demoMode = true;
    const onRefresh = vi.fn();

    const { container, unmount } = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle()}
          loading={false}
          error={null}
          onRefresh={onRefresh}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const footer = container.querySelector('[data-testid="live-bottom-footer"]')!;
    const refreshBtn = footer.querySelector(
      'button[aria-label="更新最新推文"]',
    ) as HTMLButtonElement;
    act(() => {
      refreshBtn.click();
    });

    expect(onRefresh).not.toHaveBeenCalled();
    expect(footer.textContent).toContain('試用快照為每日定時更新');

    unmount();
  });

  it('reconstructs data-char box-drawing glyphs on copy in Board Mode without dropping borders', () => {
    const { container, unmount } = renderNode(
      <AppStoreProvider>
        <ArticleReader
          article={makeArticle({
            lines: [
              { segments: [{ type: 'text', text: '┌──┐' }] },
              { segments: [{ type: 'text', text: '│AB│' }] },
              { segments: [{ type: 'text', text: '└──┘' }] },
              { segments: [{ type: 'text', text: 'plain only' }] },
            ],
          })}
          loading={false}
          error={null}
          onRefresh={() => {}}
          onSearchInBoard={() => {}}
          onOpenLogin={() => {}}
        />
      </AppStoreProvider>,
    );

    const board = container.querySelector('.ptt-board-mode') as HTMLElement;
    const lines = board.querySelectorAll('.ptt-board-mode-line');
    expect(lines.length).toBe(4);

    // 1. Multi-line selection containing SVG box-drawing borders
    const range = document.createRange();
    range.setStart(lines[0], 0);
    range.setEnd(lines[2], lines[2].childNodes.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    let copiedText: string | null = null;
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copyEvent, 'clipboardData', {
      value: {
        setData: (type: string, val: string) => {
          if (type === 'text/plain') copiedText = val;
        },
      },
    });
    act(() => {
      board.dispatchEvent(copyEvent);
    });
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(copiedText).toBe('┌──┐\n│AB│\n└──┘');

    // 2. Single-line plain ASCII selection (no SVG cells) lets default copy proceed untouched
    const asciiRange = document.createRange();
    asciiRange.setStart(lines[3], 0);
    asciiRange.setEnd(lines[3], lines[3].childNodes.length);
    sel.removeAllRanges();
    sel.addRange(asciiRange);
    copiedText = null;
    const asciiCopyEvent = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(asciiCopyEvent, 'clipboardData', {
      value: {
        setData: (type: string, val: string) => {
          if (type === 'text/plain') copiedText = val;
        },
      },
    });
    act(() => {
      board.dispatchEvent(asciiCopyEvent);
    });
    expect(asciiCopyEvent.defaultPrevented).toBe(false);
    expect(copiedText).toBeNull();

    sel.removeAllRanges();
    unmount();
  });
});

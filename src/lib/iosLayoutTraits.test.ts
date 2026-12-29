// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  canUseTwoPaneLayout,
  readIosLayoutTraits,
  resolveShellLayout,
} from './iosLayoutTraits';

describe('iosLayoutTraits & iPhone Duo shell layout resolution', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-ios-vertical-bar-edge');
    document.documentElement.removeAttribute('data-ios-h-size-class');
    document.documentElement.removeAttribute('data-ios-v-size-class');
    document.documentElement.removeAttribute('data-ios-fold-axis');
  });

  it('defaults to unspecified/none when native iOS attributes are absent', () => {
    expect(readIosLayoutTraits()).toEqual({
      verticalBarEdge: 'none',
      horizontalSizeClass: 'unspecified',
      verticalSizeClass: 'unspecified',
      foldAxis: 'none',
    });
  });

  it('parses bridged iOS trait attributes safely and ignores unknown values', () => {
    document.documentElement.setAttribute('data-ios-vertical-bar-edge', 'trailing');
    document.documentElement.setAttribute('data-ios-h-size-class', 'regular');
    document.documentElement.setAttribute('data-ios-v-size-class', 'compact');
    document.documentElement.setAttribute('data-ios-fold-axis', 'vertical');

    expect(readIosLayoutTraits()).toEqual({
      verticalBarEdge: 'trailing',
      horizontalSizeClass: 'regular',
      verticalSizeClass: 'compact',
      foldAxis: 'vertical',
    });

    document.documentElement.setAttribute('data-ios-vertical-bar-edge', 'bogus');
    document.documentElement.setAttribute('data-ios-h-size-class', 'bogus');
    expect(readIosLayoutTraits().verticalBarEdge).toBe('none');
    expect(readIosLayoutTraits().horizontalSizeClass).toBe('unspecified');
  });

  it('resolves standard candy-bar phone (< 768px, compact, no vertical bar) to 1-pane + bottom nav', () => {
    expect(
      resolveShellLayout({
        isMdViewport: false,
        iosTraits: { verticalBarEdge: 'none', horizontalSizeClass: 'compact' },
      }),
    ).toEqual({
      isTwoPane: false,
      isCompactTwoPane: false,
      navPlacement: 'bottom',
      hasSideRail: false,
      isSlimSideRail: false,
    });
  });

  it('resolves iPhone Duo outer display (466×678, compact, trailing vertical bar) to 1-pane + slim right rail', () => {
    expect(
      resolveShellLayout({
        isMdViewport: false,
        iosTraits: { verticalBarEdge: 'trailing', horizontalSizeClass: 'compact' },
      }),
    ).toEqual({
      isTwoPane: false,
      isCompactTwoPane: false,
      navPlacement: 'trailing',
      hasSideRail: true,
      isSlimSideRail: true,
    });
  });

  it('resolves iPhone Duo Split View leading app to 1-pane + slim left rail', () => {
    expect(
      resolveShellLayout({
        isMdViewport: false,
        iosTraits: { verticalBarEdge: 'leading', horizontalSizeClass: 'compact' },
      }),
    ).toEqual({
      isTwoPane: false,
      isCompactTwoPane: false,
      navPlacement: 'left',
      hasSideRail: true,
      isSlimSideRail: true,
    });
  });

  it('resolves iPhone Duo inner upright (669×951, < 768px, regular) to compact 2-pane + slim side rail', () => {
    expect(
      resolveShellLayout({
        isMdViewport: false,
        iosTraits: { verticalBarEdge: 'trailing', horizontalSizeClass: 'regular' },
      }),
    ).toEqual({
      isTwoPane: true,
      isCompactTwoPane: true,
      navPlacement: 'trailing',
      hasSideRail: true,
      isSlimSideRail: true,
    });

    expect(
      resolveShellLayout({
        isMdViewport: false,
        iosTraits: { verticalBarEdge: 'none', horizontalSizeClass: 'regular' },
      }),
    ).toEqual({
      isTwoPane: true,
      isCompactTwoPane: true,
      navPlacement: 'left',
      hasSideRail: true,
      isSlimSideRail: true,
    });
  });

  it('resolves iPhone Duo inner sideways (951×669, >= 768px, regular, trailing) to full 2-pane + right rail', () => {
    expect(
      resolveShellLayout({
        isMdViewport: true,
        iosTraits: { verticalBarEdge: 'trailing', horizontalSizeClass: 'regular' },
      }),
    ).toEqual({
      isTwoPane: true,
      isCompactTwoPane: false,
      navPlacement: 'trailing',
      hasSideRail: true,
      isSlimSideRail: false,
    });
  });

  it('preserves standard desktop / iPad (>= 768px, no vertical bar) as full 2-pane + left rail', () => {
    expect(
      resolveShellLayout({
        isMdViewport: true,
        iosTraits: { verticalBarEdge: 'none', horizontalSizeClass: 'unspecified' },
      }),
    ).toEqual({
      isTwoPane: true,
      isCompactTwoPane: false,
      navPlacement: 'left',
      hasSideRail: true,
      isSlimSideRail: false,
    });
  });

  it('forces 1-pane with bottom nav on tablets/desktops when layoutMode is single, while keeping iPhone Duo vertical bar (#71)', () => {
    expect(
      canUseTwoPaneLayout({
        isMdViewport: false,
        iosTraits: { horizontalSizeClass: 'compact' },
      }),
    ).toBe(false);
    expect(
      canUseTwoPaneLayout({
        isMdViewport: false,
        iosTraits: { horizontalSizeClass: 'regular' },
      }),
    ).toBe(true);
    expect(
      canUseTwoPaneLayout({
        isMdViewport: true,
        iosTraits: { horizontalSizeClass: 'unspecified' },
      }),
    ).toBe(true);

    // Standard iPad / Android tablet / desktop -> 1-pane + bottom 4-tab bar
    expect(
      resolveShellLayout({
        isMdViewport: true,
        iosTraits: { verticalBarEdge: 'none', horizontalSizeClass: 'unspecified' },
        layoutMode: 'single',
      }),
    ).toEqual({
      isTwoPane: false,
      isCompactTwoPane: false,
      navPlacement: 'bottom',
      hasSideRail: false,
      isSlimSideRail: false,
    });

    // iPhone Duo inner upright (regular, < 768px, trailing bar) -> 1-pane, preserves slim trailing rail
    expect(
      resolveShellLayout({
        isMdViewport: false,
        iosTraits: { verticalBarEdge: 'trailing', horizontalSizeClass: 'regular' },
        layoutMode: 'single',
      }),
    ).toEqual({
      isTwoPane: false,
      isCompactTwoPane: false,
      navPlacement: 'trailing',
      hasSideRail: true,
      isSlimSideRail: true,
    });

    // iPhone Duo inner sideways (regular, >= 768px, trailing bar) -> 1-pane, preserves trailing rail
    expect(
      resolveShellLayout({
        isMdViewport: true,
        iosTraits: { verticalBarEdge: 'trailing', horizontalSizeClass: 'regular' },
        layoutMode: 'single',
      }),
    ).toEqual({
      isTwoPane: false,
      isCompactTwoPane: false,
      navPlacement: 'trailing',
      hasSideRail: true,
      isSlimSideRail: false,
    });
  });
});

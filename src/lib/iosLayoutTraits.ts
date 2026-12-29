import { useEffect, useState } from 'react';
import type { LayoutMode } from '../store/useAppStore';

export const IOS_TRAITS_CHANGE_EVENT = 'minptt:ios-traits-change';

export type IosVerticalBarEdge = 'none' | 'leading' | 'trailing';
export type IosSizeClass = 'unspecified' | 'compact' | 'regular';
export type IosFoldAxis = 'none' | 'vertical' | 'horizontal';

export interface IosLayoutTraits {
  verticalBarEdge: IosVerticalBarEdge;
  horizontalSizeClass: IosSizeClass;
  verticalSizeClass: IosSizeClass;
  foldAxis: IosFoldAxis;
}

export type NavPlacement = 'bottom' | 'left' | 'trailing';

export interface ShellLayout {
  /** Side-by-side Master + Reader 2-pane layout (Regular width or >= 768px) */
  isTwoPane: boolean;
  /** 2-pane mode on a narrower Regular-width foldable (< 768px, e.g. iPhone Duo inner upright 669×951) */
  isCompactTwoPane: boolean;
  /** Primary 4-tab navigation placement: bottom bar, left rail, or trailing right rail (iPhone Duo) */
  navPlacement: NavPlacement;
  /** True when a vertical side navigation rail is active (left or trailing) */
  hasSideRail: boolean;
  /** Slimmer side rail on compact-width viewports (< 768px) to maximize content width */
  isSlimSideRail: boolean;
}

function parseVerticalBarEdge(raw: string | null | undefined): IosVerticalBarEdge {
  if (raw === 'leading' || raw === 'trailing') return raw;
  return 'none';
}

function parseSizeClass(raw: string | null | undefined): IosSizeClass {
  if (raw === 'compact' || raw === 'regular') return raw;
  return 'unspecified';
}

function parseFoldAxis(raw: string | null | undefined): IosFoldAxis {
  if (raw === 'vertical' || raw === 'horizontal') return raw;
  return 'none';
}

export function readIosLayoutTraits(doc?: Document | null): IosLayoutTraits {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  const el = targetDoc?.documentElement;
  if (!el) {
    return {
      verticalBarEdge: 'none',
      horizontalSizeClass: 'unspecified',
      verticalSizeClass: 'unspecified',
      foldAxis: 'none',
    };
  }
  return {
    verticalBarEdge: parseVerticalBarEdge(el.getAttribute('data-ios-vertical-bar-edge')),
    horizontalSizeClass: parseSizeClass(el.getAttribute('data-ios-h-size-class')),
    verticalSizeClass: parseSizeClass(el.getAttribute('data-ios-v-size-class')),
    foldAxis: parseFoldAxis(el.getAttribute('data-ios-fold-axis')),
  };
}

export function areIosLayoutTraitsEqual(a: IosLayoutTraits, b: IosLayoutTraits): boolean {
  return (
    a.verticalBarEdge === b.verticalBarEdge &&
    a.horizontalSizeClass === b.horizontalSizeClass &&
    a.verticalSizeClass === b.verticalSizeClass &&
    a.foldAxis === b.foldAxis
  );
}

/**
 * Returns true when the current viewport / iOS size class is capable of rendering
 * the side-by-side 2-pane layout (used to gate the large-screen layout preference).
 */
export function canUseTwoPaneLayout({
  isMdViewport,
  iosTraits,
}: {
  isMdViewport: boolean;
  iosTraits: Pick<IosLayoutTraits, 'horizontalSizeClass'>;
}): boolean {
  return isMdViewport || iosTraits.horizontalSizeClass === 'regular';
}

/**
 * Resolves the unified MinPtt shell layout across candy-bar phones, iPhone Duo
 * (outer 466×678 vertical bar, inner upright 669×951, inner sideways 951×669,
 * Split View leading/trailing), tablets, Android foldables, and desktop browsers.
 */
export function resolveShellLayout({
  isMdViewport,
  iosTraits,
  layoutMode = 'auto',
}: {
  isMdViewport: boolean;
  iosTraits: Pick<IosLayoutTraits, 'verticalBarEdge' | 'horizontalSizeClass'>;
  layoutMode?: LayoutMode;
}): ShellLayout {
  const isTwoPane =
    layoutMode !== 'single' && canUseTwoPaneLayout({ isMdViewport, iosTraits });
  const isCompactTwoPane = isTwoPane && !isMdViewport;

  let navPlacement: NavPlacement;
  if (iosTraits.verticalBarEdge === 'trailing') {
    navPlacement = 'trailing';
  } else if (iosTraits.verticalBarEdge === 'leading') {
    navPlacement = 'left';
  } else if (isTwoPane) {
    navPlacement = 'left';
  } else {
    navPlacement = 'bottom';
  }

  const hasSideRail = navPlacement !== 'bottom';
  const isSlimSideRail = hasSideRail && !isMdViewport;

  return {
    isTwoPane,
    isCompactTwoPane,
    navPlacement,
    hasSideRail,
    isSlimSideRail,
  };
}

export function useIosLayoutTraits(): IosLayoutTraits {
  const [traits, setTraits] = useState<IosLayoutTraits>(() => readIosLayoutTraits());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      const next = readIosLayoutTraits();
      setTraits((prev) => (areIosLayoutTraitsEqual(prev, next) ? prev : next));
    };
    sync();
    window.addEventListener(IOS_TRAITS_CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener(IOS_TRAITS_CHANGE_EVENT, sync);
    };
  }, []);

  return traits;
}

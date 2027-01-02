// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearCssAnimation,
  getScrollBehavior,
  prefersReducedMotion,
  replayCssAnimation,
  triggerIconPop,
} from './motion';

function mockReducedMotion(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({ matches }),
  });
}

describe('motion helpers', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    mockReducedMotion(false);
  });

  it('detects prefers-reduced-motion media query safely', () => {
    mockReducedMotion(false);
    expect(prefersReducedMotion()).toBe(false);
    mockReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
  });

  it('returns auto from getScrollBehavior when instant or reduced motion is requested', () => {
    mockReducedMotion(false);
    expect(getScrollBehavior()).toBe('smooth');
    expect(getScrollBehavior(true)).toBe('auto');

    mockReducedMotion(true);
    expect(getScrollBehavior()).toBe('auto');
    expect(getScrollBehavior(false)).toBe('auto');
    expect(getScrollBehavior(true)).toBe('auto');
  });

  it('adds animation class, ignores bubbling child animationend, and strips on self animationend/cancel', () => {
    mockReducedMotion(false);
    const parent = document.createElement('div');
    const child = document.createElement('span');
    parent.appendChild(child);
    document.body.appendChild(parent);

    replayCssAnimation(parent, 'minptt-section-in');
    expect(parent.classList.contains('minptt-section-in')).toBe(true);

    child.dispatchEvent(new Event('animationend', { bubbles: true }));
    expect(parent.classList.contains('minptt-section-in')).toBe(true);

    parent.dispatchEvent(new Event('animationend', { bubbles: true }));
    expect(parent.classList.contains('minptt-section-in')).toBe(false);

    replayCssAnimation(parent, 'minptt-section-in');
    expect(parent.classList.contains('minptt-section-in')).toBe(true);
    parent.dispatchEvent(new Event('animationcancel', { bubbles: true }));
    expect(parent.classList.contains('minptt-section-in')).toBe(false);
  });

  it('skips adding class when reduced motion is enabled and removes any lingering class', () => {
    mockReducedMotion(false);
    const el = document.createElement('div');
    replayCssAnimation(el, 'minptt-section-in');
    expect(el.classList.contains('minptt-section-in')).toBe(true);

    mockReducedMotion(true);
    replayCssAnimation(el, 'minptt-section-in');
    expect(el.classList.contains('minptt-section-in')).toBe(false);
  });

  it('clears animation explicitly via clearCssAnimation without stale listeners firing later', () => {
    mockReducedMotion(false);
    const el = document.createElement('div');
    replayCssAnimation(el, 'minptt-page-pop-reveal');
    clearCssAnimation(el, 'minptt-page-pop-reveal');
    expect(el.classList.contains('minptt-page-pop-reveal')).toBe(false);
  });

  it('triggers minptt-pop on the first SVG child when present, or the container itself', () => {
    mockReducedMotion(false);
    const btn = document.createElement('button');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    btn.appendChild(svg);
    document.body.appendChild(btn);

    triggerIconPop(btn);
    expect(svg.classList.contains('minptt-pop')).toBe(true);
    expect(btn.classList.contains('minptt-pop')).toBe(false);
    svg.dispatchEvent(new Event('animationend', { bubbles: true }));
    expect(svg.classList.contains('minptt-pop')).toBe(false);

    const plain = document.createElement('button');
    triggerIconPop(plain);
    expect(plain.classList.contains('minptt-pop')).toBe(true);
  });
});

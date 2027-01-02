// @vitest-environment happy-dom
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachFocusTrap,
  blurActiveEditableOnCoarsePointer,
  useFocusTrap,
} from './useFocusTrap';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mockCoarsePointer(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query === '(pointer: coarse)' ? matches : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    })),
  });
}

function pressTab(shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
  return event;
}

describe('useFocusTrap / attachFocusTrap', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    document.body.innerHTML = '';
    mockCoarsePointer(false);
  });

  it('skips disabled, hidden, inert, aria-hidden, visibility-hidden/collapse, and closed-details nodes at dialog edges', () => {
    mockCoarsePointer(false);
    const trigger = document.createElement('button');
    trigger.textContent = 'Open';
    document.body.appendChild(trigger);
    trigger.focus();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    // Place all excluded elements OUTSIDE #first and #outer-summary so wrapping proves they are filtered out.
    dialog.innerHTML = `
      <button id="disabled" disabled>Disabled</button>
      <fieldset disabled><button id="fs-disabled">Fieldset Disabled</button></fieldset>
      <button id="hidden" hidden>Hidden</button>
      <button id="display-none" style="display: none">None</button>
      <button id="vis-hidden" style="visibility: hidden">VisHidden</button>
      <button id="vis-collapse" style="visibility: collapse">VisCollapse</button>
      <div style="visibility: hidden"><button id="vis-inherited-hidden">InheritedHidden</button></div>
      <div inert><button id="inert-btn">Inert</button></div>
      <div aria-hidden="true"><button id="aria-hidden-btn">AriaHidden</button></div>
      <button id="first">First</button>
      <details>
        <summary id="outer-summary">Outer</summary>
        <summary id="second-summary">SecondSummary <a id="second-summary-link" href="#y">No</a></summary>
        <button id="inside-closed">Inside Closed</button>
        <details><summary id="nested-summary">Nested</summary></details>
      </details>
      <div style="display: none"><button id="tail-none">TailNone</button></div>
      <button id="tail-disabled" disabled>TailDisabled</button>
    `;
    document.body.appendChild(dialog);

    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);

    const first = dialog.querySelector<HTMLButtonElement>('#first')!;
    const outerSummary = dialog.querySelector<HTMLElement>('#outer-summary')!;

    expect(document.activeElement).toBe(dialog);
    expect(dialog.getAttribute('tabindex')).toBe('-1');

    // Shift+Tab from container skips tail excluded nodes and closed-details descendants/2nd summary -> lands on #outer-summary.
    const ev1 = pressTab(true);
    expect(ev1.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(outerSummary);

    // Tab from #outer-summary skips trailing closed/disabled/hidden nodes and leading excluded nodes -> lands on #first.
    const ev2 = pressTab(false);
    expect(ev2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    // Shift+Tab from #first wraps back to #outer-summary.
    const ev3 = pressTab(true);
    expect(ev3.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(outerSummary);

    // Closing restores focus to trigger and removes temporary tabindex.
    detach();
    expect(dialog.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('includes visibility: visible descendants, interactive summary children, and modern focusables at dialog edges', () => {
    const dialog = document.createElement('div');
    dialog.innerHTML = `
      <div style="visibility: hidden">
        <button id="vis-override" style="visibility: visible">Visible Child</button>
      </div>
      <svg id="svg-focus" tabindex="0"><circle r="4"></circle></svg>
    `;
    document.body.appendChild(dialog);
    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);

    const visOverride = dialog.querySelector<HTMLButtonElement>('#vis-override')!;
    const svgFocus = dialog.querySelector<SVGElement>('#svg-focus')!;
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(svgFocus);
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(visOverride);
    detach();

    // Place plaintext-only, audio[controls], and video[controls] at actual dialog edges, with an
    // outer audio[controls][tabindex="-1"] proving explicit negative tabindex stays excluded.
    // (happy-dom's UA stylesheet defaults `<audio>` to `display: none` even with `controls`.)
    const mediaDialog = document.createElement('div');
    mediaDialog.innerHTML = `
      <audio id="aud-neg" controls tabindex="-1" style="display: inline"></audio>
      <div id="plain-ce" contenteditable="plaintext-only">Edit</div>
      <audio id="aud" controls style="display: inline"></audio>
      <audio id="aud-hidden" controls style="display: none"></audio>
      <video id="vid-neg" controls tabindex="-1" style="display: inline"></video>
    `;
    document.body.appendChild(mediaDialog);
    const detachMedia = attachFocusTrap(mediaDialog);
    cleanups.push(detachMedia);
    const plainCe = mediaDialog.querySelector<HTMLElement>('#plain-ce')!;
    const aud = mediaDialog.querySelector<HTMLElement>('#aud')!;
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(plainCe);
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(aud);
    detachMedia();

    const videoDialog = document.createElement('div');
    videoDialog.innerHTML = `
      <video id="vid" controls></video>
      <details><summary>Info <a id="summary-link" href="#x">Help</a></summary><summary><a href="#no">Hidden</a></summary></details>
    `;
    document.body.appendChild(videoDialog);
    const detachVideo = attachFocusTrap(videoDialog);
    cleanups.push(detachVideo);
    const vid = videoDialog.querySelector<HTMLElement>('#vid')!;
    const summaryLink = videoDialog.querySelector<HTMLAnchorElement>('#summary-link')!;
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(vid);
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(summaryLink);
    detachVideo();

    // Closed <details tabindex="0"> itself and nested <details> first <summary> inside a first
    // <summary> remain tabbable at dialog edges while closed nested body remains excluded.
    const detailsDialog = document.createElement('div');
    detailsDialog.innerHTML = `
      <details id="tabbable-details" tabindex="0"><summary>Info</summary><button id="d-body">No</button></details>
      <details><summary><details><summary id="nested-first-summary">Sub</summary><button id="d2-body">No</button></details></summary></details>
    `;
    document.body.appendChild(detailsDialog);
    const detachDetails = attachFocusTrap(detailsDialog);
    cleanups.push(detachDetails);
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(detailsDialog.querySelector('#tabbable-details'));
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(detailsDialog.querySelector('#nested-first-summary'));
    detachDetails();

    // Also verify a control inside the first <legend> of a disabled <fieldset> remains tabbable
    // while siblings outside the first <legend> are excluded (Shift+Tab from container wraps to last).
    const fsDialog = document.createElement('div');
    fsDialog.innerHTML = `
      <fieldset disabled>
        <legend><button id="legend-ok">Legend</button></legend>
        <button id="fs-no">Disabled</button>
      </fieldset>
    `;
    document.body.appendChild(fsDialog);
    const detachFs = attachFocusTrap(fsDialog);
    cleanups.push(detachFs);
    const legendOk = fsDialog.querySelector<HTMLButtonElement>('#legend-ok')!;
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(legendOk);
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(legendOk);
  });

  it('collapses named radio groups to a single tab stop so edge radio groups cannot escape', () => {
    const dialog = document.createElement('div');
    dialog.innerHTML = `
      <button id="start">Start</button>
      <input id="r1" type="radio" name="reason" value="a" />
      <input id="r2" type="radio" name="reason" value="b" checked />
      <input id="r3" type="radio" name="reason" value="c" />
    `;
    document.body.appendChild(dialog);

    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);

    const start = dialog.querySelector<HTMLButtonElement>('#start')!;
    const r2 = dialog.querySelector<HTMLInputElement>('#r2')!;

    start.focus();
    pressTab(true);
    expect(document.activeElement).toBe(r2);

    // Pressing Tab on checked middle radio r2 wraps to #start instead of escaping via r3.
    const ev = pressTab(false);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(start);
    detach();

    // Unchecked named radio group with mixed tabindex sorts positive tabindex before collapsing.
    const mixedDialog = document.createElement('div');
    mixedDialog.innerHTML = `
      <button id="b">B</button>
      <input id="mr1" type="radio" name="g" />
      <input id="mr2" type="radio" name="g" tabindex="1" />
    `;
    document.body.appendChild(mixedDialog);
    const detachMixed = attachFocusTrap(mixedDialog);
    cleanups.push(detachMixed);
    const mr1 = mixedDialog.querySelector<HTMLInputElement>('#mr1')!;
    const mr2 = mixedDialog.querySelector<HTMLInputElement>('#mr2')!;
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(mr2);
    mixedDialog.focus();
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(mr1);
  });

  it('sorts positive tabindex ahead of zero while preserving DOM order within the same tabindex', () => {
    const dialog = document.createElement('div');
    dialog.innerHTML = `
      <button id="zero-a">Zero A</button>
      <button id="pos-2" tabindex="2">Pos 2</button>
      <button id="pos-1" tabindex="1">Pos 1</button>
      <button id="zero-b">Zero B</button>
    `;
    document.body.appendChild(dialog);

    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);

    const pos1 = dialog.querySelector<HTMLButtonElement>('#pos-1')!;
    const zeroB = dialog.querySelector<HTMLButtonElement>('#zero-b')!;

    // Last in tab order is zero-b; Tab wraps to pos-1; Shift+Tab from pos-1 wraps to zero-b.
    zeroB.focus();
    pressTab(false);
    expect(document.activeElement).toBe(pos1);
    pressTab(true);
    expect(document.activeElement).toBe(zeroB);
    detach();

    // Forward Tab from container when all children have tabindex > 0 lands on lowest positive tabindex.
    const posOnly = document.createElement('div');
    posOnly.innerHTML = `
      <button id="p2" tabindex="2">P2</button>
      <button id="p1" tabindex="1">P1</button>
    `;
    document.body.appendChild(posOnly);
    const detachPosOnly = attachFocusTrap(posOnly);
    cleanups.push(detachPosOnly);
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(posOnly.querySelector('#p1'));
  });

  it('keeps focus on container when dialog has no tabbable children', () => {
    const dialog = document.createElement('div');
    dialog.tabIndex = -1;
    dialog.innerHTML = '<span>Empty</span>';
    document.body.appendChild(dialog);

    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);

    expect(document.activeElement).toBe(dialog);
    const ev = pressTab(false);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog);

    detach();
    expect(dialog.getAttribute('tabindex')).toBe('-1');
  });

  it('preserves autoFocus child inside dialog on mount', () => {
    const dialog = document.createElement('div');
    const input = document.createElement('input');
    dialog.appendChild(input);
    document.body.appendChild(dialog);
    input.focus();

    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);

    expect(document.activeElement).toBe(input);
  });

  it('ignores modals inside display:none or aria-hidden ancestors so they cannot deadlock Tab or block restoration', () => {
    const outsideTrigger = document.createElement('button');
    document.body.appendChild(outsideTrigger);
    outsideTrigger.focus();

    const visibleDialog = document.createElement('div');
    visibleDialog.setAttribute('role', 'dialog');
    visibleDialog.setAttribute('aria-modal', 'true');
    const visBtn = document.createElement('button');
    visibleDialog.appendChild(visBtn);
    document.body.appendChild(visibleDialog);
    const detachVisible = attachFocusTrap(visibleDialog);
    cleanups.push(detachVisible);

    // Simulate MailPanel hidden via display:none + aria-hidden while a sheet stays mounted inside it.
    const hiddenPane = document.createElement('div');
    hiddenPane.style.display = 'none';
    hiddenPane.setAttribute('aria-hidden', 'true');
    const hiddenDialog = document.createElement('div');
    hiddenDialog.setAttribute('role', 'dialog');
    hiddenDialog.setAttribute('aria-modal', 'true');
    hiddenPane.appendChild(hiddenDialog);
    document.body.appendChild(hiddenPane);
    const detachHidden = attachFocusTrap(hiddenDialog);
    cleanups.push(detachHidden);

    // Hidden dialog must not intercept Tab away from visibleDialog.
    visBtn.focus();
    const tabEv = pressTab(false);
    expect(tabEv.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(visBtn);

    // Closing visibleDialog still restores focus to outsideTrigger (not blocked by hiddenDialog).
    detachVisible();
    visibleDialog.remove();
    expect(document.activeElement).toBe(outsideTrigger);

    // With only hiddenDialog mounted, Tab on the page is never deadlocked.
    const pageTabEv = pressTab(false);
    expect(pageTabEv.defaultPrevented).toBe(false);
  });

  it('nests traps in LIFO order and restores focus to inner trigger inside outer modal', () => {
    const pageTrigger = document.createElement('button');
    document.body.appendChild(pageTrigger);
    pageTrigger.focus();

    const outer = document.createElement('div');
    outer.setAttribute('role', 'dialog');
    outer.setAttribute('aria-modal', 'true');
    const outerTrigger = document.createElement('button');
    const outerLast = document.createElement('button');
    outer.append(outerTrigger, outerLast);
    document.body.appendChild(outer);

    const detachOuter = attachFocusTrap(outer);
    cleanups.push(detachOuter);
    outerTrigger.focus();

    const inner = document.createElement('div');
    inner.setAttribute('role', 'dialog');
    inner.setAttribute('aria-modal', 'true');
    const innerFirst = document.createElement('button');
    const innerLast = document.createElement('button');
    inner.append(innerFirst, innerLast);
    document.body.appendChild(inner);

    const detachInner = attachFocusTrap(inner);
    cleanups.push(detachInner);

    innerLast.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(innerFirst);

    detachInner();
    inner.remove();
    expect(document.activeElement).toBe(outerTrigger);

    outerLast.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(outerTrigger);

    detachOuter();
    outer.remove();
    expect(document.activeElement).toBe(pageTrigger);
  });

  it('handles overlapping attachFocusTrap calls on the same element without corrupting order or tabindex', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const elA = document.createElement('div');
    const a1Btn = document.createElement('button');
    elA.appendChild(a1Btn);
    const elB = document.createElement('div');
    elB.appendChild(document.createElement('button'));
    document.body.append(elA, elB);

    const detachA1 = attachFocusTrap(elA);
    const detachB = attachFocusTrap(elB);
    const detachA2 = attachFocusTrap(elA);
    cleanups.push(detachA1, detachB, detachA2);

    // Detaching the stale first handle must keep elA topmost and retain tabindex="-1".
    detachA1();
    expect(elA.getAttribute('tabindex')).toBe('-1');
    a1Btn.focus();
    expect(pressTab(false).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(a1Btn);

    // Detaching elB then elA's second handle cleans up tabindex and restores original trigger.
    detachB();
    detachA2();
    expect(elA.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).toBe(trigger);

    // Detaching the newer overlapping trap (a2) first must not create a self-cycle on elB or drop trigger.
    trigger.focus();
    const dA1 = attachFocusTrap(elA);
    const dB = attachFocusTrap(elB);
    const dA2 = attachFocusTrap(elA);
    dA2();
    dA1();
    elA.remove();
    dB();
    elB.remove();
    expect(document.activeElement).toBe(trigger);

    // [a1(trigger), a2(elA), b(elA), a3(elB)] and [a1(trigger), b(elA), a2(elB), a3(elA)] preserve trigger.
    for (const pattern of ['a1-a2-b-a3', 'a1-b-a2-a3'] as const) {
      const pA = document.createElement('div');
      const pB = document.createElement('div');
      document.body.append(pA, pB);
      trigger.focus();
      if (pattern === 'a1-a2-b-a3') {
        const h1 = attachFocusTrap(pA);
        const h2 = attachFocusTrap(pA);
        const hb = attachFocusTrap(pB);
        const h3 = attachFocusTrap(pA);
        h1();
        h3();
        hb();
        h2();
      } else {
        const h1 = attachFocusTrap(pA);
        const hb = attachFocusTrap(pB);
        const h2 = attachFocusTrap(pA);
        const h3 = attachFocusTrap(pA);
        h1();
        h3();
        h2();
        hb();
      }
      pA.remove();
      pB.remove();
      expect(document.activeElement).toBe(trigger);
    }

    // [a1, b, a2, c] stops redirect at a2 so c keeps a2Btn; [a1, b1, a2, b2] avoids self-cycling b2;
    // detached target never overwrites a connected trigger inside a still-open container.
    const cA = document.createElement('div');
    const cABtn = document.createElement('button');
    const cA2Btn = document.createElement('button');
    cA.append(cABtn, cA2Btn);
    const cB = document.createElement('div');
    const cBBtn = document.createElement('button');
    cB.appendChild(cBBtn);
    const cC = document.createElement('div');
    document.body.append(cA, cB, cC);
    trigger.focus();
    const ha1 = attachFocusTrap(cA);
    const hbc = attachFocusTrap(cB);
    const ha2 = attachFocusTrap(cA);
    cABtn.focus();
    const hc = attachFocusTrap(cC);
    cleanups.push(ha1, hbc, ha2, hc);
    ha1();
    hc();
    expect(document.activeElement).toBe(cABtn);
    ha2();
    hbc();
    expect(document.activeElement).toBe(trigger);

    trigger.focus();
    const gA1 = attachFocusTrap(cA);
    cABtn.focus();
    const gB1 = attachFocusTrap(cB);
    cBBtn.focus();
    const gA2 = attachFocusTrap(cA);
    // Use a distinct second button `cA2Btn` so removing the self-cycle guard would let gB1()
    // silently overwrite a corrupted `cBBtn` with `cABtn` instead of preserving `cA2Btn`.
    cA2Btn.focus();
    const gB2 = attachFocusTrap(cB);
    cleanups.push(gA1, gB1, gA2, gB2);
    gA2();
    gB1();
    gB2();
    expect(document.activeElement).toBe(cA2Btn);
    gA1();
    expect(document.activeElement).toBe(trigger);

    const deadTrigger = document.createElement('button');
    document.body.appendChild(deadTrigger);
    deadTrigger.focus();
    const zA1 = attachFocusTrap(cA);
    cABtn.focus();
    const zB = attachFocusTrap(cB);
    const zA2 = attachFocusTrap(cA);
    deadTrigger.remove();
    zA1();
    zA2();
    zB();
    expect(document.activeElement).toBe(cABtn);
    cA.remove();
    cB.remove();
    cC.remove();
  });

  it('hands off original trigger across same-commit modal replacement and when outer modal closes first', () => {
    const pageTrigger = document.createElement('button');
    document.body.appendChild(pageTrigger);
    pageTrigger.focus();

    const modalA = document.createElement('div');
    modalA.setAttribute('role', 'dialog');
    modalA.setAttribute('aria-modal', 'true');
    document.body.appendChild(modalA);
    const detachA = attachFocusTrap(modalA);
    cleanups.push(detachA);

    // Mount replacement modal B with an autoFocus input BEFORE detaching A (mirrors React commit + cleanup order).
    const modalB = document.createElement('div');
    modalB.setAttribute('role', 'dialog');
    modalB.setAttribute('aria-modal', 'true');
    const bInput = document.createElement('input');
    modalB.appendChild(bInput);
    document.body.appendChild(modalB);
    bInput.focus();

    detachA();
    modalA.remove();
    expect(document.activeElement).toBe(bInput);

    const detachB = attachFocusTrap(modalB);
    cleanups.push(detachB);
    expect(document.activeElement).toBe(bInput);

    detachB();
    modalB.remove();
    expect(document.activeElement).toBe(pageTrigger);

    // Also verify outer modal closing while inner modal remains open hands off pageTrigger to inner.
    const outer = document.createElement('div');
    outer.setAttribute('role', 'dialog');
    outer.setAttribute('aria-modal', 'true');
    const outerBtn = document.createElement('button');
    outer.appendChild(outerBtn);
    document.body.appendChild(outer);
    const detachOuter = attachFocusTrap(outer);
    outerBtn.focus();

    const inner = document.createElement('div');
    inner.setAttribute('role', 'dialog');
    inner.setAttribute('aria-modal', 'true');
    const innerBtn = document.createElement('button');
    inner.appendChild(innerBtn);
    document.body.appendChild(inner);
    const detachInner = attachFocusTrap(inner);
    innerBtn.focus();

    detachOuter();
    outer.remove();
    expect(document.activeElement).toBe(innerBtn);

    detachInner();
    inner.remove();
    expect(document.activeElement).toBe(pageTrigger);

    // 3-modal stack: closing Outer first forwards pageTrigger to Middle while keeping Inner's trigger on Middle.
    const mOuter = document.createElement('div');
    mOuter.setAttribute('role', 'dialog');
    mOuter.setAttribute('aria-modal', 'true');
    const mOuterBtn = document.createElement('button');
    mOuter.appendChild(mOuterBtn);
    document.body.appendChild(mOuter);
    const dmOuter = attachFocusTrap(mOuter);
    mOuterBtn.focus();

    const mMiddle = document.createElement('div');
    mMiddle.setAttribute('role', 'dialog');
    mMiddle.setAttribute('aria-modal', 'true');
    const mMiddleBtn = document.createElement('button');
    mMiddle.appendChild(mMiddleBtn);
    document.body.appendChild(mMiddle);
    const dmMiddle = attachFocusTrap(mMiddle);
    mMiddleBtn.focus();

    const mInner = document.createElement('div');
    mInner.setAttribute('role', 'dialog');
    mInner.setAttribute('aria-modal', 'true');
    const mInnerBtn = document.createElement('button');
    mInner.appendChild(mInnerBtn);
    document.body.appendChild(mInner);
    const dmInner = attachFocusTrap(mInner);
    mInnerBtn.focus();

    dmOuter();
    mOuter.remove();
    dmInner();
    mInner.remove();
    expect(document.activeElement).toBe(mMiddleBtn);
    dmMiddle();
    mMiddle.remove();
    expect(document.activeElement).toBe(pageTrigger);

    // Self-pointing replacement trap attached BEFORE detachA inherits pageTrigger on close.
    const selfA = document.createElement('div');
    selfA.setAttribute('role', 'dialog');
    selfA.setAttribute('aria-modal', 'true');
    document.body.appendChild(selfA);
    const dSelfA = attachFocusTrap(selfA);
    const selfB = document.createElement('div');
    selfB.setAttribute('role', 'dialog');
    selfB.setAttribute('aria-modal', 'true');
    const selfBInput = document.createElement('input');
    selfB.appendChild(selfBInput);
    document.body.appendChild(selfB);
    selfBInput.focus();
    const dSelfB = attachFocusTrap(selfB);
    dSelfA();
    selfA.remove();
    dSelfB();
    selfB.remove();
    expect(document.activeElement).toBe(pageTrigger);

    // Hidden keep-alive modal pointing into visibleA must not swallow handoff to visibleB.
    const visA = document.createElement('div');
    visA.setAttribute('role', 'dialog');
    visA.setAttribute('aria-modal', 'true');
    document.body.appendChild(visA);
    const dVisA = attachFocusTrap(visA);
    const hiddenWrap = document.createElement('div');
    hiddenWrap.style.display = 'none';
    const hiddenM = document.createElement('div');
    hiddenM.setAttribute('role', 'dialog');
    hiddenM.setAttribute('aria-modal', 'true');
    hiddenWrap.appendChild(hiddenM);
    document.body.appendChild(hiddenWrap);
    const dHiddenM = attachFocusTrap(hiddenM);
    cleanups.push(dHiddenM);
    const visB = document.createElement('div');
    visB.setAttribute('role', 'dialog');
    visB.setAttribute('aria-modal', 'true');
    document.body.appendChild(visB);
    dVisA();
    visA.remove();
    const dVisB = attachFocusTrap(visB);
    dVisB();
    visB.remove();
    expect(document.activeElement).toBe(pageTrigger);
    dHiddenM();
    hiddenWrap.remove();

    // Closing modalB (prev=aBtn inside modalA) then modalA before modalC attaches overwrites doomed pending focus.
    const seqA = document.createElement('div');
    seqA.setAttribute('role', 'dialog');
    seqA.setAttribute('aria-modal', 'true');
    const seqABtn = document.createElement('button');
    seqA.appendChild(seqABtn);
    document.body.appendChild(seqA);
    const dSeqA = attachFocusTrap(seqA);
    seqABtn.focus();
    const seqB = document.createElement('div');
    seqB.setAttribute('role', 'dialog');
    seqB.setAttribute('aria-modal', 'true');
    document.body.appendChild(seqB);
    const dSeqB = attachFocusTrap(seqB);
    const seqC = document.createElement('div');
    seqC.setAttribute('role', 'dialog');
    seqC.setAttribute('aria-modal', 'true');
    document.body.appendChild(seqC);
    dSeqB();
    seqB.remove();
    dSeqA();
    seqA.remove();
    const dSeqC = attachFocusTrap(seqC);
    dSeqC();
    seqC.remove();
    expect(document.activeElement).toBe(pageTrigger);

    // Just-detached DOM descendant modal inside outer must not block outer from restoring pageTrigger.
    const domOuter = document.createElement('div');
    domOuter.setAttribute('role', 'dialog');
    domOuter.setAttribute('aria-modal', 'true');
    const domInner = document.createElement('div');
    domInner.setAttribute('role', 'dialog');
    domInner.setAttribute('aria-modal', 'true');
    domOuter.appendChild(domInner);
    document.body.appendChild(domOuter);
    const dDomOuter = attachFocusTrap(domOuter);
    const dDomInner = attachFocusTrap(domInner);
    dDomInner();
    dDomOuter();
    domOuter.remove();
    expect(document.activeElement).toBe(pageTrigger);
  });

  it('skips restoring to disabled triggers and falls back to outer modal container when nested trigger disappears', () => {
    const disabledTrigger = document.createElement('button');
    document.body.appendChild(disabledTrigger);
    disabledTrigger.focus();

    const single = document.createElement('div');
    document.body.appendChild(single);
    const detachSingle = attachFocusTrap(single);
    disabledTrigger.disabled = true;
    detachSingle();
    single.remove();
    expect(document.activeElement).not.toBe(disabledTrigger);

    const outer = document.createElement('div');
    outer.setAttribute('role', 'dialog');
    outer.setAttribute('aria-modal', 'true');
    const innerTrigger = document.createElement('button');
    outer.appendChild(innerTrigger);
    document.body.appendChild(outer);
    const detachOuter = attachFocusTrap(outer);
    cleanups.push(detachOuter);
    innerTrigger.focus();

    const inner = document.createElement('div');
    inner.setAttribute('role', 'dialog');
    inner.setAttribute('aria-modal', 'true');
    document.body.appendChild(inner);
    const detachInner = attachFocusTrap(inner);
    innerTrigger.remove();

    detachInner();
    inner.remove();
    expect(document.activeElement).toBe(outer);
  });

  it('skips restoring focus to editable elements on coarse-pointer touch devices', () => {
    mockCoarsePointer(true);
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    const dialog = document.createElement('div');
    const closeBtn = document.createElement('button');
    dialog.appendChild(closeBtn);
    document.body.appendChild(dialog);

    const detach = attachFocusTrap(dialog);
    cleanups.push(detach);
    closeBtn.focus();

    detach();
    dialog.remove();
    expect(document.activeElement).not.toBe(input);
  });

  it('blurActiveEditableOnCoarsePointer blurs editable fields only on coarse-pointer devices', () => {
    const input = document.createElement('input');
    const button = document.createElement('button');
    document.body.append(input, button);

    mockCoarsePointer(false);
    input.focus();
    blurActiveEditableOnCoarsePointer();
    expect(document.activeElement).toBe(input);

    mockCoarsePointer(true);
    button.focus();
    blurActiveEditableOnCoarsePointer();
    expect(document.activeElement).toBe(button);

    input.focus();
    blurActiveEditableOnCoarsePointer();
    expect(document.activeElement).not.toBe(input);
  });

  it('react hook activates and cleans up with component mount/unmount', () => {
    function Demo() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button id="open-btn" type="button" onClick={() => setOpen(true)}>
            Open
          </button>
          {open && <Modal onClose={() => setOpen(false)} />}
        </div>
      );
    }

    function Modal({ onClose }: { onClose: () => void }) {
      const ref = useRef<HTMLDivElement>(null);
      useFocusTrap(ref, true);
      return (
        <div ref={ref} role="dialog" aria-modal="true" tabIndex={-1}>
          <button id="m1" type="button">
            One
          </button>
          <button id="m2" type="button" onClick={onClose}>
            Close
          </button>
        </div>
      );
    }

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(<Demo />);
    });

    const openBtn = document.getElementById('open-btn') as HTMLButtonElement;
    openBtn.focus();
    act(() => {
      openBtn.click();
    });

    const m1 = document.getElementById('m1') as HTMLButtonElement;
    const m2 = document.getElementById('m2') as HTMLButtonElement;
    m2.focus();
    pressTab(false);
    expect(document.activeElement).toBe(m1);

    act(() => {
      m2.click();
    });
    expect(document.activeElement).toBe(openBtn);
  });
});

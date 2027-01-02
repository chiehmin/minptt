import { useEffect, type RefObject } from 'react';

const TABBABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[contenteditable="plaintext-only"]',
].join(',');

const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

type FocusableElement = HTMLElement | SVGElement;

interface TrapEntry {
  container: HTMLElement;
  previouslyFocused: FocusableElement | null;
}

/** Tracks active modal traps in activation (LIFO) order via unique entry tokens. */
const activeTrapStack: TrapEntry[] = [];

/** Containers where `attachFocusTrap` added a temporary `tabindex="-1"` to strip once all traps detach. */
const addedTabIndexContainers = new WeakSet<HTMLElement>();

/** Focus triggers handed off to a newly mounted replacement modal before its own trap attaches. */
const pendingInheritedFocus = new WeakMap<HTMLElement, FocusableElement>();

function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

function isFocusableElement(node: Element | null): node is FocusableElement {
  return (
    node !== null &&
    ((typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) ||
      (typeof SVGElement !== 'undefined' && node instanceof SVGElement)) &&
    typeof (node as FocusableElement).focus === 'function'
  );
}

function isEditableElement(el: Element): boolean {
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof HTMLElement !== 'undefined' && el instanceof HTMLElement) {
    return el.isContentEditable;
  }
  return false;
}

/**
 * Synchronously dismisses a virtual keyboard when opening a sheet on coarse-pointer touch devices
 * while preserving the active button element on desktop/keyboard so focus restores on close.
 */
export function blurActiveEditableOnCoarsePointer(): void {
  if (typeof document === 'undefined' || !isCoarsePointerDevice()) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && isEditableElement(active)) {
    active.blur();
  }
}

function getTabIndex(el: FocusableElement): number {
  const raw = el.getAttribute('tabindex');
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isNaN(parsed) ? -1 : parsed;
  }
  if (typeof el.tabIndex === 'number' && !Number.isNaN(el.tabIndex) && el.tabIndex >= 0) {
    return el.tabIndex;
  }
  // Some lightweight DOM implementations (e.g. happy-dom) report tabIndex = -1 for natively
  // focusable disclosure summaries and media controls unless `tabindex` is authored explicitly.
  if (
    el.tagName === 'SUMMARY' &&
    el.parentElement?.tagName === 'DETAILS' &&
    el === getFirstDirectSummary(el.parentElement)
  ) {
    return 0;
  }
  if (
    (el.tagName === 'AUDIO' || el.tagName === 'VIDEO') &&
    el.hasAttribute('controls')
  ) {
    return 0;
  }
  const contentEditable = el.getAttribute('contenteditable')?.toLowerCase();
  if (contentEditable === '' || contentEditable === 'true' || contentEditable === 'plaintext-only') {
    return 0;
  }
  return -1;
}

const DISABLEABLE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'FIELDSET']);

function isInsideDisabledFieldset(el: Element): boolean {
  if (!DISABLEABLE_TAGS.has(el.tagName)) return false;
  let fieldset = el.parentElement?.closest('fieldset[disabled]') ?? null;
  while (fieldset) {
    let firstLegend: Element | null = null;
    for (let child = fieldset.firstElementChild; child; child = child.nextElementSibling) {
      if (child.tagName === 'LEGEND') {
        firstLegend = child;
        break;
      }
    }
    if (!firstLegend || !firstLegend.contains(el)) return true;
    fieldset = fieldset.parentElement?.closest('fieldset[disabled]') ?? null;
  }
  return false;
}

function isElementDisabled(el: Element): boolean {
  if (el.hasAttribute('disabled') || isInsideDisabledFieldset(el)) return true;
  try {
    return el.matches(':disabled');
  } catch {
    return false;
  }
}

function hasHiddenOrNoneAncestor(el: Element, stopAt?: Element): boolean {
  let node: Element | null = el;
  while (node) {
    if (node.hasAttribute('hidden')) return true;
    if (typeof getComputedStyle === 'function' && getComputedStyle(node).display === 'none') {
      return true;
    }
    if (stopAt && node === stopAt) break;
    node = node.parentElement;
  }
  return false;
}

function isElementHiddenByVisibility(el: Element): boolean {
  if (typeof getComputedStyle !== 'function') return false;
  const visibility = getComputedStyle(el).visibility;
  return visibility === 'hidden' || visibility === 'collapse';
}

function isModalVisible(container: HTMLElement): boolean {
  if (!container.isConnected) return false;
  if (container.closest('[inert], [aria-hidden="true"]')) return false;
  if (hasHiddenOrNoneAncestor(container)) return false;
  if (isElementHiddenByVisibility(container)) return false;
  return true;
}

function getFirstDirectSummary(details: Element): Element | null {
  try {
    return details.querySelector(':scope > summary');
  } catch {
    for (let child = details.firstElementChild; child; child = child.nextElementSibling) {
      if (child.tagName === 'SUMMARY') return child;
    }
    return null;
  }
}

function isInsideClosedDetails(el: Element): boolean {
  let closedDetails = el.parentElement?.closest('details:not([open])') ?? null;
  while (closedDetails) {
    const firstSummary = getFirstDirectSummary(closedDetails);
    if (!firstSummary || !firstSummary.contains(el)) return true;
    closedDetails = closedDetails.parentElement?.closest('details:not([open])') ?? null;
  }
  return false;
}

function isElementTabbable(el: FocusableElement, container: HTMLElement): boolean {
  if (getTabIndex(el) < 0) return false;
  if (isElementDisabled(el) || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[inert], [aria-hidden="true"]')) return false;
  if (isInsideClosedDetails(el)) return false;
  if (hasHiddenOrNoneAncestor(el, container)) return false;
  if (isElementHiddenByVisibility(el)) return false;
  return true;
}

function collapseRadioGroups(
  elements: FocusableElement[],
  container: HTMLElement,
  active: FocusableElement | null,
  shiftKey: boolean,
): FocusableElement[] {
  const groups = new Map<Element, Map<string, HTMLInputElement[]>>();
  for (const el of elements) {
    if (el.tagName === 'INPUT') {
      const input = el as HTMLInputElement;
      if (input.type === 'radio' && input.name) {
        const scope = input.form ?? container;
        let byName = groups.get(scope);
        if (!byName) {
          byName = new Map();
          groups.set(scope, byName);
        }
        let list = byName.get(input.name);
        if (!list) {
          list = [];
          byName.set(input.name, list);
        }
        list.push(input);
      }
    }
  }
  if (groups.size === 0) return elements;

  const allowed = new Set<HTMLInputElement>();
  for (const byName of groups.values()) {
    for (const list of byName.values()) {
      const representative =
        active && list.includes(active as HTMLInputElement)
          ? (active as HTMLInputElement)
          : (list.find((radio) => radio.checked) ?? (shiftKey ? list[list.length - 1] : list[0]));
      allowed.add(representative);
    }
  }
  return elements.filter((el) => {
    if (el.tagName !== 'INPUT') return true;
    const input = el as HTMLInputElement;
    return input.type !== 'radio' || !input.name || allowed.has(input);
  });
}

function getTabbableElements(
  container: HTMLElement,
  active: FocusableElement | null,
  shiftKey: boolean,
): FocusableElement[] {
  const nodes = container.querySelectorAll(TABBABLE_SELECTOR);
  const visible: FocusableElement[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (isFocusableElement(el) && isElementTabbable(el, container)) {
      visible.push(el);
    }
  }
  const indexed = visible.map((el, idx) => ({ el, idx, tabIndex: getTabIndex(el) }));
  if (indexed.length > 1) {
    indexed.sort((a, b) => {
      if (a.tabIndex === b.tabIndex) return a.idx - b.idx;
      if (a.tabIndex === 0) return 1;
      if (b.tabIndex === 0) return -1;
      return a.tabIndex - b.tabIndex;
    });
  }
  return collapseRadioGroups(
    indexed.map((item) => item.el),
    container,
    active,
    shiftKey,
  );
}

function findTopmostVisibleTrap(excludeContainer?: HTMLElement): TrapEntry | null {
  for (let i = activeTrapStack.length - 1; i >= 0; i--) {
    const entry = activeTrapStack[i];
    if (excludeContainer && entry.container === excludeContainer) continue;
    if (isModalVisible(entry.container)) return entry;
  }
  return null;
}

function findBlockingModal(
  container: HTMLElement,
  target: FocusableElement | null,
  topTrap: TrapEntry | null,
): HTMLElement | null {
  // Check newly mounted (not-yet-trapped) visible modals first so same-commit modal replacements
  // inherit the original trigger instead of having focus yanked behind them.
  if (typeof document !== 'undefined') {
    const modals = document.querySelectorAll<HTMLElement>(MODAL_SELECTOR);
    for (let i = modals.length - 1; i >= 0; i--) {
      const modal = modals[i];
      if (
        modal === container ||
        container.contains(modal) ||
        activeTrapStack.some((e) => e.container === modal)
      ) {
        continue;
      }
      if (!isModalVisible(modal)) continue;
      if (!target || !modal.contains(target)) return modal;
    }
  }
  if (topTrap && (!target || !topTrap.container.contains(target))) {
    return topTrap.container;
  }
  return null;
}

function isReplaceableFocusTarget(
  existing: FocusableElement | null | undefined,
  closingContainer: HTMLElement,
  receiverModal: HTMLElement,
): boolean {
  return (
    !existing ||
    !existing.isConnected ||
    existing === closingContainer ||
    closingContainer.contains(existing) ||
    existing === receiverModal ||
    receiverModal.contains(existing)
  );
}

function findNearestSameContainer(container: HTMLElement, startIdx: number): TrapEntry | null {
  if (startIdx >= 0) {
    for (let i = startIdx; i < activeTrapStack.length; i++) {
      if (activeTrapStack[i].container === container) return activeTrapStack[i];
    }
    for (let i = startIdx - 1; i >= 0; i--) {
      if (activeTrapStack[i].container === container) return activeTrapStack[i];
    }
    return null;
  }
  return activeTrapStack.find((e) => e.container === container) ?? null;
}

function handoffFocusTarget(
  closingContainer: HTMLElement,
  receiverModal: HTMLElement,
  target: FocusableElement,
): void {
  if (!target.isConnected || target === closingContainer || closingContainer.contains(target)) return;
  // Redirect any remaining trap entry pointing into `closingContainer` first so closing an outer
  // modal in a 3+ stack (Outer -> Middle -> Inner) preserves Inner's trigger while forwarding to Middle.
  // Only count visible entries toward `redirected` so a hidden keep-alive modal cannot swallow a handoff.
  let redirected = false;
  for (let i = 0; i < activeTrapStack.length; i++) {
    const entry = activeTrapStack[i];
    const existing = entry.previouslyFocused;
    if (
      entry.container !== closingContainer &&
      entry.container !== target &&
      !entry.container.contains(target) &&
      existing &&
      (existing === closingContainer || closingContainer.contains(existing))
    ) {
      entry.previouslyFocused = target;
      if (isModalVisible(entry.container)) redirected = true;
    }
  }
  if (redirected) return;
  if (target === receiverModal || receiverModal.contains(target)) return;
  for (let i = activeTrapStack.length - 1; i >= 0; i--) {
    const entry = activeTrapStack[i];
    if (entry.container === receiverModal) {
      if (isReplaceableFocusTarget(entry.previouslyFocused, closingContainer, receiverModal)) {
        entry.previouslyFocused = target;
      }
      return;
    }
  }
  if (
    isReplaceableFocusTarget(pendingInheritedFocus.get(receiverModal), closingContainer, receiverModal)
  ) {
    pendingInheritedFocus.set(receiverModal, target);
  }
}

function canRestoreFocusTo(container: HTMLElement, target: FocusableElement): boolean {
  if (!target.isConnected || target === container || container.contains(target)) return false;
  if (isElementDisabled(target)) return false;
  if (target.closest('[inert], [aria-hidden="true"]')) return false;
  if (hasHiddenOrNoneAncestor(target) || isElementHiddenByVisibility(target)) return false;
  if (isCoarsePointerDevice() && isEditableElement(target)) return false;
  return true;
}

function safeFocus(el: FocusableElement): void {
  try {
    el.focus({ preventScroll: true });
  } catch {
    try {
      el.focus();
    } catch {
      // ignore unfocusable element
    }
  }
}

export interface FocusTrapOptions {
  restoreFocus?: boolean;
}

/**
 * Attaches a keyboard `Tab` / `Shift+Tab` focus trap to a modal dialog element and restores
 * focus to the triggering element on detach (skipping editable inputs on coarse-pointer touch
 * devices so closing a sheet never unexpectedly opens the virtual keyboard).
 */
export function attachFocusTrap(
  container: HTMLElement,
  options: FocusTrapOptions = {},
): () => void {
  const { restoreFocus = true } = options;
  const inherited = pendingInheritedFocus.get(container) ?? null;
  if (inherited) pendingInheritedFocus.delete(container);

  const rawActive =
    typeof document !== 'undefined' && isFocusableElement(document.activeElement)
      ? document.activeElement
      : null;
  const capturedActive =
    rawActive && rawActive !== document.body && rawActive !== document.documentElement
      ? rawActive
      : null;
  const entry: TrapEntry = {
    container,
    previouslyFocused: inherited ?? capturedActive,
  };

  if (!container.hasAttribute('tabindex')) {
    container.setAttribute('tabindex', '-1');
    addedTabIndexContainers.add(container);
  }

  activeTrapStack.push(entry);

  // Move focus into the dialog container only when visible and no `autoFocus` child already has it.
  if (
    typeof document !== 'undefined' &&
    isModalVisible(container) &&
    (!document.activeElement || !container.contains(document.activeElement))
  ) {
    safeFocus(container);
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!isModalVisible(container) || findTopmostVisibleTrap() !== entry) return;

    const active = isFocusableElement(document.activeElement) ? document.activeElement : null;
    const tabbables = getTabbableElements(container, active, event.shiftKey);
    if (tabbables.length === 0) {
      event.preventDefault();
      safeFocus(container);
      return;
    }

    const first = tabbables[0];
    const last = tabbables[tabbables.length - 1];
    const inside = active !== null && container.contains(active);

    if (event.shiftKey) {
      if (!inside || active === first || active === container) {
        event.preventDefault();
        safeFocus(last);
      }
    } else if (!inside || active === last || active === container) {
      event.preventDefault();
      safeFocus(first);
    }
  };

  document.addEventListener('keydown', onKeyDown, true);

  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    document.removeEventListener('keydown', onKeyDown, true);

    const idx = activeTrapStack.indexOf(entry);
    if (idx !== -1) activeTrapStack.splice(idx, 1);

    // If another overlapping trap is still attached to the same container, transfer the saved
    // trigger to intervening visible traps (or the nearest same-container trap) and leave
    // `tabindex` / focus untouched until the last trap detaches.
    const remainingSameContainer = findNearestSameContainer(container, idx);
    if (remainingSameContainer) {
      const target = entry.previouslyFocused;
      if (
        restoreFocus &&
        target &&
        target.isConnected &&
        target !== container &&
        !container.contains(target)
      ) {
        let redirected = false;
        if (idx !== -1) {
          for (let i = idx; i < activeTrapStack.length; i++) {
            const other = activeTrapStack[i];
            if (other.container === container) break;
            if (
              other.container !== target &&
              !other.container.contains(target) &&
              other.previouslyFocused &&
              (other.previouslyFocused === container || container.contains(other.previouslyFocused))
            ) {
              other.previouslyFocused = target;
              if (isModalVisible(other.container)) redirected = true;
            }
          }
        }
        if (
          !redirected &&
          isReplaceableFocusTarget(remainingSameContainer.previouslyFocused, container, container)
        ) {
          remainingSameContainer.previouslyFocused = target;
        }
      }
      return;
    }

    if (addedTabIndexContainers.has(container)) {
      container.removeAttribute('tabindex');
      addedTabIndexContainers.delete(container);
    }

    if (!restoreFocus) return;

    const target = entry.previouslyFocused;
    const topTrap = findTopmostVisibleTrap(container);
    const blockingModal = findBlockingModal(container, target, topTrap);

    const rawCurrent =
      typeof document !== 'undefined' && isFocusableElement(document.activeElement)
        ? document.activeElement
        : null;
    const focusStillLostOrInside =
      rawCurrent === null ||
      rawCurrent === document.body ||
      rawCurrent === document.documentElement ||
      rawCurrent === container ||
      container.contains(rawCurrent);

    if (blockingModal) {
      if (target) {
        handoffFocusTarget(container, blockingModal, target);
      }
      if (focusStillLostOrInside && topTrap && blockingModal === topTrap.container) {
        safeFocus(topTrap.container);
      }
      return;
    }

    if (!focusStillLostOrInside) return;

    if (target && canRestoreFocusTo(container, target)) {
      safeFocus(target);
    } else if (topTrap) {
      safeFocus(topTrap.container);
    }
  };
}

/**
 * React hook wrapping `attachFocusTrap` for modal `role="dialog"` / `role="alertdialog"` surfaces.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active = true,
  options?: FocusTrapOptions,
): void {
  const restoreFocus = options?.restoreFocus ?? true;
  useEffect(() => {
    if (!active) return;
    const el = containerRef.current;
    if (!el) return;
    return attachFocusTrap(el, { restoreFocus });
  }, [containerRef, active, restoreFocus]);
}

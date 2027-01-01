// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BottomSheet,
  SHEET_ACTION_DIVIDER_CLASS,
  SHEET_ACTION_LIST_CLASS,
  SHEET_ACTION_ROW_CLASS,
  SHEET_ACTION_ROW_DANGER_CLASS,
  SHEET_CLOSE_BTN_CLASS,
  SHEET_FLUSH_BODY_CLASS,
  SHEET_FLUSH_HEADER_CLASS,
  SHEET_HEADER_CLASS,
  SHEET_HEADER_START_CLASS,
} from './BottomSheet';
import { SavedAccountsRows } from './SavedAccountsRows';
import { ToggleSwitch } from './ToggleSwitch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  return {
    container,
    rerender: (next: React.ReactElement) => act(() => root.render(next)),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('Shared UI primitives (ToggleSwitch & SavedAccountsRows)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('ToggleSwitch toggles aria-checked, stops propagation, and honors disabled', () => {
    const parentClick = vi.fn();
    const onChange = vi.fn();
    const view = mount(
      <div onClick={parentClick}>
        <ToggleSwitch checked={false} onChange={onChange} ariaLabel="測試開關" testId="sw" />
      </div>,
    );
    const btn = view.container.querySelector<HTMLButtonElement>('[data-testid="sw"]')!;
    expect(btn.getAttribute('role')).toBe('switch');
    expect(btn.getAttribute('aria-checked')).toBe('false');

    act(() => btn.click());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(parentClick).not.toHaveBeenCalled();

    onChange.mockClear();
    view.rerender(
      <div onClick={parentClick}>
        <ToggleSwitch checked={true} disabled onChange={onChange} ariaLabel="測試開關" testId="sw" />
      </div>,
    );
    expect(btn.getAttribute('aria-checked')).toBe('true');
    expect(btn.disabled).toBe(true);
    act(() => btn.click());
    expect(onChange).not.toHaveBeenCalled();
    view.unmount();
  });

  it('SavedAccountsRows handles select and 2-step remove confirmation across switch & login-row modes', () => {
    const onSelect = vi.fn();
    const onRequestRemove = vi.fn();
    const onCancelRemove = vi.fn();
    const onConfirmRemove = vi.fn();

    const view = mount(
      <SavedAccountsRows
        accounts={['alice', 'bob']}
        mode="switch"
        busy={false}
        activeActionUser={null}
        removingUser={null}
        confirmingRemoveUser={null}
        onSelect={onSelect}
        onRequestRemove={onRequestRemove}
        onCancelRemove={onCancelRemove}
        onConfirmRemove={onConfirmRemove}
      />,
    );

    const switchBtns = Array.from(view.container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === '切換',
    );
    expect(switchBtns).toHaveLength(2);
    act(() => switchBtns[0].click());
    expect(onCancelRemove).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('alice');

    const trashAlice = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="移除帳號 alice"]',
    )!;
    act(() => trashAlice.click());
    expect(onRequestRemove).toHaveBeenCalledWith('alice');

    // Confirming state hides switch button for alice and shows cancel/confirm
    view.rerender(
      <SavedAccountsRows
        accounts={['alice', 'bob']}
        mode="switch"
        busy={false}
        activeActionUser={null}
        removingUser={null}
        confirmingRemoveUser="alice"
        onSelect={onSelect}
        onRequestRemove={onRequestRemove}
        onCancelRemove={onCancelRemove}
        onConfirmRemove={onConfirmRemove}
      />,
    );
    const confirmBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-remove-account-alice"]',
    )!;
    const cancelBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="cancel-remove-account-alice"]',
    )!;
    expect(confirmBtn).not.toBeNull();
    expect(cancelBtn).not.toBeNull();
    act(() => confirmBtn.click());
    expect(onConfirmRemove).toHaveBeenCalledWith('alice');

    // login-row mode disables the primary row button while confirming remove
    view.rerender(
      <SavedAccountsRows
        accounts={['alice']}
        mode="login-row"
        busy={false}
        activeActionUser={null}
        removingUser={null}
        confirmingRemoveUser="alice"
        onSelect={onSelect}
        onRequestRemove={onRequestRemove}
        onCancelRemove={onCancelRemove}
        onConfirmRemove={onConfirmRemove}
      />,
    );
    const rowBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('alice'),
    )!;
    expect(rowBtn.disabled).toBe(true);

    // compact + touchRemoveTarget trims row vertical padding while keeping LoginModal default untouched
    view.rerender(
      <SavedAccountsRows
        accounts={['alice']}
        mode="switch"
        busy={false}
        activeActionUser={null}
        removingUser={null}
        confirmingRemoveUser={null}
        onSelect={onSelect}
        onRequestRemove={onRequestRemove}
        onCancelRemove={onCancelRemove}
        onConfirmRemove={onConfirmRemove}
        touchRemoveTarget
        compact
      />,
    );
    const compactTrash = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="移除帳號 alice"]',
    )!;
    expect(compactTrash.className).toContain('h-9');
    expect(compactTrash.className).toContain('-my-0.5');
    expect(compactTrash.closest('.py-\\[6px\\]')).not.toBeNull();

    // login-row mode trims vertical padding when compact is set
    view.rerender(
      <SavedAccountsRows
        accounts={['alice']}
        mode="login-row"
        busy={false}
        activeActionUser={null}
        removingUser={null}
        confirmingRemoveUser={null}
        onSelect={onSelect}
        onRequestRemove={onRequestRemove}
        onCancelRemove={onCancelRemove}
        onConfirmRemove={onConfirmRemove}
        compact
      />,
    );
    const compactLoginRowBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('alice'),
    )!;
    expect(compactLoginRowBtn.parentElement?.className).toContain('py-1.5');
    view.unmount();
  });

  it('BottomSheet applies safe-area overlay classes, stops panel clicks, and invokes onClose on backdrop click', () => {
    const onClose = vi.fn();
    const swipe = {
      sheetRef: vi.fn(),
      sheetStyle: {},
      backdropStyle: {},
      handleProps: { 'data-sheet-handle': 'true' as const },
    };
    const view = mount(
      <BottomSheet ariaLabel="測試選單" testId="bs" onClose={onClose} swipe={swipe}>
        <button type="button" data-testid="inside">
          內部按鈕
        </button>
      </BottomSheet>,
    );
    const dialog = view.container.querySelector<HTMLDivElement>('[data-testid="bs"]')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.className).toContain('keyboard-inset-overlay');
    expect(dialog.className).toContain('pt-safe');
    expect(dialog.className).toContain('no-touch-callout');
    expect(dialog.className).toContain('select-none');
    expect(dialog.getAttribute('data-no-swipe')).toBe('true');
    expect(document.documentElement.dataset.sheetOpen).toBe('true');
    expect(dialog.querySelector('[data-sheet-grabber="true"]')).not.toBeNull();

    // Default contextmenu is prevented and selectstart is blocked outside editable/select-text targets
    const ctxEvt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    dialog.dispatchEvent(ctxEvt);
    expect(ctxEvt.defaultPrevented).toBe(true);

    const blockedSel = new Event('selectstart', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(blockedSel);
    expect(blockedSel.defaultPrevented).toBe(true);

    const input = document.createElement('input');
    dialog.appendChild(input);
    const allowedSel = new Event('selectstart', { bubbles: true, cancelable: true });
    input.dispatchEvent(allowedSel);
    expect(allowedSel.defaultPrevented).toBe(false);
    input.remove();

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="inside"]')!.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => dialog.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(document.documentElement.dataset.sheetOpen).toBeUndefined();
  });

  it('BottomSheet omits the grabber when showGrabber is false and exports canonical SHEET_* density tokens', () => {
    const view = mount(
      <BottomSheet ariaLabel="無滑動選單" testId="bs-no-grab" showGrabber={false} onClose={vi.fn()}>
        <div>內容</div>
      </BottomSheet>,
    );
    const dialog = view.container.querySelector<HTMLDivElement>('[data-testid="bs-no-grab"]')!;
    expect(dialog.querySelector('[data-sheet-grabber="true"]')).toBeNull();
    view.unmount();

    expect(SHEET_HEADER_CLASS).toContain('pb-2.5');
    expect(SHEET_HEADER_START_CLASS).toContain('pb-2.5');
    expect(SHEET_FLUSH_HEADER_CLASS).toContain('px-4');
    expect(SHEET_FLUSH_HEADER_CLASS).toContain('pb-2.5');
    expect(SHEET_FLUSH_BODY_CLASS).toContain('px-4');
    expect(SHEET_CLOSE_BTN_CLASS).toContain('h-9 w-9');
    expect(SHEET_ACTION_LIST_CLASS).toContain('space-y-0.5');
    expect(SHEET_ACTION_ROW_CLASS).toContain('min-h-[2.375rem]');
    expect(SHEET_ACTION_ROW_CLASS).toContain('gap-2.5');
    expect(SHEET_ACTION_ROW_CLASS).toContain('py-2');
    expect(SHEET_ACTION_ROW_DANGER_CLASS).toContain('min-h-[2.375rem]');
    expect(SHEET_ACTION_ROW_DANGER_CLASS).toContain('text-rose-400');
    expect(SHEET_ACTION_DIVIDER_CLASS).toContain('border-t');
  });

  it('BottomSheet supports portal and keyboardMode="lift" without conflicting sm: centered-modal classes', () => {
    const swipe = {
      sheetRef: vi.fn(),
      sheetStyle: {},
      backdropStyle: {},
      handleProps: { 'data-sheet-handle': 'true' as const },
    };

    // Default inset mode keeps sm:items-center and sm:hidden on grabber
    const insetView = mount(
      <BottomSheet ariaLabel="預設選單" testId="bs-inset" swipe={swipe} onClose={vi.fn()}>
        <div>預設</div>
      </BottomSheet>,
    );
    const insetDialog = insetView.container.querySelector<HTMLDivElement>('[data-testid="bs-inset"]')!;
    expect(insetDialog.className).toContain('sm:items-center');
    expect(insetDialog.className).toContain('sm:pt-[');
    expect(insetDialog.querySelector('[data-sheet-grabber="true"]')?.className).toContain('sm:hidden');
    expect(insetDialog.querySelector('.board-search-sheet-lift')).toBeNull();
    insetView.unmount();

    // Portaled lift mode attaches to document.body, stays bottom-docked on sm:, keeps grabber & overflow-hidden base
    const liftView = mount(
      <BottomSheet
        ariaLabel="搜尋面板"
        testId="bs-lift"
        swipe={swipe}
        flush
        portal
        keyboardMode="lift"
        onClose={vi.fn()}
      >
        <div>搜尋</div>
      </BottomSheet>,
    );
    expect(liftView.container.querySelector('[data-testid="bs-lift"]')).toBeNull();
    const liftDialog = document.body.querySelector<HTMLDivElement>('[data-testid="bs-lift"]')!;
    expect(liftDialog.parentElement).toBe(document.body);
    expect(liftDialog.className).toContain('board-search-sheet-overlay');
    expect(liftDialog.className).not.toContain('sm:items-center');
    expect(liftDialog.className).not.toContain('sm:pt-[');
    expect(liftDialog.className).toContain('pt-safe');
    expect(liftDialog.className).toContain('pl-safe');
    expect(liftDialog.className).toContain('pr-safe');
    const liftWrapper = liftDialog.querySelector<HTMLDivElement>('.board-search-sheet-lift')!;
    expect(liftWrapper).not.toBeNull();
    const panel = liftWrapper.querySelector<HTMLDivElement>('.board-search-sheet-panel')!;
    expect(panel).not.toBeNull();
    expect(panel.className).toContain('min-h-0');
    expect(panel.className).toContain('overflow-hidden');
    expect(panel.className).not.toContain('overflow-visible');
    expect(panel.className).not.toContain('sm:pb-0');
    expect(panel.querySelector('.board-search-sheet-skirt')).not.toBeNull();
    expect(panel.querySelector('[data-sheet-grabber="true"]')?.className).not.toContain('sm:hidden');

    liftView.unmount();
    expect(document.body.querySelector('[data-testid="bs-lift"]')).toBeNull();
    expect(document.documentElement.dataset.sheetOpen).toBeUndefined();
  });
});

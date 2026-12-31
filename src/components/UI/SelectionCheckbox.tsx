import { Check } from 'lucide-react';

export interface SelectionCheckboxProps {
  /** Whether multi-select mode is currently active (smoothly collapses to `w-0` when false). */
  visible: boolean;
  checked: boolean;
}

/**
 * Shared animated leading selection checkbox used by list rows (`SavedArticleItemRow`,
 * `MailListRow`, etc.). Stays mounted so enter/exit transitions stay smooth while collapsing
 * to zero horizontal width when selection mode is inactive.
 */
export function SelectionCheckbox({ visible, checked }: SelectionCheckboxProps) {
  const isChecked = visible && checked;

  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none flex shrink-0 items-center overflow-hidden ${
        visible ? 'mr-2.5 w-5' : 'mr-0 w-0'
      }`}
    >
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-[background-color,border-color,color,opacity,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          visible
            ? isChecked
              ? 'translate-x-0 scale-100 border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] opacity-100'
              : 'translate-x-0 scale-100 border-[var(--border-strong)] bg-[var(--bg-surface)] text-transparent opacity-100'
            : '-translate-x-1 scale-75 border-[var(--border-strong)] bg-[var(--bg-surface)] text-transparent opacity-0'
        }`}
      >
        <Check
          className={`h-3.5 w-3.5 stroke-[2.5] transition-transform duration-150 motion-reduce:transition-none ${
            isChecked ? 'scale-100' : 'scale-50'
          }`}
        />
      </span>
    </span>
  );
}

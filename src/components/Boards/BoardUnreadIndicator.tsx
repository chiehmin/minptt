import type { PushColorStyle } from '../../store/useAppStore';

export interface BoardUnreadIndicatorProps {
  style: PushColorStyle;
  title?: string;
  ariaLabel?: string;
  testId?: string;
  className?: string;
}

/**
 * Single source of truth for board unread indicator rendering across `BoardsPanel`
 * and `SettingsPanel` previews:
 * - `modern` (default): soft emerald 5.5px micro-dot harmonious with MinPtt's palette
 * - `classic` (PTT 原色): subtle low-saturation 11px thin red checkmark honoring PTT's red tick
 */
export function BoardUnreadIndicator({
  style,
  title = '有未讀新文章',
  ariaLabel = title,
  testId,
  className = '',
}: BoardUnreadIndicatorProps) {
  if (style === 'classic') {
    return (
      <span
        data-testid={testId}
        data-unread-indicator="classic"
        title={title}
        aria-label={ariaLabel}
        className={`inline-flex shrink-0 items-center justify-center text-[var(--unread-check)] ${className}`}
      >
        <svg
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="h-[0.6875rem] w-[0.6875rem] shrink-0"
        >
          <path d="M2.2 6.4L4.8 9L9.8 3.2" />
        </svg>
      </span>
    );
  }

  return (
    <span
      data-testid={testId}
      data-unread-indicator="modern"
      title={title}
      aria-label={ariaLabel}
      className={`inline-block h-[0.34375rem] w-[0.34375rem] shrink-0 rounded-full bg-[var(--unread-dot)] ${className}`}
    />
  );
}

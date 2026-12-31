import { ArrowDown, RefreshCw } from 'lucide-react';
import type { PullRefreshState } from '../../hooks/useMobileGestures';
import { prefersReducedMotion } from '../../lib/motion';

interface PullToRefreshIndicatorProps {
  pullDistance: number;
  state: PullRefreshState;
  isDragging: boolean;
}

export function PullToRefreshIndicator({
  pullDistance,
  state,
  isDragging,
}: PullToRefreshIndicatorProps) {
  const visible = pullDistance > 2 || state === 'refreshing';
  const height = visible ? Math.max(pullDistance, state === 'refreshing' ? 44 : 0) : 0;

  return (
    <div
      aria-hidden={!visible}
      style={{
        height: `${height}px`,
        transition:
          isDragging || prefersReducedMotion()
            ? 'none'
            : 'height 200ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
      className="flex items-center justify-center overflow-hidden bg-[var(--bg-app)]"
    >
      {visible && (
        <div className="flex items-center gap-1.5 text-[0.71875rem] font-medium text-[var(--text-secondary)]">
          {state === 'refreshing' ? (
            <>
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent-strong)]" />
              <span>更新中…</span>
            </>
          ) : (
            <>
              <ArrowDown
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  state === 'ready'
                    ? 'rotate-180 text-[var(--accent-strong)]'
                    : 'text-[var(--text-muted)]'
                }`}
              />
              <span className={state === 'ready' ? 'text-[var(--accent-strong)]' : ''}>
                {state === 'ready' ? '放開立即更新' : '下拉更新'}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

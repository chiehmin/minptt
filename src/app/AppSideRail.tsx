import React from 'react';
import { Loader2, User } from 'lucide-react';
import type { BbsAccountState } from '../bbs/session';
import type { NavSection } from './appRouting';

export interface AppNavItem {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  dotClassName?: string;
  dotLabel?: string;
  onClick: () => void;
}

export interface AppSideRailProps {
  shellLayout: {
    navPlacement: string;
    isSlimSideRail: boolean;
  };
  isNativeVerticalBar: boolean;
  isTrailingRail: boolean;
  useCompactRailChrome: boolean;
  sideRailStyle?: React.CSSProperties;
  navItems: readonly AppNavItem[];
  demoMode: boolean;
  bbs: {
    accountState: BbsAccountState;
    effectiveUsername: string | null;
  };
  accountStatusLabel: string;
  handleBrandClick: () => void;
  openLoginModal: (mode: 'default' | 'add_account') => void;
}

export function AppSideRail({
  shellLayout,
  isNativeVerticalBar,
  isTrailingRail,
  useCompactRailChrome,
  sideRailStyle,
  navItems,
  demoMode,
  bbs,
  accountStatusLabel,
  handleBrandClick,
  openLoginModal,
}: AppSideRailProps) {
  return (
    <nav
      aria-label="主導覽列"
      data-testid="desktop-nav-rail"
      data-nav-edge={shellLayout.navPlacement}
      data-native-vertical-bar={isNativeVerticalBar ? 'true' : undefined}
      style={sideRailStyle}
      className={`${isNativeVerticalBar ? '' : 'pt-safe '}pb-safe flex ${
        shellLayout.isSlimSideRail ? 'w-[3.5rem]' : 'w-[4.5rem]'
      } shrink-0 flex-col bg-[var(--bg-surface)] ${
        isTrailingRail
          ? `${isNativeVerticalBar ? '' : 'pr-safe '}border-l border-[var(--border-subtle)]`
          : `${isNativeVerticalBar ? '' : 'pl-safe '}border-r border-[var(--border-subtle)]`
      }`}
    >
      <div
        className={`no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center justify-between overflow-y-auto ${
          isNativeVerticalBar ? 'pt-1 pb-2' : useCompactRailChrome ? 'py-2.5' : 'py-3'
        }`}
      >
        <div
          className={`flex w-full flex-col items-center ${
            isNativeVerticalBar
              ? 'gap-1.5 px-2'
              : useCompactRailChrome
                ? 'gap-1 px-1'
                : 'gap-1.5 px-1.5'
          }`}
        >
          <button
            type="button"
            onClick={handleBrandClick}
            title="MinPtt · 熱門文章"
            aria-label="MinPtt 首頁（熱門文章）"
            className={`flex items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
              isNativeVerticalBar
                ? 'mb-1 h-9 w-9'
                : useCompactRailChrome
                  ? 'mb-1 h-9 w-9'
                  : 'mb-2 h-10 w-10'
            }`}
          >
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt="MinPtt"
              className={
                useCompactRailChrome
                  ? 'h-6 w-6 rounded-lg shadow-xs'
                  : 'h-7 w-7 rounded-lg shadow-xs'
              }
            />
          </button>

          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={item.active ? 'page' : undefined}
              aria-label={item.dotLabel ? `${item.label}（${item.dotLabel}）` : undefined}
              onClick={item.onClick}
              title={item.dotLabel ? `${item.label}（${item.dotLabel}）` : item.label}
              className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-xl font-medium transition active:scale-95 ${
                useCompactRailChrome ? 'py-1.5 text-[0.625rem]' : 'py-2 text-[0.6875rem]'
              } ${
                item.active
                  ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <div className="relative flex items-center justify-center">
                <item.icon className="h-5 w-5" />
                {item.dotClassName && (
                  <span
                    data-testid={`${item.id}-nav-dot`}
                    aria-hidden="true"
                    className={`absolute -right-1 -top-0.5 h-2 w-2 rounded-full ${item.dotClassName}`}
                  />
                )}
              </div>
              <span className="max-w-full truncate leading-none">{item.label}</span>
            </button>
          ))}
        </div>

        <div
          className={`flex w-full flex-col items-center ${
            isNativeVerticalBar ? 'px-2' : useCompactRailChrome ? 'px-1' : 'px-1.5'
          }`}
        >
          <button
            type="button"
            onClick={() => openLoginModal('default')}
            data-testid="nav-rail-account-btn"
            title={accountStatusLabel}
            aria-label={accountStatusLabel}
            className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-xl text-[0.625rem] font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
              useCompactRailChrome ? 'py-1.5' : 'py-2'
            }`}
          >
            <div
              className={`relative flex items-center justify-center rounded-xl bg-[var(--bg-elevated)] ring-1 ring-[var(--border-subtle)] ${
                useCompactRailChrome ? 'h-8 w-8' : 'h-9 w-9'
              }`}
            >
              {!demoMode && bbs.accountState === 'reconnecting' ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
              ) : (
                <User
                  className={`h-4 w-4 ${
                    !demoMode && bbs.accountState === 'connected'
                      ? 'text-emerald-400'
                      : !demoMode && bbs.accountState === 'offline_ready'
                        ? 'text-amber-400'
                        : 'text-[var(--text-muted)]'
                  }`}
                />
              )}
              {!demoMode && bbs.accountState === 'connected' && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-[var(--bg-surface)]"
                />
              )}
              {!demoMode && bbs.accountState === 'offline_ready' && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-[var(--bg-surface)]"
                />
              )}
            </div>
            <span className="max-w-full truncate px-0.5 leading-none text-[var(--text-muted)]">
              {demoMode
                ? '試用'
                : bbs.accountState === 'connected'
                  ? bbs.effectiveUsername || '已登入'
                  : bbs.accountState === 'reconnecting'
                    ? '重連中'
                    : bbs.accountState === 'offline_ready'
                      ? bbs.effectiveUsername || '待機'
                      : '登入'}
            </span>
          </button>
        </div>
      </div>
    </nav>
  );
}

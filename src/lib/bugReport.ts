import { resolveBbsAccountState, type BbsAccountStateInput } from './bbsAccountState';
import { isDemoMode } from './demoMode';
import { readIosLayoutTraits, type IosLayoutTraits } from './iosLayoutTraits';
import { FEEDBACK_FORM_URL, GITHUB_REPO_URL } from './legalLinks';
import {
  detectUpdatePlatform,
  getCurrentAppVersion,
  resolveDistributionChannel,
} from './update/config';
import type { DistributionChannel, UpdatePlatform } from './update/types';

export { FEEDBACK_FORM_URL };

export const FEEDBACK_FORM_ENTRIES = {
  category: 'entry.1328423489',
  description: 'entry.456196385',
  steps: 'entry.512187838',
  platform: 'entry.460348111',
  appVersion: 'entry.856045412',
  osDevice: 'entry.541913630',
  loginState: 'entry.309966005',
  extra: 'entry.382128657',
} as const;

export const FEEDBACK_CATEGORIES = {
  bug: '錯誤回報（Bug / 閃退 / 顯示異常）',
  feature: '功能建議或體驗改善',
  other: '其他問題',
} as const;

export type FeedbackCategoryId = keyof typeof FEEDBACK_CATEGORIES;

/** Exact dropdown option strings kept in sync with `.github/ISSUE_TEMPLATE/bug_report.yml`. */
export const PLATFORM_OPTIONS = {
  androidPlay: 'Android (Google Play / 測試版)',
  androidSideload: 'Android (APK / Obtainium)',
  iosStore: 'iOS (App Store / TestFlight)',
  iosSideload: 'iOS (IPA / Sideloadly / AltStore / SideStore)',
  ipados: 'iPadOS',
  web: 'Desktop / 自架 Web PWA',
  demo: '線上試用 Demo',
} as const;

export type PlatformOption = (typeof PLATFORM_OPTIONS)[keyof typeof PLATFORM_OPTIONS];

/** Exact dropdown option strings kept in sync with `.github/ISSUE_TEMPLATE/bug_report.yml`. */
export const LOGIN_STATE_OPTIONS = {
  loggedOut: '未登入（免帳號純瀏覽）',
  singleAccount: '已登入（單帳號）',
  multiAccount: '已登入（多帳號切換）',
  reconnecting: '待命中／自動重連中',
  promptOrCooldown: '觸發 2FA／重複登入提示／冷卻保護',
  unknown: '不確定',
} as const;

export type LoginStateOption = (typeof LOGIN_STATE_OPTIONS)[keyof typeof LOGIN_STATE_OPTIONS];

export const MAX_BUG_REPORT_URL_LENGTH = 2_600;
const DEFAULT_ERROR_SUMMARY_MAX_CHARS = 240;

export interface BugReportBbsInput
  extends Pick<
    BbsAccountStateInput,
    'isAuthenticated' | 'status' | 'accountState' | 'hasSavedCredentials' | 'isReconnecting'
  > {
  /** Number of saved accounts (never stores or emits actual usernames). */
  savedAccountCount?: number;
  /** Optional raw saved-account list; only `.length` is ever inspected. */
  savedAccounts?: readonly string[];
  autoLoginBlockedUntil?: number | null;
}

export interface BugReportDiagnostics {
  appVersion: string;
  channel: DistributionChannel | 'demo';
  platform: UpdatePlatform;
  platformOption: PlatformOption;
  osDevice: string;
  theme?: string;
  layoutSummary?: string;
  loginState: LoginStateOption;
  errorSummary?: string;
}

export interface CollectBugReportInput {
  appVersion?: string;
  channel?: DistributionChannel | 'demo';
  platform?: UpdatePlatform;
  isDemo?: boolean;
  userAgent?: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  dpr?: number;
  theme?: string;
  isTwoPane?: boolean;
  canUseTwoPane?: boolean;
  layoutMode?: 'auto' | 'single';
  iosTraits?: Pick<IosLayoutTraits, 'verticalBarEdge' | 'foldAxis'>;
  bbs?: BugReportBbsInput | null;
  errorSummary?: string | null;
  now?: number;
}

function truncateCodePoints(input: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const chars = Array.from(input);
  if (chars.length <= maxChars) return input;
  if (maxChars === 1) return '…';
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

function isIpadUserAgent(userAgent: string, maxTouchPoints: number): boolean {
  if (!userAgent || /iPhone/i.test(userAgent)) return false;
  if (/iPad/i.test(userAgent)) return true;
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

export function resolvePlatformOption(input: {
  platform: UpdatePlatform;
  channel: DistributionChannel | 'demo';
  isDemo: boolean;
  userAgent?: string;
  maxTouchPoints?: number;
}): PlatformOption {
  if (input.isDemo || input.channel === 'demo') {
    return PLATFORM_OPTIONS.demo;
  }
  if (input.platform === 'android') {
    return input.channel === 'playstore'
      ? PLATFORM_OPTIONS.androidPlay
      : PLATFORM_OPTIONS.androidSideload;
  }
  if (input.platform === 'ios') {
    if (isIpadUserAgent(input.userAgent ?? '', input.maxTouchPoints ?? 0)) {
      return PLATFORM_OPTIONS.ipados;
    }
    return input.channel === 'appstore'
      ? PLATFORM_OPTIONS.iosStore
      : PLATFORM_OPTIONS.iosSideload;
  }
  return PLATFORM_OPTIONS.web;
}

export function resolveLoginStateOption(
  bbs: BugReportBbsInput | null | undefined,
  now = Date.now(),
): LoginStateOption {
  if (!bbs) return LOGIN_STATE_OPTIONS.unknown;
  if (
    bbs.status === 'needs_2fa' ||
    bbs.status === 'needs_kick_confirm' ||
    (typeof bbs.autoLoginBlockedUntil === 'number' && bbs.autoLoginBlockedUntil > now)
  ) {
    return LOGIN_STATE_OPTIONS.promptOrCooldown;
  }
  const state = resolveBbsAccountState({
    isAuthenticated: bbs.isAuthenticated,
    status: bbs.status,
    accountState: bbs.accountState,
    hasSavedCredentials: bbs.hasSavedCredentials,
    isReconnecting: bbs.isReconnecting,
  });
  if (state === 'connected') {
    const count =
      typeof bbs.savedAccountCount === 'number'
        ? bbs.savedAccountCount
        : (bbs.savedAccounts?.length ?? 0);
    return count > 1 ? LOGIN_STATE_OPTIONS.multiAccount : LOGIN_STATE_OPTIONS.singleAccount;
  }
  if (state === 'reconnecting' || state === 'offline_ready') {
    return LOGIN_STATE_OPTIONS.reconnecting;
  }
  if (state === 'logged_out') {
    return LOGIN_STATE_OPTIONS.loggedOut;
  }
  return LOGIN_STATE_OPTIONS.unknown;
}

export function summarizeOsAndDevice(input: {
  platform: UpdatePlatform;
  userAgent?: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  dpr?: number;
}): string {
  const ua = input.userAgent ?? '';
  let osLabel: string;
  const iosMatch = ua.match(/(?:CPU(?: iPhone)? OS|iPad; CPU OS) (\d+(?:[._]\d+)?)/i);
  const androidMatch = ua.match(/Android (\d+(?:\.\d+)?)/i);
  const macMatch = ua.match(/Mac OS X (\d+(?:[._]\d+)?)/i);
  const winMatch = ua.match(/Windows NT (\d+(?:\.\d+)?)/i);

  if (isIpadUserAgent(ua, input.maxTouchPoints ?? 0)) {
    osLabel = iosMatch ? `iPadOS ${iosMatch[1].replace(/_/g, '.')}` : 'iPadOS';
  } else if (iosMatch || /iPhone|iPod/i.test(ua)) {
    osLabel = iosMatch ? `iOS ${iosMatch[1].replace(/_/g, '.')}` : 'iOS';
  } else if (androidMatch || /Android/i.test(ua)) {
    osLabel = androidMatch ? `Android ${androidMatch[1]}` : 'Android';
  } else if (macMatch) {
    osLabel = `macOS ${macMatch[1].replace(/_/g, '.')}`;
  } else if (winMatch) {
    osLabel = winMatch[1] === '10.0' ? 'Windows 10/11' : `Windows (NT ${winMatch[1]})`;
  } else if (/CrOS/i.test(ua)) {
    osLabel = 'ChromeOS';
  } else if (/Linux/i.test(ua)) {
    osLabel = 'Linux';
  } else if (input.platform === 'ios') {
    osLabel = 'iOS';
  } else if (input.platform === 'android') {
    osLabel = 'Android';
  } else {
    osLabel = 'Web';
  }

  const w = input.viewportWidth;
  const h = input.viewportHeight;
  if (typeof w === 'number' && w > 0 && typeof h === 'number' && h > 0) {
    const roundedDpr =
      typeof input.dpr === 'number' && Number.isFinite(input.dpr) && input.dpr > 1
        ? `@${Math.round(input.dpr * 10) / 10}x`
        : '';
    return `${osLabel} / ${Math.round(w)}×${Math.round(h)}${roundedDpr}`;
  }
  return osLabel;
}

/**
 * Normalizes and redacts a crash/error summary before placing it in a prefilled URL:
 * strips control chars, URL credentials/query strings/fragments, inline secrets,
 * email addresses, and PTT article IDs/AIDs, then caps length in code points.
 */
export function sanitizeErrorSummary(
  raw: string,
  maxChars = DEFAULT_ERROR_SUMMARY_MAX_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // Strip URL userinfo, query params, and hash fragments
  text = text.replace(/(?:https?|wss?):\/\/[^\s"'<>)\]]+/gi, (match) => {
    try {
      const parsed = new URL(match);
      const hadQueryOrHash = Boolean(parsed.search || parsed.hash);
      const cleanPath = parsed.pathname.replace(/\/bbs\/[^/]+\/[^/]+/i, '/bbs/[board]/[article]');
      return `${parsed.protocol}//${parsed.host}${cleanPath}${hadQueryOrHash ? '?[redacted]' : ''}`;
    } catch {
      return '[url]';
    }
  });

  // Redact inline key=value / key: value secrets and Bearer tokens
  text = text.replace(
    /\b(password|passwd|pwd|token|secret|authorization|auth|cookie|otp|2fa|code|api[_-]?key|key|session)\s*([:=])\s*(?:Bearer\s+)?[^\s,;]+/gi,
    '$1$2[redacted]',
  );
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');

  // Redact email addresses and PTT article IDs / #AIDs
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]');
  text = text.replace(/\b[MG]\.\d{10}\.[A-Z]\.[0-9A-Fa-f]{3}\b/g, '[article]');
  text = text.replace(/#[0-9A-Za-z_-]{8}\b/g, '[aid]');

  return truncateCodePoints(text, maxChars);
}

function formatVersionWithV(raw: string): string {
  const cleaned = raw.trim().replace(/^[vV]/, '');
  return cleaned ? `v${cleaned}` : 'vunknown';
}

export function collectBugReportDiagnostics(
  input: CollectBugReportInput = {},
): BugReportDiagnostics {
  let isDemo = false;
  try {
    isDemo = input.isDemo !== undefined ? input.isDemo : isDemoMode();
  } catch {
    isDemo = false;
  }

  let platform: UpdatePlatform = 'web';
  try {
    platform = input.platform ?? detectUpdatePlatform();
  } catch {
    platform = 'web';
  }

  let channel: DistributionChannel | 'demo' = isDemo ? 'demo' : 'web';
  try {
    channel = input.channel ?? (isDemo ? 'demo' : resolveDistributionChannel());
  } catch {
    channel = isDemo ? 'demo' : 'web';
  }

  let appVersion = 'vunknown';
  try {
    appVersion = formatVersionWithV(input.appVersion ?? getCurrentAppVersion());
  } catch {
    appVersion = 'vunknown';
  }

  let userAgent = input.userAgent ?? '';
  let maxTouchPoints = input.maxTouchPoints ?? 0;
  try {
    if (!input.userAgent && typeof navigator !== 'undefined') {
      userAgent = navigator.userAgent || '';
    }
    if (input.maxTouchPoints === undefined && typeof navigator !== 'undefined') {
      maxTouchPoints = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;
    }
  } catch {
    // ignore restricted navigator
  }

  let viewportWidth = input.viewportWidth;
  let viewportHeight = input.viewportHeight;
  let dpr = input.dpr;
  try {
    if (typeof window !== 'undefined') {
      if (viewportWidth === undefined) viewportWidth = window.innerWidth;
      if (viewportHeight === undefined) viewportHeight = window.innerHeight;
      if (dpr === undefined) dpr = window.devicePixelRatio;
    }
  } catch {
    // ignore restricted window
  }

  let theme = input.theme;
  try {
    if (!theme && typeof document !== 'undefined') {
      theme = document.documentElement?.getAttribute('data-theme') || undefined;
    }
  } catch {
    // ignore
  }

  let iosTraits = input.iosTraits;
  try {
    if (!iosTraits) {
      iosTraits = readIosLayoutTraits();
    }
  } catch {
    // ignore
  }

  let layoutSummary: string | undefined;
  if (input.isTwoPane !== undefined || input.layoutMode !== undefined || iosTraits) {
    const parts: string[] = [];
    if (input.isTwoPane !== undefined) {
      parts.push(input.isTwoPane ? '雙欄' : '單欄');
    }
    if (input.canUseTwoPane && input.layoutMode === 'single') {
      parts.push('偏好單欄');
    }
    if (iosTraits && (iosTraits.verticalBarEdge !== 'none' || iosTraits.foldAxis !== 'none')) {
      parts.push('iPhone Duo');
    }
    if (parts.length > 0) {
      layoutSummary = parts.join(' / ');
    }
  }

  const sanitizedError = input.errorSummary ? sanitizeErrorSummary(input.errorSummary) : '';

  return {
    appVersion,
    channel,
    platform,
    platformOption: resolvePlatformOption({
      platform,
      channel,
      isDemo,
      userAgent,
      maxTouchPoints,
    }),
    osDevice: summarizeOsAndDevice({
      platform,
      userAgent,
      maxTouchPoints,
      viewportWidth,
      viewportHeight,
      dpr,
    }),
    ...(theme ? { theme } : {}),
    ...(layoutSummary ? { layoutSummary } : {}),
    loginState: resolveLoginStateOption(input.bbs, input.now),
    ...(sanitizedError ? { errorSummary: sanitizedError } : {}),
  };
}

function formatDisplayPlatformLabel(diagnostics: BugReportDiagnostics): string {
  const isNightly = /nightly/i.test(diagnostics.appVersion);
  if (diagnostics.platformOption === PLATFORM_OPTIONS.androidPlay && !isNightly) {
    return 'Android (Google Play)';
  }
  if (diagnostics.platformOption === PLATFORM_OPTIONS.iosStore && !isNightly) {
    return 'iOS (App Store)';
  }
  return diagnostics.platformOption;
}

export function formatDiagnosticsText(diagnostics: BugReportDiagnostics): string {
  const lines = [
    `版本：${diagnostics.appVersion} (${diagnostics.channel})`,
    `平台：${formatDisplayPlatformLabel(diagnostics)}`,
    `系統／視窗：${diagnostics.osDevice}`,
    diagnostics.theme ? `主題：${diagnostics.theme}` : null,
    diagnostics.layoutSummary ? `排版：${diagnostics.layoutSummary}` : null,
    `登入狀態：${diagnostics.loginState}`,
    diagnostics.errorSummary ? `錯誤摘要：${diagnostics.errorSummary}` : null,
  ].filter((line): line is string => line !== null);
  return lines.join('\n');
}

function buildCompactExtraText(diagnostics: BugReportDiagnostics): string {
  const parts: string[] = [];
  if (diagnostics.errorSummary) {
    parts.push(`錯誤摘要：${diagnostics.errorSummary}`);
  }
  const meta: string[] = [`channel=${diagnostics.channel}`];
  if (diagnostics.theme) meta.push(`theme=${diagnostics.theme}`);
  if (diagnostics.layoutSummary) meta.push(`layout=${diagnostics.layoutSummary}`);
  parts.push(`環境：${meta.join(', ')}`);
  return parts.join('\n');
}

function fitPrefilledUrl(
  url: URL,
  extraParam: string,
  osParam: string,
  maxLength: number,
): string {
  const current = url.toString();
  if (current.length <= maxLength) return current;

  const extra = url.searchParams.get(extraParam) ?? '';
  if (extra) {
    const chars = Array.from(extra);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      url.searchParams.set(extraParam, truncateCodePoints(extra, mid));
      if (url.toString().length <= maxLength) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    if (lo <= 0) {
      url.searchParams.delete(extraParam);
    } else {
      url.searchParams.set(extraParam, truncateCodePoints(extra, lo));
    }
  }

  if (url.toString().length > maxLength) {
    const os = url.searchParams.get(osParam) ?? '';
    if (os) {
      url.searchParams.set(osParam, truncateCodePoints(os, 64));
      if (url.toString().length > maxLength) {
        url.searchParams.delete(osParam);
      }
    }
  }

  return url.toString();
}

export function buildFeedbackFormUrl(
  diagnostics: BugReportDiagnostics,
  options: { category?: FeedbackCategoryId; maxLength?: number } = {},
): string {
  const url = new URL(FEEDBACK_FORM_URL);
  url.searchParams.set('usp', 'pp_url');
  url.searchParams.set(
    FEEDBACK_FORM_ENTRIES.category,
    FEEDBACK_CATEGORIES[options.category ?? 'bug'],
  );
  url.searchParams.set(FEEDBACK_FORM_ENTRIES.platform, diagnostics.platformOption);
  url.searchParams.set(FEEDBACK_FORM_ENTRIES.appVersion, diagnostics.appVersion);
  url.searchParams.set(FEEDBACK_FORM_ENTRIES.osDevice, diagnostics.osDevice);
  url.searchParams.set(FEEDBACK_FORM_ENTRIES.loginState, diagnostics.loginState);

  const extra = buildCompactExtraText(diagnostics);
  if (extra) {
    url.searchParams.set(FEEDBACK_FORM_ENTRIES.extra, extra);
  }

  return fitPrefilledUrl(
    url,
    FEEDBACK_FORM_ENTRIES.extra,
    FEEDBACK_FORM_ENTRIES.osDevice,
    options.maxLength ?? MAX_BUG_REPORT_URL_LENGTH,
  );
}

export function buildGitHubBugReportUrl(
  diagnostics: BugReportDiagnostics,
  options: { maxLength?: number } = {},
): string {
  const url = new URL(`${GITHUB_REPO_URL}/issues/new`);
  url.searchParams.set('template', 'bug_report.yml');
  url.searchParams.set('platform', diagnostics.platformOption);
  url.searchParams.set('app_version', diagnostics.appVersion);
  url.searchParams.set('os_version', diagnostics.osDevice);
  url.searchParams.set('login_state', diagnostics.loginState);

  const extra = buildCompactExtraText(diagnostics);
  if (extra) {
    url.searchParams.set('logs', extra);
  }

  return fitPrefilledUrl(
    url,
    'logs',
    'os_version',
    options.maxLength ?? MAX_BUG_REPORT_URL_LENGTH,
  );
}

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFeedbackFormUrl,
  buildGitHubBugReportUrl,
  collectBugReportDiagnostics,
  FEEDBACK_CATEGORIES,
  FEEDBACK_FORM_ENTRIES,
  FEEDBACK_FORM_URL,
  formatDiagnosticsText,
  LOGIN_STATE_OPTIONS,
  MAX_BUG_REPORT_URL_LENGTH,
  PLATFORM_OPTIONS,
  resolveLoginStateOption,
  resolvePlatformOption,
  sanitizeErrorSummary,
} from './bugReport';
import { setDemoModeOverrideForTests } from './demoMode';
import { setUpdateConfigOverrideForTests } from './update/config';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

function extractYamlDropdownOptions(yaml: string, fieldId: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const idIdx = lines.findIndex((line) => line.trim() === `id: ${fieldId}`);
  if (idIdx < 0) return [];
  const options: string[] = [];
  let inOptions = false;
  let optionIndent = -1;
  for (let i = idIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (/^\s*-\s+type:\s/.test(line)) break;
    if (!inOptions) {
      if (line.trim() === 'options:') {
        inOptions = true;
      }
      continue;
    }
    const match = line.match(/^(\s*)-\s+(.*)$/);
    if (!match) break;
    if (optionIndent === -1) optionIndent = match[1].length;
    if (match[1].length < optionIndent) break;
    options.push(match[2].trim().replace(/^["']|["']$/g, ''));
  }
  return options;
}

describe('src/lib/bugReport (Issue #73)', () => {
  afterEach(() => {
    setDemoModeOverrideForTests(null);
    setUpdateConfigOverrideForTests(null);
  });

  it('keeps PLATFORM_OPTIONS and LOGIN_STATE_OPTIONS in sync with .github/ISSUE_TEMPLATE/bug_report.yml and FEEDBACK_FORM_URL in sync with site/support.html', () => {
    const bugReportYml = readFileSync(join(root, '.github/ISSUE_TEMPLATE/bug_report.yml'), 'utf8');
    const yamlPlatforms = extractYamlDropdownOptions(bugReportYml, 'platform');
    const yamlLoginStates = extractYamlDropdownOptions(bugReportYml, 'login_state');

    expect(yamlPlatforms.length).toBeGreaterThanOrEqual(Object.values(PLATFORM_OPTIONS).length);
    for (const opt of Object.values(PLATFORM_OPTIONS)) {
      expect(yamlPlatforms, `Missing platform option in bug_report.yml: ${opt}`).toContain(opt);
    }

    expect(yamlLoginStates).toEqual(Object.values(LOGIN_STATE_OPTIONS));

    const supportHtml = readFileSync(join(root, 'site/support.html'), 'utf8');
    expect(supportHtml).toContain(FEEDBACK_FORM_URL);
  });

  it('maps platform, distribution channel, iPadOS, and demo mode to exact dropdown options', () => {
    expect(resolvePlatformOption({ platform: 'android', channel: 'playstore', isDemo: false })).toBe(
      PLATFORM_OPTIONS.androidPlay,
    );
    expect(resolvePlatformOption({ platform: 'android', channel: 'sideload', isDemo: false })).toBe(
      PLATFORM_OPTIONS.androidSideload,
    );
    expect(resolvePlatformOption({ platform: 'ios', channel: 'appstore', isDemo: false })).toBe(
      PLATFORM_OPTIONS.iosStore,
    );
    expect(resolvePlatformOption({ platform: 'ios', channel: 'sideload', isDemo: false })).toBe(
      PLATFORM_OPTIONS.iosSideload,
    );
    expect(
      resolvePlatformOption({
        platform: 'ios',
        channel: 'appstore',
        isDemo: false,
        userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X)',
      }),
    ).toBe(PLATFORM_OPTIONS.ipados);
    expect(
      resolvePlatformOption({
        platform: 'ios',
        channel: 'appstore',
        isDemo: false,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        maxTouchPoints: 5,
      }),
    ).toBe(PLATFORM_OPTIONS.ipados);
    expect(resolvePlatformOption({ platform: 'web', channel: 'web', isDemo: false })).toBe(
      PLATFORM_OPTIONS.web,
    );
    expect(resolvePlatformOption({ platform: 'web', channel: 'web', isDemo: true })).toBe(
      PLATFORM_OPTIONS.demo,
    );
    expect(resolvePlatformOption({ platform: 'ios', channel: 'appstore', isDemo: true })).toBe(
      PLATFORM_OPTIONS.demo,
    );
  });

  it('maps BBS session state to exact login_state options without exposing usernames', () => {
    const now = 1_800_000_000_000;
    expect(resolveLoginStateOption(null, now)).toBe(LOGIN_STATE_OPTIONS.unknown);
    expect(resolveLoginStateOption({ isAuthenticated: false, accountState: 'logged_out' }, now)).toBe(
      LOGIN_STATE_OPTIONS.loggedOut,
    );
    expect(
      resolveLoginStateOption(
        { isAuthenticated: true, savedAccounts: ['secretUserOne'] },
        now,
      ),
    ).toBe(LOGIN_STATE_OPTIONS.singleAccount);
    expect(
      resolveLoginStateOption(
        { isAuthenticated: true, savedAccounts: ['secretUserOne', 'secretUserTwo'] },
        now,
      ),
    ).toBe(LOGIN_STATE_OPTIONS.multiAccount);
    expect(
      resolveLoginStateOption(
        { isAuthenticated: false, accountState: 'offline_ready', hasSavedCredentials: true },
        now,
      ),
    ).toBe(LOGIN_STATE_OPTIONS.reconnecting);
    expect(
      resolveLoginStateOption(
        { isAuthenticated: false, accountState: 'reconnecting', isReconnecting: true },
        now,
      ),
    ).toBe(LOGIN_STATE_OPTIONS.reconnecting);
    expect(
      resolveLoginStateOption({ isAuthenticated: false, status: 'needs_2fa' }, now),
    ).toBe(LOGIN_STATE_OPTIONS.promptOrCooldown);
    expect(
      resolveLoginStateOption({ isAuthenticated: false, status: 'needs_kick_confirm' }, now),
    ).toBe(LOGIN_STATE_OPTIONS.promptOrCooldown);
    expect(
      resolveLoginStateOption(
        { isAuthenticated: false, accountState: 'offline_ready', autoLoginBlockedUntil: now + 60_000 },
        now,
      ),
    ).toBe(LOGIN_STATE_OPTIONS.promptOrCooldown);
  });

  it('sanitizes sensitive tokens, URL queries/userinfo, emails, and PTT article IDs from error summaries', () => {
    const raw =
      'TypeError at https://alice:hunter2@www.ptt.cc/bbs/Gossiping/M.1798372886.A.FE7.html?token=xyz#top ' +
      'password=mysecret Bearer eyJhbGciOi.payload.sig email test@example.com #1hBraqnY';
    const cleaned = sanitizeErrorSummary(raw, 500);
    expect(cleaned).not.toContain('alice');
    expect(cleaned).not.toContain('hunter2');
    expect(cleaned).not.toContain('token=xyz');
    expect(cleaned).not.toContain('Gossiping');
    expect(cleaned).not.toContain('M.1798372886.A.FE7');
    expect(cleaned).not.toContain('mysecret');
    expect(cleaned).not.toContain('eyJhbGciOi');
    expect(cleaned).not.toContain('test@example.com');
    expect(cleaned).not.toContain('#1hBraqnY');
    expect(cleaned).toContain('TypeError');

    const wsCleaned = sanitizeErrorSummary(
      'WS failed wss://u:p@relay.example/bbs?ticket=abc api_key=sk_live session=s123',
      500,
    );
    expect(wsCleaned).not.toContain('u:p');
    expect(wsCleaned).not.toContain('ticket=abc');
    expect(wsCleaned).not.toContain('sk_live');
    expect(wsCleaned).not.toContain('s123');
    expect(wsCleaned).toContain('wss://relay.example/bbs?[redacted]');
  });

  it('builds prefilled Google Form and GitHub Issue URLs with zero PII, no email prefill, no forbidden store URLs, and bounded length', () => {
    const diag = collectBugReportDiagnostics({
      appVersion: '0.4.12-nightly+181.3293355',
      channel: 'appstore',
      platform: 'ios',
      isDemo: false,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15',
      viewportWidth: 390,
      viewportHeight: 844,
      dpr: 3,
      theme: 'oled',
      isTwoPane: false,
      canUseTwoPane: false,
      layoutMode: 'auto',
      iosTraits: { verticalBarEdge: 'none', foldAxis: 'none' },
      bbs: {
        isAuthenticated: true,
        accountState: 'connected',
        savedAccounts: ['mySecretPttId', 'altSecretId'],
      },
      errorSummary: 'Render crash ' + '中'.repeat(5_000),
    });

    const formatted = formatDiagnosticsText(diag);
    expect(formatted).toContain('v0.4.12-nightly+181.3293355 (appstore)');
    expect(formatted).toContain('iOS 18.2 / 390×844@3x');
    expect(formatted).not.toContain('mySecretPttId');
    expect(formatted).not.toContain('altSecretId');

    const formUrlStr = buildFeedbackFormUrl(diag);
    expect(formUrlStr.length).toBeLessThanOrEqual(MAX_BUG_REPORT_URL_LENGTH);
    expect(formUrlStr).not.toContain('mySecretPttId');
    expect(formUrlStr).not.toContain('entry.530203158');
    expect(formUrlStr).not.toMatch(/api\.github\.com|\/releases|paypal/i);

    const formUrl = new URL(formUrlStr);
    expect(formUrl.origin + formUrl.pathname).toBe(FEEDBACK_FORM_URL);
    expect(formUrl.searchParams.get('usp')).toBe('pp_url');
    expect(formUrl.searchParams.get(FEEDBACK_FORM_ENTRIES.category)).toBe(FEEDBACK_CATEGORIES.bug);
    expect(formUrl.searchParams.get(FEEDBACK_FORM_ENTRIES.platform)).toBe(PLATFORM_OPTIONS.iosStore);
    expect(formUrl.searchParams.get(FEEDBACK_FORM_ENTRIES.appVersion)).toBe('v0.4.12-nightly+181.3293355');
    expect(formUrl.searchParams.get(FEEDBACK_FORM_ENTRIES.osDevice)).toBe('iOS 18.2 / 390×844@3x');
    expect(formUrl.searchParams.get(FEEDBACK_FORM_ENTRIES.loginState)).toBe(LOGIN_STATE_OPTIONS.multiAccount);
    expect(formUrl.searchParams.get(FEEDBACK_FORM_ENTRIES.extra)).toContain('錯誤摘要：Render crash');

    const ghUrlStr = buildGitHubBugReportUrl(diag);
    expect(ghUrlStr.length).toBeLessThanOrEqual(MAX_BUG_REPORT_URL_LENGTH);
    expect(ghUrlStr).not.toMatch(/api\.github\.com|\/releases|paypal/i);
    const ghUrl = new URL(ghUrlStr);
    expect(ghUrl.origin + ghUrl.pathname).toBe('https://github.com/chiehmin/minptt/issues/new');
    expect(ghUrl.searchParams.get('template')).toBe('bug_report.yml');
    expect(ghUrl.searchParams.get('platform')).toBe(PLATFORM_OPTIONS.iosStore);
    expect(ghUrl.searchParams.get('login_state')).toBe(LOGIN_STATE_OPTIONS.multiAccount);
  });

  it('reads Demo mode and enforces strict tight URL maxLength gracefully', () => {
    setDemoModeOverrideForTests({ demoMode: true });
    setUpdateConfigOverrideForTests({ platform: 'web', currentVersion: '0.4.11' });
    const diag = collectBugReportDiagnostics({
      viewportWidth: 1280,
      viewportHeight: 800,
      dpr: 1,
      errorSummary: 'E'.repeat(200),
    });
    expect(diag.platformOption).toBe(PLATFORM_OPTIONS.demo);
    const tight = buildFeedbackFormUrl(diag, { maxLength: 600 });
    expect(tight.length).toBeLessThanOrEqual(600);
  });

  it('omits beta/TestFlight suffixes from stable store preview labels while keeping form dropdown values intact', () => {
    setDemoModeOverrideForTests({ demoMode: false });
    setUpdateConfigOverrideForTests({
      platform: 'android',
      channel: 'playstore',
      currentVersion: '0.5.15',
    });
    const playDiag = collectBugReportDiagnostics({});
    expect(playDiag.platformOption).toBe(PLATFORM_OPTIONS.androidPlay);
    expect(formatDiagnosticsText(playDiag)).toContain('平台：Android (Google Play)\n');
    expect(formatDiagnosticsText(playDiag)).not.toContain('測試版');

    setUpdateConfigOverrideForTests({
      platform: 'ios',
      channel: 'appstore',
      currentVersion: '0.5.15',
    });
    const iosDiag = collectBugReportDiagnostics({});
    expect(iosDiag.platformOption).toBe(PLATFORM_OPTIONS.iosStore);
    expect(formatDiagnosticsText(iosDiag)).toContain('平台：iOS (App Store)\n');
    expect(formatDiagnosticsText(iosDiag)).not.toContain('TestFlight');
  });
});

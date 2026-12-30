import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveBbsAccountState } from './bbsAccountState';
import { safeHttpUrl } from './safeUrl';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');

describe('Wave 1 hardening helpers & boundary guards', () => {
  it('resolveBbsAccountState handles all 4 states including isReconnecting', () => {
    expect(resolveBbsAccountState({ isAuthenticated: true })).toBe('connected');
    expect(
      resolveBbsAccountState({
        isAuthenticated: false,
        accountState: 'reconnecting',
        hasSavedCredentials: true,
      }),
    ).toBe('reconnecting');
    expect(
      resolveBbsAccountState({
        isAuthenticated: false,
        hasSavedCredentials: true,
        isReconnecting: true,
        status: 'disconnected',
      }),
    ).toBe('reconnecting');
    expect(
      resolveBbsAccountState({
        isAuthenticated: false,
        hasSavedCredentials: true,
        status: 'logging_in',
      }),
    ).toBe('reconnecting');
    expect(
      resolveBbsAccountState({
        isAuthenticated: false,
        hasSavedCredentials: true,
        status: 'disconnected',
      }),
    ).toBe('offline_ready');
    expect(
      resolveBbsAccountState({
        isAuthenticated: false,
        hasSavedCredentials: false,
        isReconnecting: true,
      }),
    ).toBe('logged_out');
  });

  it('safeHttpUrl lives in leaf module and MailPanel does not statically import MediaWidgets', () => {
    expect(safeHttpUrl('https://www.ptt.cc/bbs/NBA/index.html')).toBe(
      'https://www.ptt.cc/bbs/NBA/index.html',
    );
    expect(safeHttpUrl('http://127.0.0.1:8080/test.png')).toBe('http://127.0.0.1:8080/test.png');
    expect(safeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpUrl('data:image/png;base64,AA==')).toBeUndefined();
    expect(safeHttpUrl('   ')).toBeUndefined();

    const mailSrc = readFileSync(join(REPO_ROOT, 'src/components/Mail/MailPanel.tsx'), 'utf8');
    const mailRowSrc = readFileSync(join(REPO_ROOT, 'src/components/Mail/MailListRow.tsx'), 'utf8');
    expect(mailRowSrc).toContain("from '../../lib/safeUrl'");
    expect(mailSrc).not.toMatch(/from\s+['"][^'"]*MediaWidgets['"]/);
    expect(mailRowSrc).not.toMatch(/from\s+['"][^'"]*MediaWidgets['"]/);
  });

  it('keeps DemoBanner nightly fuchsia utilities mapped in light theme and avoids bare fixed inset-0 on Reader modals', () => {
    const css = readFileSync(join(REPO_ROOT, 'src/index.css'), 'utf8');
    expect(css).toContain('.bg-fuchsia-500\\/10');
    expect(css).toContain('.border-fuchsia-500\\/20');

    const readerSrc = readFileSync(
      join(REPO_ROOT, 'src/components/Reader/ArticleReader.tsx'),
      'utf8',
    );
    const readerSheetsSrc = readFileSync(
      join(REPO_ROOT, 'src/components/Reader/ReaderSheets.tsx'),
      'utf8',
    );
    for (const [label, src] of [
      ['ArticleReader.tsx', readerSrc],
      ['ReaderSheets.tsx', readerSheetsSrc],
    ] as const) {
      expect(src, label).not.toContain(
        'className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"',
      );
    }
    expect(readerSrc).toContain('newCount={isFirstNew ? newPushCount : 0}');
    expect(readerSrc).toContain(
      '[liveMode, article?.id, article?.board, isCurrentArticleHidden, isVisible, hasExternalLivePoller]',
    );
  });

  it('avoids duplicate inline accountState fallback copies outside bbsAccountState.ts', () => {
    const files = [
      'src/App.tsx',
      'src/app/useFavoriteBbsSync.ts',
      'src/components/Articles/ArticleList.tsx',
      'src/components/Articles/ArticleListSheets.tsx',
      'src/components/Boards/BoardsPanel.tsx',
      'src/components/Composer/PostComposerModal.tsx',
      'src/components/Mail/MailPanel.tsx',
      'src/components/Reader/ArticleReader.tsx',
      'src/components/Reader/QuickPushBar.tsx',
      'src/components/Reader/ReaderSheets.tsx',
      'src/components/Settings/SettingsPanel.tsx',
      'src/components/Settings/SettingsAccountSection.tsx',
      'src/components/Terminal/LoginModal.tsx',
    ];
    for (const rel of files) {
      const src = readFileSync(join(REPO_ROOT, rel), 'utf8');
      expect(src, `${rel} should reuse resolveBbsAccountState`).not.toContain('accountState ??');
    }
  });
});

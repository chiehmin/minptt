import { describe, expect, it } from 'vitest';
import {
  formatPttArticleDate,
  formatPttArticleDateOnly,
  parsePttAuthorDisplay,
} from './formatArticleMeta';

describe('formatPttArticleDate', () => {
  it('formats PTT ctime strings without weekday and preserves seconds in full', () => {
    expect(formatPttArticleDate('Tue Dec 29 00:47:39 2026')).toEqual({
      short: '2026/12/29 00:47',
      full: '2026/12/29 00:47:39',
    });
    expect(formatPttArticleDate('Sun Feb  1 9:05:02 2026')).toEqual({
      short: '2026/02/01 09:05',
      full: '2026/02/01 09:05:02',
    });
    expect(formatPttArticleDate('Dec 29 00:47 2026')).toEqual({
      short: '2026/12/29 00:47',
      full: '2026/12/29 00:47',
    });
  });

  it('normalizes naive YYYY/MM/DD and YYYY-MM-DD timestamps', () => {
    expect(formatPttArticleDate('2026-4-5 8:09:10')).toEqual({
      short: '2026/04/05 08:09',
      full: '2026/04/05 08:09:10',
    });
  });

  it('returns unrecognized, timezone-qualified, or invalid calendar strings unchanged', () => {
    expect(formatPttArticleDate('2026-12-29T00:47:39Z')).toEqual({
      short: '2026-12-29T00:47:39Z',
      full: '2026-12-29T00:47:39Z',
    });
    expect(formatPttArticleDate('Mon Feb 30 12:00:00 2026')).toEqual({
      short: 'Mon Feb 30 12:00:00 2026',
      full: 'Mon Feb 30 12:00:00 2026',
    });
    expect(formatPttArticleDate('12/29 00:47')).toEqual({
      short: '12/29 00:47',
      full: '12/29 00:47',
    });
    expect(formatPttArticleDate('')).toEqual({ short: '', full: '' });
  });
});

describe('formatPttArticleDateOnly', () => {
  it('strips time and weekday from PTT ctime, ISO, and naive datetime strings while keeping short dates', () => {
    expect(formatPttArticleDateOnly('Sun Dec 27 20:01:24 2026')).toBe('2026/12/27');
    expect(formatPttArticleDateOnly('Sun Feb  1 9:05:02 2026')).toBe('2026/02/01');
    expect(formatPttArticleDateOnly('2026-4-5 8:09:10')).toBe('2026/04/05');
    expect(formatPttArticleDateOnly('2026-12-29T00:47:39Z')).toBe('2026/12/29');
    expect(formatPttArticleDateOnly('12/29 00:47')).toBe('12/29');
    expect(formatPttArticleDateOnly('12/27')).toBe('12/27');
    expect(formatPttArticleDateOnly('Mon Feb 30 12:00:00 2026')).toBe('Mon Feb 30 12:00:00 2026');
    expect(formatPttArticleDateOnly('')).toBe('');
  });
});

describe('parsePttAuthorDisplay', () => {
  it('splits id and nickname and handles tight formatting and nested parens', () => {
    expect(parsePttAuthorDisplay('Gorilla1234 (Gorilla)', 'Gorilla1234')).toEqual({
      id: 'Gorilla1234',
      nickname: 'Gorilla',
    });
    expect(parsePttAuthorDisplay('alice(今天天氣真好)')).toEqual({
      id: 'alice',
      nickname: '今天天氣真好',
    });
    expect(parsePttAuthorDisplay('alice (A (B))')).toEqual({
      id: 'alice',
      nickname: 'A (B)',
    });
  });

  it('deduplicates nicknames matching id case-insensitively and drops empty parens', () => {
    expect(parsePttAuthorDisplay('tw78789798 (tw78789798)', 'tw78789798')).toEqual({
      id: 'tw78789798',
      nickname: null,
    });
    expect(parsePttAuthorDisplay('alice (ALICE)')).toEqual({
      id: 'alice',
      nickname: null,
    });
    expect(parsePttAuthorDisplay('alice (   )')).toEqual({
      id: 'alice',
      nickname: null,
    });
  });

  it('falls back cleanly when author or authorId is missing', () => {
    expect(parsePttAuthorDisplay('', 'SYSOP')).toEqual({ id: 'SYSOP', nickname: null });
    expect(parsePttAuthorDisplay('SYSOP')).toEqual({ id: 'SYSOP', nickname: null });
    expect(parsePttAuthorDisplay(undefined, undefined)).toEqual({ id: '', nickname: null });
  });
});

import { describe, expect, it } from 'vitest';
import { deriveUrlReplacements, mergeShortenedUrlsIntoLiveText } from './urlReplacements';

describe('src/lib/urlReplacements', () => {
  it('derives replacements only when surrounding text matches verbatim', () => {
    const map = deriveUrlReplacements(
      '看這篇 https://example.com/very/long/path 很棒',
      '看這篇 https://is.gd/abc123 很棒',
    );
    expect(Array.from(map.entries())).toEqual([
      ['https://example.com/very/long/path', 'https://is.gd/abc123'],
    ]);
    expect(deriveUrlReplacements('a https://x.com/1', 'b https://is.gd/1').size).toBe(0);
  });

  it('merges shortened URLs into concurrently edited live text and counts applied entries', () => {
    const source = 'A https://example.com/one/long B https://example.com/two/long';
    const shortened = 'A https://is.gd/one1 B https://is.gd/two2';

    const keptOne = 'A https://example.com/one/long B (deleted) 補充文字';
    expect(mergeShortenedUrlsIntoLiveText(source, shortened, keptOne)).toEqual({
      text: 'A https://is.gd/one1 B (deleted) 補充文字',
      changed: true,
      appliedCount: 1,
    });

    const removedAll = '使用者全部改寫了';
    expect(mergeShortenedUrlsIntoLiveText(source, shortened, removedAll)).toEqual({
      text: removedAll,
      changed: false,
      appliedCount: 0,
    });
  });
});

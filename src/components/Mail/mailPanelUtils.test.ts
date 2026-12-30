// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearMailDraft,
  getMailDraftKey,
  isNonEmptyMailDraft,
  readMailDraft,
  writeMailDraft,
} from './mailPanelUtils';

describe('mailPanelUtils', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      value: {
        get length() {
          return map.size;
        },
        clear: () => map.clear(),
        getItem: (k: string) => map.get(k) ?? null,
        key: (i: number) => Array.from(map.keys())[i] ?? null,
        removeItem: (k: string) => map.delete(k),
        setItem: (k: string, v: string) => map.set(k, String(v)),
      },
      configurable: true,
      writable: true,
    });
  });

  it('checks emptiness and round-trips drafts scoped by owner', () => {
    expect(isNonEmptyMailDraft(null)).toBe(false);
    expect(isNonEmptyMailDraft({ to: '  ', subject: '', body: '\n' })).toBe(false);
    expect(isNonEmptyMailDraft({ to: 'bob', subject: '', body: '' })).toBe(true);

    writeMailDraft('alice', { to: 'bob', subject: 'Hi', body: 'Hello' });
    expect(readMailDraft('alice')).toEqual({ to: 'bob', subject: 'Hi', body: 'Hello' });
    expect(readMailDraft('bob')).toBeNull();

    // Writing an all-whitespace draft removes the stored key
    writeMailDraft('alice', { to: ' ', subject: '', body: '' });
    expect(window.localStorage.getItem(getMailDraftKey('alice'))).toBeNull();
  });

  it('ignores malformed JSON or non-object payloads and clears safely', () => {
    window.localStorage.setItem(getMailDraftKey('alice'), '{bad json');
    expect(readMailDraft('alice')).toBeNull();

    window.localStorage.setItem(getMailDraftKey('alice'), JSON.stringify(['not', 'a', 'draft']));
    expect(readMailDraft('alice')).toBeNull();

    window.localStorage.setItem(
      getMailDraftKey('alice'),
      JSON.stringify({ to: 123, subject: 'Valid', body: null }),
    );
    expect(readMailDraft('alice')).toEqual({ to: '', subject: 'Valid', body: '' });

    clearMailDraft('alice');
    expect(readMailDraft('alice')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { LruTtlCache } from './ttlCache.js';

describe('LruTtlCache', () => {
  it('evicts the least-recently-used entry and refreshes recency on get() and set()', () => {
    let now = 1_000;
    const cache = new LruTtlCache<string, number>({
      maxEntries: 3,
      defaultTtlMs: 60_000,
      now: () => now,
    });

    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    // Touch 'a' so 'b' becomes the least recently used
    expect(cache.get('a')).toBe(1);

    cache.set('d', 4);
    expect(cache.size).toBe(3);
    expect(cache.has('b')).toBe(false);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.get('d')).toBe(4);
  });

  it('does NOT evict an unrelated entry when overwriting an existing key at max capacity', () => {
    let now = 1_000;
    const cache = new LruTtlCache<string, string>({
      maxEntries: 2,
      defaultTtlMs: 60_000,
      now: () => now,
    });

    cache.set('first', 'v1');
    cache.set('second', 'v2');
    expect(cache.size).toBe(2);

    // Overwriting 'first' at full capacity must preserve 'second' and promote 'first' to MRU
    cache.set('first', 'v1-updated');
    expect(cache.size).toBe(2);
    expect(cache.get('second')).toBe('v2');
    expect(cache.get('first')).toBe('v1-updated');

    // Now 'second' was touched before 'first', so inserting 'third' evicts 'second' (not 'first')
    cache.set('third', 'v3');
    expect(cache.size).toBe(2);
    expect(cache.has('second')).toBe(false);
    expect(cache.get('first')).toBe('v1-updated');
    expect(cache.get('third')).toBe('v3');
  });

  it('expires entries by default TTL and per-entry TTL override, and purges expired before evicting live entries', () => {
    let now = 10_000;
    const cache = new LruTtlCache<string, string>({
      maxEntries: 2,
      defaultTtlMs: 1_000,
      now: () => now,
    });

    cache.set('short', 'expires-soon', 500);
    cache.set('long', 'stays-alive', 5_000);

    // At t = 10_500 -> exact boundary is still valid (now > expiresAt is false)
    now = 10_500;
    expect(cache.has('short')).toBe(true);
    expect(cache.get('short')).toBe('expires-soon');

    // At t = 10_501 -> 'short' is expired, 'long' is still valid
    now = 10_501;
    // Inserting 'fresh' when 'short' is expired should prune 'short' and preserve 'long'
    cache.set('fresh', 'brand-new');
    expect(cache.size).toBe(2);
    expect(cache.has('short')).toBe(false);
    expect(cache.get('long')).toBe('stays-alive');
    expect(cache.get('fresh')).toBe('brand-new');

    // Explicit prune removes all expired entries and returns the count
    now = 20_000;
    expect(cache.prune()).toBe(2);
    expect(cache.size).toBe(0);
  });

  it('distinguishes cached null values from cache misses and supports delete() and clear()', () => {
    const cache = new LruTtlCache<string, string | null>({
      maxEntries: 5,
      defaultTtlMs: 10_000,
    });

    cache.set('empty-thumb', null);
    cache.set('img-thumb', 'https://i.imgur.com/abc.jpg');

    expect(cache.has('empty-thumb')).toBe(true);
    expect(cache.get('empty-thumb')).toBeNull();
    expect(cache.get('missing')).toBeUndefined();

    expect(cache.delete('empty-thumb')).toBe(true);
    expect(cache.delete('empty-thumb')).toBe(false);
    expect(cache.size).toBe(1);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('img-thumb')).toBeUndefined();
  });

  it('supports keys(), deleteWhere(), and explicit per-call now overrides', () => {
    const cache = new LruTtlCache<string, number>({ maxEntries: 5 });
    cache.set('board:nba', 1, 100, 1000);
    cache.set('board:stock', 2, 100, 1000);
    cache.set('article:nba:1', 3, 100, 1000);
    expect(Array.from(cache.keys())).toEqual(['board:nba', 'board:stock', 'article:nba:1']);
    expect(cache.get('board:nba', 1050)).toBe(1);
    expect(cache.get('board:nba', 1101)).toBeUndefined();
    expect(cache.deleteWhere((k) => k.startsWith('board:'))).toBe(1);
    expect(Array.from(cache.keys())).toEqual(['article:nba:1']);
  });
});

export interface LruTtlCacheOptions {
  maxEntries: number;
  defaultTtlMs?: number;
  now?: () => number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

/**
 * Bounded LRU cache with per-entry TTL expiry.
 * - `get()` and `set()` refresh LRU recency.
 * - Updating an existing key never evicts an unrelated entry.
 * - Expired entries are lazily removed on access and purged before evicting live entries.
 */
export class LruTtlCache<K, V> {
  private readonly map = new Map<K, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs?: number;
  private readonly now: () => number;

  constructor(options: LruTtlCacheOptions) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.defaultTtlMs = options.defaultTtlMs;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K, now = this.now()): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (now > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  has(key: K, now = this.now()): boolean {
    const entry = this.map.get(key);
    if (!entry) return false;
    if (now > entry.expiresAt) {
      this.map.delete(key);
      return false;
    }
    return true;
  }

  getRemainingTtl(key: K, now = this.now()): number | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (now > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    return Number.isFinite(entry.expiresAt) ? Math.max(0, entry.expiresAt - now) : Number.POSITIVE_INFINITY;
  }

  set(key: K, value: V, ttlMs?: number, now = this.now()): void {
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    const expiresAt =
      effectiveTtl !== undefined && Number.isFinite(effectiveTtl)
        ? now + Math.max(0, effectiveTtl)
        : Number.POSITIVE_INFINITY;

    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, { value, expiresAt });

    if (this.map.size > this.maxEntries) {
      this.prune(now);
      while (this.map.size > this.maxEntries) {
        const oldestKey = this.map.keys().next().value;
        if (oldestKey === undefined) break;
        this.map.delete(oldestKey);
      }
    }
  }

  keys(): IterableIterator<K> {
    return this.map.keys();
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): number {
    let removed = 0;
    for (const [key, entry] of Array.from(this.map.entries())) {
      if (predicate(key, entry.value)) {
        this.map.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.map.clear();
  }

  prune(now = this.now()): number {
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (now > entry.expiresAt) {
        this.map.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

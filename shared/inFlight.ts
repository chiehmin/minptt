export interface RefCountedInFlightEntry<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

/**
 * Keyed in-flight request coalescer with ref-counted `AbortSignal` sharing.
 * The underlying `AbortController` is aborted only once the last active waiter
 * aborts (deferred by one microtask so synchronous cancel + restart still shares
 * the in-flight request), and `clear()` aborts every tracked request immediately.
 */
export class RefCountedInFlight<K, T> {
  private readonly entries = new Map<K, RefCountedInFlightEntry<T>>();

  isCurrent(key: K, entry: RefCountedInFlightEntry<T>): boolean {
    return this.entries.get(key) === entry;
  }

  run(
    key: K,
    factory: (controller: AbortController, entry: RefCountedInFlightEntry<T>) => Promise<T>,
    opts: { signal?: AbortSignal; abortedValue: T },
  ): Promise<T> {
    const { signal, abortedValue } = opts;
    if (signal?.aborted) {
      return Promise.resolve(abortedValue);
    }

    let entry = this.entries.get(key);
    if (!entry) {
      const controller = new AbortController();
      const created: RefCountedInFlightEntry<T> = {
        controller,
        waiters: 0,
        promise: Promise.resolve(abortedValue),
      };
      this.entries.set(key, created);
      created.promise = factory(controller, created).finally(() => {
        if (this.entries.get(key) === created) {
          this.entries.delete(key);
        }
      });
      entry = created;
    }

    const activeEntry = entry;
    activeEntry.waiters += 1;
    return new Promise<T>((resolve) => {
      let settled = false;
      const detach = (mayAbort: boolean): boolean => {
        if (settled) return false;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
        if (mayAbort && activeEntry.waiters === 0) {
          queueMicrotask(() => {
            if (activeEntry.waiters === 0 && !activeEntry.controller.signal.aborted) {
              if (this.entries.get(key) === activeEntry) {
                this.entries.delete(key);
              }
              activeEntry.controller.abort();
            }
          });
        }
        return true;
      };
      const onAbort = () => {
        if (detach(true)) resolve(abortedValue);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      activeEntry.promise.then(
        (value) => {
          if (detach(false)) resolve(value);
        },
        () => {
          if (detach(false)) resolve(abortedValue);
        },
      );
    });
  }

  clear(): void {
    const pending = Array.from(this.entries.values());
    this.entries.clear();
    for (const entry of pending) {
      entry.controller.abort();
    }
  }
}

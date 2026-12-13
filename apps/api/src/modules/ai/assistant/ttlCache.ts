/**
 * A small in-memory cache with an expiry and a size cap (oldest out first). Used to skip a model
 * call when exactly the same input was answered a moment ago. Per process: a restart empties it,
 * and nothing in it is shared between servers.
 */
export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  readonly size: number;
}

export function createTtlCache<T>(options: {
  readonly ttlMs: number;
  readonly max: number;
  readonly now?: () => number;
}): TtlCache<T> {
  const now = options.now ?? Date.now;
  const entries = new Map<string, { value: T; until: number }>();
  return {
    get(key) {
      const found = entries.get(key);
      if (found === undefined) return undefined;
      if (found.until <= now()) {
        entries.delete(key);
        return undefined;
      }
      return found.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, until: now() + options.ttlMs });
      while (entries.size > options.max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    get size() {
      return entries.size;
    },
  };
}

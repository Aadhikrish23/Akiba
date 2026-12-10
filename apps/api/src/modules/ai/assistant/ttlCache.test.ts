import { describe, expect, it } from 'vitest';
import { createTtlCache } from './ttlCache.js';

describe('createTtlCache', () => {
  it('returns a value until it expires', () => {
    let t = 0;
    const cache = createTtlCache<string>({ ttlMs: 100, max: 5, now: () => t });
    cache.set('a', '1');
    expect(cache.get('a')).toBe('1');
    t = 100;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });
  it('drops the oldest entry past the cap', () => {
    const cache = createTtlCache<number>({ ttlMs: 1000, max: 2, now: () => 0 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe(2);
    expect(cache.get('c')).toBe(3);
  });
});

import { describe, expect, it } from 'vitest';
import { MAX_GENRE_FILTERS, browseQuerySchema, seasonQuerySchema } from './titles.js';

describe('browse query: genre filter', () => {
  it('FR-DISC-006: leaves the genre out when none is given', () => {
    expect(browseQuerySchema.parse({}).genre).toBeUndefined();
  });

  it('keeps the old single genre working (a list of one)', () => {
    expect(browseQuerySchema.parse({ genre: ' Action ' }).genre).toEqual(['Action']);
  });

  it('takes the genre repeated, in the order given', () => {
    expect(browseQuerySchema.parse({ genre: ['Action', 'Comedy'] }).genre).toEqual([
      'Action',
      'Comedy',
    ]);
  });

  it('trims each genre and counts repeats that differ only in case once', () => {
    expect(browseQuerySchema.parse({ genre: [' Action', 'action ', 'Comedy'] }).genre).toEqual([
      'Action',
      'Comedy',
    ]);
  });

  it('allows five genres and refuses a sixth', () => {
    const five = Array.from({ length: MAX_GENRE_FILTERS }, (_, i) => `G${i}`);
    expect(browseQuerySchema.safeParse({ genre: five }).success).toBe(true);
    expect(browseQuerySchema.safeParse({ genre: [...five, 'G5'] }).success).toBe(false);
  });

  it('refuses an empty genre and an over-long one', () => {
    expect(browseQuerySchema.safeParse({ genre: '' }).success).toBe(false);
    expect(browseQuerySchema.safeParse({ genre: ['Action', '  '] }).success).toBe(false);
    expect(browseQuerySchema.safeParse({ genre: 'x'.repeat(51) }).success).toBe(false);
  });

  it('still rejects unknown fields', () => {
    expect(browseQuerySchema.safeParse({ genres: 'Action' }).success).toBe(false);
  });
});

describe('season query: genre filter', () => {
  it('stays a single genre', () => {
    expect(seasonQuerySchema.parse({ genre: 'Action' }).genre).toBe('Action');
    expect(seasonQuerySchema.safeParse({ genre: ['Action', 'Comedy'] }).success).toBe(false);
  });
});

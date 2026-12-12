import { describe, expect, it } from 'vitest';
import { nextEpisodeOf } from '../titles/catalog.js';
import { AIRING_ROWS_FOR_COUNT, episodesAired } from './view.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const day = 86_400_000;

describe('one truth for a running show with only future rows', () => {
  // One Piece's real schedule: nine announced rows, none aired yet.
  const rows = Array.from({ length: 9 }, (_, i) => ({
    episodeNumber: 1189 - i,
    airsAt: new Date(NOW.getTime() + (3 + (1189 - i - 1181) * 7) * day),
  }));

  it('reads the whole schedule, so the aired count and the next episode agree', () => {
    expect(rows.length).toBeLessThanOrEqual(AIRING_ROWS_FOR_COUNT);
    expect(episodesAired({ status: 'releasing', airingEpisodes: rows }, NOW)).toBe(1180);
    expect(nextEpisodeOf(rows, NOW)?.episodeNumber).toBe(1181);
  });
});

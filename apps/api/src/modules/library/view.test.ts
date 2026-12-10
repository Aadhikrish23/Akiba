import { describe, expect, it } from 'vitest';
import { episodesAired } from './view.js';

const at = new Date('2026-12-09T09:00:00Z');
const row = (episodeNumber: number, airsAt: string) => ({
  episodeNumber,
  airsAt: new Date(airsAt),
});

describe('episodesAired', () => {
  it('counts the newest row whose time has passed, not the one before the newest', () => {
    // Episode 11 airs later today, so 10 have aired (it used to report 11).
    const airingEpisodes = [
      row(12, '2026-12-16T15:30:00Z'),
      row(11, '2026-12-09T15:30:00Z'),
      row(10, '2026-12-02T15:30:00Z'),
      row(9, '2026-11-25T15:30:00Z'),
    ];
    expect(episodesAired({ status: 'releasing', airingEpisodes }, at)).toBe(10);
  });

  it('uses the newest row when it has already aired', () => {
    const airingEpisodes = [row(5, '2026-12-08T10:00:00Z'), row(4, '2026-12-01T10:00:00Z')];
    expect(episodesAired({ status: 'releasing', airingEpisodes }, at)).toBe(5);
  });

  it('falls back to the episode before the oldest row when all are still to come', () => {
    const airingEpisodes = [row(3, '2026-12-20T10:00:00Z'), row(2, '2026-12-13T10:00:00Z')];
    expect(episodesAired({ status: 'releasing', airingEpisodes }, at)).toBe(1);
  });

  it('is null with no rows or when the show is not releasing', () => {
    expect(episodesAired({ status: 'releasing', airingEpisodes: [] }, at)).toBeNull();
    expect(
      episodesAired({ status: 'finished', airingEpisodes: [row(1, '2026-01-01T00:00:00Z')] }, at),
    ).toBeNull();
  });
});

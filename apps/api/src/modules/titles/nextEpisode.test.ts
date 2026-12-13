import { describe, expect, it } from 'vitest';
import { nextEpisodeOf } from './catalog.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

describe('nextEpisodeOf', () => {
  it('is the earliest future row above the aired count', () => {
    const next = nextEpisodeOf(
      [
        { episodeNumber: 1184, airsAt: at(9) },
        { episodeNumber: 1183, airsAt: at(2) },
        { episodeNumber: 1182, airsAt: at(-5) },
      ],
      NOW,
    );
    expect(next?.episodeNumber).toBe(1183);
  });

  it('ignores a stale future row at or below an episode that has already aired', () => {
    const next = nextEpisodeOf(
      [
        { episodeNumber: 1183, airsAt: at(-1) },
        { episodeNumber: 1181, airsAt: at(24) },
      ],
      NOW,
    );
    expect(next).toBeUndefined();
  });

  it('is undefined when nothing is scheduled', () => {
    expect(nextEpisodeOf([], NOW)).toBeUndefined();
  });
});

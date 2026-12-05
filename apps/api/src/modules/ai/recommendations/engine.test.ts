import { describe, expect, it } from 'vitest';
import { scoreCandidates } from './engine.js';
import { buildTasteProfile, entrySignal } from './tasteProfile.js';
import type { CandidateFact, LibraryFact } from './types.js';

const lib = (over: Partial<LibraryFact> & { titleId: string; name: string }): LibraryFact => ({
  year: 2020,
  status: 'completed',
  rating: null,
  isFavorite: false,
  genres: [],
  studios: [],
  ...over,
});
const cand = (over: Partial<CandidateFact> & { titleId: string; name: string }): CandidateFact => ({
  year: 2021,
  genres: [],
  studios: [],
  averageScore: 75,
  popularity: 1_000,
  sequelOf: [],
  ...over,
});

const library: LibraryFact[] = [
  lib({
    titleId: 'frieren',
    name: 'Frieren',
    rating: 9,
    genres: ['Fantasy', 'Adventure', 'Drama'],
  }),
  lib({ titleId: 'slime', name: 'Slime', rating: 8, genres: ['Fantasy', 'Comedy'] }),
  lib({ titleId: 'meh', name: 'Meh Romance', rating: 3, genres: ['Romance'] }),
  lib({ titleId: 'quit', name: 'Quit Early', status: 'dropped', genres: ['Sports'] }),
];

describe('taste profile', () => {
  it('turns ratings, statuses and favourites into signals', () => {
    const base = lib({ titleId: 'x', name: 'X' });
    expect(entrySignal({ ...base, rating: 10 })).toBeCloseTo(1);
    expect(entrySignal({ ...base, rating: 5.5 })).toBeCloseTo(0);
    expect(entrySignal({ ...base, rating: 1 })).toBeCloseTo(-1);
    expect(entrySignal({ ...base, status: 'dropped' })).toBe(-0.5);
    expect(entrySignal({ ...base, status: 'planned' })).toBe(0.1);
    expect(entrySignal({ ...base, rating: 10, isFavorite: true })).toBe(1.5);
  });

  it('likes the genres of what was rated high and dislikes those of what was rated low or dropped', () => {
    const profile = buildTasteProfile(library);
    expect(profile.topGenres[0]).toBe('Fantasy');
    expect(profile.topGenres).not.toContain('Romance');
    expect(profile.genreAffinity.get('Romance')).toBeLessThan(0);
    expect(profile.genreAffinity.get('Sports')).toBeLessThan(0);
    expect(profile.anchors.map((a) => a.name)).toEqual(['Frieren', 'Slime']);
    expect(profile.hasSignal).toBe(true);
  });

  it('has no signal for an empty list, or one with only neutral or negative entries', () => {
    expect(buildTasteProfile([]).hasSignal).toBe(false);
    expect(
      buildTasteProfile([lib({ titleId: 'a', name: 'A', status: 'planned', genres: ['Action'] })])
        .hasSignal,
    ).toBe(false);
  });

  it('never lets an explicit genre into the profile', () => {
    const profile = buildTasteProfile([
      lib({ titleId: 'a', name: 'A', rating: 10, genres: ['Hentai', 'Fantasy'] }),
    ]);
    expect(profile.topGenres).toEqual(['Fantasy']);
    expect(profile.genreAffinity.has('Hentai')).toBe(false);
  });
});

describe('scoring candidates', () => {
  const profile = buildTasteProfile(library);
  const candidates: CandidateFact[] = [
    cand({
      titleId: 'b-fantasy-drama',
      name: 'Mushishi Like',
      genres: ['Fantasy', 'Drama'],
      averageScore: 85,
    }),
    cand({ titleId: 'a-fantasy', name: 'Plain Fantasy', genres: ['Fantasy'], averageScore: 70 }),
    cand({ titleId: 'c-romance', name: 'Love Story', genres: ['Romance'], averageScore: 95 }),
    cand({ titleId: 'd-sports', name: 'Ball Game', genres: ['Sports'] }),
    cand({ titleId: 'e-none', name: 'No Genres' }),
  ];

  it('drops candidates that match nothing the user likes, and ranks the rest', () => {
    const ids = scoreCandidates(candidates, profile).map((s) => s.candidate.titleId);
    expect(ids).toEqual(['b-fantasy-drama', 'a-fantasy']);
  });

  it('is deterministic: the same input gives the same order and words, whatever the input order', () => {
    const first = scoreCandidates(candidates, profile);
    const second = scoreCandidates([...candidates].reverse(), profile);
    expect(second.map((s) => [s.candidate.titleId, s.reason, s.score])).toEqual(
      first.map((s) => [s.candidate.titleId, s.reason, s.score]),
    );
  });

  it('breaks exact ties by popularity, then by id', () => {
    const twins = [
      cand({ titleId: 'z', name: 'Twin Z', genres: ['Fantasy'], popularity: 10 }),
      cand({ titleId: 'a', name: 'Twin A', genres: ['Fantasy'], popularity: 10 }),
      cand({ titleId: 'm', name: 'Twin M', genres: ['Fantasy'], popularity: 10 }),
    ];
    expect(scoreCandidates(twins, profile).map((s) => s.candidate.titleId)).toEqual([
      'a',
      'm',
      'z',
    ]);
  });

  it('writes a reason from data: the liked title, its rating, and the genres they share', () => {
    const [top] = scoreCandidates(candidates, profile);
    expect(top!.reason).toBe('Because you rated Frieren 9, same genres: Fantasy, Drama.');
  });

  it('prefers the anchor that shares the most genres', () => {
    const [match] = scoreCandidates(
      [cand({ titleId: 'k', name: 'K', genres: ['Fantasy', 'Comedy'] })],
      profile,
    );
    expect(match!.reason).toBe('Because you rated Slime 8, same genres: Fantasy, Comedy.');
  });

  it('boosts and explains a sequel of something the user liked', () => {
    const sequel = cand({
      titleId: 'sq',
      name: 'Frieren 2',
      genres: ['Drama'],
      averageScore: 60,
      sequelOf: ['frieren'],
    });
    const [top] = scoreCandidates([...candidates, sequel], profile);
    expect(top!.candidate.titleId).toBe('sq');
    expect(top!.reason).toBe('Sequel to Frieren, which you rated 9.');
  });

  it('does not treat a sequel of something disliked as a reason', () => {
    const sequel = cand({ titleId: 'sq', name: 'Meh 2', genres: ['Romance'], sequelOf: ['meh'] });
    expect(scoreCandidates([sequel], profile)).toEqual([]);
  });

  it('describes a favourite or a finished title without a rating', () => {
    const p = buildTasteProfile([
      lib({ titleId: 'f', name: 'Fav', isFavorite: true, genres: ['Mystery'] }),
    ]);
    const [fav] = scoreCandidates([cand({ titleId: 'n', name: 'N', genres: ['Mystery'] })], p);
    expect(fav!.reason).toBe('Because you favourited Fav, same genres: Mystery.');
    const q = buildTasteProfile([lib({ titleId: 'f', name: 'Done', genres: ['Mystery'] })]);
    const [done] = scoreCandidates([cand({ titleId: 'n', name: 'N', genres: ['Mystery'] })], q);
    expect(done!.reason).toBe('Because you finished Done, same genres: Mystery.');
  });

  it('keeps a reason within the contract length for a very long title', () => {
    const p = buildTasteProfile([
      lib({ titleId: 'long', name: 'L'.repeat(300), rating: 10, genres: ['Mystery'] }),
    ]);
    const [match] = scoreCandidates([cand({ titleId: 'n', name: 'N', genres: ['Mystery'] })], p);
    expect(match!.reason.length).toBeLessThanOrEqual(200);
    expect(match!.reason).toContain('…');
  });
});

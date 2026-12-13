import type { TitleCard } from '@akiba/shared';
import { describe, expect, it } from 'vitest';
import { cleanTranslation } from './lead.js';
import { pickByLabel, pickFromCards } from './clarify.js';
import { groundPlan, ratingSaid, recWants } from './guard.js';

const card = (id: string, name: string, kind: TitleCard['kind'], year: number): TitleCard =>
  ({
    id,
    kind,
    titleRomaji: name,
    titleEnglish: null,
    titleNative: null,
    seasonYear: year,
  }) as unknown as TitleCard;

const cards = [
  card('a', 'Shingeki no Kyojin', 'tv', 2013),
  card('b', 'Shingeki no Kyojin OVA', 'ova', 2014),
  card('c', 'Shingeki no Kyojin Movie', 'movie', 2015),
];

describe('pickFromCards', () => {
  it('reads position, format, year and exclusions', () => {
    expect(pickFromCards('the first one, the tv show', cards)?.id).toBe('a');
    expect(pickFromCards('the second one', cards)?.id).toBe('b');
    expect(pickFromCards('the movie', cards)?.id).toBe('c');
    expect(pickFromCards('the 2014 one', cards)?.id).toBe('b');
    expect(pickFromCards('not the ova, just the main one', cards)?.id).toBe('a');
  });

  it('does not guess when the words single nothing out', () => {
    expect(pickFromCards('hmm not sure', cards)).toBeUndefined();
    expect(pickFromCards('the tv show', [cards[0]!])).toBeUndefined();
  });
});

describe('recommendation limits', () => {
  it('reads genres, length and a shorter-than request', () => {
    expect(recWants('slice of life, emotional, similar to Frieren but shorter')).toEqual({
      genres: ['Slice of Life', 'Drama'],
      shorterThanSeed: true,
    });
    expect(recWants('something under 13 episodes, no romance')).toEqual({ maxEpisodes: 12 });
  });

  it('finds a rating typed outside 1 to 10', () => {
    expect(ratingSaid('rate jujutsu 15 out of 10')).toBe(15);
    expect(ratingSaid('rate jujutsu 9')).toBeUndefined();
  });
});

describe('cleanTranslation', () => {
  it('keeps one line per line and every number', () => {
    expect(cleanTranslation('[1] Hola 12\n[2] Adiós 3', ['Hello 12', 'Bye 3'])).toEqual([
      'Hola 12',
      'Adiós 3',
    ]);
    expect(cleanTranslation('[1] Hola 13', ['Hello 12'])).toBeUndefined();
    expect(cleanTranslation('[1] 1つのシーズン', ['One season'])).toEqual(['1つのシーズン']);
    expect(cleanTranslation('Hola', ['a', 'b'])).toEqual(['Hola']);
  });
});

describe('round 2 guards', () => {
  it('reads "13 episodes or less" and "1 hour" as length limits', () => {
    expect(recWants('something with 13 episodes or less').maxEpisodes).toBe(13);
    expect(recWants("I'm tired and have 1 hour").maxEpisodes).toBe(3);
  });

  it('turns a search for "add X" into an add, with hint words left out of the title', () => {
    const plan = groundPlan('add the frieren mahou spinoff thing to my list', {
      say: '',
      calls: [{ tool: 'search', query: 'frieren mahou' }],
    });
    expect(plan.calls).toEqual([
      { tool: 'add_to_library', title: 'the frieren mahou spinoff thing', status: 'planned' },
    ]);
  });

  it('answers a two-part superlative question by name', () => {
    const plan = groundPlan("which show has the most eps left and what's my highest rated", {
      say: '',
      calls: [{ tool: 'stats' }],
    });
    expect(plan.calls).toEqual([
      { tool: 'stats', focus: 'mostLeft' },
      { tool: 'stats', focus: 'topRated' },
    ]);
  });
});

describe('round 4', () => {
  const parts = ['Mahou', 'Mahou Part 2', 'Mahou Part 3'].map((romaji, i) => ({
    ...card(String(i), romaji, 'ona', [2023, 2025, 2026][i]!),
    titleEnglish: 'Magic Mini Anime',
  }));

  it('reads the labelled option a click sends', () => {
    expect(pickByLabel('Magic Mini Anime (Part 2, 2025)', parts)?.id).toBe('1');
    expect(pickByLabel('Magic Mini Anime (part 1, 2023)', parts)?.id).toBe('0');
    expect(pickByLabel('Magic Mini Anime', parts)).toBeUndefined();
    expect(pickByLabel('Other (Part 2)', parts)).toBeUndefined();
  });

  it('splits a translation that came back on one line', () => {
    const lines = ['a', 'b', 'c', 'd', 'e'];
    expect(cleanTranslation('[1] uno [2] dos [3] tres [4] cuatro [5] cinco', lines)).toEqual([
      'uno',
      'dos',
      'tres',
      'cuatro',
      'cinco',
    ]);
  });
});

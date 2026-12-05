import type { EntryStatus } from '@akiba/shared';
import type { Anchor, LibraryFact, TasteProfile } from './types.js';

/**
 * A deterministic taste profile from the user's own shelf (plan §5.4): no model, no network, no
 * randomness, the same list always gives the same profile. Only genres and studios are used: AniList
 * tags are fetched by the sources but not stored yet (doc 07 lists them as post-MVP), so they are
 * not part of this first version.
 *
 * Each entry gives a signal in roughly [-1, 1.5]:
 *  - a rating gives (rating - 5.5) / 4.5, so 10 is +1, 5.5 is neutral and 1 is -1;
 *  - an unrated entry gives a small push from its status (finished +0.3, watching +0.25,
 *    planned +0.1, on hold -0.05, dropped -0.5);
 *  - a favourite adds +0.5.
 * A genre's affinity is the sum of the signals of the entries that have it, divided by
 * (count + 1.5): one rated title moves it less than several do.
 */

const STATUS_SIGNAL: Readonly<Record<EntryStatus, number>> = {
  completed: 0.3,
  watching: 0.25,
  planned: 0.1,
  on_hold: -0.05,
  dropped: -0.5,
};

const SHRINK = 1.5;
/** An entry counts as something the user liked (and can be named in a reason) from this signal up. */
export const ANCHOR_MIN_SIGNAL = 0.3;
/** Genres that never appear in picks or reasons, whatever the adult setting. */
export const HIDDEN_GENRES: ReadonlySet<string> = new Set(['hentai', 'erotica']);

export const isHiddenGenre = (name: string): boolean => HIDDEN_GENRES.has(name.toLowerCase());

export function entrySignal(entry: LibraryFact): number {
  const base = entry.rating === null ? STATUS_SIGNAL[entry.status] : (entry.rating - 5.5) / 4.5;
  return Math.max(-1, Math.min(1.5, base + (entry.isFavorite ? 0.5 : 0)));
}

function affinity(
  entries: readonly { readonly keys: readonly string[]; readonly signal: number }[],
): Map<string, number> {
  const sum = new Map<string, number>();
  const count = new Map<string, number>();
  for (const { keys, signal } of entries) {
    for (const key of new Set(keys)) {
      sum.set(key, (sum.get(key) ?? 0) + signal);
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  const out = new Map<string, number>();
  for (const [key, total] of sum) out.set(key, total / ((count.get(key) ?? 0) + SHRINK));
  return out;
}

export function buildTasteProfile(library: readonly LibraryFact[]): TasteProfile {
  const scored = library.map((entry) => ({
    entry,
    signal: entrySignal(entry),
    genres: entry.genres.filter((genre) => !isHiddenGenre(genre)),
  }));

  const genreAffinity = affinity(scored.map((s) => ({ keys: s.genres, signal: s.signal })));
  const studioAffinity = affinity(scored.map((s) => ({ keys: s.entry.studios, signal: s.signal })));

  const anchors: Anchor[] = scored
    .filter((s) => s.signal >= ANCHOR_MIN_SIGNAL)
    .map((s) => ({
      titleId: s.entry.titleId,
      name: s.entry.name,
      year: s.entry.year,
      status: s.entry.status,
      rating: s.entry.rating,
      isFavorite: s.entry.isFavorite,
      signal: s.signal,
      genres: s.genres,
    }))
    .sort(
      (a, b) => b.signal - a.signal || a.name.localeCompare(b.name) || cmp(a.titleId, b.titleId),
    );

  const topGenres = [...genreAffinity.entries()]
    .filter(([, value]) => value > 0.1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);

  return {
    genreAffinity,
    studioAffinity,
    topGenres,
    anchors,
    entries: library.length,
    hasSignal: anchors.length > 0 && topGenres.length > 0,
  };
}

/** Plain code-point comparison: locale-independent, so ties break the same on every machine. */
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

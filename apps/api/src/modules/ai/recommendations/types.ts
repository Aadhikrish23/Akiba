import type { EntryStatus } from '@akiba/shared';

/** What the engine needs to know about one entry on the user's shelf. */
export interface LibraryFact {
  readonly titleId: string;
  /** In the user's title language. */
  readonly name: string;
  readonly year: number | null;
  readonly status: EntryStatus;
  readonly rating: number | null;
  readonly isFavorite: boolean;
  readonly genres: readonly string[];
  readonly studios: readonly string[];
}

/** The Discover filters the picks can be narrowed by; every genre listed must match. */
export interface RecommendationFilters {
  readonly format?: string | undefined;
  readonly status?: string | undefined;
  readonly genre?: readonly string[] | undefined;
}

/** A catalog title that could be recommended. */
export interface CandidateFact {
  readonly titleId: string;
  readonly name: string;
  readonly year: number | null;
  readonly genres: readonly string[];
  readonly studios: readonly string[];
  /** 0-100, or null. */
  readonly averageScore: number | null;
  readonly popularity: number | null;
  /** Shelf titles this one is a sequel of. */
  readonly sequelOf: readonly string[];
}

export interface Anchor {
  readonly titleId: string;
  readonly name: string;
  readonly year: number | null;
  readonly status: EntryStatus;
  readonly rating: number | null;
  readonly isFavorite: boolean;
  readonly signal: number;
  readonly genres: readonly string[];
}

export interface TasteProfile {
  /** Signed affinity per genre; positive = the user likes it. */
  readonly genreAffinity: ReadonlyMap<string, number>;
  readonly studioAffinity: ReadonlyMap<string, number>;
  /** Genres with positive affinity, strongest first. */
  readonly topGenres: readonly string[];
  /** Liked entries, strongest first. */
  readonly anchors: readonly Anchor[];
  /** Entries that carried a signal (rated, favourite, or a status with meaning). */
  readonly entries: number;
  /** False when nothing on the list says what the user likes. */
  readonly hasSignal: boolean;
}

export interface ScoredCandidate {
  readonly candidate: CandidateFact;
  readonly score: number;
  readonly reason: string;
}

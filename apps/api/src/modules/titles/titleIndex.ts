import { EXPLICIT_GENRES } from '@akiba/shared';
import type { DbClient } from '../../db/index.js';
import { NATIVE_READING, normaliseQuery, type LocalFilters } from './catalog.js';

/** How long the copy in memory is trusted before it is read again (in the background). */
const INDEX_TTL_MS = 60_000;
const MINOR_KINDS = new Set(['tv_short', 'special', 'music']);

interface Entry {
  readonly id: string;
  readonly kind: string;
  readonly popularity: number | null;
  readonly adult: boolean;
  /** Every name, in the form `normaliseQuery` gives. */
  readonly names: readonly string[];
  /** Every whole word of every name, lower case. */
  readonly words: ReadonlySet<string>;
}

export interface TitleIndex {
  /** Titles ranked as `localSearchRanked` does, from memory: a few milliseconds, no database. */
  search(
    query: string,
    filters: LocalFilters,
    offset: number,
    limit: number,
    options?: { within?: readonly string[]; fresh?: boolean },
  ): Promise<{ id: string; rank: number }[]>;
  /** Titles were added or renamed: read them again at the next search. */
  markDirty(): void;
}

const WORD = /[^\p{L}\p{N}]+/u;
const READING = new RegExp(NATIVE_READING, 'u');

/**
 * Akiba's catalogue is small (a few thousand names), so the names are kept folded in memory and a
 * search is a scan of them. Reading them again is one cheap query, done in the background when
 * the copy is old or titles were added; a search never waits for it (unless it asks for `fresh`).
 */
export function createTitleIndex(db: DbClient, now: () => number = Date.now): TitleIndex {
  let entries: readonly Entry[] = [];
  let loadedAt = 0;
  let dirty = true;
  let loading: Promise<void> | undefined;

  async function load(): Promise<void> {
    const rows = await db.title.findMany({
      where: {
        NOT: {
          genres: { some: { genre: { name: { in: [...EXPLICIT_GENRES], mode: 'insensitive' } } } },
        },
      },
      select: {
        id: true,
        kind: true,
        popularity: true,
        isAdult: true,
        titleRomaji: true,
        titleEnglish: true,
        titleNative: true,
        synonyms: true,
      },
    });
    entries = rows.map((row) => {
      const raw = [row.titleRomaji, row.titleEnglish, row.titleNative, ...row.synonyms].filter(
        (name): name is string => name !== null && name !== '',
      );
      const reading = READING.exec(row.titleNative ?? '')?.[1];
      if (reading !== undefined) raw.push(reading);
      const words = new Set<string>();
      for (const name of raw) {
        for (const word of name.normalize('NFKC').toLowerCase().split(WORD)) {
          if (word !== '') words.add(word);
        }
      }
      return {
        id: row.id,
        kind: row.kind,
        popularity: row.popularity,
        adult: row.isAdult,
        names: raw.map(normaliseQuery).filter((name) => name !== ''),
        words,
      };
    });
    loadedAt = now();
  }

  function reload(): Promise<void> {
    if (loading === undefined) {
      dirty = false;
      loading = load()
        .catch(() => {
          dirty = true;
        })
        .finally(() => {
          loading = undefined;
        });
    }
    return loading;
  }

  return {
    markDirty() {
      dirty = true;
    },
    async search(query, filters, offset, limit, options = {}) {
      const word = normaliseQuery(query);
      if (word === '') return [];
      if (loadedAt === 0) await reload();
      else if (options.fresh === true && dirty) await reload();
      else if (dirty || now() - loadedAt > INDEX_TTL_MS) void reload();

      const tokens = query
        .normalize('NFKC')
        .toLowerCase()
        .split(WORD)
        .filter((t) => t !== '');
      const contains = word.length >= 3;
      const within = options.within === undefined ? undefined : new Set(options.within);
      const ranked: {
        id: string;
        rank: number;
        minor: number;
        series: number;
        popularity: number;
      }[] = [];
      for (const entry of entries) {
        if (within !== undefined && !within.has(entry.id)) continue;
        if (filters.includeAdult !== true && entry.adult) continue;
        if (filters.kind !== undefined && entry.kind !== filters.kind) continue;
        let rank = 4;
        for (const name of entry.names) {
          if (name === word) {
            rank = 0;
            break;
          }
          if (name.startsWith(word)) rank = Math.min(rank, 1);
          else if (contains && name.includes(word)) rank = Math.min(rank, 2);
        }
        if (rank === 4 && tokens.length > 0 && tokens.every((t) => entry.words.has(t))) rank = 3;
        if (rank === 4) continue;
        ranked.push({
          id: entry.id,
          rank,
          minor: MINOR_KINDS.has(entry.kind) ? 1 : 0,
          series: entry.kind === 'tv' ? 0 : 1,
          popularity: entry.popularity ?? -1,
        });
      }
      ranked.sort(
        (a, b) =>
          Number(a.rank === 3) - Number(b.rank === 3) ||
          a.minor - b.minor ||
          a.rank - b.rank ||
          a.series - b.series ||
          b.popularity - a.popularity ||
          (a.id < b.id ? -1 : 1),
      );
      return ranked.slice(offset, offset + limit).map(({ id, rank }) => ({ id, rank }));
    },
  };
}

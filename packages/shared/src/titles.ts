import { z } from 'zod';

/**
 * Contracts of the discovery endpoints (doc 07 §3): cards, details, relations, genres and the
 * cursor-paginated list envelope. Akiba IDs only: an external (AniList/MAL) ID never appears.
 */

export const TITLE_KINDS = ['tv', 'movie', 'ova', 'ona', 'special', 'tv_short', 'music'] as const;
export const titleKindSchema = z.enum(TITLE_KINDS);
export type TitleKind = z.infer<typeof titleKindSchema>;

export const TITLE_STATUSES = [
  'finished',
  'releasing',
  'not_yet_released',
  'cancelled',
  'hiatus',
] as const;
export const titleStatusSchema = z.enum(TITLE_STATUSES);
export type TitleStatus = z.infer<typeof titleStatusSchema>;

export const SEASONS = ['winter', 'spring', 'summer', 'fall'] as const;
export const seasonSchema = z.enum(SEASONS);
export type Season = z.infer<typeof seasonSchema>;

export const ENTRY_STATUSES = ['watching', 'completed', 'planned', 'on_hold', 'dropped'] as const;
export const entryStatusSchema = z.enum(ENTRY_STATUSES);
export type EntryStatus = z.infer<typeof entryStatusSchema>;

export const TITLE_SORTS = ['popularity', 'score', 'start_date'] as const;
export const titleSortSchema = z.enum(TITLE_SORTS);
export type TitleSort = z.infer<typeof titleSortSchema>;

export const RELATION_TYPES = [
  'prequel',
  'sequel',
  'side_story',
  'spin_off',
  'parent_story',
  'alternative',
  'adaptation',
  'summary',
  'other',
] as const;
export const relationTypeSchema = z.enum(RELATION_TYPES);
export type RelationType = z.infer<typeof relationTypeSchema>;

/** Where a catalog answer came from (doc 07 §1). `cache` = served from Akiba's own copy. */
export const catalogMetaSchema = z.object({
  stale: z.boolean(),
  source: z.enum(['anilist', 'jikan', 'cache']),
});
export type CatalogMeta = z.infer<typeof catalogMetaSchema>;

/** Enough for a poster card or a list row. */
export const titleCardSchema = z.object({
  id: z.uuid(),
  kind: titleKindSchema,
  titleRomaji: z.string().nullable(),
  titleEnglish: z.string().nullable(),
  titleNative: z.string().nullable(),
  coverUrl: z.string().nullable(),
  /** `#rrggbb` of the cover art's dominant colour; null when the source has none. */
  coverColor: z.string().nullable().default(null),
  /** Wide artwork for a hero; null when the source has none. */
  bannerUrl: z.string().nullable().default(null),
  /** The show's Crunchyroll series page, when AniList lists one. */
  crunchyrollUrl: z.string().nullable().default(null),
  /** Every streaming service AniList lists for the show, Crunchyroll first. */
  streamingLinks: z.array(z.object({ site: z.string(), url: z.string() })).default([]),
  format: z.string().nullable(),
  status: titleStatusSchema,
  episodesTotal: z.number().int().nullable(),
  season: seasonSchema.nullable(),
  seasonYear: z.number().int().nullable(),
  averageScore: z.number().int().nullable(),
  /**
   * The franchise this title belongs to (its seasons, movies and spin-offs), when it has more than
   * itself: how many titles, and the names of the one it is named after (the earliest to start),
   * so a list can show "My Hero Academia" once instead of every season.
   */
  franchise: z
    .object({
      id: z.uuid(),
      size: z.number().int().min(2),
      /** TV titles on the main line (the "seasons"); null while not counted. */
      seasons: z.number().int().min(0).nullable().default(null),
      titleRomaji: z.string().nullable(),
      titleEnglish: z.string().nullable(),
      titleNative: z.string().nullable(),
      /** Up to three covers of the franchise's first titles, for the stack on its tile. */
      covers: z.array(z.string()).default([]),
    })
    .nullable()
    .default(null),
  /** The caller's own library status for this title; null when it is not on their shelf. */
  libraryStatus: entryStatusSchema.nullable(),
  /** The caller's entry for this title, so any screen can act on it (progress, status). */
  libraryEntryId: z.uuid().nullable(),
});
export type TitleCard = z.infer<typeof titleCardSchema>;

export const studioRefSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  isMain: z.boolean(),
});

export const titleDetailSchema = titleCardSchema.extend({
  synopsis: z.string().nullable(),
  bannerUrl: z.string().nullable(),
  durationMin: z.number().int().nullable(),
  /** `YYYY-MM-DD`, or null when the source knows only part of the date. */
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  popularity: z.number().int().nullable(),
  synonyms: z.array(z.string()),
  genres: z.array(z.string()),
  studios: z.array(studioRefSchema),
  nextAiring: z.object({ episode: z.number().int(), airsAt: z.iso.datetime() }).nullable(),
  /** The franchise this title belongs to; null when it has no related titles (or too many). */
  franchiseId: z.uuid().nullable(),
  /** Episode number to its Crunchyroll watch page, as far as AniList lists them (often partial). */
  crunchyrollEpisodes: z.record(z.string(), z.string()).default({}),
});
export type TitleDetail = z.infer<typeof titleDetailSchema>;

/** The name and synopsis of one episode, as far as a source has them (both may be null). */
export const episodeInfoSchema = z.object({
  episode: z.number().int().min(1),
  name: z.string().nullable(),
  synopsis: z.string().nullable(),
});
export type EpisodeInfo = z.infer<typeof episodeInfoSchema>;
export const episodeInfoResponseSchema = z.object({ data: episodeInfoSchema });
export type EpisodeInfoResponse = z.infer<typeof episodeInfoResponseSchema>;

export const titleListResponseSchema = z.object({
  data: z.array(titleCardSchema),
  nextCursor: z.string().nullable(),
  meta: catalogMetaSchema,
});
export type TitleListResponse = z.infer<typeof titleListResponseSchema>;

export const titleDetailResponseSchema = z.object({
  data: titleDetailSchema,
  meta: catalogMetaSchema,
});
export type TitleDetailResponse = z.infer<typeof titleDetailResponseSchema>;

export const relatedGroupSchema = z.object({
  relationType: relationTypeSchema,
  titles: z.array(titleCardSchema),
});
export const relationsResponseSchema = z.object({
  data: z.array(relatedGroupSchema),
  meta: catalogMetaSchema,
});
export type RelationsResponse = z.infer<typeof relationsResponseSchema>;

export const genresResponseSchema = z.object({ data: z.array(z.string()) });
export type GenresResponse = z.infer<typeof genresResponseSchema>;

/** `GET /seasons/current` and `/seasons/:year/:season` add which season the list is for. */
export const seasonListResponseSchema = titleListResponseSchema.extend({
  season: seasonSchema,
  seasonYear: z.number().int(),
});
export type SeasonListResponse = z.infer<typeof seasonListResponseSchema>;

// ── Query strings ─────────────────────────────────────────────────────────────

const limit = z.coerce.number().int().min(1).max(100).default(24);

const searchTerm = z.string().trim().min(1).max(100);

/** Most genres that can be ticked at once: more than this almost never matches anything. */
export const MAX_GENRE_FILTERS = 5;

const genreName = z.string().trim().min(1).max(50);

/**
 * Genres to match, all of them: `genre=Action&genre=Comedy`. A single `genre=Action` (the old
 * form) is a list of one. Repeats that differ only in case count once.
 */
export const genreFilterSchema = z
  .preprocess(
    (value) => (value === undefined || Array.isArray(value) ? value : [value]),
    z
      .array(genreName)
      .min(1)
      .max(MAX_GENRE_FILTERS)
      .transform((names) => {
        const seen = new Set<string>();
        return names.filter((name) => {
          const key = name.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      }),
  )
  .optional();

/** Filters shared by search, browse and the season chart. */
const filterFields = {
  format: titleKindSchema.optional(),
  status: titleStatusSchema.optional(),
  sort: titleSortSchema.optional(),
};

export const searchQuerySchema = z.strictObject({
  q: searchTerm,
  format: filterFields.format,
  limit,
  cursor: z.string().max(512).optional(),
});

export const browseQuerySchema = z.strictObject({
  ...filterFields,
  /** Every listed genre must match (up to {@link MAX_GENRE_FILTERS}). */
  genre: genreFilterSchema,
  season: seasonSchema.optional(),
  year: z.coerce.number().int().min(1940).max(2100).optional(),
  limit,
  cursor: z.string().max(512).optional(),
});

export const seasonQuerySchema = z.strictObject({
  /** One genre only: the seasonal chart's own filter stays single. */
  genre: genreName.optional(),
  format: filterFields.format,
  sort: filterFields.sort,
  limit,
  cursor: z.string().max(512).optional(),
});

export type SearchQuery = z.infer<typeof searchQuerySchema>;
export type BrowseQuery = z.infer<typeof browseQuerySchema>;
export type SeasonQuery = z.infer<typeof seasonQuerySchema>;

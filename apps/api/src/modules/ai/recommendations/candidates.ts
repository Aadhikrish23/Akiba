import { titleNameIn, type TitleLanguage } from '@akiba/shared';
import type { DbClient, Prisma } from '../../../db/index.js';
import { HIDDEN_GENRES } from './tasteProfile.js';
import type { Anchor, CandidateFact, RecommendationFilters } from './types.js';

/** Formats that make sense on a "watch next" rail (not music videos or one-minute specials). */
const KINDS = ['tv', 'movie', 'ova', 'ona', 'tv_short'] as const;
const isKind = (value: string): value is (typeof KINDS)[number] =>
  (KINDS as readonly string[]).includes(value);
/** Titles that can be watched now: not announced-only, not cancelled. */
const STATUSES = ['finished', 'releasing'] as const;
const isStatus = (value: string): value is (typeof STATUSES)[number] =>
  (STATUSES as readonly string[]).includes(value);
const POOL = 150;

const select = {
  id: true,
  titleRomaji: true,
  titleEnglish: true,
  titleNative: true,
  seasonYear: true,
  averageScore: true,
  popularity: true,
  genres: { select: { genre: { select: { name: true } } } },
  studios: { select: { studio: { select: { name: true } } } },
} satisfies Prisma.TitleSelect;

type Row = Prisma.TitleGetPayload<{ select: typeof select }>;

/**
 * Catalog titles the user could watch next, drawn from REAL rows of `title` (plan §5.4): titles
 * that share a genre the user likes (most popular first, a pool of 150) plus the sequels of titles
 * they liked. Never a title already on their shelf, never one they dismissed, adult titles only
 * when they turned that on, and explicit-genre titles never.
 *
 * `filters` are the Discover filters: only titles that match are candidates (every listed genre
 * must be on the title). A format or status the rail never offers (a music video, an announced
 * title) matches nothing, so those filters can narrow the picks but never widen them.
 */
export async function loadCandidates(
  db: DbClient,
  input: {
    readonly excludeIds: readonly string[];
    readonly topGenres: readonly string[];
    readonly anchors: readonly Anchor[];
    readonly showAdult: boolean;
    readonly language: TitleLanguage;
    readonly filters?: RecommendationFilters | undefined;
  },
): Promise<CandidateFact[]> {
  const { format, status, genre } = input.filters ?? {};
  const eligible: Prisma.TitleWhereInput = {
    id: { notIn: [...input.excludeIds] },
    kind: { in: format === undefined ? [...KINDS] : isKind(format) ? [format] : [] },
    status: { in: status === undefined ? [...STATUSES] : isStatus(status) ? [status] : [] },
    ...(genre === undefined || genre.length === 0
      ? {}
      : {
          AND: genre.map((name) => ({
            genres: { some: { genre: { name: { equals: name, mode: 'insensitive' as const } } } },
          })),
        }),
    ...(input.showAdult ? {} : { isAdult: false }),
    NOT: {
      genres: {
        some: {
          genre: {
            OR: [...HIDDEN_GENRES].map((name) => ({ name: { equals: name, mode: 'insensitive' } })),
          },
        },
      },
    },
  };

  const [byGenre, sequels] = await Promise.all([
    input.topGenres.length === 0
      ? Promise.resolve<Row[]>([])
      : db.title.findMany({
          where: {
            ...eligible,
            genres: { some: { genre: { name: { in: input.topGenres.slice(0, 8) } } } },
          },
          orderBy: [{ popularity: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
          take: POOL,
          select,
        }),
    input.anchors.length === 0
      ? Promise.resolve([])
      : db.titleRelation.findMany({
          where: {
            fromTitleId: { in: input.anchors.map((anchor) => anchor.titleId) },
            relationType: 'sequel',
            toTitle: eligible,
          },
          select: { fromTitleId: true, toTitle: { select } },
        }),
  ]);

  const sequelOf = new Map<string, Set<string>>();
  const rows = new Map<string, Row>();
  for (const row of byGenre) rows.set(row.id, row);
  for (const relation of sequels) {
    rows.set(relation.toTitle.id, relation.toTitle);
    const set = sequelOf.get(relation.toTitle.id) ?? new Set<string>();
    set.add(relation.fromTitleId);
    sequelOf.set(relation.toTitle.id, set);
  }

  return [...rows.values()].map((row) => ({
    titleId: row.id,
    name: titleNameIn(row, input.language),
    year: row.seasonYear,
    genres: row.genres.map((link) => link.genre.name).sort(),
    studios: row.studios.map((link) => link.studio.name).sort(),
    averageScore: row.averageScore,
    popularity: row.popularity,
    sequelOf: [...(sequelOf.get(row.id) ?? [])].sort(),
  }));
}

/** Of these titles, the ones that follow on from a show the user has not finished. */
export async function unstartedSequels(
  db: DbClient,
  titleIds: readonly string[],
  finishedIds: readonly string[],
): Promise<Set<string>> {
  const [after, before] = await Promise.all([
    db.titleRelation.findMany({
      where: {
        toTitleId: { in: [...titleIds] },
        relationType: 'sequel',
        fromTitleId: { notIn: [...finishedIds] },
      },
      select: { toTitleId: true },
    }),
    db.titleRelation.findMany({
      where: {
        fromTitleId: { in: [...titleIds] },
        relationType: 'prequel',
        toTitleId: { notIn: [...finishedIds] },
      },
      select: { fromTitleId: true },
    }),
  ]);
  return new Set([...after.map((r) => r.toTitleId), ...before.map((r) => r.fromTitleId)]);
}

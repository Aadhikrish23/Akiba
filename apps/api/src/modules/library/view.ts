import type { LibraryEntry, LibraryEntryDetail, ViewingRun } from '@akiba/shared';
import type { Prisma } from '../../db/index.js';
import { cardSelect, toCard } from '../titles/catalog.js';

/** Columns of an entry plus its title as a card, for a given reader. */
export const entrySelect = (userId: string) =>
  ({
    id: true,
    status: true,
    progress: true,
    episodesTotalOverride: true,
    rating: true,
    isFavorite: true,
    homeRank: true,
    alertsEnabled: true,
    startedAt: true,
    completedAt: true,
    addedAt: true,
    updatedAt: true,
    title: {
      select: {
        ...cardSelect(userId),
        // The newest airing rows, to work out how many episodes have aired (see `episodesAired`).
        airingEpisodes: {
          orderBy: { episodeNumber: 'desc' },
          take: AIRING_ROWS_FOR_COUNT,
          select: { episodeNumber: true, airsAt: true },
        },
      },
    },
  }) satisfies Prisma.LibraryEntrySelect;

export type EntryRow = Prisma.LibraryEntryGetPayload<{ select: ReturnType<typeof entrySelect> }>;

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/** The override if the user set one, else what the source says (null while unknown). */
export const effectiveTotal = (override: number | null, source: number | null): number | null =>
  override ?? source;

/**
 * How many of a show's newest airing rows are read to count what has aired. It must reach back to
 * the first announced episode of a long schedule: when every row read is still to come, the count
 * is the episode before the oldest of them, so a window that cuts off earlier rows gives a wrong
 * count (One Piece: 9 announced rows, none aired yet, the aired count is 1180).
 */
export const AIRING_ROWS_FOR_COUNT = 40;

/**
 * How many episodes of a running show have aired, from its newest airing rows (newest first): the
 * episode of the first row whose time has passed. If every row read is still to come, the episode
 * before the oldest of them. Null for a title that is not releasing or that has no airing row
 * (nothing to go on).
 */
export function episodesAired(
  title: { status: string; airingEpisodes: readonly { episodeNumber: number; airsAt: Date }[] },
  at: Date,
): number | null {
  const rows = title.airingEpisodes;
  const oldest = rows[rows.length - 1];
  if (title.status !== 'releasing' || oldest === undefined) return null;
  const aired = rows.find((row) => row.airsAt <= at);
  return aired !== undefined ? aired.episodeNumber : Math.max(0, oldest.episodeNumber - 1);
}

export function toEntry(row: EntryRow, at: Date = new Date()): LibraryEntry {
  return {
    id: row.id,
    title: toCard(row.title),
    status: row.status,
    progress: row.progress,
    effectiveTotal: effectiveTotal(row.episodesTotalOverride, row.title.episodesTotal),
    episodesAired: episodesAired(row.title, at),
    totalOverridden: row.episodesTotalOverride !== null,
    rating: row.rating,
    isFavorite: row.isFavorite,
    homeRank: row.homeRank,
    alertsEnabled: row.alertsEnabled,
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    addedAt: row.addedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type RunRow = {
  id: string;
  runNumber: number;
  startedAt: Date;
  finishedAt: Date | null;
  rating: number | null;
  progressAtEnd: number | null;
};

export const toRun = (row: RunRow): ViewingRun => ({
  id: row.id,
  runNumber: row.runNumber,
  startedAt: row.startedAt.toISOString(),
  finishedAt: iso(row.finishedAt),
  rating: row.rating,
  progressAtEnd: row.progressAtEnd,
});

export function toDetail(
  row: EntryRow & { review: string | null; notes: string | null },
  runs: readonly RunRow[],
): LibraryEntryDetail {
  return {
    ...toEntry(row),
    review: row.review,
    notes: row.notes,
    runs: [...runs].sort((a, b) => a.runNumber - b.runNumber).map(toRun),
  };
}

import { titleNameIn, type EntryStatus, type TitleLanguage } from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';

/** What the assistant knows about one shelf entry. No review, no notes: they are never read. */
export interface ShelfItem {
  readonly entryId: string;
  readonly titleId: string;
  readonly name: string;
  readonly names: readonly string[];
  readonly year: number | null;
  readonly status: EntryStatus;
  readonly progress: number;
  /** The override if the user set one, else the source's. Null while unknown. */
  readonly total: number | null;
  readonly rating: number | null;
  readonly isFavorite: boolean;
  readonly alertsEnabled: boolean | null;
  readonly airing: boolean;
  readonly isAdult: boolean;
  readonly genres: readonly string[];
  readonly updatedAt: Date;
}

export interface Viewer {
  readonly userId: string;
  readonly language: TitleLanguage;
  readonly showAdult: boolean;
  readonly timeZone: string;
}

export async function loadViewer(db: DbClient, userId: string): Promise<Viewer> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { titleLanguage: true, showAdult: true, timeZone: true },
  });
  return {
    userId,
    language: user?.titleLanguage ?? 'romaji',
    showAdult: user?.showAdult === true,
    timeZone: user?.timeZone ?? 'UTC',
  };
}

/** The user's whole shelf, newest change first. Adult titles are left out unless they asked for them. */
export async function loadShelf(db: DbClient, viewer: Viewer): Promise<ShelfItem[]> {
  const rows = await db.libraryEntry.findMany({
    where: {
      userId: viewer.userId,
      removedAt: null,
      ...(viewer.showAdult ? {} : { title: { isAdult: false } }),
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      titleId: true,
      status: true,
      progress: true,
      episodesTotalOverride: true,
      rating: true,
      isFavorite: true,
      alertsEnabled: true,
      updatedAt: true,
      title: {
        select: {
          titleRomaji: true,
          titleEnglish: true,
          titleNative: true,
          seasonYear: true,
          episodesTotal: true,
          status: true,
          isAdult: true,
          genres: { select: { genre: { select: { name: true } } } },
        },
      },
    },
  });
  return rows.map((row) => ({
    entryId: row.id,
    titleId: row.titleId,
    name: titleNameIn(row.title, viewer.language),
    names: [row.title.titleRomaji, row.title.titleEnglish, row.title.titleNative].filter(
      (name): name is string => name !== null,
    ),
    year: row.title.seasonYear,
    status: row.status,
    progress: row.progress,
    total: row.episodesTotalOverride ?? row.title.episodesTotal,
    rating: row.rating,
    isFavorite: row.isFavorite,
    alertsEnabled: row.alertsEnabled,
    airing: row.title.status === 'releasing',
    isAdult: row.title.isAdult,
    genres: row.title.genres.map((link) => link.genre.name).sort(),
    updatedAt: row.updatedAt,
  }));
}

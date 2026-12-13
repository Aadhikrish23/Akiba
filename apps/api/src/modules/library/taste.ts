import { TASTE_MIN_SHOWS, type EntryStatus, type Taste } from '@akiba/shared';
import type { DbClient } from '../../db/index.js';
import { cardSelect, toCard } from '../titles/catalog.js';

/** How much a show says about taste, by where it is on the shelf. Dropping one counts against. */
const STATUS_WEIGHT: Record<EntryStatus, number> = {
  completed: 1,
  watching: 0.7,
  on_hold: 0.4,
  planned: 0.25,
  dropped: -0.4,
};
/** A rating of 7 leaves the weight as it is; a 10 makes it count about 1.4 times. */
const RATING_PIVOT = 7;
const DEFAULT_EPISODE_MINUTES = 24;
const TOP_GENRES = 7;
const FAVORITE_MIN_RATING = 8;
const MAX_FAVORITES = 6;

/** The taste summary of one reader's library (doc: Home "Your taste"). */
export async function tasteOf(db: DbClient, userId: string): Promise<Taste> {
  const rows = await db.libraryEntry.findMany({
    where: { userId, removedAt: null },
    select: {
      status: true,
      progress: true,
      rating: true,
      title: {
        select: {
          ...cardSelect(userId),
          durationMin: true,
          genres: { select: { genre: { select: { name: true } } } },
          studios: {
            where: { studio: { isAnimationStudio: true } },
            select: { isMain: true, studio: { select: { name: true } } },
          },
        },
      },
    },
  });

  const genreScore = new Map<string, number>();
  const studioCount = new Map<string, number>();
  let episodes = 0;
  let minutes = 0;
  let finished = 0;
  let engaged = 0;
  const ratings: number[] = [];

  for (const row of rows) {
    const weight =
      STATUS_WEIGHT[row.status] * (row.rating === null ? 1 : row.rating / RATING_PIVOT);
    for (const { genre } of row.title.genres) {
      genreScore.set(genre.name, (genreScore.get(genre.name) ?? 0) + weight);
    }
    if (row.status === 'completed' || row.progress > 0) {
      engaged += 1;
      const main = row.title.studios.find((s) => s.isMain) ?? row.title.studios[0];
      if (main !== undefined) {
        studioCount.set(main.studio.name, (studioCount.get(main.studio.name) ?? 0) + 1);
      }
    }
    if (row.status === 'completed') finished += 1;
    episodes += row.progress;
    minutes += row.progress * (row.title.durationMin ?? DEFAULT_EPISODE_MINUTES);
    if (row.rating !== null) ratings.push(row.rating);
  }

  const ranked = [...genreScore.entries()]
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_GENRES);
  const top = ranked[0]?.[1] ?? 1;
  const topStudio =
    [...studioCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
    null;

  const favorites = rows
    .filter((row) => row.rating !== null && row.rating >= FAVORITE_MIN_RATING)
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
    .slice(0, MAX_FAVORITES)
    .map((row) => ({ title: toCard(row.title), rating: row.rating ?? 0 }));

  return {
    enough: engaged >= TASTE_MIN_SHOWS,
    genres: ranked.map(([name, score]) => ({ name, score: Math.round((score / top) * 100) })),
    topStudio,
    hours: Math.round(minutes / 60),
    episodes,
    finished,
    meanRating:
      ratings.length === 0
        ? null
        : Math.round((ratings.reduce((sum, r) => sum + r, 0) / ratings.length) * 10) / 10,
    favorites,
  };
}

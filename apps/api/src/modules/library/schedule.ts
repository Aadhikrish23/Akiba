import type { ScheduleBreak, ScheduleQuery, ScheduleSlot } from '@akiba/shared';
import type { DbClient } from '../../db/index.js';
import { cardSelect, toCard } from '../titles/catalog.js';

/** An episode newer than this means the show is airing weekly, not on a break. */
const BREAK_AFTER_MS = 7 * 86_400_000;

export interface ScheduleService {
  /**
   * The episodes of the caller's Watching and Planned titles that air in `[from, to)`, exactly as
   * the source announced them (the airing sync stores them). Nothing is projected: a show on a
   * break, or past the end of the announced schedule, simply has no slots. Scoped to the caller.
   */
  slots(userId: string, query: ScheduleQuery): Promise<ScheduleSlot[]>;
  /**
   * The caller's Watching and Planned titles that are still releasing but have no upcoming
   * episode on record: on a break, or the date is not announced yet. Independent of any window.
   */
  onBreak(userId: string): Promise<ScheduleBreak[]>;
}

export function createScheduleService(options: {
  readonly db: DbClient;
  readonly now?: () => Date;
}): ScheduleService {
  const { db } = options;
  const now = options.now ?? (() => new Date());

  const followed = (userId: string) =>
    db.libraryEntry.findMany({
      where: { userId, removedAt: null, status: { in: ['watching', 'planned'] } },
      select: {
        id: true,
        status: true,
        progress: true,
        episodesTotalOverride: true,
        titleId: true,
        title: { select: cardSelect(userId) },
      },
    });

  return {
    async slots(userId, query) {
      const from = new Date(query.from);
      const to = new Date(query.to);
      const entries = await followed(userId);
      if (entries.length === 0) return [];

      const announced = await db.airingEpisode.findMany({
        where: {
          titleId: { in: entries.map((entry) => entry.titleId) },
          airsAt: { gte: from, lt: to },
        },
        select: { titleId: true, episodeNumber: true, airsAt: true },
        orderBy: { airsAt: 'asc' },
      });

      // A future row at or below what has already aired is a stale announcement, not an episode.
      const newestAired = await db.airingEpisode.findMany({
        where: { titleId: { in: entries.map((entry) => entry.titleId) }, airsAt: { lte: now() } },
        select: { titleId: true, episodeNumber: true },
        orderBy: { episodeNumber: 'desc' },
        distinct: ['titleId'],
      });
      const airedMax = new Map(newestAired.map((row) => [row.titleId, row.episodeNumber]));

      const slots: ScheduleSlot[] = [];
      for (const entry of entries) {
        for (const row of announced) {
          if (row.titleId !== entry.titleId) continue;
          if (row.airsAt > now() && row.episodeNumber <= (airedMax.get(entry.titleId) ?? 0))
            continue;
          slots.push({
            entryId: entry.id,
            title: toCard(entry.title),
            entryStatus: entry.status,
            episode: row.episodeNumber,
            airsAt: row.airsAt.toISOString(),
            progress: entry.progress,
            watched: entry.progress >= row.episodeNumber,
          });
        }
      }
      return slots.sort(
        (a, b) => a.airsAt.localeCompare(b.airsAt) || a.entryId.localeCompare(b.entryId),
      );
    },

    async onBreak(userId) {
      const releasing = (await followed(userId)).filter(
        (entry) => entry.title.status === 'releasing',
      );
      if (releasing.length === 0) return [];
      const titleIds = releasing.map((entry) => entry.titleId);

      const upcoming = await db.airingEpisode.findMany({
        where: { titleId: { in: titleIds }, airsAt: { gt: now() } },
        select: { titleId: true },
        distinct: ['titleId'],
      });
      const scheduled = new Set(upcoming.map((row) => row.titleId));
      // A show whose last episode is already on record is ending, not on a break.
      const newest = await db.airingEpisode.findMany({
        where: { titleId: { in: titleIds } },
        select: { titleId: true, episodeNumber: true },
        orderBy: { episodeNumber: 'desc' },
        distinct: ['titleId'],
      });
      const newestEpisode = new Map(newest.map((row) => [row.titleId, row.episodeNumber]));
      // A show that aired in the last week is between two weekly episodes (the next date may just
      // not be synced yet): not on a break. Only a longer silence counts as one.
      const recent = await db.airingEpisode.findMany({
        where: {
          titleId: { in: titleIds },
          airsAt: { gt: new Date(now().getTime() - BREAK_AFTER_MS), lte: now() },
        },
        select: { titleId: true },
        distinct: ['titleId'],
      });
      const justAired = new Set(recent.map((row) => row.titleId));

      return releasing
        .filter((entry) => {
          if (scheduled.has(entry.titleId) || justAired.has(entry.titleId)) return false;
          const total = entry.episodesTotalOverride ?? entry.title.episodesTotal;
          const last = newestEpisode.get(entry.titleId);
          return !(total !== null && last !== undefined && last >= total);
        })
        .map((entry) => ({
          entryId: entry.id,
          title: toCard(entry.title),
          entryStatus: entry.status,
        }))
        .sort(
          (a, b) =>
            (a.title.titleRomaji ?? '').localeCompare(b.title.titleRomaji ?? '') ||
            a.entryId.localeCompare(b.entryId),
        );
    },
  };
}

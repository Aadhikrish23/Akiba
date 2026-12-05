import type { DbClient } from '../db/index.js';
import type { Logger } from '../lib/logger.js';
import type { SourceGateway } from '../sources/index.js';
import { SourcesUnavailableError } from '../sources/index.js';

/** How far back the window reaches: an episode that aired while we were down is still found. */
export const AIRING_LOOK_BACK_MS = 24 * 60 * 60 * 1000;
/**
 * How far ahead the schedule is kept. AniList announces about nine weeks ahead; twelve leaves room
 * for it to announce further. The Schedule shows only what is stored: nothing past this is invented.
 */
export const AIRING_LOOK_AHEAD_MS = 12 * 7 * 24 * 60 * 60 * 1000;
/**
 * Titles asked about in one request. Small enough that twelve weeks of a weekly show (about 13
 * slots each) stays under the 500 slots the AniList adapter reads (10 pages of 50).
 */
const CHUNK = 20;
/** The most slots the AniList adapter returns for one request (its page cap): an answer this long may be cut off. */
const ADAPTER_SLOT_CAP = 500;

export interface AiringSyncResult {
  /** Titles somebody is watching or has planned that can still air. */
  readonly titles: number;
  readonly created: number;
  readonly rescheduled: number;
  /** Future episodes AniList no longer lists (moved out of the window or cancelled), removed. */
  readonly removed: number;
  /** True when AniList could not be asked (the next run tries again). */
  readonly sourcesUnavailable: boolean;
}

interface WatchedTitle {
  readonly title_id: string;
  readonly external_id: string;
}

/**
 * The airing-sync job (doc 05 §7): learn the schedule of every title someone is watching or has
 * planned (the Schedule shows both), and keep `airing_episode` in step with it. Only AniList
 * publishes schedules (Jikan has none), so a title without an AniList ID is skipped. Idempotent:
 * running it twice changes nothing, and an episode whose time moved is updated in place (its row,
 * and so its notifications, stay one).
 *
 * It also reconciles: a future episode we hold that AniList no longer lists inside the window (it
 * was cancelled, or pushed past the window) is deleted, so the Schedule never shows a stale slot.
 * Only rows no fan-out has handled and no notification points at are removed, and nothing is
 * removed when the answer may have been cut short.
 */
export async function syncAiring(options: {
  readonly db: DbClient;
  readonly gateway: SourceGateway;
  readonly now: Date;
  readonly logger?: Logger;
}): Promise<AiringSyncResult> {
  const { db, gateway, now } = options;
  const watched = await db.$queryRaw<WatchedTitle[]>`
    SELECT DISTINCT t.id::text AS title_id, x.external_id
    FROM title t
    JOIN title_external_id x ON x.title_id = t.id AND x.source = 'anilist'
    JOIN library_entry e ON e.title_id = t.id AND e.status IN ('watching', 'planned') AND e.removed_at IS NULL
    JOIN "user" u ON u.id = e.user_id AND u.deleted_at IS NULL
    WHERE t.status IN ('releasing', 'not_yet_released', 'hiatus')
    ORDER BY x.external_id`;
  const titleByExternal = new Map(watched.map((row) => [row.external_id, row.title_id]));
  const from = new Date(now.getTime() - AIRING_LOOK_BACK_MS);
  const to = new Date(now.getTime() + AIRING_LOOK_AHEAD_MS);

  let created = 0;
  let rescheduled = 0;
  let removed = 0;
  const externalIds = [...titleByExternal.keys()];
  for (let start = 0; start < externalIds.length; start += CHUNK) {
    const asked = externalIds.slice(start, start + CHUNK);
    let episodes;
    try {
      episodes = (await gateway.getAiring(asked, from, to)).data;
    } catch (error) {
      if (!(error instanceof SourcesUnavailableError)) throw error;
      options.logger?.warn(
        { causes: error.causes.map((cause) => cause.kind) },
        'airing sync: the schedule could not be fetched',
      );
      return { titles: watched.length, created, rescheduled, removed, sourcesUnavailable: true };
    }
    const listed = new Set<string>();
    for (const episode of episodes) {
      const listedTitle = titleByExternal.get(episode.externalId);
      if (listedTitle !== undefined) listed.add(`${listedTitle}:${episode.episode}`);
      const titleId = titleByExternal.get(episode.externalId);
      if (titleId === undefined) continue;
      const existing = await db.airingEpisode.findUnique({
        where: { titleId_episodeNumber: { titleId, episodeNumber: episode.episode } },
        select: { airsAt: true, airedProcessedAt: true },
      });
      if (existing === null) {
        await db.airingEpisode.upsert({
          where: { titleId_episodeNumber: { titleId, episodeNumber: episode.episode } },
          create: {
            titleId,
            episodeNumber: episode.episode,
            airsAt: episode.airsAt,
            source: 'anilist',
          },
          update: {},
        });
        created += 1;
      } else if (
        // A handled row (the fan-out already told people it aired) keeps its time: moving it now
        // would make the Inbox say "aired <future time>".
        existing.airedProcessedAt === null &&
        existing.airsAt.getTime() !== episode.airsAt.getTime()
      ) {
        await db.airingEpisode.update({
          where: { titleId_episodeNumber: { titleId, episodeNumber: episode.episode } },
          data: { airsAt: episode.airsAt },
        });
        rescheduled += 1;
      }
    }

    // Reconcile: a future episode in the window that AniList did not list is gone. An answer as
    // long as the adapter's cap may have been cut off, so then nothing is judged missing.
    if (episodes.length < ADAPTER_SLOT_CAP) {
      const titleIds = asked.flatMap((id) => titleByExternal.get(id) ?? []);
      const held = await db.airingEpisode.findMany({
        where: {
          titleId: { in: titleIds },
          airsAt: { gt: now, lt: to },
          airedProcessedAt: null,
          notifications: { none: {} },
        },
        select: { id: true, titleId: true, episodeNumber: true },
      });
      const gone = held.filter((row) => !listed.has(`${row.titleId}:${row.episodeNumber}`));
      if (gone.length > 0) {
        await db.airingEpisode.deleteMany({
          where: {
            id: { in: gone.map((row) => row.id) },
            airedProcessedAt: null,
            notifications: { none: {} },
          },
        });
        removed += gone.length;
      }
    }
  }
  return { titles: watched.length, created, rescheduled, removed, sourcesUnavailable: false };
}

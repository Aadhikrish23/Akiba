/* eslint-disable @typescript-eslint/no-unsafe-member-access -- supertest response bodies are untyped JSON; this suite reads them field by field */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildCatalogTestApp,
  isAiringQuery,
  recordedAniList,
  type CatalogTestApp,
} from '../testing/catalog.js';
import { createTestDatabase, type TestDatabase } from '../testing/database.js';
import {
  fixture,
  fixtureResponse,
  jsonResponse,
  type RecordedRequest,
} from '../testing/sources.js';
import { syncAiring } from './airingSync.js';
import { FANOUT_MAX_AGE_MS, fanOutAiredEpisodes } from './inboxFanout.js';

/**
 * T23: the airing sync and the inbox fan-out (FR-NOTE-001, -002, -004, -005) on a real database.
 * The recorded AniList schedule has episode 8 of two shows: 195516 airs 2026-11-20T14:00Z and
 * 195604 airs 2026-11-21T14:00Z.
 */
const AIRS_A = new Date('2026-11-20T14:00:00.000Z');
const AIRS_B = new Date('2026-11-21T14:00:00.000Z');
const BEFORE = new Date('2026-11-19T09:00:00.000Z');
const AFTER_A = new Date('2026-11-20T15:00:00.000Z');
const AFTER_B = new Date('2026-11-21T15:00:00.000Z');

describe('airing sync and inbox fan-out (T23)', () => {
  let testDb: TestDatabase;
  let t: CatalogTestApp;

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });
  afterAll(async () => {
    await testDb.drop();
  });

  /** What the mock AniList answers to the Airing query (replaceable per test). */
  let schedule: (request: RecordedRequest) => Response;
  const recordedSchedule = (): Response => fixtureResponse(fixture('anilist', 'airing-next-week'));
  beforeEach(async () => {
    await testDb.reset();
    schedule = recordedSchedule;
    t = await buildCatalogTestApp({
      db: testDb.db.client,
      anilist: (request) => (isAiringQuery(request) ? schedule(request) : recordedAniList(request)),
    });
  });

  /** An AniList answer listing exactly these slots (`at` in ms). */
  const listing = (slots: { mediaId: number; episode: number; at: number }[]): Response =>
    jsonResponse(200, {
      data: {
        Page: {
          pageInfo: { currentPage: 1, hasNextPage: false },
          airingSchedules: slots.map((slot) => ({
            mediaId: slot.mediaId,
            episode: slot.episode,
            airingAt: Math.floor(slot.at / 1000),
          })),
        },
      },
    });
  const episodeNumbers = async (): Promise<number[]> =>
    (
      await sql().query<{ episode_number: number }>(
        'SELECT episode_number FROM airing_episode ORDER BY episode_number',
      )
    ).rows.map((row) => row.episode_number);

  const sql = () => testDb.sql;
  const scalar = async (text: string, values: unknown[] = []): Promise<number> =>
    Number(Object.values((await sql().query(text, values)).rows[0] as object)[0]);
  const airingRequests = () => t.anilist.requests.filter((r) => isAiringQuery(r));

  async function newTitle(anilistId: string | null, status = 'releasing'): Promise<string> {
    const id = (
      await sql().query<{ id: string }>(
        `INSERT INTO title (kind, status, title_romaji, episodes_total, fetched_at, detail_fetched_at)
         VALUES ('tv', $1::title_status, $2, 12, now(), now()) RETURNING id`,
        [status, `Show ${anilistId ?? 'none'}`],
      )
    ).rows[0]!.id;
    if (anilistId !== null) {
      await sql().query(
        `INSERT INTO title_external_id (title_id, source, external_id) VALUES ($1, 'anilist', $2)`,
        [id, anilistId],
      );
    }
    return id;
  }

  /** A signed-in user who has `titleId` on their shelf as Watching. */
  async function watcher(titleId: string | null, label = 'watcher') {
    const user = await t.signIn(label);
    let entryId: string | undefined;
    if (titleId !== null) {
      const added = await request(t.app)
        .post('/v1/library')
        .set('Authorization', user.auth)
        .send({ titleId, status: 'watching' });
      expect(added.status).toBe(201);
      entryId = added.body.data.id as string;
    }
    return { ...user, entryId };
  }
  const setGlobalAlerts = (auth: string, alertsEnabled: boolean) =>
    request(t.app).patch('/v1/me').set('Authorization', auth).send({ alertsEnabled });
  const setEntryAlerts = (auth: string, entryId: string, alertsEnabled: boolean | null) =>
    request(t.app)
      .patch(`/v1/library/${entryId}`)
      .set('Authorization', auth)
      .send({ alertsEnabled });

  const sync = (now: Date) =>
    syncAiring({ db: testDb.db.client, gateway: t.gateway, now, logger: t.logger });
  const fanOut = (now: Date) => fanOutAiredEpisodes({ db: testDb.db.client, now });
  const notificationsFor = async (userId: string): Promise<number> =>
    scalar('SELECT count(*) FROM notification WHERE user_id = $1', [userId]);

  describe('airing-sync', () => {
    it('asks only about titles somebody is following, and stores their episodes', async () => {
      const a = await newTitle('195516');
      const b = await newTitle('195604');
      await newTitle('21'); // on nobody's shelf: never asked about
      await watcher(a);
      await watcher(b, 'second');

      const result = await sync(BEFORE);
      expect(result).toMatchObject({
        titles: 2,
        created: 2,
        rescheduled: 0,
        sourcesUnavailable: false,
      });
      const asked = airingRequests();
      expect(asked).toHaveLength(1);
      expect([...(asked[0]!.body!['variables'] as { ids: number[] }).ids].sort()).toEqual([
        195516, 195604,
      ]);
      const rows = (
        await sql().query<{
          title_id: string;
          episode_number: number;
          airs_at: Date;
          source: string;
        }>(`SELECT title_id, episode_number, airs_at, source FROM airing_episode ORDER BY airs_at`)
      ).rows;
      expect(
        rows.map((row) => [
          row.title_id,
          row.episode_number,
          row.airs_at.toISOString(),
          row.source,
        ]),
      ).toEqual([
        [a, 8, AIRS_A.toISOString(), 'anilist'],
        [b, 8, AIRS_B.toISOString(), 'anilist'],
      ]);
    });

    it('is idempotent: a second run changes nothing', async () => {
      await watcher(await newTitle('195516'));
      expect((await sync(BEFORE)).created).toBe(1);
      const again = await sync(BEFORE);
      expect(again).toMatchObject({ created: 0, rescheduled: 0 });
      expect(await scalar('SELECT count(*) FROM airing_episode')).toBe(1);
    });

    it('moves an episode whose time changed, keeping its row', async () => {
      await watcher(await newTitle('195516'));
      await sync(BEFORE);
      const id = (await sql().query<{ id: string }>('SELECT id FROM airing_episode')).rows[0]!.id;
      schedule = () => {
        const moved = structuredClone(fixture('anilist', 'airing-next-week'));
        const page = (
          moved.response as { data: { Page: { airingSchedules: { airingAt: number }[] } } }
        ).data.Page;
        for (const slot of page.airingSchedules) slot.airingAt += 3600;
        return fixtureResponse(moved);
      };
      expect(await sync(BEFORE)).toMatchObject({ created: 0, rescheduled: 1 });
      const row = (
        await sql().query<{ id: string; airs_at: Date }>('SELECT id, airs_at FROM airing_episode')
      ).rows[0]!;
      expect(row.id).toBe(id);
      expect(row.airs_at.toISOString()).toBe(new Date(AIRS_A.getTime() + 3_600_000).toISOString());
    });

    it('syncs Planned titles as well as Watching ones (the Schedule shows both)', async () => {
      const planned = await newTitle('195516');
      const user = await t.signIn('planner');
      await request(t.app)
        .post('/v1/library')
        .set('Authorization', user.auth)
        .send({ titleId: planned, status: 'planned' });
      const watching = await newTitle('195604');
      await watcher(watching);

      expect(await sync(BEFORE)).toMatchObject({ titles: 2, created: 2 });
      const asked = airingRequests();
      expect(asked).toHaveLength(1);
      expect([...(asked[0]!.body!['variables'] as { ids: number[] }).ids].sort()).toEqual([
        195516, 195604,
      ]);
      expect(await episodeNumbers()).toEqual([8, 8]);
      // Planned only: the fan-out notifies nobody for it.
      await sync(BEFORE);
      await fanOut(AFTER_A);
      expect(await notificationsFor(user.userId)).toBe(0);
    });

    it('looks twelve weeks ahead, so the stored schedule reaches as far as AniList announces', async () => {
      await watcher(await newTitle('195516'));
      await sync(BEFORE);
      const variables = airingRequests()[0]!.body!['variables'] as { from: number; to: number };
      expect(variables.to - variables.from).toBe((12 * 7 + 1) * 86_400);
    });

    it('does not ask when nothing qualifies: not on the shelf as Watching or Planned, removed, deleted account, finished, no AniList ID', async () => {
      const completed = await newTitle('195516');
      const user = await t.signIn('completer');
      await request(t.app)
        .post('/v1/library')
        .set('Authorization', user.auth)
        .send({ titleId: completed, status: 'completed' });
      const removed = await newTitle('195604');
      const gone = await watcher(removed, 'remover');
      await request(t.app).delete(`/v1/library/${gone.entryId}`).set('Authorization', gone.auth);
      const finished = await newTitle('1', 'finished');
      await watcher(finished, 'finished');
      const noId = await newTitle(null);
      await watcher(noId, 'noid');
      const dead = await newTitle('2');
      const leaver = await watcher(dead, 'leaver');
      await sql().query('UPDATE "user" SET deleted_at = now() WHERE id = $1', [leaver.userId]);

      expect(await sync(BEFORE)).toMatchObject({ titles: 0, created: 0 });
      expect(airingRequests()).toHaveLength(0);
    });

    it('says so, and writes nothing, when AniList cannot be reached', async () => {
      await watcher(await newTitle('195516'));
      schedule = () => jsonResponse(503, {});
      const result = await sync(BEFORE);
      expect(result).toMatchObject({ sourcesUnavailable: true, created: 0 });
      expect(await scalar('SELECT count(*) FROM airing_episode')).toBe(0);
      // And the next run, with the source back, fills it in.
      schedule = recordedSchedule;
      expect((await sync(BEFORE)).created).toBe(1);
    });

    describe('reconcile: a future episode AniList no longer lists is removed', () => {
      const DAY = 86_400_000;
      const insertEpisode = async (titleId: string, episode: number, at: Date): Promise<string> =>
        (
          await sql().query<{ id: string }>(
            `INSERT INTO airing_episode (title_id, episode_number, airs_at, source)
             VALUES ($1, $2, $3, 'anilist') RETURNING id`,
            [titleId, episode, at],
          )
        ).rows[0]!.id;

      it('deletes upcoming rows that were moved out of the schedule or cancelled', async () => {
        const show = await newTitle('195516');
        await watcher(show);
        await insertEpisode(show, 9, new Date(AIRS_A.getTime() + 7 * DAY));
        await insertEpisode(show, 10, new Date(AIRS_A.getTime() + 14 * DAY));
        // AniList lists 8 and 9 (at a new time) but no longer 10.
        schedule = () =>
          listing([
            { mediaId: 195516, episode: 8, at: AIRS_A.getTime() },
            { mediaId: 195516, episode: 9, at: AIRS_A.getTime() + 8 * DAY },
          ]);
        const result = await sync(BEFORE);
        expect(result).toMatchObject({ created: 1, rescheduled: 1, removed: 1 });
        expect(await episodeNumbers()).toEqual([8, 9]);
        // Idempotent.
        expect(await sync(BEFORE)).toMatchObject({ created: 0, rescheduled: 0, removed: 0 });
      });

      it('deletes everything upcoming when AniList lists nothing for the title any more', async () => {
        const show = await newTitle('195516');
        await watcher(show);
        await sync(BEFORE);
        expect(await episodeNumbers()).toEqual([8]);
        schedule = () => listing([]);
        expect(await sync(BEFORE)).toMatchObject({ removed: 1 });
        expect(await episodeNumbers()).toEqual([]);
      });

      it('leaves alone what has aired, what was handled, and what a notification points at', async () => {
        const show = await newTitle('195516');
        const user = await watcher(show);
        await sync(BEFORE);
        await fanOut(AFTER_A); // episode 8 aired: handled, one notification
        const noted = await insertEpisode(show, 9, new Date(AFTER_A.getTime() + 7 * DAY));
        await sql().query(
          `INSERT INTO notification (user_id, kind, title_id, episode_id)
           VALUES ($1, 'episode_aired', $2, $3)`,
          [user.userId, show, noted],
        );
        const handled = await insertEpisode(show, 10, new Date(AFTER_A.getTime() + 14 * DAY));
        await sql().query('UPDATE airing_episode SET aired_processed_at = now() WHERE id = $1', [
          handled,
        ]);
        const plain = await insertEpisode(show, 11, new Date(AFTER_A.getTime() + 21 * DAY));
        schedule = () => listing([]);
        expect(await sync(AFTER_A)).toMatchObject({ removed: 1 });
        expect(await episodeNumbers()).toEqual([8, 9, 10]);
        expect(await scalar('SELECT count(*) FROM airing_episode WHERE id = $1', [plain])).toBe(0);
        expect(await notificationsFor(user.userId)).toBe(2);
      });

      it('does not judge rows past the look-ahead window, which AniList was not asked about', async () => {
        const show = await newTitle('195516');
        await watcher(show);
        await insertEpisode(show, 30, new Date(BEFORE.getTime() + 100 * DAY));
        schedule = () => listing([]);
        expect(await sync(BEFORE)).toMatchObject({ removed: 0 });
        expect(await episodeNumbers()).toEqual([30]);
      });

      it('touches only the titles it asked about', async () => {
        const followed = await newTitle('195516');
        await watcher(followed);
        const unfollowed = await newTitle('195604');
        await insertEpisode(unfollowed, 5, new Date(BEFORE.getTime() + 3 * DAY));
        schedule = () => listing([]);
        expect(await sync(BEFORE)).toMatchObject({ removed: 0 });
        expect(await episodeNumbers()).toEqual([5]);
      });

      it('removes nothing when AniList cannot be reached', async () => {
        const show = await newTitle('195516');
        await watcher(show);
        await sync(BEFORE);
        schedule = () => jsonResponse(503, {});
        expect(await sync(BEFORE)).toMatchObject({ sourcesUnavailable: true, removed: 0 });
        expect(await episodeNumbers()).toEqual([8]);
      });
    });

    describe('an episode the fan-out has handled keeps its time', () => {
      const DAY = 86_400_000;
      const airsAtOf = async (episode: number): Promise<string> =>
        (
          await sql().query<{ airs_at: Date }>(
            'SELECT airs_at FROM airing_episode WHERE episode_number = $1',
            [episode],
          )
        ).rows[0]!.airs_at.toISOString();

      it('is not moved when AniList reports a new time, while an unhandled one still is', async () => {
        const show = await newTitle('195516');
        const user = await watcher(show);
        await sync(BEFORE);
        await fanOut(AFTER_A); // episode 8 aired: handled, one notification
        expect(await notificationsFor(user.userId)).toBe(1);
        await sql().query(
          `INSERT INTO airing_episode (title_id, episode_number, airs_at, source)
           VALUES ($1, 9, $2, 'anilist')`,
          [show, new Date(AIRS_A.getTime() + 7 * DAY)],
        );
        // AniList now lists the handled episode 8 a week later, and episode 9 a day later.
        schedule = () =>
          listing([
            { mediaId: 195516, episode: 8, at: AIRS_A.getTime() + 7 * DAY },
            { mediaId: 195516, episode: 9, at: AIRS_A.getTime() + 8 * DAY },
          ]);
        expect(await sync(AFTER_A)).toMatchObject({ created: 0, rescheduled: 1, removed: 0 });
        expect(await airsAtOf(8)).toBe(AIRS_A.toISOString()); // handled: untouched
        expect(await airsAtOf(9)).toBe(new Date(AIRS_A.getTime() + 8 * DAY).toISOString());
        // And a second run changes nothing.
        expect(await sync(AFTER_A)).toMatchObject({ created: 0, rescheduled: 0, removed: 0 });
      });
    });
  });

  describe('inbox-fanout (FR-NOTE-001, FR-NOTE-002, FR-NOTE-004)', () => {
    it('notifies each user watching the title once an episode has aired, and nobody else', async () => {
      const a = await newTitle('195516');
      const b = await newTitle('195604');
      const watching = await watcher(a, 'one');
      const alsoWatching = await watcher(a, 'two');
      const otherShow = await watcher(b, 'three');
      const planner = await t.signIn('planner');
      await request(t.app)
        .post('/v1/library')
        .set('Authorization', planner.auth)
        .send({ titleId: a, status: 'planned' });
      const nothing = await watcher(null, 'empty');
      await sync(BEFORE);

      expect(await fanOut(BEFORE)).toEqual({ episodes: 0, notifications: 0, expired: 0 }); // not yet aired
      expect(await fanOut(AFTER_A)).toEqual({ episodes: 1, notifications: 2, expired: 0 });
      expect(await notificationsFor(watching.userId)).toBe(1);
      expect(await notificationsFor(alsoWatching.userId)).toBe(1);
      expect(await notificationsFor(otherShow.userId)).toBe(0); // their episode has not aired yet
      expect(await notificationsFor(planner.userId)).toBe(0); // only Watching counts
      expect(await notificationsFor(nothing.userId)).toBe(0);

      expect(await fanOut(AFTER_B)).toEqual({ episodes: 1, notifications: 1, expired: 0 });
      expect(await notificationsFor(otherShow.userId)).toBe(1);
    });

    it('is idempotent and never creates two for one user and episode', async () => {
      const a = await newTitle('195516');
      const user = await watcher(a);
      await sync(BEFORE);
      await fanOut(AFTER_A);
      expect(await fanOut(AFTER_A)).toEqual({ episodes: 0, notifications: 0, expired: 0 });
      expect(await notificationsFor(user.userId)).toBe(1);
      expect(
        await scalar('SELECT count(*) FROM airing_episode WHERE aired_processed_at IS NOT NULL'),
      ).toBe(1);
    });

    it('simultaneous runs handle each episode once and create each notification once', async () => {
      const a = await newTitle('195516');
      const b = await newTitle('195604');
      const users = [];
      for (let i = 0; i < 6; i += 1) users.push(await watcher(i % 2 === 0 ? a : b, `racer${i}`));
      await sync(BEFORE);
      const results = await Promise.all([1, 2, 3, 4].map(() => fanOut(AFTER_B)));
      expect(results.reduce((sum, r) => sum + r.episodes, 0)).toBe(2);
      expect(results.reduce((sum, r) => sum + r.notifications, 0)).toBe(6);
      expect(await scalar('SELECT count(*) FROM notification')).toBe(6);
      for (const user of users) expect(await notificationsFor(user.userId)).toBe(1);
    });

    it('respects alert settings: the entry’s own setting wins over the account’s', async () => {
      const a = await newTitle('195516');
      const defaults = await watcher(a, 'defaults'); // account on, entry unset → notified
      const accountOff = await watcher(a, 'accountoff');
      await setGlobalAlerts(accountOff.auth, false); // account off, entry unset → not notified
      const entryOff = await watcher(a, 'entryoff');
      await setEntryAlerts(entryOff.auth, entryOff.entryId!, false); // entry off → not notified
      const entryOn = await watcher(a, 'entryon');
      await setGlobalAlerts(entryOn.auth, false);
      await setEntryAlerts(entryOn.auth, entryOn.entryId!, true); // account off, entry on → notified
      await sync(BEFORE);
      await fanOut(AFTER_A);
      expect(await notificationsFor(defaults.userId)).toBe(1);
      expect(await notificationsFor(accountOff.userId)).toBe(0);
      expect(await notificationsFor(entryOff.userId)).toBe(0);
      expect(await notificationsFor(entryOn.userId)).toBe(1);
    });

    it('notifies only Watching entries: on hold, dropped and completed get nothing', async () => {
      const a = await newTitle('195516');
      const watching = await watcher(a, 'watching'); // keeps the episode on the schedule
      const others: { userId: string }[] = [];
      for (const status of ['on_hold', 'dropped', 'completed']) {
        const user = await t.signIn(status);
        const added = await request(t.app)
          .post('/v1/library')
          .set('Authorization', user.auth)
          .send({ titleId: a, status });
        expect(added.status).toBe(201);
        others.push(user);
      }
      await sync(BEFORE);
      expect(await fanOut(AFTER_A)).toEqual({ episodes: 1, notifications: 1, expired: 0 });
      expect(await notificationsFor(watching.userId)).toBe(1);
      for (const user of others) expect(await notificationsFor(user.userId)).toBe(0);
    });

    it('a far-ahead episode stays unhandled until its time passes, then notifies exactly once', async () => {
      const a = await newTitle('195516');
      const user = await watcher(a);
      const airs = BEFORE.getTime() + 10 * 86_400_000;
      schedule = () => listing([{ mediaId: 195516, episode: 8, at: airs }]);
      expect(await sync(BEFORE)).toMatchObject({ created: 1 });

      for (const now of [BEFORE, new Date(airs - 86_400_000), new Date(airs - 1)]) {
        expect(await fanOut(now)).toEqual({ episodes: 0, notifications: 0, expired: 0 });
      }
      expect(
        await scalar('SELECT count(*) FROM airing_episode WHERE aired_processed_at IS NOT NULL'),
      ).toBe(0);
      expect(await notificationsFor(user.userId)).toBe(0);

      const after = new Date(airs + 3_600_000);
      expect(await fanOut(after)).toEqual({ episodes: 1, notifications: 1, expired: 0 });
      expect(await fanOut(after)).toEqual({ episodes: 0, notifications: 0, expired: 0 });
      expect(await fanOut(new Date(airs + 2 * 3_600_000))).toMatchObject({ notifications: 0 });
      expect(await notificationsFor(user.userId)).toBe(1);
    });

    it('skips removed entries and accounts in their deletion grace period', async () => {
      const a = await newTitle('195516');
      const removed = await watcher(a, 'removed');
      await request(t.app)
        .delete(`/v1/library/${removed.entryId}`)
        .set('Authorization', removed.auth);
      const leaving = await watcher(a, 'leaving');
      await sql().query('UPDATE "user" SET deleted_at = now() WHERE id = $1', [leaving.userId]);
      const staying = await watcher(a, 'staying');
      await sync(BEFORE);
      expect(await fanOut(AFTER_A)).toMatchObject({ notifications: 1 });
      expect(await notificationsFor(staying.userId)).toBe(1);
      expect(await notificationsFor(removed.userId)).toBe(0);
      expect(await notificationsFor(leaving.userId)).toBe(0);
    });

    it('a deleted notification stays deleted; the next episode makes a new one', async () => {
      const a = await newTitle('195516');
      const user = await watcher(a);
      await sync(BEFORE);
      await fanOut(AFTER_A);
      await sql().query('DELETE FROM notification WHERE user_id = $1', [user.userId]);
      await fanOut(AFTER_A);
      expect(await notificationsFor(user.userId)).toBe(0);
      await sql().query(
        `INSERT INTO airing_episode (title_id, episode_number, airs_at, source) VALUES ($1, 9, $2, 'anilist')`,
        [a, new Date(AIRS_A.getTime() + 7 * 86_400_000)],
      );
      await fanOut(new Date(AFTER_A.getTime() + 7 * 86_400_000));
      expect(await notificationsFor(user.userId)).toBe(1);
    });

    it('an episode that aired too long ago is marked handled without telling anyone', async () => {
      const a = await newTitle('195516');
      const user = await watcher(a);
      await sync(BEFORE);
      const late = new Date(AIRS_A.getTime() + FANOUT_MAX_AGE_MS + 3_600_000);
      expect(await fanOut(late)).toEqual({ episodes: 1, notifications: 0, expired: 1 });
      expect(await notificationsFor(user.userId)).toBe(0);
      expect(await fanOut(late)).toMatchObject({ episodes: 0 }); // and not looked at again
    });

    it('is all or nothing: a failure part-way leaves no notifications and no handled episodes', async () => {
      const a = await newTitle('195516');
      const b = await newTitle('195604');
      await watcher(a, 'x');
      await watcher(b, 'y');
      await sync(BEFORE);
      await sql().query(`
        CREATE FUNCTION t23_fail() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.title_id = '${b}'::uuid THEN RAISE EXCEPTION 'injected failure'; END IF;
          RETURN NEW;
        END $$`);
      await sql().query(
        `CREATE TRIGGER t23_fail BEFORE INSERT ON notification FOR EACH ROW EXECUTE FUNCTION t23_fail()`,
      );
      await expect(fanOut(AFTER_B)).rejects.toThrow();
      expect(await scalar('SELECT count(*) FROM notification')).toBe(0);
      expect(
        await scalar('SELECT count(*) FROM airing_episode WHERE aired_processed_at IS NOT NULL'),
      ).toBe(0);
      await sql().query('DROP TRIGGER t23_fail ON notification');
      expect(await fanOut(AFTER_B)).toMatchObject({ episodes: 2, notifications: 2 });
      await sql().query('DROP FUNCTION t23_fail()');
    });

    it('FR-NOTE-005: sends no email and calls no source', async () => {
      const a = await newTitle('195516');
      await watcher(a);
      await t.settle();
      const sent = t.emails.sent.length;
      const asked = t.anilist.requests.length;
      await sync(BEFORE);
      const afterSync = t.anilist.requests.length;
      await fanOut(AFTER_A);
      await t.settle();
      expect(t.emails.sent.length).toBe(sent);
      expect(t.anilist.requests.length).toBe(afterSync); // the fan-out itself asked nobody
      expect(afterSync).toBeGreaterThan(asked);
    });
  });
});

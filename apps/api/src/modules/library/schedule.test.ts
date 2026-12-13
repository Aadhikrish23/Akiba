/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- supertest response bodies are untyped JSON; this suite reads them field by field */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildCatalogTestApp, type CatalogTestApp } from '../../testing/catalog.js';
import { createTestDatabase, type TestDatabase } from '../../testing/database.js';

const DAY = 86_400_000;
interface Slot {
  title: { titleRomaji: string };
  episode: number;
  airsAt: string;
}
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The week of the shows you follow (`GET /library/schedule`): the air times the source announced
 * (nothing is projected past them), the shows on a break, the viewer's own watched state, and
 * nobody else's data.
 */
describe('library schedule API', () => {
  let testDb: TestDatabase;
  let t: CatalogTestApp;
  let auth: string;

  // The library module runs on the real clock, so the week is built from it: today 00:00 UTC.
  const NOW = Date.now();
  const WEEK_START = NOW - (NOW % DAY);

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.reset();
    t = await buildCatalogTestApp({ db: testDb.db.client });
    ({ auth } = await t.signIn());
  });

  const sql = () => testDb.sql;
  const newTitle = async (
    romaji: string,
    options: { status?: string; episodes?: number | null } = {},
  ): Promise<string> =>
    (
      await sql().query<{ id: string }>(
        `INSERT INTO title (kind, status, title_romaji, episodes_total, fetched_at, detail_fetched_at)
         VALUES ('tv', $1::title_status, $2, $3, now(), now()) RETURNING id`,
        [
          options.status ?? 'releasing',
          romaji,
          options.episodes === undefined ? 12 : options.episodes,
        ],
      )
    ).rows[0]!.id;
  const airs = async (titleId: string, episode: number, at: number): Promise<void> => {
    await sql().query(
      `INSERT INTO airing_episode (title_id, episode_number, airs_at, source) VALUES ($1, $2, $3, 'anilist')`,
      [titleId, episode, iso(at)],
    );
  };
  const add = (titleId: string, status = 'watching', as = auth) =>
    request(t.app).post('/v1/library').set('Authorization', as).send({ titleId, status });
  const schedule = (from: number, to: number, as = auth) =>
    t.get(
      `/library/schedule?from=${encodeURIComponent(iso(from))}&to=${encodeURIComponent(iso(to))}`,
      as,
    );

  it('lists announced episodes of watched and planned titles inside the window, in time order', async () => {
    const kusuriya = await newTitle('Kusuriya');
    const hotaru = await newTitle('Hotaru');
    const early = await newTitle('Early bird');
    await add(kusuriya, 'watching');
    await add(hotaru, 'planned');
    await add(early, 'watching');
    await airs(kusuriya, 8, WEEK_START + 1 * DAY + 13 * 3_600_000);
    await airs(hotaru, 8, WEEK_START + 2 * DAY + 14 * 3_600_000);
    await airs(early, 3, WEEK_START + 3_600_000);

    const response = await schedule(WEEK_START, WEEK_START + 7 * DAY);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body.data.map((slot: Slot) => [slot.title.titleRomaji, slot.episode])).toEqual([
      ['Early bird', 3],
      ['Kusuriya', 8],
      ['Hotaru', 8],
    ]);
    expect(response.body.data[2]).toMatchObject({ entryStatus: 'planned' });
  });

  it('leaves out titles that are not on the shelf as Watching or Planned', async () => {
    const done = await newTitle('Finished', { status: 'finished' });
    const dropped = await newTitle('Dropped');
    const stranger = await newTitle('Not mine');
    await add(done, 'completed');
    await add(dropped, 'dropped');
    await airs(done, 1, WEEK_START + DAY);
    await airs(dropped, 1, WEEK_START + DAY);
    await airs(stranger, 1, WEEK_START + DAY);
    const response = await schedule(WEEK_START, WEEK_START + 7 * DAY);
    expect(response.body.data).toEqual([]);
  });

  it('marks what you have already watched in the current run', async () => {
    const show = await newTitle('Show');
    const entry = (await add(show)).body.data.id;
    await airs(show, 3, WEEK_START + DAY);
    // Set directly: the progress route would refuse an episode that has not aired yet.
    await sql().query('UPDATE library_entry SET progress = 3 WHERE id = $1', [entry]);
    const response = await schedule(WEEK_START, WEEK_START + 7 * DAY);
    expect(response.body.data[0]).toMatchObject({ episode: 3, watched: true, progress: 3 });
  });

  it('shows only the episodes the source announced: no weekly run is carried forward', async () => {
    const show = await newTitle('Weekly', { episodes: 11 });
    await add(show);
    // The latest announced episode airs this Tuesday; nothing is recorded after it.
    await airs(show, 8, WEEK_START + 1 * DAY + 13 * 3_600_000);
    const here = await schedule(WEEK_START, WEEK_START + 7 * DAY);
    expect(here.body.data.map((slot: Slot) => slot.episode)).toEqual([8]);
    expect(here.body.data[0]).not.toHaveProperty('projected');
    for (const weeks of [1, 2, 3]) {
      const later = await schedule(
        WEEK_START + weeks * 7 * DAY,
        WEEK_START + (weeks + 1) * 7 * DAY,
      );
      expect(later.body.data).toEqual([]);
    }
  });

  it('serves a whole month grid in one request (six weeks), with only the stored weeks', async () => {
    const show = await newTitle('Month', { episodes: null });
    await add(show);
    for (const week of [0, 1, 2]) {
      await airs(show, 8 + week, WEEK_START + (week * 7 + 1) * DAY + 13 * 3_600_000);
    }
    const response = await schedule(WEEK_START, WEEK_START + 42 * DAY + 6 * 3_600_000);
    expect(response.status).toBe(200);
    expect(response.body.data.map((slot: Slot) => slot.episode)).toEqual([8, 9, 10]);
  });

  it('gives no slots across a break: weekly episodes, a gap, then the resumption', async () => {
    const show = await newTitle('One Piece-like', { episodes: null });
    await add(show);
    // Four weekly episodes, a 14-week break, then the run resumes (all stored by the sync).
    for (let week = 0; week < 4; week += 1) {
      await airs(show, 1176 + week, WEEK_START + (week * 7 + 6) * DAY + 3_600_000);
    }
    const resumes = WEEK_START + (3 * 7 + 6 + 98) * DAY + 3_600_000;
    await airs(show, 1180, resumes);
    await airs(show, 1181, resumes + 7 * DAY);

    const during = await schedule(WEEK_START + 4 * 7 * DAY, WEEK_START + 10 * 7 * DAY);
    expect(during.body.data).toEqual([]);
    const gap = await schedule(WEEK_START, WEEK_START + 42 * DAY);
    expect(gap.body.data.map((slot: Slot) => slot.episode)).toEqual([1176, 1177, 1178, 1179]);
    const after = await schedule(resumes - DAY, resumes + 10 * DAY);
    expect(after.body.data.map((slot: Slot) => slot.episode)).toEqual([1180, 1181]);
  });

  it('a long-runner with an unknown total has no slots beyond its last stored row', async () => {
    const show = await newTitle('Endless', { episodes: null });
    await add(show);
    await airs(show, 8, WEEK_START + 1 * DAY + 13 * 3_600_000);
    for (const from of [
      WEEK_START + 7 * DAY,
      WEEK_START + 20 * 7 * DAY,
      WEEK_START + 160 * 7 * DAY,
    ]) {
      expect((await schedule(from, from + 7 * DAY)).body.data).toEqual([]);
    }
  });

  it('shows the past from what the source recorded, and invents nothing after the newest record', async () => {
    const show = await newTitle('Recorded');
    await add(show);
    await airs(show, 4, WEEK_START - 20 * DAY);
    await airs(show, 5, WEEK_START - 13 * DAY);
    const response = await schedule(WEEK_START - 28 * DAY, WEEK_START);
    expect(response.body.data.map((slot: Slot) => slot.episode)).toEqual([4, 5]);
    const before = await schedule(WEEK_START - 42 * DAY, WEEK_START - 28 * DAY);
    expect(before.body.data).toEqual([]);
  });

  describe('on a break', () => {
    const onBreak = async (as = auth): Promise<string[]> => {
      const shows = (await schedule(WEEK_START, WEEK_START + 7 * DAY, as)).body.onBreak as {
        title: { titleRomaji: string };
      }[];
      return shows.map((show) => show.title.titleRomaji);
    };

    it('lists releasing shows of yours with no upcoming episode on record, whatever the window', async () => {
      const quiet = await newTitle('Quiet');
      const unknown = await newTitle('Never scheduled');
      const planned = await newTitle('Planned break');
      const airing = await newTitle('Still airing');
      await add(quiet);
      await add(unknown);
      await add(planned, 'planned');
      await add(airing);
      await airs(quiet, 5, Date.now() - 12 * DAY);
      await airs(planned, 3, Date.now() - 10 * DAY);
      await airs(airing, 9, Date.now() + 2 * DAY);
      expect(await onBreak()).toEqual(['Never scheduled', 'Planned break', 'Quiet']);
    });

    it('a show whose newest episode aired within the last week is between episodes, not on a break', async () => {
      const justAired = await newTitle('Just aired');
      const lastWeek = await newTitle('Last week');
      const longGone = await newTitle('Long gone');
      await add(justAired);
      await add(lastWeek);
      await add(longGone);
      await airs(justAired, 24, Date.now() - 2 * 3_600_000);
      await airs(lastWeek, 7, Date.now() - 6 * DAY);
      await airs(longGone, 7, Date.now() - 9 * DAY);
      expect(await onBreak()).toEqual(['Long gone']);
    });

    it('leaves out finished shows, shows whose last episode is on record, other shelves, and other users', async () => {
      const done = await newTitle('Finished', { status: 'finished' });
      const ending = await newTitle('Ending', { episodes: 12 });
      const completed = await newTitle('Completed');
      const mine = await newTitle('Mine');
      await add(done);
      await add(ending);
      await add(completed, 'completed');
      await add(mine);
      await airs(ending, 12, Date.now() - DAY);
      expect(await onBreak()).toEqual(['Mine']);
      const other = await t.signIn('stranger');
      expect(await onBreak(other.auth)).toEqual([]);
    });
  });

  it('leaves out a future row at or below what has already aired (a stale announcement)', async () => {
    const show = await newTitle('Stale');
    await add(show);
    await airs(show, 1183, Date.now() - 2 * DAY);
    await airs(show, 1181, Date.now() + 2 * DAY);
    await airs(show, 1184, Date.now() + 5 * DAY);
    const body = (await schedule(WEEK_START - 7 * DAY, WEEK_START + 14 * DAY)).body;
    expect((body.data as { episode: number }[]).map((slot) => slot.episode)).toEqual([1183, 1184]);
  });

  it('is private: another user sees none of it', async () => {
    const show = await newTitle('Mine');
    await add(show);
    await airs(show, 8, WEEK_START + DAY);
    const other = await t.signIn('other');
    expect((await schedule(WEEK_START, WEEK_START + 7 * DAY, other.auth)).body.data).toEqual([]);
    expect((await schedule(WEEK_START, WEEK_START + 7 * DAY)).body.data).toHaveLength(1);
  });

  it('refuses a missing, backwards or too long window, and anonymous callers', async () => {
    expect((await t.get('/library/schedule', auth)).status).toBe(422);
    expect((await schedule(WEEK_START + DAY, WEEK_START)).status).toBe(422);
    expect((await schedule(WEEK_START, WEEK_START + 44 * DAY)).status).toBe(422);
    expect((await request(t.app).get('/v1/library/schedule')).status).toBe(401);
  });
});

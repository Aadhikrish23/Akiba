/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- supertest response bodies are untyped JSON; this suite reads them field by field */
import { gzipSync } from 'node:zlib';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, type ImportJob } from '@akiba/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildCatalogTestApp, recordedJikan, type CatalogTestApp } from '../../testing/catalog.js';
import { createTestDatabase, pgFailure, type TestDatabase } from '../../testing/database.js';
import {
  fixture,
  fixtureResponse,
  jsonResponse,
  type RecordedRequest,
} from '../../testing/sources.js';

/**
 * The library import end to end, on a real database: preview, commit with each conflict policy,
 * the background lookup, round trips of Akiba's own export, MyAnimeList files, and the ways a
 * file or a caller can misbehave.
 */
describe('library import', () => {
  let testDb: TestDatabase;
  let t: CatalogTestApp;
  let user: { userId: string; auth: string };

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.reset();
    t = await buildCatalogTestApp({ db: testDb.db.client });
    user = await t.signIn('importer');
  });

  const sql = () => testDb.sql;
  const rows = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await sql().query(text, values)).rows as T[];
  const scalar = async (text: string, values: unknown[] = []): Promise<number> =>
    Number(Object.values((await sql().query(text, values)).rows[0] as object)[0]);

  const newTitle = async (
    name: string,
    ids: { anilist?: string; mal?: string; kitsu?: string },
    options: { episodes?: number | null; adult?: boolean } = {},
  ): Promise<string> => {
    const id = (
      await sql().query<{ id: string }>(
        `INSERT INTO title (kind, status, title_romaji, episodes_total, is_adult, fetched_at, detail_fetched_at)
         VALUES ('tv', 'finished', $1, $2, $3, now(), now()) RETURNING id`,
        [name, options.episodes === undefined ? 12 : options.episodes, options.adult ?? false],
      )
    ).rows[0]!.id;
    for (const [source, externalId] of Object.entries(ids)) {
      await sql().query(
        `INSERT INTO title_external_id (title_id, source, external_id) VALUES ($1, $2::external_source, $3)`,
        [id, source, externalId],
      );
    }
    return id;
  };

  const post = (
    path: string,
    body: Buffer | string,
    as = user.auth,
    type = 'application/octet-stream',
  ) =>
    request(t.app)
      .post(`/v1${path}`)
      .set('Authorization', as)
      .set('Content-Type', type)
      // superagent would JSON-encode a Buffer sent as application/json, so that type gets the string.
      .send(
        typeof body === 'string' && type !== 'application/json' ? Buffer.from(body, 'utf8') : body,
      );
  const get = (path: string, as = user.auth) => t.get(path, as);
  const preview = (body: Buffer | string, source = 'myanimelist', as = user.auth) =>
    post(`/me/import/preview?source=${source}`, body, as);
  const start = (
    body: Buffer | string,
    source = 'myanimelist',
    policy = 'keep_mine',
    as = user.auth,
  ) => post(`/me/import?source=${source}&policy=${policy}`, body, as);
  const jobOf = async (id: string, as = user.auth): Promise<ImportJob> => {
    const response = await get(`/me/import/${id}`, as);
    expect(response.status).toBe(200);
    return response.body.data as ImportJob;
  };

  // ── Files ──────────────────────────────────────────────────────────────────────

  const malEntry = (fields: Record<string, string | number>): string =>
    `<anime>${Object.entries(fields)
      .map(([key, value]) => `<${key}>${value}</${key}>`)
      .join('')}</anime>`;
  const mal = (...entries: string[]): string =>
    `<?xml version="1.0" encoding="UTF-8" ?><myanimelist><myinfo><user_export_type>1</user_export_type></myinfo>${entries.join('')}</myanimelist>`;
  const watched = (
    malId: number,
    status: string,
    extra: Record<string, string | number> = {},
  ): string =>
    malEntry({
      series_animedb_id: malId,
      series_title: `Show ${malId}`,
      my_watched_episodes: 12,
      my_start_date: '0000-00-00',
      my_finish_date: '0000-00-00',
      my_score: 0,
      my_status: status,
      ...extra,
    });

  /** AniList media in the shape the batch query returns. */
  const media = (id: number, idMal: number | null, extra: Record<string, unknown> = {}) => ({
    id,
    idMal,
    title: { romaji: `Romaji ${id}`, english: `English ${id}`, native: null },
    synonyms: [],
    description: null,
    coverImage: null,
    bannerImage: null,
    format: 'TV',
    status: 'FINISHED',
    episodes: 12,
    season: 'FALL',
    seasonYear: 2013,
    startDate: { year: 2013, month: 10, day: 1 },
    endDate: { year: 2013, month: 12, day: 24 },
    isAdult: false,
    genres: ['Action'],
    ...extra,
  });
  /** AniList answering `MediaBatch` from a fixed list. */
  const batchOf =
    (...known: ReturnType<typeof media>[]) =>
    (req: RecordedRequest): Response => {
      const variables = (req.body?.['variables'] ?? {}) as { ids?: number[]; idMals?: number[] };
      const found = known.filter(
        (item) =>
          (variables.ids ?? []).includes(item.id) ||
          (item.idMal !== null && (variables.idMals ?? []).includes(item.idMal)),
      );
      return jsonResponse(200, {
        data: { Page: { pageInfo: { currentPage: 1, hasNextPage: false }, media: found } },
      });
    };
  const batchRequests = () =>
    t.anilist.requests.filter((req) =>
      String((req.body?.['query'] as string | undefined) ?? '').includes('query MediaBatch'),
    );
  const entryOf = async (titleId: string, userId = user.userId) =>
    (
      await rows<{
        id: string;
        status: string;
        progress: number;
        rating: number | null;
        notes: string | null;
        review: string | null;
        is_favorite: boolean;
        started_at: Date | null;
        completed_at: Date | null;
        updated_at: Date;
        removed_at: Date | null;
      }>(`SELECT * FROM library_entry WHERE user_id = $1 AND title_id = $2`, [userId, titleId])
    )[0];
  const eventCount = (userId = user.userId) =>
    scalar(`SELECT count(*) FROM event WHERE user_id = $1`, [userId]);
  const add = async (titleId: string, status: string, as = user.auth) => {
    const response = await request(t.app)
      .post('/v1/library')
      .set('Authorization', as)
      .send({ titleId, status });
    expect(response.status).toBe(201);
    return response.body.data.id as string;
  };

  // ── Preview ──────────────────────────────────────────────────────────────────────

  describe('preview', () => {
    it('counts by matching locally: no network, nothing written', async () => {
      const known = await newTitle('Known', { mal: '100' });
      const have = await newTitle('Have', { mal: '200' });
      await add(have, 'watching');
      const file = mal(
        watched(100, 'Completed'),
        watched(200, 'Watching'),
        watched(300, 'Plan to Watch'),
        malEntry({ series_title: 'No id', my_status: 2 }),
      );
      const before = await eventCount();

      const response = await preview(file);
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        source: 'myanimelist',
        format: 'myanimelist_xml',
        counts: { total: 4, willAdd: 2, toLookUp: 1, alreadyHave: 1, notFound: 1 },
        problems: [{ position: 4, name: 'No id', reason: 'No MyAnimeList ID.' }],
      });
      // Nothing was asked of the sources and nothing was stored.
      expect(t.anilist.requests).toHaveLength(0);
      expect(t.jikan.requests).toHaveLength(0);
      expect(await scalar('SELECT count(*) FROM import_job')).toBe(0);
      expect(await scalar('SELECT count(*) FROM library_entry')).toBe(1);
      expect(await eventCount()).toBe(before);
      expect(await entryOf(known)).toBeUndefined();
    });

    it('says how many titles each conflict choice would change', async () => {
      const a = await newTitle('A', { mal: '1' });
      const b = await newTitle('B', { mal: '2' });
      const c = await newTitle('C', { mal: '3' });
      for (const id of [a, b, c]) await add(id, 'watching');
      await sql().query(`UPDATE library_entry SET updated_at = '2020-06-01T00:00:00Z'`);
      const file = mal(
        // newer than the entry, different
        watched(1, 'Completed', { my_last_updated: '2021-01-01 00:00:00' }),
        // older than the entry, different
        watched(2, 'Completed', { my_last_updated: '2019-01-01 00:00:00' }),
        // no change date, different
        watched(3, 'Completed'),
      );
      const response = await preview(file);
      expect(response.body.data.counts).toMatchObject({ alreadyHave: 3, willAdd: 0 });
      expect(response.body.data.wouldChange).toEqual({
        keep_mine: 0,
        newer_wins: 1,
        overwrite: 3,
      });
    });

    it('warns about AniList scores', async () => {
      const response = await preview(mal(watched(1, 'Completed', { my_score: 85 })), 'anilist');
      expect(response.status).toBe(200);
      expect(response.body.data.warnings[0]).toMatch(/AniList scores follow the scoring system/);
      expect(response.body.data.warnings.join(' ')).toMatch(/1 score is not on a 1 to 10 scale/);
    });

    it('does not count an adult title for someone who has adult titles off', async () => {
      await newTitle('Adult', { mal: '9' }, { adult: true });
      const response = await preview(mal(watched(9, 'Completed')));
      expect(response.body.data.counts).toMatchObject({ willAdd: 0, notFound: 1 });
      expect(response.body.data.problems[0].reason).toMatch(/Adult-rated/);
    });
  });

  // ── Committing a MyAnimeList file ────────────────────────────────────────────────

  describe('MyAnimeList file', () => {
    it('adds matched titles with their real dates, scores and notes, and writes dated events', async () => {
      const one = await newTitle('One', { anilist: '1', mal: '100' }, { episodes: 12 });
      const two = await newTitle('Two', { mal: '200' }, { episodes: 24 });
      const three = await newTitle('Three', { mal: '300' });
      const response = await start(
        mal(
          watched(100, 'Completed', {
            my_start_date: '2013-04-07',
            my_finish_date: '2013-09-29',
            my_score: 9,
            my_comments: '<![CDATA[great, =really]]>',
            my_last_updated: '2020-05-12 14:03:11',
          }),
          watched(200, 'Watching', { my_watched_episodes: 5, my_start_date: '2020-01-02' }),
          watched(300, 'Plan to Watch', { my_watched_episodes: 0 }),
        ),
      );
      expect(response.status).toBe(202);
      expect(response.body.data).toMatchObject({
        source: 'myanimelist',
        policy: 'keep_mine',
        status: 'done',
        total: 3,
        added: 3,
        updated: 0,
        skipped: 0,
        notFound: 0,
        failed: 0,
        pending: 0,
      });

      expect(await entryOf(one)).toMatchObject({
        status: 'completed',
        progress: 12,
        rating: 9,
        notes: 'great, =really',
        started_at: new Date('2013-04-07T00:00:00Z'),
        completed_at: new Date('2013-09-29T00:00:00Z'),
        updated_at: new Date('2020-05-12T14:03:11Z'),
      });
      expect(await entryOf(two)).toMatchObject({
        status: 'watching',
        progress: 5,
        rating: null,
        started_at: new Date('2020-01-02T00:00:00Z'),
        completed_at: null,
      });
      expect(await entryOf(three)).toMatchObject({
        status: 'planned',
        progress: 0,
        started_at: null,
      });

      // One viewing, closed for the completed title and open for the one being watched.
      const runs = await rows<{ title_id: string; finished_at: Date | null; started_at: Date }>(
        `SELECT e.title_id, r.started_at, r.finished_at FROM viewing_run r
         JOIN library_entry e ON e.id = r.entry_id WHERE e.user_id = $1`,
        [user.userId],
      );
      const byTitle = new Map(runs.map((run) => [run.title_id, run]));
      expect(byTitle.get(one)).toMatchObject({
        started_at: new Date('2013-04-07T00:00:00Z'),
        finished_at: new Date('2013-09-29T00:00:00Z'),
      });
      expect(byTitle.get(two)?.finished_at).toBeNull();

      // The events carry the dates they belong to.
      const events = await rows<{ type: string; occurred_at: Date }>(
        `SELECT type, occurred_at FROM event WHERE user_id = $1 AND title_id = $2 ORDER BY seq`,
        [user.userId, one],
      );
      expect(events.map((event) => event.type)).toEqual([
        'entry_added',
        'run_started',
        'progress_changed',
        'run_completed',
        'rated',
      ]);
      expect(events[0]?.occurred_at).toEqual(new Date('2013-04-07T00:00:00Z'));
      expect(events[3]?.occurred_at).toEqual(new Date('2013-09-29T00:00:00Z'));

      // The library's own screens read it like any other entry.
      const library = await get('/library?status=completed');
      expect(library.body.data).toHaveLength(1);
      expect(library.body.data[0]).toMatchObject({
        progress: 12,
        rating: 9,
        completedAt: '2013-09-29T00:00:00.000Z',
      });
      const history = await get('/history');
      expect(history.status).toBe(200);
      expect(
        history.body.data.some((item: { type: string }) => item.type === 'run_completed'),
      ).toBe(true);
    });

    it('clamps progress to the episode count and fills a completed title with its total', async () => {
      const short = await newTitle('Short', { mal: '1' }, { episodes: 6 });
      const empty = await newTitle('Empty', { mal: '2' }, { episodes: 10 });
      await start(
        mal(
          watched(1, 'Watching', { my_watched_episodes: 99 }),
          watched(2, 'Completed', { my_watched_episodes: 0 }),
        ),
      );
      expect((await entryOf(short))?.progress).toBe(6);
      expect((await entryOf(empty))?.progress).toBe(10);
    });

    it('reads a gzip file the same way', async () => {
      const id = await newTitle('Zipped', { mal: '7' });
      const response = await start(gzipSync(Buffer.from(mal(watched(7, '2')), 'utf8')));
      expect(response.status).toBe(202);
      expect((await entryOf(id))?.status).toBe('completed');
    });

    it('keeps one entry per title when the file lists a title twice', async () => {
      const id = await newTitle('Twice', { mal: '5' });
      const response = await start(
        mal(watched(5, 'Completed', { my_score: 8 }), watched(5, 'Dropped', { my_score: 2 })),
      );
      expect(response.body.data).toMatchObject({ total: 2, added: 1, skipped: 1 });
      expect(await entryOf(id)).toMatchObject({ status: 'completed', rating: 8 });
    });

    it('refuses an adult title unless adult titles are on, and adds it after they are', async () => {
      const id = await newTitle('Adult', { mal: '9' }, { adult: true });
      const first = await start(mal(watched(9, 'Completed')));
      expect(first.body.data).toMatchObject({ added: 0, notFound: 1, status: 'done' });
      expect(await entryOf(id)).toBeUndefined();
      await request(t.app)
        .patch('/v1/me')
        .set('Authorization', user.auth)
        .send({ showAdult: true });
      const second = await start(mal(watched(9, 'Completed')));
      expect(second.body.data).toMatchObject({ added: 1, notFound: 0 });
    });
  });

  // ── Conflict policies ────────────────────────────────────────────────────────────

  describe('conflict policies', () => {
    /** Two titles already on the shelf, last changed in mid 2020. */
    const seed = async () => {
      const a = await newTitle('A', { mal: '1' }, { episodes: 12 });
      const b = await newTitle('B', { mal: '2' }, { episodes: 12 });
      const entryA = await add(a, 'watching');
      await request(t.app)
        .post(`/v1/library/${entryA}/progress`)
        .set('Authorization', user.auth)
        .send({ set: 3 });
      await request(t.app)
        .patch(`/v1/library/${entryA}`)
        .set('Authorization', user.auth)
        .send({ rating: 5, notes: 'mine' });
      await add(b, 'completed');
      await sql().query(`UPDATE library_entry SET updated_at = '2020-06-01T00:00:00Z'`);
      return { a, b };
    };
    const file = () =>
      mal(
        // newer than mine
        watched(1, 'Completed', { my_score: 9, my_last_updated: '2021-01-01 00:00:00' }),
        // older than mine
        watched(2, 'Watching', {
          my_watched_episodes: 4,
          my_score: 7,
          my_last_updated: '2019-01-01 00:00:00',
        }),
      );
    const openRuns = async (entryId: string) =>
      scalar(`SELECT count(*) FROM viewing_run WHERE entry_id = $1 AND finished_at IS NULL`, [
        entryId,
      ]);

    it('keep mine: nothing changes', async () => {
      const { a, b } = await seed();
      const events = await eventCount();
      const response = await start(file(), 'myanimelist', 'keep_mine');
      expect(response.body.data).toMatchObject({ added: 0, updated: 0, skipped: 2 });
      expect(await entryOf(a)).toMatchObject({ status: 'watching', progress: 3, rating: 5 });
      expect(await entryOf(b)).toMatchObject({ status: 'completed' });
      expect(await eventCount()).toBe(events);
    });

    it('newer change wins: only the title the file changed later is taken from the file', async () => {
      const { a, b } = await seed();
      const response = await start(file(), 'myanimelist', 'newer_wins');
      expect(response.body.data).toMatchObject({ added: 0, updated: 1, skipped: 1 });
      const entry = (await entryOf(a))!;
      expect(entry).toMatchObject({
        status: 'completed',
        progress: 12,
        rating: 9,
        notes: 'mine',
        updated_at: new Date('2021-01-01T00:00:00Z'),
      });
      expect(await entryOf(b)).toMatchObject({ status: 'completed' });
      // The change is in the history, and the viewing is closed.
      const types = await rows<{ type: string }>(
        `SELECT type FROM event WHERE user_id = $1 AND entry_id = $2 ORDER BY seq`,
        [user.userId, entry.id],
      );
      expect(types.map((row) => row.type)).toEqual(
        expect.arrayContaining(['status_changed', 'progress_changed', 'rated', 'run_completed']),
      );
      expect(await openRuns(entry.id)).toBe(0);
    });

    it('overwrite from file: both follow the file, and a missing score leaves mine alone', async () => {
      const { a, b } = await seed();
      await sql().query(`UPDATE library_entry SET rating = 6 WHERE title_id = $1`, [b]);
      const response = await start(
        mal(
          watched(1, 'Completed', { my_score: 9 }),
          watched(2, 'Watching', { my_watched_episodes: 4, my_score: 0 }),
        ),
        'myanimelist',
        'overwrite',
      );
      expect(response.body.data).toMatchObject({ updated: 2, skipped: 0 });
      expect(await entryOf(a)).toMatchObject({ status: 'completed', progress: 12, rating: 9 });
      // B was Completed here; the file says Watching: the viewing opens again, rating stays.
      const entryB = (await entryOf(b))!;
      expect(entryB).toMatchObject({ status: 'watching', progress: 4, rating: 6 });
      expect(await openRuns(entryB.id)).toBe(1);
    });

    it('importing the same file again changes nothing, under every policy', async () => {
      await seed();
      await start(file(), 'myanimelist', 'overwrite');
      for (const policy of ['overwrite', 'newer_wins', 'keep_mine']) {
        const events = await eventCount();
        const snapshot = await rows(`SELECT * FROM library_entry ORDER BY id`);
        const again = await start(file(), 'myanimelist', policy);
        expect(again.body.data, policy).toMatchObject({ added: 0, updated: 0, skipped: 2 });
        expect(await eventCount()).toBe(events);
        expect(await rows(`SELECT * FROM library_entry ORDER BY id`)).toEqual(snapshot);
      }
    });
  });

  // ── Removed titles ───────────────────────────────────────────────────────────────

  describe('a title that was removed', () => {
    it('comes back on its old entry with a new viewing, and the history stays', async () => {
      const id = await newTitle('Gone', { mal: '1' });
      const entry = await add(id, 'completed');
      await request(t.app).delete(`/v1/library/${entry}`).set('Authorization', user.auth);
      expect((await entryOf(id))?.removed_at).not.toBeNull();
      const eventsBefore = await eventCount();

      const file = mal(watched(1, 'Watching', { my_watched_episodes: 2 }));
      const response = await preview(file);
      expect(response.body.data.counts).toMatchObject({ willAdd: 1, alreadyHave: 0 });
      const commit = await start(file);
      expect(commit.body.data).toMatchObject({ added: 1 });

      expect(await entryOf(id)).toMatchObject({
        id: entry,
        status: 'watching',
        progress: 2,
        removed_at: null,
      });
      const runs = await rows<{ run_number: number }>(
        `SELECT run_number FROM viewing_run WHERE entry_id = $1 ORDER BY run_number`,
        [entry],
      );
      expect(runs.map((run) => run.run_number)).toEqual([1, 2]);
      expect(await eventCount()).toBeGreaterThan(eventsBefore);
      expect(
        await scalar(`SELECT count(*) FROM library_entry WHERE user_id = $1`, [user.userId]),
      ).toBe(1);
    });
  });

  // ── Titles Akiba has not seen: the background lookup ────────────────────────────

  describe('lookup of unknown titles', () => {
    /** Jikan knows the one title of its recorded fixture (MAL 16498) and 404s on any other. */
    const jikanKnowingFixture = (req: RecordedRequest): Response => {
      const id = /\/anime\/(\d+)\/full/.exec(new URL(req.url).pathname)?.[1];
      if (id === undefined) return recordedJikan(req);
      return id === '16498'
        ? fixtureResponse(fixture('jikan', 'detail-16498'))
        : jsonResponse(404, {});
    };

    it('queues them, then adds them in batches, with a report of what was not found', async () => {
      t.anilist.responder = batchOf(media(4000, 400), media(4100, 410));
      t.jikan.responder = jikanKnowingFixture;
      const response = await start(
        mal(
          watched(400, 'Completed', { my_finish_date: '2015-03-01', my_score: 8 }),
          watched(410, 'Watching', { my_watched_episodes: 3 }),
          watched(500, 'Completed', { series_title: 'Lost &amp; Found' }),
          watched(16498, 'Dropped', { my_watched_episodes: 4 }),
        ),
      );
      expect(response.status).toBe(202);
      expect(response.body.data).toMatchObject({
        status: 'running',
        total: 4,
        added: 0,
        pending: 4,
        finishedAt: null,
      });
      const id = response.body.data.id as string;

      const summary = await t.libraryImport.resolvePending();
      expect(summary).toMatchObject({ picked: 4, added: 3, notFound: 1, stopped: false });
      const done = await jobOf(id);
      expect(done).toMatchObject({
        status: 'done',
        added: 3,
        notFound: 1,
        pending: 0,
        failed: 0,
        skipped: 0,
      });
      expect(done.finishedAt).not.toBeNull();
      expect(
        done.added + done.updated + done.skipped + done.notFound + done.failed + done.pending,
      ).toBe(done.total);

      // One batched call for all the MyAnimeList IDs, not one per title.
      expect(batchRequests()).toHaveLength(1);
      expect(t.anilist.variables(0)).toMatchObject({ idMals: [400, 410, 500, 16498] });

      // The titles exist in the catalog with both IDs, and sit on the shelf with the file's dates.
      const created = await rows<{ title_id: string; anilist: string | null; mal: string | null }>(
        `SELECT * FROM (SELECT e.title_id,
                (SELECT external_id FROM title_external_id WHERE title_id = e.title_id AND source = 'anilist') AS anilist,
                (SELECT external_id FROM title_external_id WHERE title_id = e.title_id AND source = 'mal') AS mal
         FROM library_entry e WHERE e.user_id = $1) x ORDER BY x.mal::int`,
        [user.userId],
      );
      expect(created.map((row) => [row.anilist, row.mal])).toEqual([
        ['4000', '400'],
        ['4100', '410'],
        [null, '16498'],
      ]);
      expect(await entryOf(created[0]!.title_id)).toMatchObject({
        status: 'completed',
        progress: 12,
        rating: 8,
        completed_at: new Date('2015-03-01T00:00:00Z'),
      });
      expect(
        await scalar(
          `SELECT count(*) FROM title_genre tg JOIN title t ON t.id = tg.title_id WHERE t.title_romaji = 'Romaji 4000'`,
        ),
      ).toBe(1);

      // The not-found list, as a download.
      const report = await get(`/me/import/${id}/report.csv`);
      expect(report.status).toBe(200);
      expect(report.headers['content-type']).toMatch(/text\/csv/);
      expect(report.headers['content-disposition']).toMatch(/attachment/);
      expect(report.text).toBe(
        'position,title,anilist_id,mal_id,kitsu_id,result,reason\r\n' +
          '3,Lost & Found,,500,,not_found,Not found at AniList or MyAnimeList.\r\n',
      );
      // A second run has nothing to do.
      expect(await t.libraryImport.resolvePending()).toMatchObject({ picked: 0 });
    });

    it('lists the import while it runs, so a page that was closed can pick it up again', async () => {
      t.anilist.responder = batchOf(media(4000, 400));
      const started = await start(mal(watched(400, 'Completed')));
      const running = await get('/me/import');
      expect(running.body.data).toHaveLength(1);
      expect(running.body.data[0]).toMatchObject({
        id: started.body.data.id,
        status: 'running',
        pending: 1,
      });
      await t.libraryImport.resolvePending();
      expect((await get('/me/import')).body.data[0]).toMatchObject({ status: 'done', added: 1 });
    });

    it('allows one import at a time', async () => {
      t.anilist.responder = batchOf(media(4000, 400));
      const first = await start(mal(watched(400, 'Completed')));
      const second = await start(mal(watched(401, 'Completed')));
      expect(second.status).toBe(409);
      expect(second.body).toMatchObject({
        code: 'IMPORT_IN_PROGRESS',
        importId: first.body.data.id,
      });
      await t.libraryImport.resolvePending();
      expect((await start(mal(watched(401, 'Completed')))).status).toBe(202);
    });

    it('waits when AniList is down, and finishes the import on a later run', async () => {
      t.anilist.responder = () => jsonResponse(503, {});
      const started = await start(mal(watched(400, 'Completed'), watched(410, 'Completed')));
      const id = started.body.data.id as string;
      expect(await t.libraryImport.resolvePending()).toMatchObject({
        picked: 2,
        deferred: 2,
        stopped: true,
      });
      expect(await jobOf(id)).toMatchObject({ status: 'running', pending: 2, added: 0, failed: 0 });

      // Not tried again at once; after the pause it is, and now AniList answers.
      expect(await t.libraryImport.resolvePending()).toMatchObject({ picked: 0 });
      await sql().query(`UPDATE import_item SET last_attempt_at = now() - interval '1 hour'`);
      t.anilist.responder = batchOf(media(4000, 400), media(4100, 410));
      expect(await t.libraryImport.resolvePending()).toMatchObject({ added: 2, stopped: false });
      expect(await jobOf(id)).toMatchObject({ status: 'done', added: 2, pending: 0 });
    });

    it('gives up on a title the sources keep failing for, and says so in the report', async () => {
      t.anilist.responder = () => jsonResponse(503, {});
      const started = await start(mal(watched(400, 'Completed')));
      for (let run = 0; run < 8; run += 1) {
        await sql().query(`UPDATE import_item SET last_attempt_at = now() - interval '1 hour'`);
        await t.libraryImport.resolvePending();
      }
      // It ends with the titles that were not found, never waits forever.
      expect(await jobOf(started.body.data.id)).toMatchObject({
        status: 'done',
        notFound: 1,
        pending: 0,
      });
      const report = await get(`/me/import/${started.body.data.id}/report.csv`);
      expect(report.text).toMatch(/,not_found,/);
    });

    it('can be cancelled: what was not looked up yet is listed as not found', async () => {
      t.anilist.responder = () => jsonResponse(503, {});
      const started = await start(mal(watched(400, 'Completed'), watched(410, 'Completed')));
      const id = started.body.data.id as string;
      const cancelled = await post(`/me/import/${id}/cancel`, '');
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data).toMatchObject({
        status: 'done',
        pending: 0,
        notFound: 2,
        added: 0,
      });
      // A second cancel changes nothing.
      expect((await post(`/me/import/${id}/cancel`, '')).body.data).toMatchObject({ notFound: 2 });
      expect((await post('/me/import/not-an-id/cancel', '')).status).toBe(404);
    });

    it('finds a title another import created in the meantime, without asking the sources', async () => {
      t.anilist.responder = batchOf();
      const started = await start(mal(watched(600, 'Completed')));
      const id = await newTitle('Appeared', { mal: '600' });
      await t.libraryImport.resolvePending();
      expect(await jobOf(started.body.data.id)).toMatchObject({ status: 'done', added: 1 });
      expect((await entryOf(id))?.status).toBe('completed');
      expect(batchRequests()).toHaveLength(0);
    });

    it('looks up a title by its AniList ID when the file only has that', async () => {
      t.anilist.responder = batchOf(media(4000, 400));
      const csv = [
        'title_romaji,title_english,title_native,format,season_year,anilist_id,mal_id,status,progress,episodes_total,rating,favorite,started_at,completed_at,added_at,updated_at,notes,review',
        ',Four,,tv,2013,4000,,completed,12,12,8,true,,,,,,',
      ].join('\r\n');
      const started = await start(csv, 'akiba');
      await t.libraryImport.resolvePending();
      expect(await jobOf(started.body.data.id)).toMatchObject({ status: 'done', added: 1 });
      expect(t.anilist.variables(0)).toMatchObject({ ids: [4000] });
      expect(
        await scalar(`SELECT count(*) FROM library_entry WHERE is_favorite AND rating = 8`),
      ).toBe(1);
    });

    it('matches a MyAnimeList ID through the mapping dataset to a title stored under its AniList ID', async () => {
      const id = await newTitle('Mapped', { anilist: '77' });
      await sql().query(
        `INSERT INTO mapping_dataset_entry (anilist_id, mal_id) VALUES ('77', '7700')`,
      );
      const file = mal(watched(7700, 'Completed'));
      const response = await preview(file);
      expect(response.body.data.counts).toMatchObject({ willAdd: 1, toLookUp: 0 });
      await start(file);
      expect((await entryOf(id))?.status).toBe('completed');
      expect(t.anilist.requests).toHaveLength(0);
    });
  });

  // ── Akiba's own export ───────────────────────────────────────────────────────────

  describe('round trip of Akiba export', () => {
    /** A library with progress, ratings, a review, notes, a favourite, a rewatch and a removed title. */
    const buildLibrary = async () => {
      const a = await newTitle(
        'Alpha',
        { anilist: '11', mal: '111', kitsu: '1111' },
        { episodes: 12 },
      );
      const b = await newTitle(
        'Beta, the "second"',
        { anilist: '22', mal: '222' },
        { episodes: 24 },
      );
      const c = await newTitle('Gamma', { anilist: '33' }, { episodes: 6 });
      const gone = await newTitle('Delta', { anilist: '44', mal: '444' });
      const entryA = await add(a, 'completed');
      await request(t.app).patch(`/v1/library/${entryA}`).set('Authorization', user.auth).send({
        rating: 10,
        isFavorite: true,
        review: 'Loved it.\r\nSecond line, with a comma.',
        notes: '=SUM(1,1) and -dash',
      });
      // A rewatch: the finished run is kept and a new one starts.
      await request(t.app).post(`/v1/library/${entryA}/runs`).set('Authorization', user.auth);
      const entryB = await add(b, 'watching');
      await request(t.app)
        .post(`/v1/library/${entryB}/progress`)
        .set('Authorization', user.auth)
        .send({ set: 7 });
      await add(c, 'planned');
      const entryGone = await add(gone, 'dropped');
      await request(t.app).delete(`/v1/library/${entryGone}`).set('Authorization', user.auth);
      return { a, b, c, gone };
    };
    const exportOf = async (format: 'json' | 'csv') => {
      const response = await request(t.app)
        .post(`/v1/me/export?format=${format}`)
        .set('Authorization', user.auth);
      expect(response.status).toBe(200);
      return response.text;
    };
    const shelfOf = (userId: string) =>
      rows<Record<string, unknown>>(
        `SELECT t.title_romaji AS name, e.status, e.progress, e.rating, e.review, e.notes, e.is_favorite,
                e.started_at, e.completed_at, e.removed_at
         FROM library_entry e JOIN title t ON t.id = e.title_id
         WHERE e.user_id = $1 AND e.removed_at IS NULL ORDER BY t.title_romaji`,
        [userId],
      );
    const runsOf = (userId: string) =>
      rows(
        `SELECT t.title_romaji AS name, r.run_number, r.started_at, r.finished_at, r.rating, r.progress_at_end
         FROM viewing_run r JOIN library_entry e ON e.id = r.entry_id JOIN title t ON t.id = e.title_id
         WHERE e.user_id = $1 AND e.removed_at IS NULL ORDER BY t.title_romaji, r.run_number`,
        [userId],
      );

    it('JSON: a second account gets the same shelf, dates and viewings', async () => {
      const titles = await buildLibrary();
      const file = await exportOf('json');
      const other = await t.signIn('second');

      const response = await preview(file, 'akiba', other.auth);
      expect(response.body.data).toMatchObject({
        format: 'akiba_json',
        counts: { total: 3, willAdd: 3, toLookUp: 0, alreadyHave: 0, notFound: 0 },
      });
      expect(response.body.data.warnings.join(' ')).toMatch(/1 title was removed/);

      const commit = await start(file, 'akiba', 'keep_mine', other.auth);
      expect(commit.body.data).toMatchObject({ status: 'done', added: 3, source: 'akiba' });

      expect(await shelfOf(other.userId)).toEqual(await shelfOf(user.userId));
      const original = await runsOf(user.userId);
      expect(original.length).toBeGreaterThanOrEqual(4);
      expect(await runsOf(other.userId)).toEqual(original);
      // Nothing of the removed title came along, and the first account is untouched.
      expect(await entryOf(titles.gone, other.userId)).toBeUndefined();
      expect(
        await scalar(`SELECT count(*) FROM library_entry WHERE user_id = $1`, [user.userId]),
      ).toBe(4);
    });

    it('JSON: importing into the account it came from changes nothing', async () => {
      await buildLibrary();
      const file = await exportOf('json');
      const snapshot = await shelfOf(user.userId);
      const events = await eventCount();
      for (const policy of ['keep_mine', 'overwrite']) {
        const commit = await start(file, 'akiba', policy);
        expect(commit.body.data, policy).toMatchObject({ added: 0, updated: 0, skipped: 3 });
      }
      expect(await shelfOf(user.userId)).toEqual(snapshot);
      expect(await eventCount()).toBe(events);
    });

    it('CSV: formula-like cells, quotes and line breaks come back as they were', async () => {
      await buildLibrary();
      const file = await exportOf('csv');
      // The export protects the formula cell with an apostrophe.
      expect(file).toContain("'=SUM(1,1) and -dash");
      const other = await t.signIn('csv');

      const response = await preview(file, 'akiba', other.auth);
      expect(response.body.data).toMatchObject({
        format: 'akiba_csv',
        counts: { total: 3, willAdd: 3, alreadyHave: 0, notFound: 0 },
      });
      await start(file, 'akiba', 'keep_mine', other.auth);

      const shelf = await shelfOf(other.userId);
      expect(shelf.map((row) => row['name'])).toEqual(['Alpha', 'Beta, the "second"', 'Gamma']);
      // Alpha was started again after it was finished, so it is being watched.
      expect(shelf[0]).toMatchObject({
        status: 'watching',
        rating: 10,
        is_favorite: true,
        notes: '=SUM(1,1) and -dash',
        review: 'Loved it.\r\nSecond line, with a comma.',
      });
      expect(shelf[1]).toMatchObject({ status: 'watching', progress: 7 });
      // The dates survive the trip (the CSV has ISO strings).
      const original = await shelfOf(user.userId);
      expect(shelf[0]?.['completed_at']).toEqual(original[0]?.['completed_at']);
      expect(shelf[0]?.['started_at']).toEqual(original[0]?.['started_at']);
    });

    it('accepts the JSON file as application/json, past the usual body limit', async () => {
      await buildLibrary();
      const padded = JSON.stringify({
        ...(JSON.parse(await exportOf('json')) as object),
        padding: 'x'.repeat(200_000),
      });
      const response = await post(
        '/me/import/preview?source=akiba',
        padded,
        user.auth,
        'application/json',
      );
      expect(response.status).toBe(200);
      expect(response.body.data.counts.total).toBe(3);
    });
  });

  // ── Hostile and broken input, over HTTP ──────────────────────────────────────────

  describe('refusals', () => {
    const noWork = async () => {
      expect(await scalar('SELECT count(*) FROM import_job')).toBe(0);
      expect(await scalar('SELECT count(*) FROM library_entry')).toBe(0);
    };

    it('refuses an entity bomb and an XXE file with a clear 422 and does nothing', async () => {
      const bomb =
        '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><myanimelist><anime><series_animedb_id>1</series_animedb_id><my_status>2</my_status><series_title>&lol2;</series_title></anime></myanimelist>';
      const xxe =
        '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><myanimelist><anime><series_title>&e;</series_title></anime></myanimelist>';
      for (const body of [bomb, xxe]) {
        for (const send of [preview, start]) {
          const response = await send(body);
          expect(response.status).toBe(422);
          expect(response.body).toMatchObject({ code: 'IMPORT_FILE_INVALID' });
          expect(JSON.stringify(response.body)).not.toMatch(/passwd|lol2/);
        }
      }
      await noWork();
    });

    it('refuses a file over 5 MB, and a gzip file that unpacks to far more', async () => {
      const big = Buffer.alloc(IMPORT_MAX_BYTES + 1024, 32);
      const tooBig = await start(big);
      expect(tooBig.status).toBe(413);
      expect(tooBig.body).toMatchObject({ code: 'IMPORT_FILE_TOO_LARGE' });
      expect(tooBig.body.detail).toMatch(/5 MB/);
      const bomb = await preview(gzipSync(Buffer.alloc(60 * 1024 * 1024)));
      expect(bomb.status).toBe(413);
      expect(bomb.body).toMatchObject({ code: 'IMPORT_FILE_TOO_LARGE' });
      await noWork();
    });

    it('refuses more than 5,000 titles', async () => {
      const many = Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, index) =>
        malEntry({ series_animedb_id: index + 1, my_status: 2 }),
      );
      const response = await start(mal(...many));
      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        code: 'IMPORT_TOO_MANY_ROWS',
        limit: IMPORT_MAX_ROWS,
        found: IMPORT_MAX_ROWS + 1,
      });
      await noWork();
    });

    it('names the problem for an empty body, a wrong kind of file and bad parameters', async () => {
      expect((await post('/me/import/preview?source=akiba', Buffer.alloc(0))).status).toBe(400);
      const wrong = await preview('{"exportVersion":1,"entries":[]}', 'myanimelist');
      expect(wrong.status).toBe(422);
      expect(wrong.body.detail).toMatch(/XML file/);
      const manga = await preview(
        '<myanimelist><myinfo><user_export_type>2</user_export_type></myinfo><manga/></myanimelist>',
      );
      expect(manga.body.detail).toMatch(/manga/);
      expect((await post('/me/import/preview?source=kitsu', '{}')).status).toBe(422);
      expect((await post('/me/import?source=akiba&policy=burn', '{}')).status).toBe(422);
      expect((await post('/me/import?source=akiba&extra=1', '{}')).status).toBe(422);
      await noWork();
    });

    it('needs a signed-in user for every route', async () => {
      for (const [method, path] of [
        ['post', '/me/import/preview?source=akiba'],
        ['post', '/me/import?source=akiba'],
        ['get', '/me/import'],
        ['get', '/me/import/00000000-0000-4000-8000-000000000000'],
        ['get', '/me/import/00000000-0000-4000-8000-000000000000/report.csv'],
      ] as const) {
        expect((await request(t.app)[method](`/v1${path}`)).status, path).toBe(401);
      }
    });
  });

  // ── Ownership ────────────────────────────────────────────────────────────────────

  describe('ownership', () => {
    it('keeps an import, its report and its rows to the person who started it', async () => {
      t.anilist.responder = batchOf(media(4000, 400));
      const mine = await start(mal(watched(400, 'Completed'), watched(500, 'Completed')));
      const other = await t.signIn('other');
      const id = mine.body.data.id as string;
      await t.libraryImport.resolvePending();

      for (const path of [`/me/import/${id}`, `/me/import/${id}/report.csv`]) {
        const response = await get(path, other.auth);
        expect(response.status, path).toBe(404);
        expect(response.body.code).toBe('NOT_FOUND');
      }
      expect((await get('/me/import', other.auth)).body.data).toEqual([]);
      expect((await get('/me/import/not-a-uuid')).status).toBe(404);

      // Everything the job stored carries the importer's user, and the other shelf is untouched.
      expect(
        await scalar(`SELECT count(*) FROM import_item WHERE user_id <> $1`, [user.userId]),
      ).toBe(0);
      expect(
        await scalar(`SELECT count(*) FROM library_entry WHERE user_id = $1`, [other.userId]),
      ).toBe(0);
      expect(await scalar(`SELECT count(*) FROM event WHERE user_id = $1`, [other.userId])).toBe(0);
    });

    it('lets two people import the same unknown title, each onto their own shelf', async () => {
      t.anilist.responder = batchOf(media(4000, 400));
      const other = await t.signIn('twin');
      await start(mal(watched(400, 'Completed', { my_score: 9 })));
      await start(
        mal(watched(400, 'Watching', { my_score: 4 })),
        'myanimelist',
        'keep_mine',
        other.auth,
      );
      await t.libraryImport.resolvePending();
      const titles = await rows<{ id: string }>(`SELECT id FROM title`);
      expect(titles).toHaveLength(1);
      const id = titles[0]!.id;
      expect(await entryOf(id, user.userId)).toMatchObject({ status: 'completed', rating: 9 });
      expect(await entryOf(id, other.userId)).toMatchObject({ status: 'watching', rating: 4 });
    });

    it('is erased with the account', async () => {
      t.anilist.responder = batchOf(media(4000, 400));
      await start(mal(watched(400, 'Completed'), watched(500, 'Completed')));
      expect(await scalar('SELECT count(*) FROM import_item')).toBe(2);
      await sql().query(`BEGIN`);
      await sql().query(`SELECT set_config('akiba.event_maintenance', 'purge', true)`);
      await sql().query(`DELETE FROM "user" WHERE id = $1`, [user.userId]);
      await sql().query(`COMMIT`);
      expect(await scalar('SELECT count(*) FROM import_item')).toBe(0);
      expect(await scalar('SELECT count(*) FROM import_job')).toBe(0);
    });
  });

  // ── The tables ───────────────────────────────────────────────────────────────────

  describe('tables', () => {
    it('refuse negative counters and positions', async () => {
      const job = await start(mal(watched(1, 'Completed')));
      const id = job.body.data.id as string;
      expect(
        await pgFailure(() => sql().query(`UPDATE import_job SET failed = -1 WHERE id = $1`, [id])),
      ).toMatchObject({ code: '23514', constraint: 'import_job_counts_check' });
      expect(
        await pgFailure(() =>
          sql().query(`INSERT INTO import_item (job_id, user_id, position) VALUES ($1, $2, 0)`, [
            id,
            user.userId,
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'import_item_position_check' });
    });
  });
});

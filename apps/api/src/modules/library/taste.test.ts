/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- supertest response bodies are untyped JSON */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildCatalogTestApp, type CatalogTestApp } from '../../testing/catalog.js';
import { createTestDatabase, type TestDatabase } from '../../testing/database.js';

describe('GET /library/taste (Home: Your taste)', () => {
  let testDb: TestDatabase;
  let t: CatalogTestApp;
  let auth: string;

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

  /** A title with genres, a main studio and an episode length. */
  const title = async (
    name: string,
    genres: string[],
    studio: string | null = null,
    minutes: number | null = 24,
  ): Promise<string> => {
    const id = (
      await testDb.sql.query<{ id: string }>(
        `INSERT INTO title (kind, status, title_romaji, episodes_total, duration_min, fetched_at, detail_fetched_at)
         VALUES ('tv', 'finished', $1, 12, $2, now(), now()) RETURNING id`,
        [name, minutes],
      )
    ).rows[0]!.id;
    for (const genre of genres) {
      await testDb.sql.query(
        `WITH g AS (INSERT INTO genre (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id)
         INSERT INTO title_genre (title_id, genre_id) SELECT $2, id FROM g`,
        [genre, id],
      );
    }
    if (studio !== null) {
      await testDb.sql.query(
        `WITH s AS (INSERT INTO studio (name) VALUES ($1) RETURNING id)
         INSERT INTO title_studio (title_id, studio_id, is_main) SELECT $2, id, true FROM s`,
        [studio, id],
      );
    }
    return id;
  };
  const add = async (
    titleId: string,
    status: string,
    changes: { progress?: number; rating?: number } = {},
    as = auth,
  ) => {
    const added = await request(t.app)
      .post('/v1/library')
      .set('Authorization', as)
      .send({ titleId, status });
    const entryId = added.body.data.id as string;
    if (changes.progress !== undefined && status !== 'completed') {
      await request(t.app)
        .post(`/v1/library/${entryId}/progress`)
        .set('Authorization', as)
        .send({ set: changes.progress });
    }
    if (changes.rating !== undefined) {
      await request(t.app)
        .patch(`/v1/library/${entryId}`)
        .set('Authorization', as)
        .send({ rating: changes.rating });
    }
  };

  it('weighs genres by status and rating, and sums what was watched', async () => {
    await add(await title('A', ['Drama', 'Romance'], 'Studio One', 24), 'completed', {
      rating: 10,
    });
    await add(await title('B', ['Drama', 'Action'], 'Studio One', 30), 'completed', {
      rating: 8,
    });
    await add(await title('C', ['Action'], 'Studio Two'), 'watching', { progress: 6 });
    await add(await title('D', ['Comedy']), 'dropped');

    const response = await request(t.app).get('/v1/library/taste').set('Authorization', auth);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const taste = response.body.data;
    expect(taste.enough).toBe(true);
    // Drama: 10/7 + 8/7; Action: 8/7 + 0.7; Romance: 10/7. Comedy was dropped: not a taste.
    expect(taste.genres.map((g: { name: string }) => g.name)).toEqual([
      'Drama',
      'Action',
      'Romance',
    ]);
    expect(taste.genres[0].score).toBe(100);
    expect(taste.topStudio).toBe('Studio One');
    // 12 + 12 finished, 6 in progress.
    expect(taste.episodes).toBe(30);
    expect(taste.hours).toBe(Math.round((12 * 24 + 12 * 30 + 6 * 24) / 60));
    expect(taste.finished).toBe(2);
    expect(taste.meanRating).toBe(9);
    expect(
      taste.favorites.map((f: { title: { titleRomaji: string } }) => f.title.titleRomaji),
    ).toEqual(['A', 'B']);
  });

  it('says there is not enough to go on for a new library, and ignores other readers', async () => {
    const other = await t.signIn('other');
    await add(await title('X', ['Drama']), 'completed', {}, other.auth);
    await add(await title('Y', ['Drama']), 'planned');
    const taste = (await request(t.app).get('/v1/library/taste').set('Authorization', auth)).body
      .data;
    expect(taste.enough).toBe(false);
    expect(taste.finished).toBe(0);
    expect(taste.episodes).toBe(0);
    expect(taste.meanRating).toBeNull();
    expect(taste.favorites).toEqual([]);
    expect(
      (await request(t.app).get('/v1/library/taste').set('Authorization', 'Bearer x')).status,
    ).toBe(401);
  });
});

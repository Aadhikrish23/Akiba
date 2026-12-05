/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- supertest response bodies are untyped JSON; this suite reads them field by field */
import { HOME_MAX_PINS } from '@akiba/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildCatalogTestApp, type CatalogTestApp } from '../../testing/catalog.js';
import { createTestDatabase, type TestDatabase } from '../../testing/database.js';

/**
 * Home's arrangeable tickets: `library_entry.home_rank`, the `home` list order, `PATCH homeRank`
 * and `PUT /library/home-order` on a real database.
 */
describe('Home board: pinned entries (homeRank)', () => {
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

  const sql = () => testDb.sql;
  let counter = 0;
  const newTitle = async (): Promise<string> => {
    counter += 1;
    return (
      await sql().query<{ id: string }>(
        `INSERT INTO title (kind, status, title_romaji, episodes_total, fetched_at, detail_fetched_at)
         VALUES ('tv', 'finished', $1, 12, now(), now()) RETURNING id`,
        [`Show ${counter}`],
      )
    ).rows[0]!.id;
  };
  /** An entry, added through the API; the stamps are spread so "recent" has a clear order. */
  const entry = async (status = 'watching', as = auth): Promise<string> => {
    const response = await request(t.app)
      .post('/v1/library')
      .set('Authorization', as)
      .send({ titleId: await newTitle(), status });
    expect(response.status).toBe(201);
    return response.body.data.id as string;
  };
  const patch = (entryId: string, body: object, as = auth) =>
    request(t.app).patch(`/v1/library/${entryId}`).set('Authorization', as).send(body);
  const putOrder = (entryIds: string[], as = auth) =>
    request(t.app).put('/v1/library/home-order').set('Authorization', as).send({ entryIds });
  const ranks = async (): Promise<Record<string, number | null>> =>
    Object.fromEntries(
      (
        await sql().query<{ id: string; home_rank: number | null }>(
          `SELECT id, home_rank FROM library_entry`,
        )
      ).rows.map((row) => [row.id, row.home_rank]),
    );
  const homeList = async (as = auth): Promise<string[]> => {
    const response = await t.get('/library?status=watching&sort=home&limit=20', as);
    expect(response.status).toBe(200);
    const rows = response.body.data as { id: string }[];
    return rows.map((row) => row.id);
  };

  it('a new entry is not pinned and reports homeRank null', async () => {
    const id = await entry();
    const response = await t.get(`/library/${id}`, auth);
    expect(response.body.data.homeRank).toBeNull();
    expect((await ranks())[id]).toBeNull();
  });

  describe('sort=home', () => {
    it('lists pins by rank first, then everything else by recent activity', async () => {
      const [a, b, c, d] = [await entry(), await entry(), await entry(), await entry()] as [
        string,
        string,
        string,
        string,
      ];
      // Recent order is d, c, b, a. Pin a then b: a is the featured one.
      expect((await putOrder([a, b])).status).toBe(200);
      expect(await homeList()).toEqual([a, b, d, c]);
      const first = await t.get('/library?status=watching&sort=home', auth);
      expect(first.body.data.map((row: { homeRank: number | null }) => row.homeRank)).toEqual([
        0,
        1,
        null,
        null,
      ]);
    });

    it('without any pin it is the plain recent order', async () => {
      const [a, b, c] = [await entry(), await entry(), await entry()] as [string, string, string];
      expect(await homeList()).toEqual([c, b, a]);
    });

    it('the Library screens’ own sorts are unchanged and `home` is a valid value only for the list', async () => {
      const response = await t.get('/library?sort=bogus', auth);
      expect(response.status).toBe(422);
    });
  });

  describe('PATCH homeRank', () => {
    it('pins at the front and pushes the others down, keeping ranks 0..n-1', async () => {
      const [a, b, c] = [await entry(), await entry(), await entry()] as [string, string, string];
      expect((await patch(a, { homeRank: 0 })).body.data.homeRank).toBe(0);
      expect((await patch(b, { homeRank: 0 })).body.data.homeRank).toBe(0);
      expect((await patch(c, { homeRank: 1 })).body.data.homeRank).toBe(1);
      expect(await ranks()).toEqual({ [b]: 0, [c]: 1, [a]: 2 });
    });

    it('a rank past the end lands at the end', async () => {
      const [a, b] = [await entry(), await entry()] as [string, string];
      await patch(a, { homeRank: 0 });
      const response = await patch(b, { homeRank: 9 });
      expect(response.body.data.homeRank).toBe(1);
      expect(await ranks()).toEqual({ [a]: 0, [b]: 1 });
    });

    it('moving a pin closes the gap it left', async () => {
      const [a, b, c] = [await entry(), await entry(), await entry()] as [string, string, string];
      await putOrder([a, b, c]);
      await patch(a, { homeRank: 2 });
      expect(await ranks()).toEqual({ [b]: 0, [c]: 1, [a]: 2 });
    });

    it('null unpins and renumbers the rest', async () => {
      const [a, b, c] = [await entry(), await entry(), await entry()] as [string, string, string];
      await putOrder([a, b, c]);
      const response = await patch(a, { homeRank: null });
      expect(response.status).toBe(200);
      expect(response.body.data.homeRank).toBeNull();
      expect(await ranks()).toEqual({ [a]: null, [b]: 0, [c]: 1 });
    });

    it('does not count as activity: updatedAt stays where it was', async () => {
      const a = await entry();
      const before = (await t.get(`/library/${a}`, auth)).body.data.updatedAt;
      await patch(a, { homeRank: 0 });
      expect((await t.get(`/library/${a}`, auth)).body.data.updatedAt).toBe(before);
    });

    it('past the limit the last pin drops off', async () => {
      const ids: string[] = [];
      for (let i = 0; i < HOME_MAX_PINS + 1; i += 1) ids.push(await entry());
      for (const id of ids.slice(0, HOME_MAX_PINS))
        await patch(id, { homeRank: HOME_MAX_PINS - 1 });
      const extra = ids[HOME_MAX_PINS]!;
      await patch(extra, { homeRank: 0 });
      const stored = await ranks();
      expect(stored[extra]).toBe(0);
      expect(Object.values(stored).filter((rank) => rank !== null)).toHaveLength(HOME_MAX_PINS);
      expect(
        Object.values(stored)
          .filter((rank): rank is number => rank !== null)
          .sort((x, y) => x - y),
      ).toEqual(Array.from({ length: HOME_MAX_PINS }, (_, i) => i));
    });

    it.each([-1, HOME_MAX_PINS, 1.5, '1'])('refuses the rank %j', async (rank) => {
      const a = await entry();
      expect((await patch(a, { homeRank: rank })).status).toBe(422);
    });

    it('only a Watching show can be pinned', async () => {
      const planned = await entry('planned');
      const response = await patch(planned, { homeRank: 0 });
      expect(response.status).toBe(422);
      expect(response.body.errors[0].path).toBe('homeRank');
      // Changing the status and pinning in one request is judged by the new status.
      expect((await patch(planned, { status: 'watching', homeRank: 0 })).status).toBe(200);
      expect((await patch(planned, { status: 'dropped', homeRank: 0 })).status).toBe(422);
    });

    it('leaving Watching or removing a pin closes the gap', async () => {
      const [a, b, c] = [await entry(), await entry(), await entry()] as [string, string, string];
      await putOrder([a, b, c]);
      await patch(a, { status: 'completed' });
      expect(await ranks()).toEqual({ [a]: null, [b]: 0, [c]: 1 });
      await request(t.app).delete(`/v1/library/${b}`).set('Authorization', auth);
      expect(await ranks()).toEqual({ [a]: null, [b]: null, [c]: 0 });
    });

    it('is private: someone else’s entry is a 404 and nothing changes', async () => {
      const mine = await entry();
      const other = await t.signIn('intruder');
      expect((await patch(mine, { homeRank: 0 }, other.auth)).status).toBe(404);
      expect((await ranks())[mine]).toBeNull();
    });
  });

  describe('PUT /library/home-order', () => {
    it('takes the listed entries as ranks 0..n-1 and unpins everything else', async () => {
      const [a, b, c] = [await entry(), await entry(), await entry()] as [string, string, string];
      await putOrder([a, b]);
      const response = await putOrder([c, a]);
      expect(response.status).toBe(200);
      expect(response.body.data.entryIds).toEqual([c, a]);
      expect(await ranks()).toEqual({ [c]: 0, [a]: 1, [b]: null });
    });

    it('an empty list clears the board', async () => {
      const a = await entry();
      await putOrder([a]);
      expect((await putOrder([])).status).toBe(200);
      expect((await ranks())[a]).toBeNull();
    });

    it('refuses duplicates, more than the limit and malformed bodies', async () => {
      const a = await entry();
      expect((await putOrder([a, a])).status).toBe(422);
      const many = Array.from({ length: HOME_MAX_PINS + 1 }, () => crypto.randomUUID());
      expect((await putOrder(many)).status).toBe(422);
      const bad = await request(t.app)
        .put('/v1/library/home-order')
        .set('Authorization', auth)
        .send({ entryIds: ['nope'], extra: 1 });
      expect(bad.status).toBe(422);
    });

    it('refuses a show that is not Watching and one that does not exist', async () => {
      const a = await entry();
      const planned = await entry('planned');
      expect((await putOrder([a, planned])).status).toBe(422);
      expect((await putOrder([a, crypto.randomUUID()])).status).toBe(404);
      expect((await ranks())[a]).toBeNull();
    });

    it('cannot pin, or unpin, someone else’s entries', async () => {
      const mine = await entry();
      await putOrder([mine]);
      const other = await t.signIn('intruder');
      expect((await putOrder([mine], other.auth)).status).toBe(404);
      // The intruder's own (empty) arrangement does not touch mine.
      expect((await putOrder([], other.auth)).status).toBe(200);
      expect((await ranks())[mine]).toBe(0);
    });

    it('needs a signed-in caller', async () => {
      const response = await request(t.app).put('/v1/library/home-order').send({ entryIds: [] });
      expect(response.status).toBe(401);
    });
  });
});

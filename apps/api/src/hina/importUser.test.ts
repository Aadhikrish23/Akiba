import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../testing/database.js';
import {
  insertEntry,
  insertEpisode,
  insertEvent,
  insertNotification,
  insertRun,
  insertShareLink,
  insertTitle,
  insertUser,
} from '../testing/fixtures.js';
import { importUser, type ImportOptions } from './importUser.js';

/**
 * The one-time move of a standalone Akiba account into Hina: two real databases, the source filled the way the
 * app fills it, the target as Hina's host leaves it (the same migrations, empty).
 */
describe('importing a standalone account into Hina', () => {
  let from: TestDatabase;
  let to: TestDatabase;
  let email: string;
  let userId: string;
  let titleId: string;
  const hinaUserId = randomUUID();
  const workspaceId = randomUUID();

  beforeAll(async () => {
    from = await createTestDatabase();
    to = await createTestDatabase();
  });
  afterAll(async () => {
    await from.drop();
    await to.drop();
  });
  beforeEach(async () => {
    await from.reset();
    await to.reset();
    email = `${randomUUID()}@example.test`;
    userId = await insertUser(from.sql, email);
    titleId = await insertTitle(from.sql, { romaji: 'Frieren', episodesTotal: 12 });
    const entryId = await insertEntry(from.sql, userId, titleId, { progress: 5, rating: 9 });
    const runId = await insertRun(from.sql, entryId, 1);
    await insertEvent(from.sql, { userId, entryId, titleId, runId });
    await insertEvent(from.sql, { userId, entryId, titleId, runId }, { from: 1, to: 2, run: 1 });
    await insertNotification(from.sql, userId, titleId, await insertEpisode(from.sql, titleId, 3));
    await insertShareLink(from.sql, userId);
    // Somebody else on the same standalone site, who must stay where they are.
    const other = await insertUser(from.sql);
    await insertEntry(from.sql, other, await insertTitle(from.sql, { romaji: 'Other' }));
  });

  const run = async (extra: Partial<ImportOptions> = {}) => {
    const source = await from.sql.connect();
    const target = await to.sql.connect();
    try {
      return await importUser({
        source,
        target,
        schema: 'public',
        email,
        hinaUserId,
        workspaceId,
        apply: false,
        ...extra,
      });
    } finally {
      source.release();
      target.release();
    }
  };
  const count = async (db: pg.Pool, table: string): Promise<number> =>
    Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

  it('checks everything and writes nothing without --apply', async () => {
    const report = await run();
    expect(report.verified).toBe(true);
    expect(report.applied).toBe(false);
    expect(report.owned.find((table) => table.table === 'library_entry')).toMatchObject({
      source: 1,
      copied: 1,
    });
    expect(await count(to.sql, 'library_entry')).toBe(0);
    expect(await count(to.sql, '"user"')).toBe(0);
    expect(await count(to.sql, 'title')).toBe(0);
  });

  it('moves the person, their shelf and the catalog under Hina’s ids, and nobody else', async () => {
    const report = await run({ apply: true });
    expect(report.applied).toBe(true);

    const person = (await to.sql.query('SELECT id, email, workspace_id, password_hash FROM "user"'))
      .rows;
    expect(person).toEqual([
      {
        id: hinaUserId,
        email: `hina-${hinaUserId}@hina.invalid`,
        workspace_id: workspaceId,
        password_hash: null,
      },
    ]);
    const entries = (
      await to.sql.query(
        'SELECT user_id, workspace_id, title_id, progress, rating FROM library_entry',
      )
    ).rows;
    expect(entries).toEqual([
      { user_id: hinaUserId, workspace_id: workspaceId, title_id: titleId, progress: 5, rating: 9 },
    ]);
    expect(await count(to.sql, 'viewing_run')).toBe(1);
    expect(await count(to.sql, 'event')).toBe(2);
    expect(await count(to.sql, 'notification')).toBe(1);
    // The catalog comes whole (it is shared), including titles only somebody else shelved.
    expect(await count(to.sql, 'title')).toBe(2);
    // Left behind on purpose, and said so.
    expect(await count(to.sql, 'share_link')).toBe(0);
    expect(report.notCarried.find((entry) => entry.table === 'share_link')?.rows).toBe(1);
    // The source is untouched.
    expect(await count(from.sql, 'library_entry')).toBe(2);
  });

  it('keeps the order events happened in', async () => {
    await run({ apply: true });
    const sequence = async (db: pg.Pool): Promise<string[]> =>
      (
        await db.query<{ payload: { to: number } }>(
          'SELECT payload FROM event ORDER BY occurred_at, seq',
        )
      ).rows.map((row) => String(row.payload.to));
    expect(await sequence(to.sql)).toEqual(await sequence(from.sql));
  });

  it('is safe to run twice: the second run adds nothing', async () => {
    await run({ apply: true });
    const again = await run({ apply: true });
    expect(again.verified).toBe(true);
    expect(again.owned.every((table) => table.copied === 0)).toBe(true);
    expect(again.catalog.every((table) => table.copied === 0)).toBe(true);
    expect(await count(to.sql, 'library_entry')).toBe(1);
  });

  it('can skip the catalog when Hina already has it', async () => {
    await run({ apply: true });
    const report = await run({ apply: true, catalog: 'none' });
    expect(report.catalog).toEqual([]);
    expect(report.verified).toBe(true);
  });

  it('refuses an unknown account, and a Hina user who lives in another workspace', async () => {
    await expect(run({ email: 'nobody@example.test' })).rejects.toThrow(/No live account/);
    await run({ apply: true });
    await expect(run({ workspaceId: randomUUID() })).rejects.toThrow(/different workspace/);
    await expect(run({ hinaUserId: 'not-a-uuid' })).rejects.toThrow(/uuid/);
    expect(await count(to.sql, 'library_entry')).toBe(1);
  });
});

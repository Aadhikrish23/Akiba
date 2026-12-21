import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../testing/database.js';
import {
  insertEntry,
  insertEvent,
  insertRun,
  insertTitle,
  insertUser,
} from '../testing/fixtures.js';
import { importData } from './importEntry.js';

/**
 * What Hina runs for `hina module import akiba`: the answer it reads, the way the source is named, and that a dry
 * run writes nothing. The target gets an `akiba` schema shaped like the standalone tables, as Hina's host provisions it.
 */
describe('the import entry Hina runs', () => {
  let from: TestDatabase;
  let to: TestDatabase;
  let folder: string;
  let email: string;
  const userId = randomUUID();
  const workspaceId = randomUUID();

  beforeAll(async () => {
    from = await createTestDatabase();
    to = await createTestDatabase();
    folder = await mkdtemp(path.join(tmpdir(), 'akiba-import-'));
    await to.sql.query('CREATE SCHEMA IF NOT EXISTS akiba');
    const tables = await to.sql.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
    );
    for (const { tablename } of tables.rows) {
      await to.sql.query(
        `CREATE TABLE IF NOT EXISTS akiba."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`,
      );
    }
  });
  afterAll(async () => {
    await from.drop();
    await to.drop();
    await rm(folder, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await from.reset();
    await to.sql.query(
      "DO $$ DECLARE t text; BEGIN FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'akiba' LOOP EXECUTE 'TRUNCATE akiba.' || quote_ident(t) || ' CASCADE'; END LOOP; END $$",
    );
    email = `${randomUUID()}@example.test`;
    const person = await insertUser(from.sql, email);
    const titleId = await insertTitle(from.sql, { romaji: 'Frieren', episodesTotal: 12 });
    const entryId = await insertEntry(from.sql, person, titleId, { progress: 5, rating: 9 });
    const runId = await insertRun(from.sql, entryId, 1);
    await insertEvent(from.sql, { userId: person, entryId, titleId, runId });
  });

  const inTarget = async (table: string): Promise<number> =>
    Number(
      (await to.sql.query<{ n: string }>(`SELECT count(*) AS n FROM akiba."${table}"`)).rows[0]?.n,
    );
  const ask = (extra: Record<string, unknown> = {}) =>
    importData({
      source: from.url,
      account: email,
      targetUrl: to.url,
      userId,
      workspaceId,
      dryRun: true,
      ...extra,
    });

  it('answers a dry run with counts and writes nothing', async () => {
    const progress: string[] = [];
    const answer = await ask({ onProgress: (p: { phase: string }) => progress.push(p.phase) });
    expect(answer.ok).toBe(true);
    expect(answer.message).toContain('dry run');
    expect(answer.tables).toEqual(
      expect.arrayContaining([
        { name: 'library_entry', rows: 1 },
        { name: 'event', rows: 1 },
      ]),
    );
    expect(progress.length).toBeGreaterThan(5);
    expect(await inTarget('library_entry')).toBe(0);
  });

  it('writes the person’s shelf for real, once', async () => {
    const answer = await ask({ dryRun: false });
    expect(answer.ok).toBe(true);
    expect(answer.message).toContain('moved and checked');
    expect(await inTarget('library_entry')).toBe(1);
    expect(await inTarget('event')).toBe(1);
    await ask({ dryRun: false });
    expect(await inTarget('library_entry')).toBe(1);
  });

  it('needs to be told which account, and says so in plain words', async () => {
    const answer = await ask({ account: undefined });
    expect(answer.ok).toBe(false);
    expect(answer.message).toContain('--account');
  });

  it('takes the address from a text file, so the password stays off the command line', async () => {
    const file = path.join(folder, 'source.url');
    await writeFile(file, `${from.url}\n`);
    const answer = await ask({ source: file });
    expect(answer.ok).toBe(true);
  });

  it('refuses a source that is not an address or a file holding one', async () => {
    const file = path.join(folder, 'notes.txt');
    await writeFile(file, 'just some words');
    for (const source of [file, path.join(folder, 'missing.url'), 'C:\\library']) {
      const answer = await ask({ source });
      expect(answer.ok).toBe(false);
      expect(answer.message).toContain('postgres://');
    }
  });

  it('refuses when source and target are the same database', async () => {
    const answer = await ask({ targetUrl: from.url });
    expect(answer.ok).toBe(false);
    expect(answer.message).toContain('same database');
  });

  it('does not put the address in the message when it cannot connect', async () => {
    const answer = await ask({ source: 'postgresql://nobody:secret-word@127.0.0.1:1/none' });
    expect(answer.ok).toBe(false);
    expect(answer.message).not.toContain('secret-word');
  });

  it('answers for an account that does not exist without writing', async () => {
    const answer = await ask({ account: 'nobody@example.test' });
    expect(answer.ok).toBe(false);
    expect(await inTarget('library_entry')).toBe(0);
  });
});

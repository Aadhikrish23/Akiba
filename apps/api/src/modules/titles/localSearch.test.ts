import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../testing/database.js';
import { localBrowseIds, localSearchIds, normaliseQuery } from './catalog.js';
import { createTitleIndex } from './titleIndex.js';

describe('search words', () => {
  it('ignore case, spaces, punctuation, full-width letters and long vowels', () => {
    expect(normaliseQuery('Kimetsu no Yaiba')).toBe('kimetsunoyaiba');
    expect(normaliseQuery('KIMETSU-no-yaiba!')).toBe('kimetsunoyaiba');
    expect(normaliseQuery('Ｄｅｍｏｎ Slayer')).toBe('demonslayer');
    expect(normaliseQuery('shingeki no kyoujin')).toBe(normaliseQuery('Shingeki no Kyojin'));
    expect(normaliseQuery('Ōkami')).toBe('okami');
    expect(normaliseQuery('  ')).toBe('');
  });
});

describe('local search ranking', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await createTestDatabase();
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.reset();
  });

  const add = async (
    kind: string,
    romaji: string,
    english: string | null,
    popularity: number,
    synonyms: string[] = [],
    native: string | null = null,
  ): Promise<string> =>
    (
      await testDb.sql.query<{ id: string }>(
        `INSERT INTO title (kind, status, title_romaji, title_english, popularity, synonyms, title_native)
         VALUES ($1::title_kind, 'finished', $2, $3, $4, $5::text[], $6) RETURNING id::text`,
        [kind, romaji, english, popularity, synonyms, native],
      )
    ).rows[0]!.id;
  const find = (q: string, within?: string[]) =>
    localSearchIds(testDb.db.client, q, {}, 0, 10, within);

  it('puts a name that matches before a short that only has the words as a synonym', async () => {
    const onigiri = await add('tv_short', 'Onigiri', null, 90, ['Demon Slayer onigiri']);
    const main = await add('tv', 'Kimetsu no Yaiba', 'Demon Slayer: Kimetsu no Yaiba', 500);
    const special = await add('special', 'Kimetsu no Yaiba Special', 'Demon Slayer Special', 200);
    expect(await find('demon slayer')).toEqual([main, special, onigiri]);
  });

  it('finds spaced and unspaced romaji, full-width text and other spellings', async () => {
    const aot = await add('tv', 'Shingeki no Kyojin', 'Attack on Titan', 1);
    const kny = await add('tv', 'Kimetsu no Yaiba', null, 2);
    expect(await find('kimetsunoyaiba')).toEqual([kny]);
    expect(await find('kimetsu no yaiba')).toEqual([kny]);
    expect(await find('shingeki')).toEqual([aot]);
    expect(await find('shingeki no kyoujin')).toEqual([aot]);
    expect(await find('ＡＴＴＡＣＫ　ｏｎ')).toEqual([aot]);
  });

  it('searches synonyms, and ranks an exact name before a longer one', async () => {
    const long = await add('tv', 'Hunter x Hunter 2011', null, 1);
    const exact = await add('tv', 'Hunter x Hunter', null, 9, ['HxH']);
    expect(await find('hxh')).toEqual([exact]);
    expect(await find('hunter x hunter')).toEqual([exact, long]);
    expect(await find('hunter x hunter', [long])).toEqual([long]);
  });

  it('at equal match strength puts TV series first, then the more popular', async () => {
    const small = await add('movie', 'Demon Slayer Movie 2', null, 40);
    const big = await add('movie', 'Demon Slayer Movie 1', null, 900);
    const arc = await add('tv', 'Demon Slayer Arc', null, 100);
    const main = await add('tv', 'Demon Slayer: Kimetsu no Yaiba', null, 1000);
    expect(await find('demon slayer')).toEqual([main, arc, big, small]);
    const index = createTitleIndex(testDb.db.client);
    expect((await index.search('demon slayer', {}, 0, 10)).map((r) => r.id)).toEqual([
      main,
      arc,
      big,
      small,
    ]);
  });

  it('browses the stored copy by popularity, the most members first', async () => {
    const small = await add('tv', 'Small', null, 40);
    const big = await add('tv', 'Big', null, 900);
    const middle = await add('movie', 'Middle', null, 100);
    expect(await localBrowseIds(testDb.db.client, {}, 0, 10)).toEqual([big, middle, small]);
    expect(await localBrowseIds(testDb.db.client, { sort: 'popularity' }, 0, 10)).toEqual([
      big,
      middle,
      small,
    ]);
  });

  it('counts the Japanese reading inside a native title as that exact name', async () => {
    const ninku = await add('tv', 'NARUTO x NINKU', null, 999, [], 'ナルト×忍空');
    const main = await add('tv', 'NARUTO', 'Naruto', 500, [], 'NARUTO -ナルト-');
    const later = await add('tv', 'NARUTO: Shippuuden', null, 900, [], 'NARUTO -ナルト- 疾風伝');
    expect(await find('ナルト')).toEqual([main, ninku, later]);
    const index = createTitleIndex(testDb.db.client);
    expect((await index.search('ナルト', {}, 0, 10)).map((r) => r.id)).toEqual([
      main,
      ninku,
      later,
    ]);
  });
});

describe('the in-memory title index', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await createTestDatabase();
  });
  afterAll(async () => {
    await testDb.drop();
  });

  it('ranks like the database search, and sees titles added after a markDirty', async () => {
    const add = async (kind: string, romaji: string, english: string | null, pop: number) =>
      (
        await testDb.sql.query<{ id: string }>(
          `INSERT INTO title (kind, status, title_romaji, title_english, popularity)
           VALUES ($1::title_kind, 'finished', $2, $3, $4) RETURNING id::text`,
          [kind, romaji, english, pop],
        )
      ).rows[0]!.id;
    const short = await add('tv_short', 'Onigiri', 'Demon Slayer onigiri', 1);
    const main = await add('tv', 'Kimetsu no Yaiba', 'Demon Slayer: Kimetsu no Yaiba', 5);
    const index = createTitleIndex(testDb.db.client);
    const ids = async (q: string) => (await index.search(q, {}, 0, 10)).map((row) => row.id);
    expect(await ids('demon slayer')).toEqual([main, short]);
    expect(await ids('ｋｉｍｅｔｓｕｎｏｙａｉｂａ')).toEqual([main]);
    expect(await ids('slayer demon')).toEqual([main, short]);
    expect(await ids('   ')).toEqual([]);

    const later = await add('tv', 'Demon Slayer Movie', null, 3);
    index.markDirty();
    expect(
      (await index.search('demon slayer', {}, 0, 10, { fresh: true })).map((r) => r.id),
    ).toEqual([main, later, short]);
    expect(
      (await index.search('demon slayer', {}, 0, 10, { within: [short, main], fresh: true })).map(
        (r) => r.id,
      ),
    ).toEqual([main, short]);
  });
});

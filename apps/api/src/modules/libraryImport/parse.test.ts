import { gzipSync } from 'node:zlib';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from '@akiba/shared';
import { describe, expect, it } from 'vitest';
import { csvCell } from '../account/account.service.js';
import { parseUpload } from './parse.js';
import { parseCsvRecords, unprotectCell } from './parseCsv.js';
import { parseSafeXml } from './safeXml.js';

/**
 * The importer's parsers, with no database: the formats Akiba reads (its own JSON and CSV, and
 * MyAnimeList's XML) and everything a hostile or broken file may do.
 */

const bytes = (text: string): Buffer => Buffer.from(text, 'utf8');
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { code: string; status: number; detail: string };
  }
  throw new Error('expected the import to be refused');
};

const malEntry = (fields: Record<string, string>): string =>
  `<anime>${Object.entries(fields)
    .map(([key, value]) => `<${key}>${value}</${key}>`)
    .join('')}</anime>`;
const malFile = (...entries: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8" ?><myanimelist><myinfo><user_id>1</user_id><user_export_type>1</user_export_type></myinfo>${entries.join('')}</myanimelist>`;

describe('MyAnimeList XML', () => {
  const entry = (status: string, extra: Record<string, string> = {}) =>
    malEntry({
      series_animedb_id: '16498',
      series_title: '<![CDATA[Shingeki no Kyojin]]>',
      my_watched_episodes: '12',
      my_start_date: '2013-04-07',
      my_finish_date: '2013-09-29',
      my_score: '9',
      my_status: status,
      my_comments: '<![CDATA[great]]>',
      ...extra,
    });

  it('reads every status, by name and by number', async () => {
    const names: [string, string][] = [
      ['Watching', 'watching'],
      ['Completed', 'completed'],
      ['On-Hold', 'on_hold'],
      ['Dropped', 'dropped'],
      ['Plan to Watch', 'planned'],
      ['1', 'watching'],
      ['2', 'completed'],
      ['3', 'on_hold'],
      ['4', 'dropped'],
      ['6', 'planned'],
    ];
    const parsed = await parseUpload(
      bytes(malFile(...names.map(([status]) => entry(status)))),
      'myanimelist',
    );
    expect(parsed.format).toBe('myanimelist_xml');
    expect(parsed.rows.map((row) => row.status)).toEqual(names.map(([, status]) => status));
    expect(parsed.rejected).toEqual([]);
  });

  it('reads the fields: id, name, score, notes, episodes, dates and the change time', async () => {
    const parsed = await parseUpload(
      bytes(malFile(entry('Completed', { my_last_updated: '2020-05-12 14:03:11' }))),
      'myanimelist',
    );
    expect(parsed.rows[0]).toMatchObject({
      position: 1,
      name: 'Shingeki no Kyojin',
      ids: { mal: '16498' },
      status: 'completed',
      progress: 12,
      rating: 9,
      notes: 'great',
      startedAt: new Date('2013-04-07T00:00:00.000Z'),
      completedAt: new Date('2013-09-29T00:00:00.000Z'),
      updatedAt: new Date('2020-05-12T14:03:11.000Z'),
    });
  });

  it('treats a score of 0 as no score and 0000-00-00 as no date, without a warning', async () => {
    const parsed = await parseUpload(
      bytes(
        malFile(
          entry('Watching', {
            my_score: '0',
            my_start_date: '0000-00-00',
            my_finish_date: '0000-00-00',
          }),
        ),
      ),
      'myanimelist',
    );
    expect(parsed.rows[0]).toMatchObject({ rating: null, startedAt: null, completedAt: null });
    expect(parsed.warnings).toEqual([]);
  });

  it('leaves a partly zero date and an impossible date empty, and says so', async () => {
    const parsed = await parseUpload(
      bytes(
        malFile(entry('Completed', { my_start_date: '2013-00-00', my_finish_date: '2013-02-30' })),
      ),
      'myanimelist',
    );
    expect(parsed.rows[0]).toMatchObject({ startedAt: null, completedAt: null });
    expect(parsed.warnings.join(' ')).toMatch(/2 dates are not a real date/);
  });

  it('reads a gzip-compressed file', async () => {
    const parsed = await parseUpload(gzipSync(bytes(malFile(entry('Completed')))), 'myanimelist');
    expect(parsed.rows).toHaveLength(1);
  });

  it('decodes entities, CDATA and numeric references in names and comments', async () => {
    const parsed = await parseUpload(
      bytes(
        malFile(
          malEntry({
            series_animedb_id: '1',
            series_title: 'Tom &amp; Jerry &#x2764; &lt;b&gt;',
            my_status: '2',
            my_comments: '<![CDATA[a < b && <script>x</script>]]>',
          }),
        ),
      ),
      'myanimelist',
    );
    expect(parsed.rows[0]?.name).toBe('Tom & Jerry ❤ <b>');
    // Stored as plain text; nothing here is ever rendered as HTML.
    expect(parsed.rows[0]?.notes).toBe('a < b && <script>x</script>');
  });

  it('rejects entries without an ID or with an unknown status, and keeps the others', async () => {
    const parsed = await parseUpload(
      bytes(
        malFile(
          malEntry({ series_title: 'No id', my_status: '2' }),
          malEntry({ series_animedb_id: '5', series_title: 'Odd', my_status: 'Rewatching' }),
          entry('Watching'),
        ),
      ),
      'myanimelist',
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rejected.map((row) => [row.position, row.reason])).toEqual([
      [1, 'No MyAnimeList ID.'],
      [2, 'The status is not one Akiba knows.'],
    ]);
    expect(parsed.rejected[0]?.name).toBe('No id');
  });

  it('drops scores that are not 1 to 10 instead of rescaling them, and warns for AniList', async () => {
    const file = bytes(
      malFile(entry('Completed', { my_score: '85' }), entry('Completed', { my_score: '7' })),
    );
    const mal = await parseUpload(file, 'myanimelist');
    expect(mal.rows.map((row) => row.rating)).toEqual([null, 7]);
    expect(mal.warnings.join(' ')).toMatch(/1 score is not on a 1 to 10 scale/);
    const anilist = await parseUpload(file, 'anilist');
    expect(anilist.warnings[0]).toMatch(/AniList scores follow the scoring system/);
  });

  it('refuses a manga list and a file that is not a MyAnimeList export', async () => {
    const manga = await failure(
      parseUpload(
        bytes(
          '<myanimelist><myinfo><user_export_type>2</user_export_type></myinfo><manga><manga_mangadb_id>1</manga_mangadb_id></manga></myanimelist>',
        ),
        'myanimelist',
      ),
    );
    expect(manga).toMatchObject({ code: 'IMPORT_FILE_INVALID' });
    expect(manga.detail).toMatch(/manga/);
    const other = await failure(parseUpload(bytes('<rss><channel/></rss>'), 'myanimelist'));
    expect(other.detail).toMatch(/not a MyAnimeList export/);
  });

  it('refuses a file of another kind, naming what to pick instead', async () => {
    const json = await failure(
      parseUpload(bytes('{"exportVersion":1,"entries":[]}'), 'myanimelist'),
    );
    expect(json.detail).toMatch(/is an XML file/);
    const xml = await failure(parseUpload(bytes(malFile(entry('Completed'))), 'akiba'));
    expect(xml.detail).toMatch(/Pick MyAnimeList or AniList/);
  });

  describe('hostile files', () => {
    const attacks: [string, string][] = [
      [
        'a DOCTYPE with an external entity (XXE)',
        '<?xml version="1.0"?><!DOCTYPE myanimelist [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><myanimelist><anime><series_animedb_id>&xxe;</series_animedb_id></anime></myanimelist>',
      ],
      [
        'an entity bomb (billion laughs)',
        '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><myanimelist><anime><series_title>&lol2;</series_title></anime></myanimelist>',
      ],
      ['a bare DOCTYPE', '<!DOCTYPE myanimelist><myanimelist><anime/></myanimelist>'],
      [
        'a lower-case doctype',
        '<!doctype myanimelist [ <!entity a "b"> ]><myanimelist><anime/></myanimelist>',
      ],
      [
        'an ENTITY hidden after a comment',
        '<myanimelist><!-- x --><!ENTITY a "b"><anime/></myanimelist>',
      ],
    ];
    for (const [name, xml] of attacks) {
      it(`refuses ${name}`, async () => {
        const error = await failure(parseUpload(bytes(xml), 'myanimelist'));
        expect(error).toMatchObject({ code: 'IMPORT_FILE_INVALID', status: 422 });
        expect(error.detail).not.toMatch(/passwd|lol/);
      });
    }

    it('refuses a DOCTYPE inside a gzip file as well', async () => {
      const error = await failure(
        parseUpload(gzipSync(bytes(attacks[0]?.[1] ?? '')), 'myanimelist'),
      );
      expect(error).toMatchObject({ code: 'IMPORT_FILE_INVALID' });
    });

    it('refuses entities other than the five predefined ones, and bare ampersands', async () => {
      for (const body of ['&nbsp;', '&custom;', 'a & b']) {
        const error = await failure(
          parseUpload(
            bytes(`<myanimelist><anime><series_title>${body}</series_title></anime></myanimelist>`),
            'myanimelist',
          ),
        );
        expect(error).toMatchObject({ code: 'IMPORT_FILE_INVALID' });
      }
    });

    it('refuses processing instructions, mismatched tags and deep nesting', async () => {
      for (const xml of [
        '<myanimelist><?php echo 1 ?><anime/></myanimelist>',
        '<myanimelist><anime></myanimelist></anime>',
        '<a>'.repeat(50) + '</a>'.repeat(50),
        '<myanimelist><anime>',
        '<myanimelist></myanimelist><second/>',
      ]) {
        const error = await failure(parseUpload(bytes(xml), 'myanimelist'));
        expect(error).toMatchObject({ code: 'IMPORT_FILE_INVALID' });
      }
    });

    it('refuses a file over the size limit before reading it', async () => {
      const error = await failure(
        parseUpload(Buffer.alloc(IMPORT_MAX_BYTES + 1, 65), 'myanimelist'),
      );
      expect(error).toMatchObject({ code: 'IMPORT_FILE_TOO_LARGE', status: 413 });
    });

    it('stops a gzip bomb at the unpacked-size cap', async () => {
      // 40 MB of zeros compresses to a few KB and must not be unpacked.
      const bomb = gzipSync(Buffer.alloc(40 * 1024 * 1024));
      expect(bomb.length).toBeLessThan(IMPORT_MAX_BYTES);
      const error = await failure(parseUpload(bomb, 'myanimelist'));
      expect(error).toMatchObject({ code: 'IMPORT_FILE_TOO_LARGE', status: 413 });
    });

    it('refuses a broken gzip file, an empty file and binary content', async () => {
      const broken = Buffer.concat([
        Buffer.from([0x1f, 0x8b, 8, 0]),
        Buffer.from('garbage garbage'),
      ]);
      expect(await failure(parseUpload(broken, 'myanimelist'))).toMatchObject({
        code: 'IMPORT_FILE_INVALID',
      });
      expect(await failure(parseUpload(Buffer.alloc(0), 'akiba'))).toMatchObject({
        code: 'IMPORT_FILE_INVALID',
      });
      expect(await failure(parseUpload(Buffer.from([1, 2, 0, 3, 0, 0]), 'akiba'))).toMatchObject({
        code: 'IMPORT_FILE_INVALID',
      });
    });

    it('refuses more titles than the cap, without importing a part of them', async () => {
      const many = Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, index) =>
        malEntry({ series_animedb_id: String(index + 1), my_status: '2' }),
      );
      const error = await failure(parseUpload(bytes(malFile(...many)), 'myanimelist'));
      expect(error).toMatchObject({ code: 'IMPORT_TOO_MANY_ROWS', status: 422 });
    });
  });
});

describe('safe XML reader', () => {
  it('reads nested elements, attributes and comments', () => {
    const root = parseSafeXml(
      '<?xml version="1.0"?>\n<!-- hi --><a x="1 > 0" y=\'2\'><b>one</b><c/><d><e>two</e></d></a>',
    );
    expect(root.name).toBe('a');
    expect(root.children.map((child) => child.name)).toEqual(['b', 'c', 'd']);
    expect(root.children[2]?.children[0]?.text).toBe('two');
  });
});

describe('CSV', () => {
  const header =
    'title_romaji,title_english,title_native,format,season_year,anilist_id,mal_id,status,progress,episodes_total,rating,favorite,started_at,completed_at,added_at,updated_at,notes,review';

  it('reads quoted fields: commas, quotes, and CRLF inside a cell', () => {
    const records = parseCsvRecords('a,b,c\r\n"x,y","he said ""hi""","line1\r\nline2"\r\n1,,3\r\n');
    expect(records).toEqual([
      ['a', 'b', 'c'],
      ['x,y', 'he said "hi"', 'line1\r\nline2'],
      ['1', '', '3'],
    ]);
  });

  it('accepts LF endings, a missing final newline, a BOM and blank lines', async () => {
    expect(parseCsvRecords('a,b\n1,2\n\n3,4')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
    const parsed = await parseUpload(
      bytes(`\uFEFF${header}\n,Show,,TV,2020,5,6,completed,12,12,8,true,,,,,,`),
      'akiba',
    );
    expect(parsed.rows[0]).toMatchObject({ ids: { anilist: '5', mal: '6' }, rating: 8 });
  });

  it('refuses a malformed CSV', () => {
    expect(() => parseCsvRecords('a,"b')).toThrow(/never closed/);
    expect(() => parseCsvRecords('a,"b"c\n')).toThrow(/closing quote/);
  });

  it('strips the apostrophe the export adds to cells a spreadsheet would run as a formula', async () => {
    for (const original of ['=1+1', '+SUM(A1)', '-2', '@cmd', '\tx', '\rx']) {
      expect(unprotectCell(csvCell(original).replace(/^"|"$/g, '').replaceAll('""', '"'))).toBe(
        original,
      );
    }
    expect(unprotectCell("'Tis the season")).toBe("'Tis the season");

    const notes = '=HYPERLINK("http://x","y")';
    const line = [
      csvCell('=Evil title'),
      csvCell(null),
      csvCell(null),
      'tv',
      '2020',
      '5',
      '',
      'completed',
      '12',
      '12',
      '8',
      'false',
      '',
      '',
      '',
      '',
      csvCell(notes),
      csvCell('-review\r\nsecond line'),
    ].join(',');
    const parsed = await parseUpload(bytes(`${header}\r\n${line}\r\n`), 'akiba');
    expect(parsed.rows[0]).toMatchObject({
      name: '=Evil title',
      notes,
      review: '-review\r\nsecond line'.trim(),
      isFavorite: false,
    });
  });

  it('reports a row with no ID or a bad status instead of failing the file', async () => {
    const parsed = await parseUpload(
      bytes(
        `${header}\r\n,No ids,,,,,,completed,1,,,,,,,,,\r\n,Odd,,,,5,,nope,1,,,,,,,,,\r\n,Good,,,,7,,planned,0,,,,,,,,,\r\n`,
      ),
      'akiba',
    );
    expect(parsed.rows.map((row) => row.name)).toEqual(['Good']);
    expect(parsed.rejected.map((row) => row.reason)).toEqual([
      'No AniList or MyAnimeList ID.',
      'The status is not one Akiba knows.',
    ]);
  });

  it('refuses a CSV that is not an Akiba export', async () => {
    const error = await failure(parseUpload(bytes('name,score\r\nx,1\r\n'), 'akiba'));
    expect(error.detail).toMatch(/not an Akiba CSV export/);
  });
});

describe('Akiba JSON', () => {
  const entry = (overrides: Record<string, unknown> = {}) => ({
    id: 'e1',
    title: {
      akibaId: 'a1',
      externalIds: [
        { source: 'anilist', externalId: '16498' },
        { source: 'mal', externalId: '16498' },
        { source: 'kitsu', externalId: '7442' },
        { source: 'other', externalId: '1' },
      ],
      romaji: 'Shingeki no Kyojin',
      english: 'Attack on Titan',
      native: null,
      kind: 'tv',
      seasonYear: 2013,
    },
    status: 'completed',
    progress: 25,
    episodesTotalOverride: null,
    rating: 10,
    review: 'Loved it',
    notes: null,
    isFavorite: true,
    alertsEnabled: null,
    startedAt: '2020-01-01T10:00:00.000Z',
    completedAt: '2020-02-01T10:00:00.000Z',
    addedAt: '2020-01-01T09:00:00.000Z',
    updatedAt: '2020-02-01T10:00:00.000Z',
    removedAt: null,
    runs: [
      {
        runNumber: 1,
        startedAt: '2020-01-01T10:00:00.000Z',
        finishedAt: '2020-02-01T10:00:00.000Z',
        rating: 10,
        progressAtEnd: 25,
      },
    ],
    ...overrides,
  });
  const file = (entries: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      exportVersion: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries,
      events: [],
      ...extra,
    });

  it('reads an entry with its IDs, dates and viewings, and ignores sources it does not know', async () => {
    const parsed = await parseUpload(bytes(file([entry()])), 'akiba');
    expect(parsed.format).toBe('akiba_json');
    expect(parsed.rows[0]).toMatchObject({
      name: 'Attack on Titan',
      ids: { anilist: '16498', mal: '16498', kitsu: '7442' },
      status: 'completed',
      progress: 25,
      rating: 10,
      review: 'Loved it',
      isFavorite: true,
      completedAt: new Date('2020-02-01T10:00:00.000Z'),
    });
    expect(parsed.rows[0]?.runs).toEqual([
      {
        startedAt: new Date('2020-01-01T10:00:00.000Z'),
        finishedAt: new Date('2020-02-01T10:00:00.000Z'),
        rating: 10,
        progressAtEnd: 25,
      },
    ]);
  });

  it('leaves out entries that were removed from the library and says so', async () => {
    const parsed = await parseUpload(
      bytes(file([entry({ removedAt: '2021-01-01T00:00:00.000Z' }), entry()])),
      'akiba',
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.warnings.join(' ')).toMatch(/1 title was removed from the library/);
  });

  it('reports invalid entries one by one and keeps the valid ones', async () => {
    const parsed = await parseUpload(
      bytes(
        file([
          entry({ status: 'finished' }),
          entry({ title: { externalIds: [], english: 'No ids' } }),
          entry({ rating: 11 }),
        ]),
      ),
      'akiba',
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]?.rating).toBeNull();
    expect(parsed.rejected.map((row) => row.position)).toEqual([1, 2]);
    expect(parsed.warnings.join(' ')).toMatch(/1 score is not on a 1 to 10 scale/);
  });

  it('refuses a newer format, a file that is not an export, and bad JSON', async () => {
    expect(
      (await failure(parseUpload(bytes(file([], { exportVersion: 2 })), 'akiba'))).detail,
    ).toMatch(/newer version/);
    expect((await failure(parseUpload(bytes('{"hello":1}'), 'akiba'))).detail).toMatch(
      /not an Akiba export/,
    );
    expect((await failure(parseUpload(bytes('{"exportVersion":1,'), 'akiba'))).detail).toMatch(
      /not valid JSON/,
    );
  });

  it('shortens notes and reviews that are too long, counted in one warning', async () => {
    const parsed = await parseUpload(bytes(file([entry({ notes: 'n'.repeat(5_000) })])), 'akiba');
    expect(parsed.rows[0]?.notes).toHaveLength(2_000);
    expect(parsed.warnings.join(' ')).toMatch(/1 note was longer than 2000/);
  });
});

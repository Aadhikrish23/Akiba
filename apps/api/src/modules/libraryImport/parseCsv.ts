import {
  IMPORT_MAX_ROWS,
  NOTES_MAX_LENGTH,
  REVIEW_MAX_LENGTH,
  entryStatusSchema,
} from '@akiba/shared';
import { importFileInvalid, importTooManyRows } from './errors.js';
import {
  MAX_PROGRESS,
  Notices,
  cleanId,
  cleanName,
  cleanText,
  hasId,
  intInRange,
  parseDate,
  type ImportRow,
  type ParsedImport,
  type RejectedRow,
} from './rows.js';

/**
 * RFC 4180: records end in CRLF (a bare LF or CR is accepted too), fields may be quoted, a quoted
 * field may hold commas, line breaks and `""` for a quote. Returns the records as arrays of
 * strings; a record that is only an empty line is skipped.
 */
export function parseCsvRecords(source: string, maxRecords = IMPORT_MAX_ROWS + 1): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let afterQuote = false;
  let started = false;
  const endField = (): void => {
    record.push(field);
    field = '';
    started = false;
    afterQuote = false;
  };
  const endRecord = (): void => {
    endField();
    if (!(record.length === 1 && record[0] === '')) records.push(record);
    record = [];
    if (records.length > maxRecords) throw importTooManyRows(records.length - 1);
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i] as string;
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && !started && !afterQuote) {
      quoted = true;
      started = true;
    } else if (char === ',') {
      endField();
    } else if (char === '\r') {
      if (source[i + 1] === '\n') i += 1;
      endRecord();
    } else if (char === '\n') {
      endRecord();
    } else if (afterQuote) {
      throw importFileInvalid('The CSV is malformed: text follows a closing quote.');
    } else {
      field += char;
      started = true;
    }
  }
  if (quoted) throw importFileInvalid('The CSV is malformed: a quoted field is never closed.');
  if (started || field !== '' || record.length > 0 || afterQuote) endRecord();
  return records;
}

/**
 * Undo what the export did to keep a spreadsheet from running a cell as a formula: a text that
 * starts with = + - @ (tab, CR) is written with a leading apostrophe.
 */
export function unprotectCell(cell: string): string {
  return /^'[=+\-@\t\r]/.test(cell) ? cell.slice(1) : cell;
}

const bool = (value: string | undefined): boolean | null => {
  const text = value?.trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'no') return false;
  return null;
};

/** Akiba's CSV export: one row per library entry (no viewings, no history). */
export function parseAkibaCsv(source: string): ParsedImport {
  const records = parseCsvRecords(source);
  const header = records[0]?.map((cell) => unprotectCell(cell).trim().toLowerCase());
  if (header === undefined) throw importFileInvalid('The file is empty.');
  const column = new Map<string, number>();
  header.forEach((name, index) => {
    if (!column.has(name)) column.set(name, index);
  });
  if (!column.has('status') || !(column.has('anilist_id') || column.has('mal_id'))) {
    throw importFileInvalid(
      'This is not an Akiba CSV export: the header needs "status" and "anilist_id" or "mal_id". Pick the right source above.',
    );
  }
  if (records.length - 1 > IMPORT_MAX_ROWS) throw importTooManyRows(records.length - 1);

  const notices = new Notices();
  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  records.slice(1).forEach((cells, index) => {
    const position = index + 1;
    const get = (name: string): string | undefined => {
      const at = column.get(name);
      return at === undefined ? undefined : unprotectCell(cells[at] ?? '');
    };
    const name = cleanName(get('title_english') || get('title_romaji') || get('title_native'));
    const ids: { anilist?: string; mal?: string } = {};
    const anilist = cleanId(get('anilist_id'));
    const mal = cleanId(get('mal_id'));
    if (anilist !== undefined) ids.anilist = anilist;
    if (mal !== undefined) ids.mal = mal;
    const status = entryStatusSchema.safeParse((get('status') ?? '').trim().toLowerCase());
    if (!status.success) {
      rejected.push({ position, name, ids, reason: 'The status is not one Akiba knows.' });
      return;
    }
    if (!hasId(ids)) {
      rejected.push({ position, name, ids, reason: 'No AniList or MyAnimeList ID.' });
      return;
    }
    const ratingText = (get('rating') ?? '').trim();
    const rating = intInRange(ratingText, 1, 10);
    if (ratingText !== '' && rating === null) notices.droppedScores += 1;
    rows.push({
      position,
      name,
      ids,
      status: status.data,
      progress: intInRange((get('progress') ?? '').trim(), 0, MAX_PROGRESS) ?? 0,
      rating,
      review: cleanText(get('review'), REVIEW_MAX_LENGTH, () => (notices.shortenedReviews += 1)),
      notes: cleanText(get('notes'), NOTES_MAX_LENGTH, () => (notices.shortenedNotes += 1)),
      isFavorite: bool(get('favorite')),
      alertsEnabled: null,
      episodesTotalOverride: null,
      startedAt: parseDate(get('started_at'), notices),
      completedAt: parseDate(get('completed_at'), notices),
      addedAt: parseDate(get('added_at'), notices),
      updatedAt: parseDate(get('updated_at'), notices),
      runs: [],
    });
  });
  return { format: 'akiba_csv', rows, rejected, warnings: notices.toWarnings() };
}

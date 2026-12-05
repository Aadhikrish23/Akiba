import {
  IMPORT_MAX_ROWS,
  NOTES_MAX_LENGTH,
  type EntryStatus,
  type ImportSource,
} from '@akiba/shared';
import { importFileInvalid, importTooManyRows } from './errors.js';
import {
  MAX_PROGRESS,
  Notices,
  cleanId,
  cleanName,
  cleanText,
  intInRange,
  parseDate,
  type ImportRow,
  type ParsedImport,
  type RejectedRow,
} from './rows.js';
import { parseSafeXml, type XmlNode } from './safeXml.js';

/**
 * MyAnimeList's anime-list export (`<myanimelist>`, one `<anime>` per title). AniList's export
 * is read the same way, but its scores follow the user's own scoring system, so out-of-range
 * scores are dropped (never rescaled) and the preview says so.
 */

const STATUS_BY_NAME: Readonly<Record<string, EntryStatus>> = {
  watching: 'watching',
  completed: 'completed',
  'on-hold': 'on_hold',
  onhold: 'on_hold',
  'on hold': 'on_hold',
  dropped: 'dropped',
  'plan to watch': 'planned',
  plantowatch: 'planned',
  'plan-to-watch': 'planned',
};
/** MAL's numeric codes (5 is unused). */
const STATUS_BY_CODE: Readonly<Record<string, EntryStatus>> = {
  '1': 'watching',
  '2': 'completed',
  '3': 'on_hold',
  '4': 'dropped',
  '6': 'planned',
};

const field = (node: XmlNode, name: string): string | undefined =>
  node.children.find((child) => child.name === name)?.text.trim();

export function parseMalXml(source: string, listSource: ImportSource): ParsedImport {
  const root = parseSafeXml(source);
  if (root.name !== 'myanimelist') {
    throw importFileInvalid(
      'This is not a MyAnimeList export: the XML does not start with <myanimelist>. Pick the right source above.',
    );
  }
  const myinfo = root.children.find((child) => child.name === 'myinfo');
  if (myinfo !== undefined && field(myinfo, 'user_export_type') === '2') {
    throw importFileInvalid('This is a manga list. Akiba imports anime lists.');
  }
  const entries = root.children.filter((child) => child.name === 'anime');
  if (entries.length === 0) {
    throw importFileInvalid(
      root.children.some((child) => child.name === 'manga')
        ? 'This is a manga list. Akiba imports anime lists.'
        : 'The file has no anime in it.',
    );
  }
  if (entries.length > IMPORT_MAX_ROWS) throw importTooManyRows(entries.length);

  const notices = new Notices();
  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  entries.forEach((entry, index) => {
    const position = index + 1;
    const name = cleanName(field(entry, 'series_title'));
    const mal = cleanId(field(entry, 'series_animedb_id'));
    const ids = mal === undefined ? {} : { mal };
    if (mal === undefined) {
      rejected.push({ position, name, ids, reason: 'No MyAnimeList ID.' });
      return;
    }
    const rawStatus = (field(entry, 'my_status') ?? '').toLowerCase();
    const status = STATUS_BY_CODE[rawStatus] ?? STATUS_BY_NAME[rawStatus];
    if (status === undefined) {
      rejected.push({ position, name, ids, reason: 'The status is not one Akiba knows.' });
      return;
    }
    // 0 is MAL's "no score". Anything else must be 1 to 10; other scales are not guessed at.
    const scoreText = field(entry, 'my_score') ?? '';
    const score = intInRange(scoreText, 1, 10);
    if (score === null && scoreText !== '' && scoreText !== '0') notices.droppedScores += 1;

    rows.push({
      position,
      name,
      ids,
      status,
      progress: intInRange(field(entry, 'my_watched_episodes'), 0, MAX_PROGRESS) ?? 0,
      rating: score,
      review: null,
      notes: cleanText(
        field(entry, 'my_comments'),
        NOTES_MAX_LENGTH,
        () => (notices.shortenedNotes += 1),
      ),
      isFavorite: null,
      alertsEnabled: null,
      episodesTotalOverride: null,
      startedAt: parseDate(field(entry, 'my_start_date'), notices),
      completedAt: parseDate(field(entry, 'my_finish_date'), notices),
      addedAt: null,
      updatedAt: parseDate(field(entry, 'my_last_updated'), notices),
      runs: [],
    });
  });

  const warnings = notices.toWarnings();
  if (listSource === 'anilist') {
    warnings.unshift(
      'AniList scores follow the scoring system chosen in your AniList settings. Only scores from 1 to 10 are imported, as they are; check them afterwards if you use another scale.',
    );
  }
  return { format: 'myanimelist_xml', rows, rejected, warnings };
}

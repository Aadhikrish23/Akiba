import {
  EXPORT_VERSION,
  IMPORT_MAX_ROWS,
  NOTES_MAX_LENGTH,
  REVIEW_MAX_LENGTH,
  entryStatusSchema,
} from '@akiba/shared';
import { z } from 'zod';
import { importFileInvalid, importTooManyRows } from './errors.js';
import {
  MAX_PROGRESS,
  MAX_RUNS_PER_ROW,
  Notices,
  cleanId,
  cleanName,
  cleanText,
  hasId,
  intInRange,
  parseDate,
  type ImportRow,
  type ImportRun,
  type ParsedImport,
  type RejectedRow,
} from './rows.js';

/**
 * Akiba's own JSON export (`exportVersion` 1). Only the library entries are read: the event log is
 * history, not state, and an import writes its own events. Entries that were removed from the
 * library when the file was made are left out. Every field is validated; one bad entry is reported
 * and does not stop the others.
 */

const text = z.string().max(100_000).nullish();

const externalIdSchema = z.looseObject({
  source: z.string().max(20),
  externalId: z.union([z.string().max(40), z.number()]),
});

const runSchema = z.looseObject({
  startedAt: z.string().max(40),
  finishedAt: z.string().max(40).nullish(),
  rating: z.number().nullish(),
  progressAtEnd: z.number().nullish(),
});

const entrySchema = z.looseObject({
  title: z.looseObject({
    externalIds: z.array(externalIdSchema).max(20).default([]),
    romaji: text,
    english: text,
    native: text,
  }),
  status: entryStatusSchema,
  progress: z.number().nullish(),
  episodesTotalOverride: z.number().nullish(),
  rating: z.number().nullish(),
  review: text,
  notes: text,
  isFavorite: z.boolean().nullish(),
  alertsEnabled: z.boolean().nullish(),
  startedAt: z.string().max(40).nullish(),
  completedAt: z.string().max(40).nullish(),
  addedAt: z.string().max(40).nullish(),
  updatedAt: z.string().max(40).nullish(),
  removedAt: z.string().max(40).nullish(),
  runs: z.array(runSchema).max(1_000).default([]),
});

const fileSchema = z.looseObject({
  exportVersion: z.number().int(),
  entries: z.array(z.unknown()),
});

export function parseAkibaJson(source: string): ParsedImport {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    throw importFileInvalid('The file is not valid JSON.');
  }
  const file = fileSchema.safeParse(json);
  if (!file.success) {
    throw importFileInvalid(
      'This is not an Akiba export: it has no "exportVersion" and "entries". Pick the right source above.',
    );
  }
  if (file.data.exportVersion > EXPORT_VERSION) {
    throw importFileInvalid(
      `This export is from a newer version of Akiba (format ${file.data.exportVersion}); this one reads format ${EXPORT_VERSION}.`,
    );
  }

  if (file.data.entries.length > IMPORT_MAX_ROWS) throw importTooManyRows(file.data.entries.length);

  const notices = new Notices();
  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  let removed = 0;
  file.data.entries.forEach((raw, index) => {
    const position = index + 1;
    const parsed = entrySchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({ position, name: null, ids: {}, reason: 'The entry could not be read.' });
      return;
    }
    const entry = parsed.data;
    const name = cleanName(entry.title.english ?? entry.title.romaji ?? entry.title.native);
    const ids: { anilist?: string; mal?: string; kitsu?: string } = {};
    for (const external of entry.title.externalIds) {
      const id = cleanId(external.externalId);
      if (id === undefined) continue;
      if (
        external.source === 'anilist' ||
        external.source === 'mal' ||
        external.source === 'kitsu'
      ) {
        ids[external.source] ??= id;
      }
    }
    if (entry.removedAt !== null && entry.removedAt !== undefined) {
      removed += 1;
      return;
    }
    if (!hasId(ids)) {
      rejected.push({ position, name, ids, reason: 'No AniList, MyAnimeList or Kitsu ID.' });
      return;
    }
    const rating = intInRange(entry.rating, 1, 10);
    if (entry.rating !== null && entry.rating !== undefined && rating === null) {
      notices.droppedScores += 1;
    }
    const runs: ImportRun[] = [];
    for (const run of entry.runs.slice(0, MAX_RUNS_PER_ROW)) {
      const startedAt = parseDate(run.startedAt, notices);
      if (startedAt === null) continue;
      runs.push({
        startedAt,
        finishedAt: parseDate(run.finishedAt, notices),
        rating: intInRange(run.rating, 1, 10),
        progressAtEnd: intInRange(run.progressAtEnd, 0, MAX_PROGRESS),
      });
    }
    runs.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    rows.push({
      position,
      name,
      ids,
      status: entry.status,
      progress: intInRange(entry.progress, 0, MAX_PROGRESS) ?? 0,
      rating,
      review: cleanText(entry.review, REVIEW_MAX_LENGTH, () => (notices.shortenedReviews += 1)),
      notes: cleanText(entry.notes, NOTES_MAX_LENGTH, () => (notices.shortenedNotes += 1)),
      isFavorite: entry.isFavorite ?? null,
      alertsEnabled: entry.alertsEnabled ?? null,
      episodesTotalOverride: intInRange(entry.episodesTotalOverride, 1, MAX_PROGRESS),
      startedAt: parseDate(entry.startedAt, notices),
      completedAt: parseDate(entry.completedAt, notices),
      addedAt: parseDate(entry.addedAt, notices),
      updatedAt: parseDate(entry.updatedAt, notices),
      runs,
    });
  });

  const warnings = notices.toWarnings();
  if (removed > 0) {
    warnings.push(
      `${removed} title${removed === 1 ? ' was' : 's were'} removed from the library when this file was made and will be left out.`,
    );
  }
  return { format: 'akiba_json', rows, rejected, warnings };
}

import {
  NOTES_MAX_LENGTH,
  REVIEW_MAX_LENGTH,
  entryStatusSchema,
  type EntryStatus,
} from '@akiba/shared';
import { z } from 'zod';

/**
 * What every import format is reduced to before anything touches the database: one validated,
 * normalised row per title. Parsers produce these (or a {@link RejectedRow}); everything after
 * them only ever sees this shape.
 */

export interface ImportRun {
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly rating: number | null;
  readonly progressAtEnd: number | null;
}

export interface ImportRow {
  /** 1-based position in the file. */
  readonly position: number;
  readonly name: string | null;
  readonly ids: {
    readonly anilist?: string;
    readonly mal?: string;
    readonly kitsu?: string;
  };
  readonly status: EntryStatus;
  readonly progress: number;
  readonly rating: number | null;
  readonly review: string | null;
  readonly notes: string | null;
  /** Null: the file does not say. */
  readonly isFavorite: boolean | null;
  readonly alertsEnabled: boolean | null;
  readonly episodesTotalOverride: number | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly addedAt: Date | null;
  readonly updatedAt: Date | null;
  /** Earlier viewings, oldest first (Akiba's own JSON only). */
  readonly runs: readonly ImportRun[];
}

export interface RejectedRow {
  readonly position: number;
  readonly name: string | null;
  readonly ids: ImportRow['ids'];
  readonly reason: string;
}

export interface ParsedImport {
  readonly format: 'akiba_json' | 'akiba_csv' | 'myanimelist_xml';
  readonly rows: readonly ImportRow[];
  readonly rejected: readonly RejectedRow[];
  /** One short sentence each; shown in the preview and kept on the job. */
  readonly warnings: readonly string[];
}

export const MAX_RUNS_PER_ROW = 50;
export const MAX_PROGRESS = 100_000;
const MAX_ID_LENGTH = 12;

/** Counts what a parser had to bend, so the preview can say so once instead of per row. */
export class Notices {
  shortenedNotes = 0;
  shortenedReviews = 0;
  droppedScores = 0;
  badDates = 0;

  toWarnings(): string[] {
    const out: string[] = [];
    if (this.shortenedNotes > 0) {
      out.push(
        `${this.shortenedNotes} note${this.shortenedNotes === 1 ? ' was' : 's were'} longer than ${NOTES_MAX_LENGTH} characters and will be shortened.`,
      );
    }
    if (this.shortenedReviews > 0) {
      out.push(
        `${this.shortenedReviews} review${this.shortenedReviews === 1 ? ' was' : 's were'} longer than ${REVIEW_MAX_LENGTH} characters and will be shortened.`,
      );
    }
    if (this.droppedScores > 0) {
      out.push(
        `${this.droppedScores} score${this.droppedScores === 1 ? ' is' : 's are'} not on a 1 to 10 scale and will not be imported.`,
      );
    }
    if (this.badDates > 0) {
      out.push(
        `${this.badDates} date${this.badDates === 1 ? ' is' : 's are'} not a real date and will be left empty.`,
      );
    }
    return out;
  }
}

/** Control characters other than tab and line breaks have no business in a note. */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Text from a file: control characters out, trimmed, empty means none, cut to `max`. */
export function cleanText(
  value: string | null | undefined,
  max: number,
  onShortened?: () => void,
): string | null {
  if (value === null || value === undefined) return null;
  const text = value.replaceAll(CONTROL, '').trim();
  if (text === '') return null;
  if (text.length > max) {
    onShortened?.();
    return text.slice(0, max);
  }
  return text;
}

/** A name for the report: one line, short. */
export function cleanName(value: string | null | undefined): string | null {
  const text = cleanText(value, 300);
  return text === null ? null : text.replaceAll(/\s+/g, ' ');
}

/** An external ID is a plain positive integer; anything else is no ID. */
export function cleanId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!/^[1-9]\d*$/.test(text) || text.length > MAX_ID_LENGTH) return undefined;
  return text;
}

const MIN_YEAR = 1900;
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * A date from a file: `YYYY-MM-DD`, optionally with a time (MAL writes `2020-05-12 14:03:11`, UTC;
 * Akiba's own files carry an offset). `0000-00-00` is "no date", and so is anything that is not a
 * real calendar date from 1900 on; a bad one is counted so the preview can mention it.
 */
export function parseDate(value: unknown, notices?: Notices): Date | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || /^0{4}-0{2}-0{2}/.test(text)) return null;
  const bad = (): null => {
    if (notices !== undefined) notices.badDates += 1;
    return null;
  };
  const match = ISO_DATE.exec(text);
  if (match === null) return bad();
  const [, y, m, d, hh = '00', mm = '00', ss = '00', fraction = '', zone = 'Z'] = match;
  const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}${fraction}${zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone}`;
  const date = new Date(iso);
  // `2021-02-30` rolls over to March in `Date`; that is not what the file said.
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() < MIN_YEAR ||
    date.getUTCFullYear() > 2200 ||
    new Date(`${y}-${m}-${d}T00:00:00Z`).getUTCDate() !== Number(d)
  ) {
    return bad();
  }
  return date;
}

/** An integer in range, or null. */
export function intInRange(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export const hasId = (ids: ImportRow['ids']): boolean =>
  ids.anilist !== undefined || ids.mal !== undefined || ids.kitsu !== undefined;

// ── Storing a row while it waits for its title ───────────────────────────────

const stored = z.object({
  position: z.number().int(),
  name: z.string().nullable(),
  ids: z.object({
    anilist: z.string().optional(),
    mal: z.string().optional(),
    kitsu: z.string().optional(),
  }),
  status: entryStatusSchema,
  progress: z.number().int(),
  rating: z.number().int().nullable(),
  review: z.string().nullable(),
  notes: z.string().nullable(),
  isFavorite: z.boolean().nullable(),
  alertsEnabled: z.boolean().nullable(),
  episodesTotalOverride: z.number().int().nullable(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  addedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
  runs: z.array(
    z.object({
      startedAt: z.iso.datetime(),
      finishedAt: z.iso.datetime().nullable(),
      rating: z.number().int().nullable(),
      progressAtEnd: z.number().int().nullable(),
    }),
  ),
});

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());
const when = (value: string | null): Date | null => (value === null ? null : new Date(value));

export function serializeRow(row: ImportRow): Record<string, unknown> {
  return {
    ...row,
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    addedAt: iso(row.addedAt),
    updatedAt: iso(row.updatedAt),
    runs: row.runs.map((run) => ({
      ...run,
      startedAt: run.startedAt.toISOString(),
      finishedAt: iso(run.finishedAt),
    })),
  };
}

export function deserializeRow(value: unknown): ImportRow | null {
  const parsed = stored.safeParse(value);
  if (!parsed.success) return null;
  const row = parsed.data;
  const ids: { anilist?: string; mal?: string; kitsu?: string } = {};
  for (const key of ['anilist', 'mal', 'kitsu'] as const) {
    const id = row.ids[key];
    if (id !== undefined) ids[key] = id;
  }
  return {
    ...row,
    ids,
    startedAt: when(row.startedAt),
    completedAt: when(row.completedAt),
    addedAt: when(row.addedAt),
    updatedAt: when(row.updatedAt),
    runs: row.runs.map((run) => ({
      ...run,
      startedAt: new Date(run.startedAt),
      finishedAt: when(run.finishedAt),
    })),
  };
}

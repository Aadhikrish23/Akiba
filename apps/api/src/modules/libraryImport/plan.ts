import type { EntryStatus, ImportPolicy } from '@akiba/shared';
import type { EventType, Prisma } from '../../db/index.js';
import { effectiveTotal } from '../library/view.js';
import type { ImportRow } from './rows.js';

/**
 * What one row of an import does to the shelf, decided without touching the database: a plan
 * that the executor then writes. Keeping the decision pure is what makes the conflict policies,
 * the dates and the events testable one by one, and what lets the same plan be counted for the
 * preview and applied for the import.
 */

export interface TitleInfo {
  readonly id: string;
  readonly episodesTotal: number | null;
  readonly isAdult: boolean;
}

export interface ExistingRun {
  readonly id: string;
  readonly runNumber: number;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly rating: number | null;
  readonly progressAtEnd: number | null;
}

export interface ExistingEntry {
  readonly id: string;
  readonly status: EntryStatus;
  readonly progress: number;
  readonly episodesTotalOverride: number | null;
  readonly rating: number | null;
  readonly review: string | null;
  readonly notes: string | null;
  readonly isFavorite: boolean;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly updatedAt: Date;
  readonly removedAt: Date | null;
  readonly runs: readonly ExistingRun[];
}

export interface RunDraft {
  readonly runNumber: number;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly rating: number | null;
  readonly progressAtEnd: number | null;
}

export interface EventDraft {
  readonly type: EventType;
  readonly at: Date;
  /** The run it belongs to, by number (resolved to an ID when the runs exist). */
  readonly run?: number;
  readonly payload?: Prisma.InputJsonObject;
}

export interface EntryFields {
  readonly status: EntryStatus;
  readonly progress: number;
  readonly episodesTotalOverride: number | null;
  readonly rating: number | null;
  readonly review: string | null;
  readonly notes: string | null;
  readonly isFavorite: boolean;
  readonly alertsEnabled: boolean | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly addedAt: Date;
  readonly updatedAt: Date;
}

export type SkipReason = 'kept' | 'unchanged' | 'older' | 'duplicate';

export type Plan =
  | { readonly kind: 'skip'; readonly reason: SkipReason }
  /** A title that was never on the shelf. */
  | {
      readonly kind: 'create';
      readonly fields: EntryFields;
      readonly runs: readonly RunDraft[];
      readonly events: readonly EventDraft[];
    }
  /** A title that was removed before: its entry (and history) comes back, with a new run. */
  | {
      readonly kind: 'revive';
      readonly entryId: string;
      readonly fields: EntryFields;
      readonly runs: readonly RunDraft[];
      readonly events: readonly EventDraft[];
    }
  /** A title already on the shelf, changed from the file. */
  | {
      readonly kind: 'update';
      readonly entryId: string;
      readonly data: Prisma.LibraryEntryUncheckedUpdateInput;
      /** Existing runs to change (closing the current one, reopening it, its rating). */
      readonly runUpdates: readonly {
        readonly id: string;
        readonly data: Prisma.ViewingRunUncheckedUpdateInput;
      }[];
      readonly events: readonly EventDraft[];
    };

const atMost = (date: Date | null, limit: Date): Date | null =>
  date !== null && date > limit ? limit : date;
const later = (a: Date, b: Date): Date => (a > b ? a : b);

/** The entry a title gets when the file is the only thing known about it. */
function fresh(
  row: ImportRow,
  title: TitleInfo,
  now: Date,
  firstRunNumber: number,
): { fields: EntryFields; runs: RunDraft[]; events: EventDraft[] } {
  const completed = row.status === 'completed';
  const rowStarted = atMost(row.startedAt, now);
  const rowCompleted = atMost(row.completedAt, now);
  // A viewing cannot end before it began; the later date was the one the person remembered.
  const startedAt = row.status === 'planned' ? null : (rowStarted ?? null);
  const completedAt = completed ? rowCompleted : null;
  const started =
    startedAt !== null && completedAt !== null && completedAt < startedAt ? completedAt : startedAt;
  const addedAt = atMost(row.addedAt, now) ?? now;
  const updatedAt = atMost(row.updatedAt, now) ?? now;

  const override = row.episodesTotalOverride;
  const total = effectiveTotal(override, title.episodesTotal);
  const progress = completed
    ? (total ?? row.progress)
    : total === null
      ? row.progress
      : Math.min(row.progress, total);

  const fields: EntryFields = {
    status: row.status,
    progress,
    episodesTotalOverride: override !== null && override >= progress ? override : null,
    rating: row.rating,
    review: row.review,
    notes: row.notes,
    isFavorite: row.isFavorite ?? false,
    alertsEnabled: row.alertsEnabled,
    startedAt: started,
    completedAt,
    addedAt,
    updatedAt,
  };

  // The viewings: the file's own, or one made from the entry's dates.
  const runs: RunDraft[] = [];
  if (row.runs.length > 0) {
    row.runs.forEach((run, index) => {
      const next = row.runs[index + 1];
      const last = index === row.runs.length - 1;
      const runStart = atMost(run.startedAt, now) ?? now;
      let finish: Date | null = atMost(run.finishedAt, now);
      if (last) {
        finish = completed ? (finish ?? completedAt ?? runStart) : null;
      } else {
        finish =
          finish ?? (next === undefined ? runStart : (atMost(next.startedAt, now) ?? runStart));
      }
      runs.push({
        runNumber: firstRunNumber + index,
        startedAt: runStart,
        finishedAt: finish === null ? null : later(finish, runStart),
        rating: run.rating,
        progressAtEnd: last ? (completed ? progress : null) : run.progressAtEnd,
      });
    });
  } else {
    const runStart = started ?? completedAt ?? updatedAt;
    runs.push({
      runNumber: firstRunNumber,
      startedAt: runStart,
      finishedAt: completed ? later(completedAt ?? updatedAt, runStart) : null,
      rating: row.rating,
      progressAtEnd: completed ? progress : null,
    });
  }

  const first = runs[0] as RunDraft;
  const events: EventDraft[] = [
    {
      type: 'entry_added',
      at: first.startedAt,
      payload: { status: row.status, imported: true },
    },
  ];
  runs.forEach((run, index) => {
    const last = index === runs.length - 1;
    events.push({
      type: 'run_started',
      at: run.startedAt,
      run: run.runNumber,
      payload: { run_number: run.runNumber },
    });
    const reached = last ? progress : (run.progressAtEnd ?? 0);
    if (reached > 0) {
      events.push({
        type: 'progress_changed',
        at: run.finishedAt ?? run.startedAt,
        run: run.runNumber,
        payload: { from: 0, to: reached, run: run.runNumber },
      });
    }
    if (run.finishedAt !== null) {
      events.push({
        type: 'run_completed',
        at: run.finishedAt,
        run: run.runNumber,
        payload: { run_number: run.runNumber },
      });
    }
  });
  const lastRun = runs[runs.length - 1] as RunDraft;
  const settled = lastRun.finishedAt ?? updatedAt;
  if (row.rating !== null) {
    events.push({
      type: 'rated',
      at: settled,
      run: lastRun.runNumber,
      payload: { from: null, to: row.rating },
    });
  }
  if (fields.isFavorite) events.push({ type: 'favorited', at: updatedAt });
  if (row.review !== null) {
    events.push({ type: 'reviewed', at: updatedAt, payload: { length: row.review.length } });
  }
  return { fields, runs, events };
}

/** The changes a file makes to an entry that is on the shelf (a skip when it changes nothing). */
function overwrite(row: ImportRow, title: TitleInfo, existing: ExistingEntry, now: Date): Plan {
  const at = atMost(row.updatedAt, now) ?? now;
  const data: Prisma.LibraryEntryUncheckedUpdateInput = {};
  const events: EventDraft[] = [];
  const runUpdates: { id: string; data: Prisma.ViewingRunUncheckedUpdateInput }[] = [];
  const current = [...existing.runs].sort((a, b) => b.runNumber - a.runNumber)[0];
  const runNumber = current?.runNumber ?? 1;
  const runRef = current === undefined ? {} : { run: current.runNumber };

  const total = effectiveTotal(existing.episodesTotalOverride, title.episodesTotal);
  const completed = row.status === 'completed';
  const progress = completed
    ? (total ?? row.progress)
    : total === null
      ? row.progress
      : Math.min(row.progress, total);

  const completedFile = atMost(row.completedAt, now);
  const rawStarted = atMost(row.startedAt, now);
  // The same normalisation as for a new entry, so importing the same file twice changes nothing.
  const startedFile =
    rawStarted !== null && completed && completedFile !== null && completedFile < rawStarted
      ? completedFile
      : rawStarted;

  if (row.status !== existing.status) {
    data.status = row.status;
    events.push({
      type: 'status_changed',
      at,
      payload: { from: existing.status, to: row.status },
    });
    if (completed) {
      data.completedAt = completedFile ?? existing.completedAt ?? null;
      data.startedAt = startedFile ?? existing.startedAt ?? completedFile ?? null;
      if (current !== undefined && current.finishedAt === null) {
        const finish = later(completedFile ?? at, current.startedAt);
        runUpdates.push({ id: current.id, data: { finishedAt: finish, progressAtEnd: progress } });
        events.push({
          type: 'run_completed',
          at: finish,
          ...runRef,
          payload: { run_number: runNumber },
        });
      }
    } else if (existing.status === 'completed') {
      // Leaving Completed corrects a mistake or resumes: the closed run is open again.
      data.completedAt = null;
      if (current !== undefined && current.finishedAt !== null) {
        runUpdates.push({ id: current.id, data: { finishedAt: null, progressAtEnd: null } });
      }
    }
    if (row.status === 'watching' && existing.startedAt === null && data.startedAt === undefined) {
      data.startedAt = startedFile ?? at;
    }
  } else if (completed) {
    if (completedFile !== null && completedFile.getTime() !== existing.completedAt?.getTime()) {
      data.completedAt = completedFile;
    }
  }
  if (
    startedFile !== null &&
    row.status !== 'planned' &&
    data.startedAt === undefined &&
    startedFile.getTime() !== existing.startedAt?.getTime()
  ) {
    data.startedAt = startedFile;
  }
  if (progress !== existing.progress) {
    data.progress = progress;
    events.push({
      type: 'progress_changed',
      at,
      ...runRef,
      payload: { from: existing.progress, to: progress, run: runNumber },
    });
  }
  if (row.rating !== null && row.rating !== existing.rating) {
    data.rating = row.rating;
    events.push({
      type: 'rated',
      at,
      ...runRef,
      payload: { from: existing.rating, to: row.rating },
    });
    if (current !== undefined) {
      const same = runUpdates.find((update) => update.id === current.id);
      if (same === undefined) runUpdates.push({ id: current.id, data: { rating: row.rating } });
      else same.data = { ...same.data, rating: row.rating };
    }
  }
  if (row.review !== null && row.review !== existing.review) {
    data.review = row.review;
    events.push({ type: 'reviewed', at, payload: { length: row.review.length } });
  }
  if (row.notes !== null && row.notes !== existing.notes) data.notes = row.notes;
  if (row.isFavorite !== null && row.isFavorite !== existing.isFavorite) {
    data.isFavorite = row.isFavorite;
    events.push({ type: row.isFavorite ? 'favorited' : 'unfavorited', at });
  }

  if (Object.keys(data).length === 0) return { kind: 'skip', reason: 'unchanged' };
  data.updatedAt = at;
  return { kind: 'update', entryId: existing.id, data, runUpdates, events };
}

/**
 * Decide what a row does. `existing` is the user's entry for the row's title, if they ever had
 * one (a removed one has `removedAt` set).
 *
 *  - not on the shelf: it is added, with the file's dates and viewings;
 *  - on the shelf: `keep_mine` leaves it; `overwrite` takes the file's status and progress, and
 *    its rating, review, notes, favourite mark and dates where the file has them; `newer_wins`
 *    does the same only when the file says it was changed after the entry here was (a file with
 *    no change date never wins).
 */
export function planRow(
  row: ImportRow,
  title: TitleInfo,
  existing: ExistingEntry | undefined,
  policy: ImportPolicy,
  now: Date,
): Plan {
  if (existing === undefined) {
    return { kind: 'create', ...fresh(row, title, now, 1) };
  }
  if (existing.removedAt !== null) {
    const lastRun = existing.runs.reduce((max, run) => Math.max(max, run.runNumber), 0);
    return { kind: 'revive', entryId: existing.id, ...fresh(row, title, now, lastRun + 1) };
  }
  if (policy === 'keep_mine') return { kind: 'skip', reason: 'kept' };
  if (policy === 'newer_wins') {
    const changed = row.updatedAt;
    if (changed === null || changed.getTime() <= existing.updatedAt.getTime()) {
      return { kind: 'skip', reason: 'older' };
    }
  }
  return overwrite(row, title, existing, now);
}

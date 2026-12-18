import type { AlertChoice, EntryStatus } from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import { notFound } from '../../../lib/errors.js';
import type { LibraryService } from '../../library/index.js';
import type { StoredStep } from './tools.js';

/** The parts of an entry a step can change, and so the parts an undo must check and restore. */
export interface Snapshot {
  readonly onShelf: boolean;
  readonly status: EntryStatus | null;
  readonly progress: number | null;
  readonly rating: number | null;
  readonly alerts: boolean | null;
}

export const NOT_ON_SHELF: Snapshot = {
  onShelf: false,
  status: null,
  progress: null,
  rating: null,
  alerts: null,
};

export type SnapshotOf = Snapshot & { entryId: string | null };

/**
 * Applies and reverts one validated step through the library service, like any other client. Shared by
 * the assistant's confirm/undo buttons and by the tools Hina's brain calls, so both change the library
 * in exactly the same way.
 */
export interface StepRunner {
  /** The entry's state for a title, with its id (null id: not on the shelf). */
  readonly snapshotOf: (userId: string, titleId: string) => Promise<SnapshotOf>;
  readonly strip: (found: SnapshotOf) => Snapshot;
  readonly runStep: (userId: string, step: StoredStep) => Promise<void>;
  /** Undo of one step: put back what `before` recorded, through the same service. */
  readonly compensate: (userId: string, step: StoredStep, before: Snapshot) => Promise<void>;
  /** Whether the entry is still as the confirmed action left it (so an undo cannot overwrite later changes). */
  readonly unchanged: (now: Snapshot, after: Snapshot) => boolean;
}

const alertValue = (choice: AlertChoice): boolean | null =>
  choice === 'on' ? true : choice === 'off' ? false : null;

export function createStepRunner(options: {
  readonly db: DbClient;
  readonly library: LibraryService;
}): StepRunner {
  const { db, library } = options;

  async function snapshotOf(userId: string, titleId: string): Promise<SnapshotOf> {
    const row = await db.libraryEntry.findFirst({
      where: { userId, titleId, removedAt: null },
      select: { id: true, status: true, progress: true, rating: true, alertsEnabled: true },
    });
    return row === null
      ? { ...NOT_ON_SHELF, entryId: null }
      : {
          onShelf: true,
          status: row.status,
          progress: row.progress,
          rating: row.rating,
          alerts: row.alertsEnabled,
          entryId: row.id,
        };
  }

  const strip = (found: SnapshotOf): Snapshot => ({
    onShelf: found.onShelf,
    status: found.status,
    progress: found.progress,
    rating: found.rating,
    alerts: found.alerts,
  });

  async function runStep(userId: string, step: StoredStep): Promise<void> {
    const current = await snapshotOf(userId, step.titleId);
    if (step.tool === 'add_to_library') {
      if (step.status === undefined) throw new Error('step without a status');
      await library.add(userId, { titleId: step.titleId, status: step.status });
      return;
    }
    if (current.entryId === null) throw notFound();
    const entryId = current.entryId;
    switch (step.tool) {
      case 'remove':
        await library.remove(userId, entryId);
        return;
      case 'set_status':
        await library.update(userId, entryId, { status: step.status });
        return;
      case 'set_progress':
        await library.progress(userId, entryId, { set: step.episode ?? 0 });
        return;
      case 'set_rating':
        await library.update(userId, entryId, { rating: step.rating ?? null });
        return;
      case 'set_alerts':
        await library.update(userId, entryId, {
          alertsEnabled: alertValue(step.alerts ?? 'default'),
        });
        return;
    }
  }

  async function compensate(userId: string, step: StoredStep, before: Snapshot): Promise<void> {
    const current = await snapshotOf(userId, step.titleId);
    switch (step.tool) {
      case 'add_to_library':
        if (current.entryId !== null) await library.remove(userId, current.entryId);
        return;
      case 'remove': {
        if (before.status === null) return;
        await library.add(userId, { titleId: step.titleId, status: before.status });
        const entry = await snapshotOf(userId, step.titleId);
        if (entry.entryId === null) return;
        if (
          before.progress !== null &&
          before.status !== 'completed' &&
          entry.progress !== before.progress
        ) {
          await library.progress(userId, entry.entryId, { set: before.progress });
        }
        if (before.rating !== null || before.alerts !== null) {
          await library.update(userId, entry.entryId, {
            ...(before.rating === null ? {} : { rating: before.rating }),
            ...(before.alerts === null ? {} : { alertsEnabled: before.alerts }),
          });
        }
        return;
      }
      case 'set_status': {
        if (current.entryId === null || before.status === null) return;
        await library.update(userId, current.entryId, { status: before.status });
        const after = await snapshotOf(userId, step.titleId);
        if (
          after.entryId !== null &&
          before.progress !== null &&
          before.status !== 'completed' &&
          after.progress !== before.progress
        ) {
          await library.progress(userId, after.entryId, { set: before.progress });
        }
        return;
      }
      case 'set_progress':
        if (current.entryId !== null && before.progress !== null) {
          await library.progress(userId, current.entryId, { set: before.progress });
        }
        return;
      case 'set_rating':
        if (current.entryId !== null) {
          await library.update(userId, current.entryId, { rating: before.rating });
        }
        return;
      case 'set_alerts':
        if (current.entryId !== null) {
          await library.update(userId, current.entryId, { alertsEnabled: before.alerts });
        }
        return;
    }
  }

  const unchanged = (now: Snapshot, after: Snapshot): boolean =>
    now.onShelf === after.onShelf &&
    now.status === after.status &&
    now.progress === after.progress &&
    now.rating === after.rating &&
    now.alerts === after.alerts;

  return { snapshotOf, strip, runStep, compensate, unchanged };
}

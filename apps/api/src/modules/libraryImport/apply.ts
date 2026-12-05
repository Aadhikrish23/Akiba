import type { DbTransaction } from '../../db/index.js';
import type { EntryFields, EventDraft, Plan, RunDraft } from './plan.js';

/**
 * Writes plans. Entries, viewings and events of the titles that are new to the shelf go in with a
 * handful of bulk statements (an import is thousands of rows); the few that change an existing
 * entry are written one by one. Events carry the date they belong to (`occurredAt`), and are only
 * ever inserted: the table is append-only.
 */

const BATCH = 500;
const batches = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(items.slice(i, i + BATCH));
  return out;
};

export interface Planned {
  readonly userId: string;
  readonly titleId: string;
  readonly plan: Plan;
}

export type Outcome = 'added' | 'updated' | 'skipped';

const entryData = (fields: EntryFields) => ({
  status: fields.status,
  progress: fields.progress,
  episodesTotalOverride: fields.episodesTotalOverride,
  rating: fields.rating,
  review: fields.review,
  notes: fields.notes,
  isFavorite: fields.isFavorite,
  alertsEnabled: fields.alertsEnabled,
  startedAt: fields.startedAt,
  completedAt: fields.completedAt,
  addedAt: fields.addedAt,
  updatedAt: fields.updatedAt,
});

type EventRow = {
  userId: string;
  entryId: string;
  titleId: string;
  runId: string | null;
  type: EventDraft['type'];
  payload: NonNullable<EventDraft['payload']>;
  occurredAt: Date;
};

/** Events in the order they happened, so the write order (`seq`) agrees with the dates. */
const inOrder = (events: readonly EventDraft[]): EventDraft[] =>
  events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.at.getTime() - b.event.at.getTime() || a.index - b.index)
    .map(({ event }) => event);

export function outcomeOf(plan: Plan): Outcome {
  if (plan.kind === 'skip') return 'skipped';
  return plan.kind === 'update' ? 'updated' : 'added';
}

/** Write the plans in one transaction. Returns the outcome of each, in order. */
export async function applyPlans(
  tx: DbTransaction,
  planned: readonly Planned[],
): Promise<Outcome[]> {
  const events: EventRow[] = [];
  const addEvents = (
    base: { userId: string; entryId: string; titleId: string },
    drafts: readonly EventDraft[],
    runIds: ReadonlyMap<number, string>,
  ): void => {
    for (const draft of inOrder(drafts)) {
      events.push({
        ...base,
        runId: draft.run === undefined ? null : (runIds.get(draft.run) ?? null),
        type: draft.type,
        payload: draft.payload ?? {},
        occurredAt: draft.at,
      });
    }
  };

  // New entries: all at once.
  const creates = planned.filter(
    (item): item is Planned & { plan: Extract<Plan, { kind: 'create' }> } =>
      item.plan.kind === 'create',
  );
  for (const part of batches(creates)) {
    const made = await tx.libraryEntry.createManyAndReturn({
      data: part.map((item) => ({
        userId: item.userId,
        titleId: item.titleId,
        ...entryData(item.plan.fields),
      })),
      select: { id: true, titleId: true, userId: true },
    });
    const entryOf = new Map(made.map((entry) => [`${entry.userId}:${entry.titleId}`, entry.id]));
    const runRows: { entryId: string; run: RunDraft }[] = [];
    for (const item of part) {
      const entryId = entryOf.get(`${item.userId}:${item.titleId}`) as string;
      for (const run of item.plan.runs) runRows.push({ entryId, run });
    }
    const runs = await tx.viewingRun.createManyAndReturn({
      data: runRows.map(({ entryId, run }) => ({
        entryId,
        runNumber: run.runNumber,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        rating: run.rating,
        progressAtEnd: run.progressAtEnd,
      })),
      select: { id: true, entryId: true, runNumber: true },
    });
    const runIdOf = new Map<string, Map<number, string>>();
    for (const run of runs) {
      const byNumber = runIdOf.get(run.entryId) ?? new Map<number, string>();
      byNumber.set(run.runNumber, run.id);
      runIdOf.set(run.entryId, byNumber);
    }
    for (const item of part) {
      const entryId = entryOf.get(`${item.userId}:${item.titleId}`) as string;
      addEvents(
        { userId: item.userId, entryId, titleId: item.titleId },
        item.plan.events,
        runIdOf.get(entryId) ?? new Map(),
      );
    }
  }

  // Everything else touches an entry that exists.
  for (const item of planned) {
    const { plan } = item;
    if (plan.kind === 'revive') {
      // Whatever was open when the title was removed is closed; the new viewing starts now.
      await tx.viewingRun.updateMany({
        where: { entryId: plan.entryId, finishedAt: null },
        data: { finishedAt: plan.runs[0]?.startedAt ?? new Date() },
      });
      await tx.libraryEntry.update({
        where: { id: plan.entryId },
        data: { ...entryData(plan.fields), removedAt: null },
      });
      const made = await tx.viewingRun.createManyAndReturn({
        data: plan.runs.map((run) => ({ entryId: plan.entryId, ...run })),
        select: { id: true, runNumber: true },
      });
      addEvents(
        { userId: item.userId, entryId: plan.entryId, titleId: item.titleId },
        plan.events,
        new Map(made.map((run) => [run.runNumber, run.id])),
      );
    } else if (plan.kind === 'update') {
      for (const update of plan.runUpdates) {
        await tx.viewingRun.update({ where: { id: update.id }, data: update.data });
      }
      await tx.libraryEntry.update({ where: { id: plan.entryId }, data: plan.data });
      const runs = await tx.viewingRun.findMany({
        where: { entryId: plan.entryId },
        select: { id: true, runNumber: true },
      });
      addEvents(
        { userId: item.userId, entryId: plan.entryId, titleId: item.titleId },
        plan.events,
        new Map(runs.map((run) => [run.runNumber, run.id])),
      );
    }
  }

  for (const part of batches(events)) {
    await tx.event.createMany({ data: part });
  }
  return planned.map((item) => outcomeOf(item.plan));
}

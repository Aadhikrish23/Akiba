import {
  type ActionStatus,
  type ActionStep,
  type AlertChoice,
  type AssistantAction,
  type EntryStatus,
} from '@akiba/shared';
import { z } from 'zod';
import type { DbClient } from '../../../db/index.js';
import { HttpError, notFound } from '../../../lib/errors.js';
import type { LibraryService } from '../../library/index.js';
import { loadCards } from '../../titles/catalog.js';
import type { StoredStep } from './tools.js';

/** A proposal nobody answers lapses after this long. */
export const PROPOSAL_TTL_MS = 60 * 60_000;
/** A confirmed change can be undone for this long. */
export const UNDO_WINDOW_MS = 24 * 60 * 60_000;

/** The parts of an entry a step can change, and so the parts an undo must check and restore. */
export interface Snapshot {
  readonly onShelf: boolean;
  readonly status: EntryStatus | null;
  readonly progress: number | null;
  readonly rating: number | null;
  readonly alerts: boolean | null;
}

const NOT_ON_SHELF: Snapshot = {
  onShelf: false,
  status: null,
  progress: null,
  rating: null,
  alerts: null,
};

interface StepOutcome {
  readonly outcome: 'done' | 'skipped' | 'failed';
  readonly note: string | null;
  readonly before: Snapshot;
  readonly after: Snapshot;
}

const stepSchema = z.object({
  tool: z.enum([
    'add_to_library',
    'set_status',
    'set_progress',
    'set_rating',
    'set_alerts',
    'remove',
  ]),
  titleId: z.uuid(),
  status: z.enum(['watching', 'completed', 'planned', 'on_hold', 'dropped']).optional(),
  episode: z.number().int().min(0).optional(),
  rating: z.number().int().min(1).max(10).optional(),
  alerts: z.enum(['on', 'off', 'default']).optional(),
  description: z.string(),
});
const snapshotSchema = z.object({
  onShelf: z.boolean(),
  status: z.enum(['watching', 'completed', 'planned', 'on_hold', 'dropped']).nullable(),
  progress: z.number().nullable(),
  rating: z.number().nullable(),
  alerts: z.boolean().nullable(),
});
const outcomeSchema = z.object({
  outcome: z.enum(['done', 'skipped', 'failed']),
  note: z.string().nullable(),
  before: snapshotSchema,
  after: snapshotSchema,
});

const problem = (status: number, code: string, slug: string, title: string, detail: string) =>
  new HttpError({ status, code, slug, title, detail });

const alreadyAnswered = (status: ActionStatus): HttpError =>
  problem(
    409,
    'AI_ACTION_NOT_PENDING',
    'ai-action-not-pending',
    'This change was already answered',
    status === 'expired'
      ? 'This proposal expired. Ask again if you still want it.'
      : `This change is already ${status}.`,
  );

export interface ActionsService {
  /** Store a proposal. Nothing about the library changes. */
  propose(input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly steps: readonly StoredStep[];
  }): Promise<string>;
  attach(actionId: string, messageId: string): Promise<void>;
  /** The actions as the API shows them, by id (an expired proposal is marked as such first). */
  views(userId: string, ids: readonly string[]): Promise<Map<string, AssistantAction>>;
  get(userId: string, id: string): Promise<AssistantAction>;
  /** Apply a proposal. Only the confirm route calls this; no chat text ever does. */
  confirm(userId: string, id: string): Promise<AssistantAction>;
  cancel(userId: string, id: string): Promise<AssistantAction>;
  undo(userId: string, id: string): Promise<AssistantAction>;
  /** Mark lapsed proposals expired (the retention job). */
  expireStale(): Promise<number>;
}

export function createActionsService(options: {
  readonly db: DbClient;
  readonly library: LibraryService;
  readonly now?: () => Date;
}): ActionsService {
  const { db, library } = options;
  const now = options.now ?? (() => new Date());

  async function snapshotOf(
    userId: string,
    titleId: string,
  ): Promise<Snapshot & { entryId: string | null }> {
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

  const strip = (found: Snapshot & { entryId: string | null }): Snapshot => ({
    onShelf: found.onShelf,
    status: found.status,
    progress: found.progress,
    rating: found.rating,
    alerts: found.alerts,
  });

  const alertValue = (choice: AlertChoice): boolean | null =>
    choice === 'on' ? true : choice === 'off' ? false : null;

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

  /** Undo of one step: put back what `before` recorded, through the same service. */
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

  /** Whether the entry is still as the confirmed action left it (so an undo cannot overwrite later changes). */
  const unchanged = (now: Snapshot, after: Snapshot): boolean =>
    now.onShelf === after.onShelf &&
    now.status === after.status &&
    now.progress === after.progress &&
    now.rating === after.rating &&
    now.alerts === after.alerts;

  async function expireOne(row: { id: string; status: string; expiresAt: Date }): Promise<string> {
    if (row.status === 'proposed' && row.expiresAt <= now()) {
      await db.aiAction.updateMany({
        where: { id: row.id, status: 'proposed' },
        data: { status: 'expired', resolvedAt: now() },
      });
      return 'expired';
    }
    return row.status;
  }

  async function view(
    userId: string,
    ids: readonly string[],
  ): Promise<Map<string, AssistantAction>> {
    const rows = await db.aiAction.findMany({ where: { userId, id: { in: [...ids] } } });
    const parsed = rows.map((row) => ({
      row,
      steps: z.array(stepSchema).catch([]).parse(row.steps),
      outcomes: z.array(outcomeSchema).catch([]).parse(row.outcome),
    }));
    const titleIds = [...new Set(parsed.flatMap((p) => p.steps.map((s) => s.titleId)))];
    const cards = new Map(
      (await loadCards(db, titleIds, userId, true)).map((card) => [card.id, card]),
    );
    const out = new Map<string, AssistantAction>();
    for (const { row, steps, outcomes } of parsed) {
      const status = (await expireOne(row)) as ActionStatus;
      const shown: ActionStep[] = steps.flatMap((step, index) => {
        const card = cards.get(step.titleId);
        if (card === undefined) return [];
        const result = outcomes[index];
        return [
          {
            tool: step.tool,
            title: card,
            description: step.description,
            ...(step.status === undefined ? {} : { status: step.status }),
            ...(step.episode === undefined ? {} : { episode: step.episode }),
            ...(step.rating === undefined ? {} : { rating: step.rating }),
            ...(step.alerts === undefined ? {} : { alerts: step.alerts }),
            outcome: result?.outcome ?? null,
            note: result?.note ?? null,
          },
        ];
      });
      const undoableUntil =
        status === 'confirmed' && row.confirmedAt !== null
          ? new Date(row.confirmedAt.getTime() + UNDO_WINDOW_MS)
          : null;
      out.set(row.id, {
        id: row.id,
        status,
        steps: shown,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        undoableUntil:
          undoableUntil !== null && undoableUntil > now() ? undoableUntil.toISOString() : null,
      });
    }
    return out;
  }

  async function get(userId: string, id: string): Promise<AssistantAction> {
    const found = (await view(userId, [id])).get(id);
    if (found === undefined) throw notFound();
    return found;
  }

  async function own(userId: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
    const row = await db.aiAction.findFirst({ where: { id, userId } });
    if (row === null) throw notFound();
    return row;
  }

  return {
    async propose({ userId, conversationId, steps }) {
      const at = now();
      const row = await db.aiAction.create({
        data: {
          userId,
          conversationId,
          status: 'proposed',
          steps: steps.map((step) => ({ ...step })),
          createdAt: at,
          expiresAt: new Date(at.getTime() + PROPOSAL_TTL_MS),
        },
        select: { id: true },
      });
      return row.id;
    },

    async attach(actionId, messageId) {
      await db.aiAction.update({ where: { id: actionId }, data: { messageId } });
    },

    views: view,
    get,

    async confirm(userId, id) {
      const row = await own(userId, id);
      const at = now();
      if ((await expireOne(row)) === 'expired') throw alreadyAnswered('expired');
      // Claim the proposal atomically: two clicks, or two devices, run it once.
      const claimed = await db.aiAction.updateMany({
        where: { id, userId, status: 'proposed', expiresAt: { gt: at } },
        data: { status: 'confirmed', confirmedAt: at },
      });
      if (claimed.count === 0) {
        throw alreadyAnswered((await own(userId, id)).status as ActionStatus);
      }
      const steps = z.array(stepSchema).parse(row.steps) as StoredStep[];
      const outcomes: StepOutcome[] = [];
      for (const step of steps) {
        const before = strip(await snapshotOf(userId, step.titleId));
        try {
          await runStep(userId, step);
          const after = strip(await snapshotOf(userId, step.titleId));
          outcomes.push({ outcome: 'done', note: null, before, after });
        } catch (error) {
          const note =
            error instanceof HttpError && error.status < 500
              ? error.detail
              : 'This change could not be applied.';
          outcomes.push({ outcome: 'failed', note, before, after: before });
        }
      }
      const anyDone = outcomes.some((o) => o.outcome === 'done');
      await db.aiAction.update({
        where: { id },
        data: {
          status: anyDone ? 'confirmed' : 'failed',
          outcome: outcomes.map((o) => ({ ...o, before: { ...o.before }, after: { ...o.after } })),
          resolvedAt: now(),
        },
      });
      return get(userId, id);
    },

    async cancel(userId, id) {
      const row = await own(userId, id);
      if ((await expireOne(row)) === 'expired') throw alreadyAnswered('expired');
      const result = await db.aiAction.updateMany({
        where: { id, userId, status: 'proposed' },
        data: { status: 'cancelled', resolvedAt: now() },
      });
      if (result.count === 0) throw alreadyAnswered((await own(userId, id)).status as ActionStatus);
      return get(userId, id);
    },

    async undo(userId, id) {
      const row = await own(userId, id);
      if (row.status !== 'confirmed' || row.confirmedAt === null) {
        throw alreadyAnswered(row.status as ActionStatus);
      }
      if (now().getTime() > row.confirmedAt.getTime() + UNDO_WINDOW_MS) {
        throw problem(
          409,
          'AI_UNDO_EXPIRED',
          'ai-undo-expired',
          'Too late to undo',
          'Changes can only be undone for 24 hours. You can change the entry yourself.',
        );
      }
      const steps = z.array(stepSchema).parse(row.steps) as StoredStep[];
      const outcomes = z.array(outcomeSchema).parse(row.outcome);
      const done = steps.flatMap((step, index) => {
        const outcome = outcomes[index];
        return outcome?.outcome === 'done' ? [{ step, outcome }] : [];
      });
      // Check everything first, so a refusal leaves the library exactly as it is.
      // What matters is the entry's final state, so each title is compared with its LAST step.
      const lastOfTitle = new Map(done.map(({ step, outcome }) => [step.titleId, outcome]));
      for (const [titleId, outcome] of lastOfTitle) {
        const current = strip(await snapshotOf(userId, titleId));
        if (!unchanged(current, outcome.after)) {
          throw problem(
            409,
            'AI_UNDO_CONFLICT',
            'ai-undo-conflict',
            'It changed since',
            'That entry has changed since this edit, so undoing could overwrite your newer change. Nothing was undone; you can adjust it by hand.',
          );
        }
      }
      // Claim the undo, then put things back in the reverse order.
      const claimed = await db.aiAction.updateMany({
        where: { id, userId, status: 'confirmed' },
        data: { status: 'undone', undoneAt: now() },
      });
      if (claimed.count === 0)
        throw alreadyAnswered((await own(userId, id)).status as ActionStatus);
      for (const { step, outcome } of [...done].reverse()) {
        await compensate(userId, step, outcome.before);
      }
      return get(userId, id);
    },

    async expireStale() {
      const result = await db.aiAction.updateMany({
        where: { status: 'proposed', expiresAt: { lte: now() } },
        data: { status: 'expired', resolvedAt: now() },
      });
      return result.count;
    },
  };
}

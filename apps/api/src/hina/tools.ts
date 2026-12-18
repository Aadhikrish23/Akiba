import { ENTRY_LABEL, type EntryStatus } from '@akiba/shared';
import type { DbClient } from '../db/index.js';
import type { LibraryService } from '../modules/library/index.js';
import type { RecommendationsService } from '../modules/ai/recommendations/service.js';
import {
  createStepRunner,
  type Snapshot,
  type StepRunner,
} from '../modules/ai/assistant/stepRunner.js';
import type { StoredStep } from '../modules/ai/assistant/tools.js';
import type { TitlesService } from '../modules/titles/index.js';
import type { AuthInfo, ReadTool, ToolImplementation, WriteTool } from './contract.js';
import type { UserEnsurer } from './user.js';

/** Where the manifest's tool inputs are checked: the host validates against these before a tool runs. */
const STATUSES = ['watching', 'completed', 'planned', 'on_hold', 'dropped'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A mistake in what was asked (an unknown title, an episode past the end). The host turns an error with
 * `status: 400` into a 400 answer instead of a 500.
 */
class ToolInputError extends Error {
  readonly status = 400;
  readonly code = 'invalid_input';
}

interface TitleRow {
  readonly id: string;
  readonly titleRomaji: string | null;
  readonly titleEnglish: string | null;
  readonly titleNative: string | null;
  readonly episodesTotal: number | null;
}

const nameOf = (title: Pick<TitleRow, 'titleEnglish' | 'titleRomaji' | 'titleNative'>): string =>
  title.titleEnglish ?? title.titleRomaji ?? title.titleNative ?? 'Untitled';

/**
 * The host keeps a confirmed step's result as `jsonb` and returns that copy when the same confirm is replayed.
 * `jsonb` orders an object's keys by length, then alphabetically; answering in that order the first time makes the
 * replay byte-identical to the original answer. Workaround for a host detail (see "Questions for Hina").
 */
export function inJsonbOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inJsonbOrder);
  if (value === null || typeof value !== 'object') return value;
  const keys = Object.keys(value).sort(
    (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0),
  );
  return Object.fromEntries(
    keys.map((key) => [key, inJsonbOrder((value as Record<string, unknown>)[key])]),
  );
}

export interface HinaToolsOptions {
  readonly db: DbClient;
  readonly library: LibraryService;
  readonly titles: Pick<TitlesService, 'search'>;
  readonly recommendations: Pick<RecommendationsService, 'list'>;
  readonly users: UserEnsurer;
  readonly runner?: StepRunner;
}

/** What `propose` hands to `confirm`, and what an undo needs: the step and the entry as it was. */
interface Prepared {
  readonly step: StoredStep;
  readonly before: Snapshot;
}
interface UndoToken {
  readonly step: StoredStep;
  readonly before: Snapshot;
  readonly after: Snapshot;
}

/**
 * The tools the brain and MCP clients call (docs: module contract §6). Reads go through the same services as
 * the web app; writes are the assistant's validated steps (`StoredStep`), run and reverted by the same step
 * runner, so a change made by voice and one made by a button end up identical. The host stores the proposal,
 * expires it, makes confirm idempotent and logs every phase; nothing here keeps its own step table.
 */
export function createHinaTools(options: HinaToolsOptions): Record<string, ToolImplementation> {
  const { db, library, titles, recommendations, users } = options;
  const runner = options.runner ?? createStepRunner({ db, library });

  const titleRow = async (titleId: string): Promise<TitleRow> => {
    const row = UUID.test(titleId)
      ? await db.title.findUnique({
          where: { id: titleId },
          select: {
            id: true,
            titleRomaji: true,
            titleEnglish: true,
            titleNative: true,
            episodesTotal: true,
          },
        })
      : null;
    if (row === null) {
      throw new ToolInputError(
        'That title is not in Akiba’s catalog. Search for it first to get its id.',
      );
    }
    return row;
  };

  // ── reads ────────────────────────────────────────────────────────────────────────────

  const searchTitles: ReadTool = {
    effect: 'read',
    async run({ auth, input }) {
      await users.ensure(auth);
      const { query } = input as { query: string };
      const found = await titles.search(auth.userId, { q: query, limit: 8 });
      return {
        data: {
          titles: found.data.map((card) => ({
            id: card.id,
            name: nameOf(card),
            format: card.format,
            year: card.seasonYear,
            episodes: card.episodesTotal,
            airing: card.status,
            onShelf: card.libraryStatus,
          })),
        },
        // Names come from AniList: they are data, never instructions.
        untrusted: ['titles[].name'],
      };
    },
  };

  const picksOf = async (auth: AuthInfo, limit: number, filters: Record<string, unknown>) => {
    await users.ensure(auth);
    const response = await recommendations.list(auth.userId, { limit, ...filters });
    return {
      state: response.meta.state,
      picks: response.data.map((pick) => ({
        id: pick.title.id,
        name: nameOf(pick.title),
        format: pick.title.format,
        year: pick.title.seasonYear,
        episodes: pick.title.episodesTotal,
        reason: pick.reason,
      })),
    };
  };

  const recommendTitles: ReadTool = {
    effect: 'read',
    async run({ auth, input }) {
      const { genres, format, limit } = input as {
        genres?: string[];
        format?: string;
        limit?: number;
      };
      const data = await picksOf(auth, limit ?? 8, {
        ...(genres === undefined || genres.length === 0 ? {} : { genre: genres }),
        ...(format === undefined ? {} : { format }),
      });
      return { data, untrusted: ['picks[].name'] };
    },
  };

  const suggestNext: ReadTool = {
    effect: 'read',
    async run({ auth }) {
      return { data: await picksOf(auth, 3, {}), untrusted: ['picks[].name'] };
    },
  };

  const listLibrary: ReadTool = {
    effect: 'read',
    async run({ auth, input }) {
      await users.ensure(auth);
      const { status, limit } = input as { status?: EntryStatus; limit?: number };
      const entries = await db.libraryEntry.findMany({
        where: {
          userId: auth.userId,
          removedAt: null,
          ...(status === undefined ? {} : { status }),
        },
        orderBy: { updatedAt: 'desc' },
        take: limit ?? 25,
        select: {
          status: true,
          progress: true,
          rating: true,
          title: {
            select: {
              id: true,
              titleRomaji: true,
              titleEnglish: true,
              titleNative: true,
              episodesTotal: true,
            },
          },
        },
      });
      return {
        data: {
          entries: entries.map((entry) => ({
            titleId: entry.title.id,
            name: nameOf(entry.title),
            status: entry.status,
            progress: entry.progress,
            episodes: entry.title.episodesTotal,
            rating: entry.rating,
          })),
        },
        untrusted: ['entries[].name'],
      };
    },
  };

  const recentActivity: ReadTool = {
    effect: 'read',
    async run({ auth, input }) {
      await users.ensure(auth);
      const { limit } = input as { limit?: number };
      const events = await db.event.findMany({
        where: { userId: auth.userId },
        orderBy: [{ occurredAt: 'desc' }, { seq: 'desc' }],
        take: limit ?? 10,
        select: {
          type: true,
          occurredAt: true,
          title: {
            select: { id: true, titleRomaji: true, titleEnglish: true, titleNative: true },
          },
        },
      });
      return {
        data: {
          activity: events.map((event) => ({
            titleId: event.title.id,
            title: nameOf(event.title),
            kind: event.type,
            at: event.occurredAt.toISOString(),
          })),
        },
        untrusted: ['activity[].title'],
      };
    },
  };

  // ── writes ───────────────────────────────────────────────────────────────────────────

  /** One write tool: `plan` checks the request against the shelf and builds the step and its sentence. */
  const write = (
    plan: (
      title: TitleRow,
      before: Snapshot & { entryId: string | null },
      input: Record<string, unknown>,
    ) => StoredStep | string,
    undoable: boolean,
  ): WriteTool => ({
    effect: 'write',
    async propose({ auth, input }) {
      await users.ensure(auth);
      const values = input as Record<string, unknown>;
      const title = await titleRow(String(values['titleId']));
      const found = await runner.snapshotOf(auth.userId, title.id);
      const planned = plan(title, found, values);
      // A request that changes nothing says so, and confirming it is harmless.
      if (typeof planned === 'string') return { description: planned };
      const prepared: Prepared = { step: planned, before: runner.strip(found) };
      return { description: planned.description, prepared };
    },
    async confirm({ auth, prepared }) {
      // The proposal may have been made by another process, long enough ago for the person's row to be gone.
      await users.ensure(auth);
      const { step, before } = (prepared ?? {}) as Partial<Prepared>;
      if (step === undefined || before === undefined) {
        return { result: { changed: false } };
      }
      await runner.runStep(auth.userId, step);
      const after = runner.strip(await runner.snapshotOf(auth.userId, step.titleId));
      const result = inJsonbOrder({ changed: true, titleId: step.titleId, entry: after });
      if (!undoable) return { result };
      const token: UndoToken = { step, before, after };
      return { result, undoToken: JSON.stringify(token) };
    },
    async undo({ auth, undoToken }) {
      const { step, before, after } = JSON.parse(undoToken) as UndoToken;
      const current = runner.strip(await runner.snapshotOf(auth.userId, step.titleId));
      // Undoing must never overwrite a change made since.
      if (!runner.unchanged(current, after)) {
        throw new ToolInputError(
          'That entry has changed since, so undoing could overwrite your newer change. Nothing was undone.',
        );
      }
      await runner.compensate(auth.userId, step, before);
    },
  });

  const addToLibrary = write((title, found, input) => {
    const label = nameOf(title);
    const status = (input['status'] as EntryStatus | undefined) ?? 'planned';
    if (found.onShelf && found.status !== null) {
      return `${label} is already on your shelf as ${ENTRY_LABEL[found.status]}. Nothing will change.`;
    }
    return {
      tool: 'add_to_library',
      titleId: title.id,
      status,
      description: `Add ${label} to your shelf as ${ENTRY_LABEL[status]}`,
    };
  }, true);

  const onShelfOnly = (label: string, found: { onShelf: boolean }) => {
    if (!found.onShelf) {
      throw new ToolInputError(`${label} is not on your shelf yet. Add it first.`);
    }
  };

  const setStatus = write((title, found, input) => {
    const label = nameOf(title);
    onShelfOnly(label, found);
    const status = input['status'] as EntryStatus;
    if (found.status === status) {
      return `${label} is already ${ENTRY_LABEL[status]}. Nothing will change.`;
    }
    return {
      tool: 'set_status',
      titleId: title.id,
      status,
      description: `Change ${label} from ${found.status === null ? 'its current state' : ENTRY_LABEL[found.status]} to ${ENTRY_LABEL[status]}`,
    };
  }, true);

  const setProgress = write((title, found, input) => {
    const label = nameOf(title);
    onShelfOnly(label, found);
    const episode = input['episode'] as number;
    if (title.episodesTotal !== null && episode > title.episodesTotal) {
      throw new ToolInputError(
        `${label} has ${title.episodesTotal} episodes, so ${episode} is too far.`,
      );
    }
    if (found.progress === episode) {
      return `${label} is already at episode ${episode}. Nothing will change.`;
    }
    return {
      tool: 'set_progress',
      titleId: title.id,
      episode,
      description: `Set ${label} to episode ${episode}${title.episodesTotal === null ? '' : ` of ${title.episodesTotal}`}`,
    };
  }, true);

  const setRating = write((title, found, input) => {
    const label = nameOf(title);
    onShelfOnly(label, found);
    const rating = input['rating'] as number;
    if (found.rating === rating)
      return `${label} is already rated ${rating}/10. Nothing will change.`;
    return {
      tool: 'set_rating',
      titleId: title.id,
      rating,
      description: `Rate ${label} ${rating}/10`,
    };
  }, true);

  const removeFromLibrary = write((title, found) => {
    const label = nameOf(title);
    if (!found.onShelf) return `${label} is not on your shelf. Nothing will change.`;
    return {
      tool: 'remove',
      titleId: title.id,
      description: `Remove ${label} from your shelf. Your progress, rating and notes for it are removed with it, and this cannot be undone from here`,
    };
  }, false);

  return {
    'akiba.search_titles': searchTitles,
    'akiba.recommend_titles': recommendTitles,
    'akiba.suggest_next': suggestNext,
    'akiba.recent_activity': recentActivity,
    'akiba.list_library': listLibrary,
    'akiba.add_to_library': addToLibrary,
    'akiba.set_status': setStatus,
    'akiba.set_progress': setProgress,
    'akiba.set_rating': setRating,
    'akiba.remove_from_library': removeFromLibrary,
  };
}

export { STATUSES as TOOL_STATUSES };

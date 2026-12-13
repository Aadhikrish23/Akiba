import type {
  ImportJob,
  ImportPolicy,
  ImportPreview,
  ImportProblem,
  ImportSource as SourceChoice,
} from '@akiba/shared';
import { Prisma, type DbClient, type DbTransaction } from '../../db/index.js';
import type { Logger } from '../../lib/logger.js';
import type { TitleResolver } from '../../mapping/index.js';
import { UnresolvableTitleError } from '../../mapping/index.js';
import { SourcesUnavailableError, type SourceGateway } from '../../sources/gateway.js';
import type { SourceTitle } from '../../sources/types.js';
import { notFound } from '../../lib/errors.js';
import { csvCell } from '../account/account.service.js';
import { replaceGenres } from '../titles/catalog.js';
import { applyPlans, type Outcome } from './apply.js';
import { importInProgress, importEmptyBody } from './errors.js';
import { datasetExtras, matchLocal } from './match.js';
import { parseUpload } from './parse.js';
import { planRow, type ExistingEntry, type Plan, type TitleInfo } from './plan.js';
import {
  deserializeRow,
  serializeRow,
  type ImportRow,
  type ParsedImport,
  type RejectedRow,
} from './rows.js';

/**
 * The library import (doc 07 §6). Three steps, as the person sees them:
 *
 *  - `preview`: read the file and match its titles against what Akiba already holds. No network,
 *    nothing written. Says how many titles would be added, are already there, or cannot be used.
 *  - `start`: the same matching, then everything matched is written at once, in one transaction,
 *    with the file's own start and finish dates. Titles Akiba has never seen are queued
 *    (`import_item`, state `pending`).
 *  - `resolvePending`, run by the `import-resolve` job: looks the queued titles up in batches
 *    within the sources' rate limits, creates them in the catalog and adds them to the shelf.
 *
 * Every row belongs to the authenticated user; nothing here reads or writes anyone else's shelf.
 */

export interface ImportService {
  preview(userId: string, source: SourceChoice, file: Buffer): Promise<ImportPreview>;
  start(
    userId: string,
    source: SourceChoice,
    policy: ImportPolicy,
    file: Buffer,
  ): Promise<ImportJob>;
  get(userId: string, importId: string): Promise<ImportJob>;
  /** The newest few imports, newest first. */
  list(userId: string): Promise<ImportJob[]>;
  /** CSV of the rows that were not found or failed. */
  report(userId: string, importId: string): Promise<string>;
  /** Stop a running import: titles not looked up yet are listed as not found. */
  cancel(userId: string, importId: string): Promise<ImportJob>;
  /** One run of the `import-resolve` job. */
  resolvePending(): Promise<ResolveSummary>;
}

export interface ResolveSummary {
  readonly picked: number;
  readonly added: number;
  readonly notFound: number;
  readonly failed: number;
  readonly deferred: number;
  /** True when the sources could not answer (the rest waits for the next run). */
  readonly stopped: boolean;
}

export interface ImportServiceOptions {
  readonly db: DbClient;
  readonly gateway: SourceGateway;
  readonly resolver: TitleResolver;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** How long a title whose lookup failed waits before the next try. Default 2 minutes. */
  readonly retryAfterMs?: number;
  /** A title still unconfirmed this long after the file was read is given up on, however few tries it has had. */
  readonly giveUpAfterMs?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLICIES: readonly ImportPolicy[] = ['keep_mine', 'newer_wins', 'overwrite'];

/** Titles looked up per run: 3 AniList calls, well inside its 30 a minute. */
export const RESOLVE_BATCH = 150;
/** One-by-one lookups at the fallback per run (it allows 3 a second, 60 a minute). */
const FALLBACK_PER_RUN = 10;
/** An item whose lookup failed is not tried again for this long. */
const RETRY_AFTER_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const KEEP_JOBS_MS = 90 * 24 * 60 * 60 * 1000;
const PROBLEMS_SHOWN = 10;

const NO_ID = 'No AniList or MyAnimeList ID.';
const NOT_AT_SOURCES = 'Not found at AniList or MyAnimeList.';
const ADULT = 'Adult-rated. Turn on adult titles in Settings and import again.';

type Client = DbClient | DbTransaction;

/** What became of one row, before anything is written. */
type Classified =
  | { readonly kind: 'rejected'; readonly row: RejectedRow }
  | { readonly kind: 'blocked'; readonly row: ImportRow; readonly reason: string }
  | { readonly kind: 'lookup'; readonly row: ImportRow }
  | {
      readonly kind: 'matched';
      readonly row: ImportRow;
      readonly title: TitleInfo;
      readonly existing: ExistingEntry | undefined;
      /** Second row of the file for the same title: the first one decided. */
      readonly duplicate: boolean;
    };

const sourceFor = (choice: SourceChoice, parsed: ParsedImport) =>
  choice === 'anilist' ? ('anilist_xml' as const) : parsed.format;

export function createImportService(options: ImportServiceOptions): ImportService {
  const { db, gateway, resolver, logger } = options;
  const now = options.now ?? (() => new Date());

  // ── Matching a parsed file against the database ────────────────────────────────

  async function classify(
    client: Client,
    userId: string,
    parsed: ParsedImport,
  ): Promise<Classified[]> {
    const rows = parsed.rows;
    const matches = await matchLocal(
      client,
      rows.map((row) => row.ids),
    );
    const unmatched = rows.flatMap((row, index) => (matches[index] === null ? [index] : []));
    const extras = await datasetExtras(
      client,
      unmatched.map((index) => (rows[index] as ImportRow).ids),
    );
    const lookupIds = new Map<number, boolean>();
    unmatched.forEach((index, at) => {
      const row = rows[index] as ImportRow;
      lookupIds.set(
        index,
        row.ids.anilist !== undefined ||
          row.ids.mal !== undefined ||
          (extras[at] ?? []).some((ref) => ref.source !== 'kitsu'),
      );
    });

    const titleIds = [
      ...new Set(matches.flatMap((match) => (match === null ? [] : [match.titleId]))),
    ];
    const [user, titles, entries] = await Promise.all([
      client.user.findUnique({ where: { id: userId }, select: { showAdult: true } }),
      client.title.findMany({
        where: { id: { in: titleIds } },
        select: { id: true, episodesTotal: true, isAdult: true },
      }),
      client.libraryEntry.findMany({
        where: { userId, titleId: { in: titleIds } },
        select: {
          id: true,
          titleId: true,
          status: true,
          progress: true,
          episodesTotalOverride: true,
          rating: true,
          review: true,
          notes: true,
          isFavorite: true,
          startedAt: true,
          completedAt: true,
          updatedAt: true,
          removedAt: true,
          runs: {
            select: {
              id: true,
              runNumber: true,
              startedAt: true,
              finishedAt: true,
              rating: true,
              progressAtEnd: true,
            },
          },
        },
      }),
    ]);
    const showAdult = user?.showAdult === true;
    const titleOf = new Map(titles.map((title) => [title.id, title]));
    const entryOf = new Map(entries.map((entry) => [entry.titleId, entry]));

    const seen = new Set<string>();
    const classified: Classified[] = [];
    rows.forEach((row, index) => {
      const match = matches[index];
      if (match === null || match === undefined) {
        classified.push(
          lookupIds.get(index) === true
            ? { kind: 'lookup', row }
            : { kind: 'blocked', row, reason: NO_ID },
        );
        return;
      }
      const title = titleOf.get(match.titleId);
      if (title === undefined) {
        classified.push({ kind: 'lookup', row });
        return;
      }
      if (title.isAdult && !showAdult) {
        classified.push({ kind: 'blocked', row, reason: ADULT });
        return;
      }
      const entry = entryOf.get(title.id);
      classified.push({
        kind: 'matched',
        row,
        title,
        existing: entry,
        duplicate: seen.has(title.id),
      });
      seen.add(title.id);
    });
    // Rejected rows come last in the list but keep their own position for the report.
    return [...classified, ...parsed.rejected.map((row) => ({ kind: 'rejected' as const, row }))];
  }

  const planFor = (item: Extract<Classified, { kind: 'matched' }>, policy: ImportPolicy): Plan =>
    item.duplicate
      ? { kind: 'skip', reason: 'duplicate' }
      : planRow(item.row, item.title, item.existing, policy, now());

  // ── Preview ──────────────────────────────────────────────────────────────────────

  async function preview(
    userId: string,
    source: SourceChoice,
    file: Buffer,
  ): Promise<ImportPreview> {
    if (file.length === 0) throw importEmptyBody();
    const parsed = await parseUpload(file, source);
    const items = await classify(db, userId, parsed);

    let toLookUp = 0;
    let willAdd = 0;
    let alreadyHave = 0;
    let notFoundCount = 0;
    const wouldChange = { keep_mine: 0, newer_wins: 0, overwrite: 0 };
    const problems: ImportProblem[] = [];
    const problem = (position: number, name: string | null, reason: string): void => {
      notFoundCount += 1;
      if (problems.length < PROBLEMS_SHOWN) problems.push({ position, name, reason });
    };

    for (const item of items) {
      if (item.kind === 'rejected') problem(item.row.position, item.row.name, item.row.reason);
      else if (item.kind === 'blocked') problem(item.row.position, item.row.name, item.reason);
      else if (item.kind === 'lookup') {
        toLookUp += 1;
        willAdd += 1;
      } else {
        const adds = item.existing === undefined || item.existing.removedAt !== null;
        if (adds && !item.duplicate) {
          willAdd += 1;
        } else {
          alreadyHave += 1;
          for (const policy of POLICIES) {
            if (planFor(item, policy).kind !== 'skip') wouldChange[policy] += 1;
          }
        }
      }
    }
    problems.sort((a, b) => a.position - b.position);
    return {
      source,
      format: parsed.format,
      counts: {
        total: parsed.rows.length + parsed.rejected.length,
        willAdd,
        toLookUp,
        alreadyHave,
        notFound: notFoundCount,
      },
      wouldChange,
      warnings: [...parsed.warnings],
      problems,
    };
  }

  // ── Starting an import ───────────────────────────────────────────────────────────

  async function start(
    userId: string,
    source: SourceChoice,
    policy: ImportPolicy,
    file: Buffer,
  ): Promise<ImportJob> {
    if (file.length === 0) throw importEmptyBody();
    const parsed = await parseUpload(file, source);
    const jobId = await db.$transaction(
      async (tx) => {
        // One import at a time per person: the check and the insert must not interleave.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`akiba:import:${userId}`}, 0))`;
        const running = await tx.importJob.findFirst({
          where: { userId, status: 'running' },
          select: { id: true },
        });
        if (running !== null) throw importInProgress(running.id);

        const items = await classify(tx, userId, parsed);
        const matched = items.filter(
          (item): item is Extract<Classified, { kind: 'matched' }> => item.kind === 'matched',
        );
        const planned = matched.map((item) => ({
          userId,
          titleId: item.title.id,
          plan: planFor(item, policy),
        }));
        const outcomes = await applyPlans(tx, planned);
        const count = (outcome: Outcome): number =>
          outcomes.filter((value) => value === outcome).length;

        const blocked = items.flatMap((item): { row: ImportRow | RejectedRow; reason: string }[] =>
          item.kind === 'rejected'
            ? [{ row: item.row, reason: item.row.reason }]
            : item.kind === 'blocked'
              ? [{ row: item.row, reason: item.reason }]
              : [],
        );
        const lookups = items.filter(
          (item): item is Extract<Classified, { kind: 'lookup' }> => item.kind === 'lookup',
        );
        const job = await tx.importJob.create({
          data: {
            userId,
            source: sourceFor(source, parsed),
            policy,
            status: lookups.length === 0 ? 'done' : 'running',
            total: parsed.rows.length + parsed.rejected.length,
            added: count('added'),
            updated: count('updated'),
            skipped: count('skipped'),
            notFound: blocked.length,
            warnings: [...parsed.warnings],
            finishedAt: lookups.length === 0 ? now() : null,
          },
          select: { id: true },
        });
        const stored: Prisma.ImportItemCreateManyInput[] = [
          ...blocked.map(({ row, reason }) => ({
            jobId: job.id,
            userId,
            position: row.position,
            name: row.name,
            anilistId: row.ids.anilist ?? null,
            malId: row.ids.mal ?? null,
            kitsuId: row.ids.kitsu ?? null,
            state: 'not_found' as const,
            reason,
          })),
          ...lookups.map((item) => ({
            jobId: job.id,
            userId,
            position: item.row.position,
            name: item.row.name,
            anilistId: item.row.ids.anilist ?? null,
            malId: item.row.ids.mal ?? null,
            kitsuId: item.row.ids.kitsu ?? null,
            state: 'pending' as const,
            row: serializeRow(item.row) as Prisma.InputJsonObject,
          })),
        ];
        for (let at = 0; at < stored.length; at += 500) {
          await tx.importItem.createMany({ data: stored.slice(at, at + 500) });
        }
        return job.id;
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    return get(userId, jobId);
  }

  // ── Reading a job ────────────────────────────────────────────────────────────────

  type JobRow = Prisma.ImportJobGetPayload<object>;

  const view = (job: JobRow, pending: number): ImportJob => ({
    id: job.id,
    source:
      job.source === 'anilist_xml'
        ? 'anilist'
        : job.source === 'myanimelist_xml'
          ? 'myanimelist'
          : 'akiba',
    policy: job.policy,
    status: job.status,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt === null ? null : job.finishedAt.toISOString(),
    total: job.total,
    added: job.added,
    updated: job.updated,
    skipped: job.skipped,
    notFound: job.notFound,
    failed: job.failed,
    pending,
    warnings: job.warnings,
  });

  async function pendingCounts(jobIds: readonly string[]): Promise<Map<string, number>> {
    const groups = await db.importItem.groupBy({
      by: ['jobId'],
      where: { jobId: { in: [...jobIds] }, state: 'pending' },
      _count: { _all: true },
    });
    return new Map(groups.map((group) => [group.jobId, group._count._all]));
  }

  async function get(userId: string, importId: string): Promise<ImportJob> {
    if (!UUID.test(importId)) throw notFound();
    // Someone else's import is exactly as absent as one that never existed.
    const job = await db.importJob.findFirst({ where: { id: importId, userId } });
    if (job === null) throw notFound();
    return view(job, (await pendingCounts([job.id])).get(job.id) ?? 0);
  }

  async function cancel(userId: string, importId: string): Promise<ImportJob> {
    if (!UUID.test(importId)) throw notFound();
    await db.$transaction(async (tx) => {
      const job = await tx.importJob.findFirst({ where: { id: importId, userId } });
      if (job === null) throw notFound();
      if (job.status !== 'running') return;
      const stopped = await tx.importItem.updateMany({
        where: { jobId: job.id, state: 'pending' },
        data: {
          state: 'not_found',
          reason: 'Stopped before it was looked up. Import it again to add it.',
          row: {},
          lastAttemptAt: now(),
        },
      });
      await tx.importJob.update({
        where: { id: job.id },
        data: {
          status: 'done',
          finishedAt: now(),
          notFound: { increment: stopped.count },
        },
      });
    });
    return get(userId, importId);
  }

  async function list(userId: string): Promise<ImportJob[]> {
    const jobs = await db.importJob.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 5,
    });
    const pending = await pendingCounts(jobs.map((job) => job.id));
    return jobs.map((job) => view(job, pending.get(job.id) ?? 0));
  }

  async function report(userId: string, importId: string): Promise<string> {
    if (!UUID.test(importId)) throw notFound();
    const job = await db.importJob.findFirst({
      where: { id: importId, userId },
      select: { id: true },
    });
    if (job === null) throw notFound();
    const items = await db.importItem.findMany({
      where: { jobId: job.id, userId, state: { in: ['not_found', 'failed'] } },
      orderBy: { position: 'asc' },
      select: {
        position: true,
        name: true,
        anilistId: true,
        malId: true,
        kitsuId: true,
        state: true,
        reason: true,
      },
    });
    const lines = ['position,title,anilist_id,mal_id,kitsu_id,result,reason'];
    for (const item of items) {
      lines.push(
        [
          item.position,
          item.name,
          item.anilistId,
          item.malId,
          item.kitsuId,
          item.state,
          item.reason,
        ]
          .map((cell) => csvCell(cell))
          .join(','),
      );
    }
    return `${lines.join('\r\n')}\r\n`;
  }

  // ── The background step ──────────────────────────────────────────────────────────

  type Pending = Prisma.ImportItemGetPayload<{ include: { job: { select: { policy: true } } } }>;

  /** Settle an item for good (not found, failed) and its job's counters, in one transaction. */
  async function settle(
    tx: DbTransaction,
    item: Pending,
    state: 'not_found' | 'failed' | Outcome,
    reason: string | null,
  ): Promise<void> {
    const column = {
      not_found: 'notFound',
      failed: 'failed',
      added: 'added',
      updated: 'updated',
      skipped: 'skipped',
    } as const;
    const itemState = state === 'skipped' ? 'skipped' : state;
    await tx.importItem.update({
      where: { id: item.id },
      data: { state: itemState, reason, row: {}, lastAttemptAt: now() },
    });
    await tx.importJob.update({
      where: { id: item.jobId },
      data: { [column[state]]: { increment: 1 } },
    });
    const left = await tx.importItem.count({ where: { jobId: item.jobId, state: 'pending' } });
    if (left === 0) {
      await tx.importJob.update({
        where: { id: item.jobId },
        data: { status: 'done', finishedAt: now() },
      });
    }
  }

  async function giveUp(item: Pending, state: 'not_found' | 'failed', reason: string) {
    await db.$transaction((tx) => settle(tx, item, state, reason));
  }

  /** A lookup that could not be answered: try again later, and in the end give up. */
  async function deferItem(item: Pending): Promise<boolean> {
    const tooOld =
      options.giveUpAfterMs !== undefined &&
      now().getTime() - item.createdAt.getTime() > options.giveUpAfterMs;
    if (item.attempts + 1 >= MAX_ATTEMPTS || tooOld) {
      // Nobody could vouch for it, so it ends up with the titles that were not found (and in the
      // downloadable list), where the user can try it again, instead of waiting forever.
      await giveUp(
        item,
        'not_found',
        'The catalog could not confirm this title. Import it again later.',
      );
      return false;
    }
    await db.importItem.update({
      where: { id: item.id },
      data: { attempts: { increment: 1 }, lastAttemptAt: now() },
    });
    return true;
  }

  /** Put one resolved title's row on the shelf. */
  async function add(item: Pending, row: ImportRow, titleId: string): Promise<Outcome | 'adult'> {
    return db.$transaction(async (tx) => {
      const [user, title, entry] = await Promise.all([
        tx.user.findUnique({ where: { id: item.userId }, select: { showAdult: true } }),
        tx.title.findUniqueOrThrow({
          where: { id: titleId },
          select: { id: true, episodesTotal: true, isAdult: true },
        }),
        tx.libraryEntry.findUnique({
          where: { userId_titleId: { userId: item.userId, titleId } },
          include: { runs: true },
        }),
      ]);
      if (title.isAdult && user?.showAdult !== true) {
        await settle(tx, item, 'not_found', ADULT);
        return 'adult' as const;
      }
      const plan = planRow(row, title, entry ?? undefined, item.job.policy, now());
      const [outcome] = await applyPlans(tx, [{ userId: item.userId, titleId, plan }]);
      await settle(tx, item, outcome as Outcome, null);
      return outcome as Outcome;
    });
  }

  async function resolvePending(): Promise<ResolveSummary> {
    const at = now();
    const retryBefore = new Date(at.getTime() - (options.retryAfterMs ?? RETRY_AFTER_MS));
    const items = await db.importItem.findMany({
      where: {
        state: 'pending',
        OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: retryBefore } }],
      },
      orderBy: [{ createdAt: 'asc' }, { position: 'asc' }],
      take: RESOLVE_BATCH,
      include: { job: { select: { policy: true } } },
    });
    await db.importJob.deleteMany({
      where: { status: 'done', finishedAt: { lt: new Date(at.getTime() - KEEP_JOBS_MS) } },
    });
    const summary = { picked: items.length, added: 0, notFound: 0, failed: 0, deferred: 0 };
    if (items.length === 0) return { ...summary, stopped: false };

    const rows = new Map<string, ImportRow>();
    for (const item of items) {
      const row = deserializeRow(item.row);
      if (row === null) {
        await giveUp(item, 'failed', 'The row could not be read back.');
        summary.failed += 1;
      } else rows.set(item.id, row);
    }
    const live = items.filter((item) => rows.has(item.id));

    // Another import (or a search) may have created the title since the file was read.
    const local = await matchLocal(
      db,
      live.map((item) => (rows.get(item.id) as ImportRow).ids),
    );
    const resolved = new Map<string, string>();
    const remaining: Pending[] = [];
    live.forEach((item, index) => {
      const match = local[index];
      if (match === null || match === undefined) remaining.push(item);
      else resolved.set(item.id, match.titleId);
    });

    // Look the rest up: AniList IDs, then MyAnimeList IDs, 50 at a time.
    const extras = await datasetExtras(
      db,
      remaining.map((item) => (rows.get(item.id) as ImportRow).ids),
    );
    const wanted = remaining.map((item, index) => {
      const ids = (rows.get(item.id) as ImportRow).ids;
      const extra = extras[index] ?? [];
      return {
        item,
        anilist: ids.anilist ?? extra.find((ref) => ref.source === 'anilist')?.externalId,
        mal: ids.mal ?? extra.find((ref) => ref.source === 'mal')?.externalId,
      };
    });
    const byAniList = new Map<string, SourceTitle>();
    const byMal = new Map<string, SourceTitle>();
    let stopped = false;
    try {
      const anilistIds = [
        ...new Set(wanted.flatMap((w) => (w.anilist === undefined ? [] : [w.anilist]))),
      ];
      if (anilistIds.length > 0) {
        for (const title of (await gateway.getTitlesByIds('anilist', anilistIds)).data) {
          if (title.externalIds.anilist !== undefined)
            byAniList.set(title.externalIds.anilist, title);
        }
      }
      const malIds = [
        ...new Set(
          wanted.flatMap((w) => (w.anilist === undefined && w.mal !== undefined ? [w.mal] : [])),
        ),
      ];
      if (malIds.length > 0) {
        for (const title of (await gateway.getTitlesByIds('mal', malIds)).data) {
          if (title.externalIds.mal !== undefined) byMal.set(title.externalIds.mal, title);
        }
      }
    } catch (error) {
      if (!(error instanceof SourcesUnavailableError)) throw error;
      stopped = true;
      logger.warn(
        { causes: error.causes.map((cause) => cause.kind) },
        'import lookup: sources unavailable',
      );
    }

    const found = new Map<string, SourceTitle>();
    let fallbackBudget = FALLBACK_PER_RUN;
    if (stopped) {
      for (const { item } of wanted) {
        if (await deferItem(item)) summary.deferred += 1;
        else summary.failed += 1;
      }
    } else {
      for (const { item, anilist, mal } of wanted) {
        const hit =
          (anilist === undefined ? undefined : byAniList.get(anilist)) ??
          (mal === undefined ? undefined : byMal.get(mal));
        if (hit !== undefined) {
          found.set(item.id, hit);
          continue;
        }
        // AniList does not list it. A MyAnimeList ID can still be asked of the fallback, one by one.
        if (mal === undefined || anilist !== undefined) {
          await giveUp(item, 'not_found', NOT_AT_SOURCES);
          summary.notFound += 1;
        } else if (fallbackBudget <= 0) {
          summary.deferred += 1;
        } else {
          fallbackBudget -= 1;
          try {
            const answer = await gateway.getTitle({ mal });
            if (answer.data === null) {
              await giveUp(item, 'not_found', NOT_AT_SOURCES);
              summary.notFound += 1;
            } else found.set(item.id, answer.data);
          } catch (error) {
            if (!(error instanceof SourcesUnavailableError)) throw error;
            if (await deferItem(item)) summary.deferred += 1;
            else summary.failed += 1;
          }
        }
      }
    }

    for (const item of live) {
      const row = rows.get(item.id) as ImportRow;
      try {
        let titleId = resolved.get(item.id);
        const title = found.get(item.id);
        if (titleId === undefined && title !== undefined) {
          const result = await resolver.resolve({ externalIds: title.externalIds, title });
          titleId = result.titleId;
          if (result.created) {
            await db.$transaction((tx) => replaceGenres(tx, result.titleId, title.genres));
          }
        }
        if (titleId === undefined) continue;
        const outcome = await add(item, row, titleId);
        if (outcome === 'adult') summary.notFound += 1;
        else if (outcome !== 'skipped') summary.added += 1;
      } catch (error) {
        if (error instanceof UnresolvableTitleError) {
          await giveUp(item, 'not_found', NOT_AT_SOURCES);
          summary.notFound += 1;
        } else if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          // The same title was added by someone's other request a moment ago: next run sees it.
          summary.deferred += 1;
        } else {
          logger.warn({ importItem: item.id, err: error }, 'import: could not add a title');
          if (await deferItem(item)) summary.deferred += 1;
          else summary.failed += 1;
        }
      }
    }
    return { ...summary, stopped };
  }

  return { preview, start, get, list, cancel, report, resolvePending };
}

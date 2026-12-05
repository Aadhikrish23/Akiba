import type { DbClient, DbTransaction, ExternalSource } from '../../db/index.js';
import { SOURCE_PRIORITY, refKey, type ExternalRef } from '../../mapping/refs.js';
import type { ImportRow } from './rows.js';

/**
 * Finding the titles an import's rows mean, from what the database already holds and nothing
 * else (no network, nothing created). It follows the resolver's order: a manual override, then an
 * exact external-ID hit, then the community mapping dataset (which turns a MyAnimeList ID into
 * the AniList ID a title is stored under). AniList's ID is the identity, so it is tried first.
 */

export type MatchedBy = 'override' | 'external_id' | 'dataset';
export interface LocalMatch {
  readonly titleId: string;
  readonly matchedBy: MatchedBy;
}

type Client = DbClient | DbTransaction;
type Ids = ImportRow['ids'];

/** Keep each query's `IN (...)` list a sensible size. */
const CHUNK = 1_000;
const chunks = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
};

export const refsOfIds = (ids: Ids): ExternalRef[] =>
  SOURCE_PRIORITY.flatMap((source) => {
    const externalId = ids[source];
    return externalId === undefined ? [] : [{ source, externalId }];
  });

const bySource = (refs: Iterable<ExternalRef>): Map<ExternalSource, Set<string>> => {
  const grouped = new Map<ExternalSource, Set<string>>();
  for (const ref of refs) {
    const set = grouped.get(ref.source) ?? new Set<string>();
    set.add(ref.externalId);
    grouped.set(ref.source, set);
  }
  return grouped;
};

async function externalHits(db: Client, refs: Iterable<ExternalRef>): Promise<Map<string, string>> {
  const hits = new Map<string, string>();
  for (const [source, ids] of bySource(refs)) {
    for (const part of chunks([...ids])) {
      const rows = await db.titleExternalId.findMany({
        where: { source, externalId: { in: part } },
        select: { source: true, externalId: true, titleId: true },
      });
      for (const row of rows) hits.set(refKey(row), row.titleId);
    }
  }
  return hits;
}

async function overrideHits(db: Client, refs: Iterable<ExternalRef>): Promise<Map<string, string>> {
  const hits = new Map<string, string>();
  for (const [source, ids] of bySource(refs)) {
    for (const part of chunks([...ids])) {
      const rows = await db.mappingOverride.findMany({
        where: { source, externalId: { in: part } },
        select: { source: true, externalId: true, titleId: true },
      });
      for (const row of rows) hits.set(refKey(row), row.titleId);
    }
  }
  return hits;
}

/** The other IDs the mapping dataset knows for each row's IDs (per row, in priority order). */
export async function datasetExtras(db: Client, rows: readonly Ids[]): Promise<ExternalRef[][]> {
  const column = { anilist: 'anilistId', mal: 'malId', kitsu: 'kitsuId' } as const;
  const wanted = bySource(rows.flatMap(refsOfIds));
  const found = new Map<
    string,
    { anilistId: string | null; malId: string | null; kitsuId: string | null }
  >();
  for (const [source, ids] of wanted) {
    for (const part of chunks([...ids])) {
      const entries = await db.mappingDatasetEntry.findMany({
        where: { [column[source]]: { in: part } },
        select: { anilistId: true, malId: true, kitsuId: true },
      });
      for (const entry of entries) {
        const key = entry[column[source]];
        if (key !== null) found.set(`${source}:${key}`, entry);
      }
    }
  }
  return rows.map((ids) => {
    const own = new Set(refsOfIds(ids).map(refKey));
    const extras: ExternalRef[] = [];
    for (const ref of refsOfIds(ids)) {
      const entry = found.get(refKey(ref));
      if (entry === undefined) continue;
      for (const source of SOURCE_PRIORITY) {
        const externalId = entry[column[source]];
        if (externalId === null) continue;
        const extra = { source, externalId };
        if (!own.has(refKey(extra))) {
          own.add(refKey(extra));
          extras.push(extra);
        }
      }
    }
    return extras.sort(
      (a, b) => SOURCE_PRIORITY.indexOf(a.source) - SOURCE_PRIORITY.indexOf(b.source),
    );
  });
}

/** One entry per input, in order: the title it means, or null when the catalog does not know it. */
export async function matchLocal(db: Client, rows: readonly Ids[]): Promise<(LocalMatch | null)[]> {
  const own = rows.map(refsOfIds);
  const overrides = await overrideHits(db, own.flat());
  const exact = await externalHits(db, own.flat());

  const result: (LocalMatch | null)[] = rows.map((_, index) => {
    const refs = own[index] ?? [];
    for (const ref of refs) {
      const titleId = overrides.get(refKey(ref));
      if (titleId !== undefined) return { titleId, matchedBy: 'override' as const };
    }
    for (const ref of refs) {
      const titleId = exact.get(refKey(ref));
      if (titleId !== undefined) return { titleId, matchedBy: 'external_id' as const };
    }
    return null;
  });

  // The dataset, only for what is still unknown.
  const open = result.flatMap((match, index) => (match === null ? [index] : []));
  if (open.length === 0) return result;
  const extras = await datasetExtras(
    db,
    open.map((index) => rows[index] as Ids),
  );
  const extraHits = await externalHits(db, extras.flat());
  open.forEach((rowIndex, at) => {
    for (const ref of extras[at] ?? []) {
      const titleId = extraHits.get(refKey(ref));
      if (titleId !== undefined) {
        result[rowIndex] = { titleId, matchedBy: 'dataset' };
        return;
      }
    }
  });
  return result;
}

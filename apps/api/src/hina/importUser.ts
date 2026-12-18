import type pg from 'pg';
import { hinaEmail } from './user.js';

/** Catalog tables, parents first. Shared by everybody, so copying them is harmless and repeatable. */
export const CATALOG_TABLES = [
  'franchise',
  'studio',
  'genre',
  'character',
  'voice_actor',
  'title',
  'title_external_id',
  'title_relation',
  'title_genre',
  'title_studio',
  'title_character',
  'character_voice_actor',
  'episode_info',
  'airing_episode',
  'mapping_conflict',
  'mapping_dataset_entry',
  'mapping_override',
] as const;

/** What belongs to the person, parents first. `owner` says how a row finds them. */
interface OwnedTable {
  readonly table: string;
  /** Column holding the person's id, or the parent table whose rows were already copied. */
  readonly by: { readonly column: string } | { readonly parent: string; readonly column: string };
  /** Columns the target must assign itself (a global counter that would clash with other workspaces). */
  readonly leave?: readonly string[];
  readonly order?: string;
}

const OWNED_TABLES: readonly OwnedTable[] = [
  { table: 'library_entry', by: { column: 'user_id' } },
  { table: 'viewing_run', by: { parent: 'library_entry', column: 'entry_id' } },
  // `seq` orders events across everybody; the target hands out its own, in the same order as here.
  { table: 'event', by: { column: 'user_id' }, leave: ['seq'], order: 'occurred_at, seq' },
  { table: 'notification', by: { column: 'user_id' } },
  { table: 'ai_consent', by: { column: 'user_id' } },
  { table: 'ai_usage', by: { column: 'user_id' } },
  { table: 'ai_dismissal', by: { column: 'user_id' } },
  { table: 'ai_conversation', by: { column: 'user_id' } },
  { table: 'ai_message', by: { parent: 'ai_conversation', column: 'conversation_id' } },
  { table: 'ai_action', by: { column: 'user_id' } },
  { table: 'import_job', by: { column: 'user_id' } },
  { table: 'import_item', by: { parent: 'import_job', column: 'job_id' } },
];

/** Deliberately left behind, with the reason shown in the report. */
const NOT_CARRIED: readonly { readonly table: string; readonly why: string }[] = [
  { table: 'share_link', why: 'share links are secrets of the old site; create new ones in Hina' },
  { table: 'oauth_account', why: 'sign-in belongs to Hina' },
  { table: 'refresh_token', why: 'sign-in belongs to Hina' },
  { table: 'one_time_token', why: 'sign-in belongs to Hina' },
  { table: 'ai_recommendation_cache', why: 'rebuilt on first use' },
];

export interface TableReport {
  readonly table: string;
  readonly source: number;
  readonly copied: number;
  readonly alreadyThere: number;
}

export interface ImportReport {
  readonly applied: boolean;
  readonly catalog: readonly TableReport[];
  readonly owned: readonly TableReport[];
  readonly notCarried: readonly { table: string; rows: number; why: string }[];
  /** True when every copied row of the person is present in the target afterwards. */
  readonly verified: boolean;
  readonly problems: readonly string[];
}

export interface ImportOptions {
  readonly source: pg.ClientBase;
  readonly target: pg.ClientBase;
  /** The Hina schema Akiba lives in (its module id: `akiba`). */
  readonly schema: string;
  /** Who, in the standalone database. */
  readonly email: string;
  /** Who, in Hina: the ids the host knows the person by. */
  readonly hinaUserId: string;
  readonly workspaceId: string;
  /** `all`: the whole shared catalog (default). `none`: the target already has it. */
  readonly catalog?: 'all' | 'none';
  /** False (default): do everything, check it, then roll back. */
  readonly apply: boolean;
  readonly now?: () => Date;
  readonly batchSize?: number;
  readonly log?: (line: string) => void;
}

const q = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;

async function columnsOf(db: pg.ClientBase, table: string, schema?: string): Promise<string[]> {
  const result = await db.query<{ column_name: string }>(
    // Columns the database computes itself (a search vector, an `ALWAYS` identity) are never written.
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = ${schema === undefined ? 'current_schema()' : '$2'} AND table_name = $1
        AND is_generated = 'NEVER' AND identity_generation IS DISTINCT FROM 'ALWAYS'
      ORDER BY ordinal_position`,
    schema === undefined ? [table] : [table, schema],
  );
  return result.rows.map((row) => row.column_name);
}

/** Rows of one query as JSON, in batches, so a large catalog never sits in memory whole. */
async function* batches(
  db: pg.ClientBase,
  cursor: string,
  select: string,
  params: unknown[],
  size: number,
): AsyncGenerator<Row[]> {
  await db.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${select}`, params);
  try {
    for (;;) {
      const result = await db.query<{ j: Row }>(`FETCH ${size} FROM ${cursor}`);
      if (result.rows.length === 0) return;
      yield result.rows.map((row) => row.j);
    }
  } finally {
    await db.query(`CLOSE ${cursor}`);
  }
}

/**
 * Moves one person's standalone Akiba data into Hina's `akiba` schema, in one transaction on the target:
 * the shared catalog, then their account settings, shelf, viewing history, events, notifications and assistant
 * history, under the id and workspace Hina knows them by. Rows are keyed by their own ids and inserted with
 * `ON CONFLICT DO NOTHING`, so running it twice changes nothing the second time. Nothing is read with write access
 * to the source, and without `apply` the whole run is rolled back after it has been checked.
 */
export async function importUser(options: ImportOptions): Promise<ImportReport> {
  const { source, target, schema, email, hinaUserId, workspaceId } = options;
  const log = options.log ?? (() => undefined);
  const size = options.batchSize ?? 500;
  const now = options.now ?? (() => new Date());
  const problems: string[] = [];
  if (!UUID.test(hinaUserId)) throw new Error('--hina-user must be a uuid');
  if (!UUID.test(workspaceId)) throw new Error('--workspace must be a uuid');

  await source.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
  await target.query('BEGIN');
  try {
    await target.query(`SELECT set_config('search_path', $1, true)`, [`${q(schema)}, pg_temp`]);
    // The host's row-level security lets a role see its own workspace only; so does this run.
    await target.query(`SELECT set_config('app.workspace_id', $1, true)`, [workspaceId]);

    const found = await source.query<{ j: Row }>(
      `SELECT to_jsonb(u) AS j FROM "user" u WHERE email = $1 AND deleted_at IS NULL`,
      [email],
    );
    const person = found.rows[0]?.j;
    if (person === undefined)
      throw new Error('No live account with that email in the source database.');
    const sourceUserId = String(person['id']);
    if (!(await columnsOf(target, 'user')).includes('workspace_id')) {
      throw new Error(
        `The ${schema} schema has no workspace_id yet: run Hina so it applies Akiba's migrations first.`,
      );
    }
    const existing = await target.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM "user" WHERE id = $1',
      [hinaUserId],
    );
    if (existing.rows[0] !== undefined && existing.rows[0].workspace_id !== workspaceId) {
      throw new Error('That Hina user already has an Akiba row in a different workspace.');
    }

    const insert = async (
      table: string,
      rows: Row[],
      leave: readonly string[] = [],
    ): Promise<number> => {
      if (rows.length === 0) return 0;
      const targetColumns = await columnsCache(table);
      const columns = targetColumns.filter((column) => !leave.includes(column));
      const list = columns.map(q).join(', ');
      const result = await target.query(
        `INSERT INTO ${q(table)} (${list})
         SELECT ${list} FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb)
         ON CONFLICT DO NOTHING`,
        [JSON.stringify(rows)],
      );
      return result.rowCount ?? 0;
    };
    const cache = new Map<string, string[]>();
    const columnsCache = async (table: string): Promise<string[]> => {
      let columns = cache.get(table);
      if (columns === undefined) {
        columns = await columnsOf(target, table, schema);
        cache.set(table, columns);
      }
      return columns;
    };

    // 1. The shared catalog.
    const catalog: TableReport[] = [];
    if ((options.catalog ?? 'all') === 'all') {
      for (const table of CATALOG_TABLES) {
        let total = 0;
        let copied = 0;
        for await (const rows of batches(
          source,
          'c_catalog',
          `SELECT to_jsonb(t) AS j FROM ${q(table)} t`,
          [],
          size,
        )) {
          total += rows.length;
          copied += await insert(table, rows);
        }
        catalog.push({ table, source: total, copied, alreadyThere: total - copied });
        log(`catalog  ${table.padEnd(24)} ${String(total).padStart(7)} rows, ${copied} new`);
      }
    }

    // 2. The person: settings carried over, identity and workspace Hina's.
    const mirror: Row = {
      ...person,
      id: hinaUserId,
      email: hinaEmail(hinaUserId),
      workspace_id: workspaceId,
      password_hash: null,
      email_verified_at: now().toISOString(),
      deleted_at: null,
      purge_after: null,
    };
    const userCopied = await insert('user', [mirror]);
    log(`person   user                          1 row, ${userCopied} new`);

    // 3. What they own.
    const owned: TableReport[] = [];
    const idsOf = new Map<string, string[]>();
    const ownedBy = (spec: OwnedTable): { where: string; params: unknown[] } => {
      if ('parent' in spec.by) {
        const parentIds = idsOf.get(spec.by.parent) ?? [];
        return { where: `${q(spec.by.column)} = ANY($1::uuid[])`, params: [parentIds] };
      }
      return { where: `${q(spec.by.column)} = $1`, params: [sourceUserId] };
    };
    const targetUserTables = new Set<string>();
    for (const spec of OWNED_TABLES) {
      const cols = await columnsCache(spec.table);
      if (cols.includes('user_id')) targetUserTables.add(spec.table);
      const { where, params } = ownedBy(spec);
      const ids: string[] = [];
      let total = 0;
      let copied = 0;
      for await (const rows of batches(
        source,
        'c_owned',
        `SELECT to_jsonb(t) AS j FROM ${q(spec.table)} t WHERE ${where}${spec.order === undefined ? '' : ` ORDER BY ${spec.order}`}`,
        params,
        size,
      )) {
        const mapped = rows.map((row) => {
          const next: Row = { ...row, workspace_id: workspaceId };
          if (targetUserTables.has(spec.table)) next['user_id'] = hinaUserId;
          if (typeof row['id'] === 'string') ids.push(row['id']);
          return next;
        });
        total += rows.length;
        copied += await insert(spec.table, mapped, spec.leave);
      }
      idsOf.set(spec.table, ids);
      owned.push({ table: spec.table, source: total, copied, alreadyThere: total - copied });
      log(`shelf    ${spec.table.padEnd(24)} ${String(total).padStart(7)} rows, ${copied} new`);
    }

    // 4. Said out loud: what stays behind.
    const notCarried: { table: string; rows: number; why: string }[] = [];
    for (const { table, why } of NOT_CARRIED) {
      const count = await source.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${q(table)} WHERE user_id = $1`,
        [sourceUserId],
      );
      notCarried.push({ table, rows: Number(count.rows[0]?.n ?? 0), why });
    }

    // 5. Check: every id that was read is now in the target, under the right owner.
    let verified = true;
    for (const spec of OWNED_TABLES) {
      const ids = idsOf.get(spec.table) ?? [];
      const report = owned.find((entry) => entry.table === spec.table);
      if (ids.length > 0) {
        const present = await target.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM ${q(spec.table)} WHERE id = ANY($1::uuid[]) AND workspace_id = $2`,
          [ids, workspaceId],
        );
        if (Number(present.rows[0]?.n) !== ids.length) {
          verified = false;
          problems.push(
            `${spec.table}: ${ids.length} rows read, ${String(present.rows[0]?.n)} found under the workspace afterwards`,
          );
        }
      } else if ((report?.source ?? 0) > 0) {
        const present = await target.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM ${q(spec.table)} WHERE workspace_id = $1`,
          [workspaceId],
        );
        if (Number(present.rows[0]?.n) < (report?.source ?? 0)) {
          verified = false;
          problems.push(`${spec.table}: fewer rows in the target than were read`);
        }
      }
    }
    const leftover = await target.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM library_entry WHERE user_id = $1`,
      [sourceUserId],
    );
    if (sourceUserId !== hinaUserId && Number(leftover.rows[0]?.n) > 0) {
      verified = false;
      problems.push('library_entry still has rows under the old account id');
    }

    if (options.apply && verified) await target.query('COMMIT');
    else await target.query('ROLLBACK');
    await source.query('ROLLBACK');
    return {
      applied: options.apply && verified,
      catalog,
      owned,
      notCarried,
      verified,
      problems,
    };
  } catch (error) {
    await target.query('ROLLBACK').catch(() => undefined);
    await source.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

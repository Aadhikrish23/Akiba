/**
 * What Hina runs for `hina module import akiba` (manifest `import.entry`). A thin wrapper over `importUser`: it opens
 * the two connections, runs the importer and answers in the shape Hina's runner reads. It never prints a connection
 * string or a password.
 */
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { importUser } from './importUser.js';

export interface ImportRequest {
  /** The standalone database as a postgres:// address, or the path of a small text file that holds that address. */
  source: string;
  /** The person's email in the standalone Akiba. Required: one standalone database holds many accounts. */
  account?: string;
  /** The module's own role in Hina's database, with the workspace already set. */
  targetUrl: string;
  userId: string;
  workspaceId: string;
  dryRun: boolean;
  onProgress?(progress: { phase: string; done: number; total: number }): void;
}

export interface ImportAnswer {
  ok: boolean;
  message: string;
  tables?: { name: string; rows: number }[];
}

const POSTGRES = /^postgres(?:ql)?:\/\//i;

async function sourceUrl(source: string): Promise<string> {
  if (POSTGRES.test(source)) return source;
  // A file keeps the password off the command line, where other programs on the computer can read it.
  const text = (await readFile(source, 'utf8').catch(() => '')).trim();
  if (text.length > 0 && text.length <= 2000 && POSTGRES.test(text)) return text;
  throw new Error(
    'the source must be the standalone Akiba database as a postgres:// address, or a text file that holds one',
  );
}

export async function importData(request: ImportRequest): Promise<ImportAnswer> {
  const account = request.account?.trim().toLowerCase();
  if (account === undefined || account === '') {
    return {
      ok: false,
      message:
        'say which Akiba account to move: pass --account <the email you sign in to Akiba with>',
    };
  }
  let sourceAddress: string;
  try {
    sourceAddress = await sourceUrl(request.source);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'unreadable source' };
  }
  if (sourceAddress === request.targetUrl) {
    return { ok: false, message: 'the source and the target are the same database; stopping' };
  }

  const source = new pg.Client({ connectionString: sourceAddress });
  const target = new pg.Client({ connectionString: request.targetUrl });
  try {
    await source.connect();
    await target.connect();
  } catch {
    // The driver's message can carry the address; leave it out.
    await source.end().catch(() => undefined);
    await target.end().catch(() => undefined);
    return {
      ok: false,
      message: 'could not connect to the source or to Hina; nothing was changed',
    };
  }
  try {
    let done = 0;
    const report = await importUser({
      source,
      target,
      schema: 'akiba',
      email: account,
      hinaUserId: request.userId,
      workspaceId: request.workspaceId,
      catalog: 'all',
      apply: !request.dryRun,
      log: (line) =>
        request.onProgress?.({ phase: line.trim().slice(0, 120), done: ++done, total: 0 }),
    });
    const tables = [...report.catalog, ...report.owned]
      .filter((t) => t.copied + t.alreadyThere > 0)
      .map((t) => ({ name: t.table, rows: t.copied + t.alreadyThere }));
    const problems = report.problems.map((p) => `problem: ${p}`);
    const left = report.notCarried
      .filter((n) => n.rows > 0)
      .map((n) => `left behind: ${n.table} (${n.rows} rows), ${n.why}`);
    const head = !report.verified
      ? 'not written: the check failed'
      : report.applied
        ? 'moved and checked'
        : 'dry run: everything copied and checked, then rolled back';
    return {
      ok: report.verified,
      message: [head, ...problems, ...left].join('\n'),
      tables,
    };
  } catch (error) {
    return {
      ok: false,
      message: `nothing was written: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    await source.end().catch(() => undefined);
    await target.end().catch(() => undefined);
  }
}

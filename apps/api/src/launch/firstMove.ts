/**
 * The first move to Hina (launch plan L5, section 5). When Hina is available but empty and an old standalone library
 * exists, the person is asked once whether to move it. Nothing here moves data: that is `hina module import`, run by
 * the person with Hina stopped. Moving is never automatic, and the two libraries are never merged.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import pg from 'pg';

export type MoveAnswer = 'yes' | 'no';

const answerFile = (dataDir: string): string => path.join(dataDir, 'launch.json');

export async function readAnswer(dataDir: string): Promise<MoveAnswer | undefined> {
  try {
    const parsed = JSON.parse(await readFile(answerFile(dataDir), 'utf8')) as { move?: unknown };
    return parsed.move === 'yes' || parsed.move === 'no' ? parsed.move : undefined;
  } catch {
    return undefined;
  }
}

export async function saveAnswer(dataDir: string, move: MoveAnswer): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(answerFile(dataDir), JSON.stringify({ move }));
}

/** Whether the standalone database holds at least one shelved title. A database that cannot be reached counts as none. */
export async function oldLibraryExists(databaseUrl: string | undefined): Promise<boolean> {
  if (databaseUrl === undefined || databaseUrl === '') return false;
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    const found = await client.query('SELECT 1 FROM library_entry LIMIT 1');
    return (found.rowCount ?? 0) > 0;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Whether Hina already holds a library for the signed-in person (so the move was done, or they started fresh there). */
export async function hinaHasLibrary(
  baseUrl: string,
  accessToken: string | undefined,
): Promise<boolean> {
  if (accessToken === undefined) return false;
  try {
    const res = await fetch(`${baseUrl}/m/akiba/library/counts`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { data?: Record<string, unknown> };
    return Object.values(body.data ?? {}).some((value) => typeof value === 'number' && value > 0);
  } catch {
    return false;
  }
}

export async function askOnce(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

/** What to tell a person who said yes. The address stays out of the command line: it holds a password. */
export function moveInstructions(): string[] {
  return [
    'To move your library into Hina (Hina must be stopped while it runs):',
    '  1. Save the address of your Akiba database (DATABASE_URL) as a one-line text file.',
    '  2. hina stop',
    '  3. hina module import akiba --source <that file> --user <your Hina email> --account <your Akiba email>',
    '  4. Start Akiba again: once Hina holds your library, Akiba opens in Hina.',
    'Until then Akiba keeps using its own library.',
  ];
}

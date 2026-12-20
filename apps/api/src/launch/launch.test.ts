import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../testing/database.js';
import { insertEntry, insertTitle, insertUser } from '../testing/fixtures.js';
import {
  hinaHasLibrary,
  moveInstructions,
  oldLibraryExists,
  readAnswer,
  saveAnswer,
} from './firstMove.js';
import { createSignInWithHina, LAUNCH_CALLBACK_PORT } from './hinaLink.js';

/** Just the parts of Hina the launcher talks to: the token endpoint and the library count. */
class FakeHina {
  readonly #server: Server;
  readonly seen: string[] = [];
  refreshFails = false;
  libraryCounts: Record<string, number> = { watching: 0 };
  url = '';

  private constructor(server: Server) {
    this.#server = server;
  }

  static async start(): Promise<FakeHina> {
    const holder: { hina?: FakeHina } = {};
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const hina = holder.hina;
        if (hina === undefined) return;
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        const grant = form.get('grant_type');
        if (req.url === '/hina/oauth/token') {
          hina.seen.push(grant ?? 'none');
          if (grant === 'refresh_token' && hina.refreshFails) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'access-1',
              refresh_token: `refresh-${String(hina.seen.length)}`,
              expires_in: 600,
            }),
          );
          return;
        }
        if (req.url === '/m/akiba/library/counts') {
          if (req.headers.authorization !== 'Bearer access-1') {
            res.writeHead(401).end();
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: hina.libraryCounts }));
          return;
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const hina = new FakeHina(server);
    hina.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    holder.hina = hina;
    return hina;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }
}

/** What the browser does once the person has said yes in Hina: it comes back to the loopback address. */
const comeBack =
  (outcome: 'ok' | 'wrong-state') =>
  (authorizeAddress: string): void => {
    const state = new URL(authorizeAddress).searchParams.get('state') ?? '';
    const back = new URL(`http://127.0.0.1:${String(LAUNCH_CALLBACK_PORT)}/hina-callback`);
    back.searchParams.set('code', 'code-1');
    back.searchParams.set('state', outcome === 'ok' ? state : 'something-else');
    setTimeout(() => void fetch(back).catch(() => undefined), 50);
  };

describe('the launcher’s link to Hina', () => {
  let hina: FakeHina;
  let dataDir: string;
  beforeAll(async () => {
    hina = await FakeHina.start();
  });
  afterAll(async () => {
    await hina.stop();
  });
  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'akiba-launch-'));
    hina.seen.length = 0;
    hina.refreshFails = false;
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('asks once, remembers the link, and renews it silently the next time', async () => {
    const opened: string[] = [];
    const first = createSignInWithHina({
      dataDir,
      waitMs: 5000,
      openUrl: (url) => {
        opened.push(url);
        comeBack('ok')(url);
      },
    });
    expect(await first.signedIn(hina.url)).toBe(true);
    expect(first.accessToken()).toBe('access-1');
    expect(opened).toHaveLength(1);
    expect(new URL(opened[0] ?? '').searchParams.get('client_id')).toBe('akiba-standalone');
    expect(new URL(opened[0] ?? '').searchParams.get('code_challenge_method')).toBe('S256');
    expect(hina.seen).toEqual(['authorization_code']);

    const second = createSignInWithHina({ dataDir, openUrl: () => opened.push('again') });
    expect(await second.signedIn(hina.url)).toBe(true);
    expect(hina.seen).toEqual(['authorization_code', 'refresh_token']);
    expect(opened).toHaveLength(1);
    const kept = JSON.parse(await readFile(path.join(dataDir, 'hina-link.json'), 'utf8')) as {
      refreshToken: string;
    };
    expect(kept.refreshToken).toBe('refresh-2');
  });

  it('asks again when Hina no longer accepts the stored link', async () => {
    await writeFile(path.join(dataDir, 'hina-link.json'), JSON.stringify({ refreshToken: 'old' }));
    hina.refreshFails = true;
    const link = createSignInWithHina({ dataDir, waitMs: 5000, openUrl: comeBack('ok') });
    expect(await link.signedIn(hina.url)).toBe(true);
    expect(hina.seen).toEqual(['refresh_token', 'authorization_code']);
  });

  it('does not sign in when the answer comes back with a different state', async () => {
    const link = createSignInWithHina({ dataDir, waitMs: 5000, openUrl: comeBack('wrong-state') });
    expect(await link.signedIn(hina.url)).toBe(false);
    expect(hina.seen).toEqual([]);
    await expect(readFile(path.join(dataDir, 'hina-link.json'), 'utf8')).rejects.toThrow();
  });

  it('gives up quietly when nobody finishes signing in', async () => {
    const link = createSignInWithHina({ dataDir, waitMs: 150, openUrl: () => undefined });
    expect(await link.signedIn(hina.url)).toBe(false);
  });

  it('sees whether Hina already holds a library', async () => {
    hina.libraryCounts = { watching: 0, completed: 0 };
    expect(await hinaHasLibrary(hina.url, 'access-1')).toBe(false);
    hina.libraryCounts = { watching: 2, completed: 0 };
    expect(await hinaHasLibrary(hina.url, 'access-1')).toBe(true);
    expect(await hinaHasLibrary(hina.url, 'wrong')).toBe(false);
    expect(await hinaHasLibrary(hina.url, undefined)).toBe(false);
  });
});

describe('the first move to Hina', () => {
  let db: TestDatabase;
  let dataDir: string;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await db.reset();
    dataDir = await mkdtemp(path.join(tmpdir(), 'akiba-launch-'));
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('remembers the answer, and ignores a damaged file', async () => {
    expect(await readAnswer(dataDir)).toBeUndefined();
    await saveAnswer(dataDir, 'no');
    expect(await readAnswer(dataDir)).toBe('no');
    await writeFile(path.join(dataDir, 'launch.json'), '{ not json');
    expect(await readAnswer(dataDir)).toBeUndefined();
  });

  it('knows whether an old library exists, and treats an unreachable database as none', async () => {
    expect(await oldLibraryExists(db.url)).toBe(false);
    const person = await insertUser(db.sql);
    await insertEntry(db.sql, person, await insertTitle(db.sql, { romaji: 'Frieren' }));
    expect(await oldLibraryExists(db.url)).toBe(true);
    expect(await oldLibraryExists('postgresql://nobody:x@127.0.0.1:1/none')).toBe(false);
    expect(await oldLibraryExists(undefined)).toBe(false);
  });

  it('keeps the database address off the command it tells the person to run', () => {
    const text = moveInstructions().join('\n');
    expect(text).toContain('hina module import akiba');
    expect(text).toContain('<that file>');
    expect(text).not.toMatch(/postgres(ql)?:\/\//);
  });
});

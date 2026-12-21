/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- supertest bodies are untyped JSON */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../testing/database.js';
import { insertTitle } from '../testing/fixtures.js';
import type { AuthInfo, HinaModule, ModuleContext, WriteTool } from './contract.js';
import { createModule } from './module.js';

/**
 * Akiba as a Hina module, on a real database: the identity comes from the host, the person's row and their
 * workspace are created on first use, the tools propose / confirm / undo through the same step runner as the
 * assistant, and Akiba's own errors leave the router as problem documents.
 */
describe('Akiba as a Hina module', () => {
  let testDb: TestDatabase;
  let mod: HinaModule;
  let app: express.Express;
  const workspaceId = randomUUID();
  let userId = randomUUID();
  let auth: AuthInfo = { userId, workspaceId, roles: [] };
  const jobs: string[] = [];
  const pools: { end(): Promise<void> }[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    const quiet = {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      child: () => quiet,
    };
    const ctx: ModuleContext = {
      moduleId: 'akiba',
      // Nothing can be reached from a test: the catalog sources point at a closed port.
      config: { ANILIST_URL: 'http://127.0.0.1:9', JIKAN_URL: 'http://127.0.0.1:9' },
      logger: quiet,
      db: {
        schema: 'public',
        pool: undefined as never,
        createPool: ((
          PoolClass: new (config: Record<string, unknown>) => { end(): Promise<void> },
        ) => {
          const pool = new PoolClass({ connectionString: testDb.url, max: 3 });
          pools.push(pool);
          return pool;
        }) as ModuleContext['db']['createPool'],
        forEachWorkspace: async (fn) => {
          await fn(workspaceId);
        },
        withWorkspace: undefined as never,
      },
      auth: {
        getAuth: (req) => {
          const header = (req as express.Request).get('x-test-user');
          if (header === undefined)
            throw Object.assign(new Error('Sign in required'), { status: 401 });
          const displayName = (req as express.Request).get('x-test-name');
          return {
            userId: header,
            workspaceId,
            roles: [],
            ...(displayName === undefined ? {} : { displayName }),
          };
        },
      },
      jobs: {
        schedule: (name) => {
          jobs.push(name);
        },
        handle: () => undefined,
        enqueue: () => Promise.resolve(),
      },
      files: undefined as never,
      ai: undefined as never,
      clock: () => new Date(),
      random: Math.random,
    };
    mod = await createModule(ctx);
    app = express();
    app.use(express.json());
    app.use('/m/akiba', mod.router as unknown as express.Router);
    // The host's error handler, as the contract describes it: it answers any thrown object with
    // `hinaProblem: true`, a 4xx status and a string code as problem+json, and everything else with a generic 500.
    app.use(((error, _req, res, next) => {
      const flagged = error as {
        hinaProblem?: boolean;
        status?: number;
        code?: string;
        detail?: string;
        extensions?: Record<string, unknown>;
      };
      if (
        flagged.hinaProblem === true &&
        typeof flagged.code === 'string' &&
        (flagged.status ?? 0) >= 400 &&
        (flagged.status ?? 0) < 500
      ) {
        res
          .status(flagged.status ?? 400)
          .type('application/problem+json')
          .send({
            ...flagged.extensions,
            status: flagged.status,
            code: flagged.code,
            detail: flagged.detail,
          });
        return;
      }
      next(error);
    }) as express.ErrorRequestHandler);
  });
  afterAll(async () => {
    await mod.onShutdown();
    // The host closes the pools it hands out; here the test does.
    await Promise.all(pools.map((pool) => pool.end()));
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.reset();
    // A person Akiba has seen stays known to the process, so every test brings its own.
    userId = randomUUID();
    auth = { userId, workspaceId, roles: [] };
  });

  const tool = (name: string): WriteTool => mod.tools[`akiba.${name}`] as WriteTool;
  const sql = () => testDb.sql;

  it('declares every tool and schedules its jobs', () => {
    expect(Object.keys(mod.tools).sort()).toEqual([
      'akiba.add_to_library',
      'akiba.list_library',
      'akiba.recent_activity',
      'akiba.recommend_titles',
      'akiba.remove_from_library',
      'akiba.search_titles',
      'akiba.set_progress',
      'akiba.set_rating',
      'akiba.set_status',
      'akiba.suggest_next',
    ]);
    expect(jobs.sort()).toEqual([
      'ai-retention',
      'airing-sync',
      'import-resolve',
      'inbox-fanout',
      'metadata-refresh',
    ]);
  });

  const visit = (name?: string) => {
    const call = request(app).get('/m/akiba/library/counts').set('x-test-user', userId);
    return (name === undefined ? call : call.set('x-test-name', name)).expect(200);
  };
  const storedName = async () =>
    (await sql().query('SELECT display_name FROM "user" WHERE id = $1', [userId])).rows[0]
      .display_name as string | null;

  it('greets a new person with the name Hina gives', async () => {
    await visit('  Aiko  ');
    expect(await storedName()).toBe('Aiko');
  });

  it('fills the name of a person who was created without one', async () => {
    await visit();
    expect(await storedName()).toBeNull();
    await visit('Aiko');
    expect(await storedName()).toBe('Aiko');
  });

  it('never overwrites a name the person already has', async () => {
    await visit('Aiko');
    await visit('Someone else');
    expect(await storedName()).toBe('Aiko');
  });

  it('cuts a name longer than Akiba allows, and ignores a blank one', async () => {
    await visit('   ');
    expect(await storedName()).toBeNull();
    await visit('a'.repeat(80));
    expect(await storedName()).toBe('a'.repeat(50));
  });

  it('runs a write the two-phase way: propose changes nothing, confirm does, undo restores', async () => {
    const titleId = await insertTitle(sql(), { romaji: 'Frieren', episodesTotal: 12 });
    const add = tool('add_to_library');

    const proposal = await add.propose({ auth, input: { titleId, status: 'watching' } });
    expect(proposal.description).toBe('Add Frieren to your shelf as Watching');
    expect(Number((await sql().query('SELECT count(*) FROM library_entry')).rows[0]?.count)).toBe(
      0,
    );

    const confirmed = await add.confirm({ auth, input: {}, prepared: proposal.prepared });
    expect(confirmed.undoToken).toBeDefined();
    const entry = (await sql().query('SELECT user_id, workspace_id, status FROM library_entry'))
      .rows;
    expect(entry).toEqual([{ user_id: userId, workspace_id: workspaceId, status: 'watching' }]);
    // The person's own row was created from the host identity, in the host's workspace.
    const person = (
      await sql().query('SELECT email, workspace_id FROM "user" WHERE id = $1', [userId])
    ).rows[0];
    expect(person).toEqual({ email: `hina-${userId}@hina.invalid`, workspace_id: workspaceId });

    const progress = tool('set_progress');
    const step = await progress.propose({ auth, input: { titleId, episode: 5 } });
    expect(step.description).toBe('Set Frieren to episode 5 of 12');
    const done = await progress.confirm({ auth, input: {}, prepared: step.prepared });
    expect((await sql().query('SELECT progress FROM library_entry')).rows[0]?.progress).toBe(5);
    await progress.undo?.({ auth, undoToken: done.undoToken ?? '' });
    expect((await sql().query('SELECT progress FROM library_entry')).rows[0]?.progress).toBe(0);
  });

  it('refuses to undo over a newer change, and says a no-op is a no-op', async () => {
    const titleId = await insertTitle(sql(), { romaji: 'Frieren', episodesTotal: 12 });
    const add = tool('add_to_library');
    const proposal = await add.propose({ auth, input: { titleId, status: 'planned' } });
    const confirmed = await add.confirm({ auth, input: {}, prepared: proposal.prepared });

    const rating = tool('set_rating');
    const rate = await rating.propose({ auth, input: { titleId, rating: 9 } });
    await rating.confirm({ auth, input: {}, prepared: rate.prepared });
    await expect(add.undo?.({ auth, undoToken: confirmed.undoToken ?? '' })).rejects.toMatchObject({
      status: 400,
    });

    const again = await rating.propose({ auth, input: { titleId, rating: 9 } });
    expect(again.description).toMatch(/already rated 9\/10/);
    expect(again.prepared).toBeUndefined();
    expect(await rating.confirm({ auth, input: {} })).toEqual({ result: { changed: false } });
  });

  it('rejects an unknown title and an episode past the end with a 400', async () => {
    await expect(
      tool('set_progress').propose({ auth, input: { titleId: randomUUID(), episode: 1 } }),
    ).rejects.toMatchObject({ status: 400 });
    const titleId = await insertTitle(sql(), { romaji: 'Short', episodesTotal: 3 });
    const add = tool('add_to_library');
    await add.confirm({
      auth,
      input: {},
      prepared: (await add.propose({ auth, input: { titleId, status: 'watching' } })).prepared,
    });
    await expect(
      tool('set_progress').propose({ auth, input: { titleId, episode: 4 } }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('removes from the shelf, with no undo offered', async () => {
    const titleId = await insertTitle(sql(), { romaji: 'Frieren' });
    const add = tool('add_to_library');
    await add.confirm({
      auth,
      input: {},
      prepared: (await add.propose({ auth, input: { titleId, status: 'planned' } })).prepared,
    });
    const remove = tool('remove_from_library');
    const proposal = await remove.propose({ auth, input: { titleId } });
    expect(proposal.description).toMatch(/^Remove Frieren from your shelf/);
    const done = await remove.confirm({ auth, input: {}, prepared: proposal.prepared });
    expect(done.undoToken).toBeUndefined();
    const read = mod.tools['akiba.recent_activity'];
    const activity = read?.effect === 'read' ? await read.run({ auth, input: {} }) : undefined;
    expect(JSON.stringify(activity?.data)).toContain('Frieren');
    expect(activity?.untrusted).toEqual(['activity[].title']);
  });

  it('serves the web routes on the host identity and answers typed errors as problems', async () => {
    const titleId = await insertTitle(sql(), { romaji: 'Frieren' });
    const add = tool('add_to_library');
    await add.confirm({
      auth,
      input: {},
      prepared: (await add.propose({ auth, input: { titleId, status: 'planned' } })).prepared,
    });

    const list = await request(app).get('/m/akiba/library').set('x-test-user', userId);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain('Frieren');

    // Another person in the same workspace's row is theirs alone.
    const other = await request(app).get('/m/akiba/library').set('x-test-user', randomUUID());
    expect(other.status).toBe(200);
    expect(other.body.data).toEqual([]);

    const missing = await request(app)
      .get(`/m/akiba/library/${randomUUID()}`)
      .set('x-test-user', userId);
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(missing.body.code).toBe('NOT_FOUND');
  });

  it('sends the failing field along, so a screen can mark it', async () => {
    const response = await request(app)
      .patch('/m/akiba/me')
      .set('x-test-user', userId)
      .send({ timeZone: 'Not/A_Zone' });
    expect(response.status).toBe(422);
    expect(response.body.errors).toEqual([
      { path: 'timeZone', message: expect.any(String) as string },
    ]);
  });

  it('has no public shared-shelf page under Hina', async () => {
    const response = await request(app).get('/m/akiba/shared/some-token-value');
    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toMatch(/application\/problem\+json/);
  });

  it('keeps account deletion with Hina', async () => {
    const response = await request(app)
      .delete('/m/akiba/me')
      .set('x-test-user', userId)
      .send({ password: 'whatever-password' });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('MANAGED_BY_HINA');
  });

  it('reports healthy', async () => {
    expect(await mod.health()).toMatchObject({ ok: true });
  });
});

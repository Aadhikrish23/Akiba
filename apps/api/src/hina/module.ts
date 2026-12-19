import pg from 'pg';
import { Router, type ErrorRequestHandler } from 'express';
import { createDbOverPool } from '../db/index.js';
import { HttpError, notFound } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import type { RateLimitStore } from '../middleware/rateLimit.js';
import { createAccountModule } from '../modules/account/index.js';
import { createMeRouter } from '../modules/auth/auth.routes.js';
import { createAiModule } from '../modules/ai/index.js';
import { purgeAiData } from '../modules/ai/assistant/retention.js';
import { createRecommendationsService } from '../modules/ai/recommendations/service.js';
import { createInboxModule } from '../modules/inbox/index.js';
import { createLibraryModule } from '../modules/library/index.js';
import { createImportModule } from '../modules/libraryImport/index.js';
import { createTitlesModule } from '../modules/titles/index.js';
import { composeV1 } from '../modules/v1.js';
import { fanOutAiredEpisodes, METADATA_REFRESH_BATCH, syncAiring } from '../jobs/index.js';
import { createHinaAuth } from './auth.js';
import { configFrom } from './config.js';
import { ProblemError, type HinaModule, type ModuleContext } from './contract.js';
import { createHinaTools } from './tools.js';
import { seedProbeTitle } from './probe.js';
import { createUserEnsurer } from './user.js';

type Fields = Record<string, unknown>;

/**
 * Akiba's code logs the pino way (`log.warn({ err }, 'message')`); Hina's logger takes `(message, fields)`.
 * This presents the host's logger in the shape the rest of Akiba already calls.
 */
function pinoShaped(host: ModuleContext['logger']): Logger {
  const call =
    (level: 'info' | 'warn' | 'error') =>
    (first: unknown, second?: unknown): void => {
      if (typeof first === 'string') host[level](first);
      else host[level](typeof second === 'string' ? second : 'event', first as Fields);
    };
  const shaped = {
    level: 'info',
    trace: () => undefined,
    debug: () => undefined,
    info: call('info'),
    warn: call('warn'),
    error: call('error'),
    fatal: call('error'),
    silent: () => undefined,
    child: (fields: Fields) => pinoShaped(host.child(fields)),
  };
  return shaped as unknown as Logger;
}

/** Limits belong to the host (it rate-limits every request), so Akiba's own counters never refuse. */
const hostLimitsApply: RateLimitStore = {
  hit: (_key, windowMs, now) => Promise.resolve({ count: 1, resetAt: now + windowMs }),
};

/**
 * Akiba's own errors (a 404 for a missing title, a 409 for a clash) are `HttpError`s thrown deep inside its services.
 * At the end of the router they become the host's `ProblemError`, which the host answers with the same status and code.
 * The host's answer carries status, code and detail only, so a response's per-field `errors` list is not sent (see
 * the report's questions).
 */
const asProblems: ErrorRequestHandler = (error, _req, _res, next) => {
  if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
    // Field errors and any other extra members travel along, so the screens can mark the field that failed.
    const extensions: Record<string, unknown> = { ...error.extensions };
    if (error.errors !== undefined) extensions['errors'] = error.errors;
    next(new ProblemError(error.status, error.code, error.detail, error.title, extensions));
    return;
  }
  next(error);
};

/** `GET /shared/:token` answers 404 under Hina (standalone keeps it): the contract has no public routes yet. */
function publicShareOff(): Router {
  const off = Router();
  off.get('/shared/:token', (_req, _res, next) => {
    next(notFound());
  });
  return off;
}

/** Akiba as a Hina module: the same services and routes as the standalone server, on the host's identity, database and jobs. */
export async function createModule(ctx: ModuleContext): Promise<HinaModule> {
  const logger = pinoShaped(ctx.logger);
  const { app: config, ai: aiConfig } = configFrom(ctx.config);
  const now = ctx.clock;

  const db = createDbOverPool({
    pool: ctx.db.createPool(pg.Pool),
    schema: ctx.db.schema,
    onPoolError: (error) => {
      ctx.logger.warn('database pool error', { error: error.message });
    },
  });

  const users = createUserEnsurer({ db: db.client, now });
  const auth = createHinaAuth({ ctx, db: db.client, users });

  const titles = createTitlesModule({
    config,
    db: db.client,
    logger,
    authenticated: auth.authenticated,
  });
  const library = createLibraryModule({ db: db.client, authenticated: auth.authenticated });
  const inbox = createInboxModule({ db: db.client, authenticated: auth.authenticated });
  const libraryImport = createImportModule({
    db: db.client,
    gateway: titles.gateway,
    logger,
    authenticated: auth.authenticated,
    rateLimitStore: hostLimitsApply,
    // Hina runs the lookup as a job below; the in-process timer is for a server with no scheduler.
    resolveInProcess: false,
    now,
  });
  const ai = createAiModule({
    config: aiConfig,
    db: db.client,
    logger,
    authenticated: auth.authenticated,
    rateLimitStore: hostLimitsApply,
    library: library.service,
    titles: titles.service,
    now,
  });
  const account = createAccountModule({
    config,
    db: db.client,
    auth,
    rateLimitStore: hostLimitsApply,
  });

  const router = composeV1(
    // A shared shelf is a public page; Hina has no public routes yet, so under Hina there is none.
    publicShareOff(),
    // `GET /me`: who the person is, from the host's identity (sign-in itself is Hina's).
    createMeRouter({ service: auth.service, authenticated: auth.authenticated }),
    titles.router,
    library.router,
    inbox.router,
    account.router,
    libraryImport.router,
    ai.router,
  );
  router.use(asProblems);

  // Jobs. The catalog tables are shared, but what a job reads from a person's shelf is theirs, so each runs once per
  // workspace and only ever sees that workspace's rows.
  const perWorkspace = (work: () => Promise<unknown>) => () =>
    ctx.db.forEachWorkspace(async () => {
      await work();
    });
  ctx.jobs.schedule(
    'airing-sync',
    '*/15 * * * *',
    perWorkspace(async () => {
      await syncAiring({ db: db.client, gateway: titles.gateway, now: now(), logger });
      await fanOutAiredEpisodes({ db: db.client, now: now() });
    }),
  );
  ctx.jobs.schedule(
    'inbox-fanout',
    '*/5 * * * *',
    perWorkspace(() => fanOutAiredEpisodes({ db: db.client, now: now() })),
  );
  ctx.jobs.schedule(
    'metadata-refresh',
    '0 */6 * * *',
    perWorkspace(() => titles.service.refreshStale(METADATA_REFRESH_BATCH)),
  );
  ctx.jobs.schedule(
    'import-resolve',
    '* * * * *',
    perWorkspace(() => libraryImport.service.resolvePending()),
  );
  ctx.jobs.schedule(
    'ai-retention',
    '30 3 * * *',
    perWorkspace(() => purgeAiData(db.client, now())),
  );

  // Only for Hina's conformance kit, which writes through a tool and needs one title to write about.
  if (ctx.config['CONFORMANCE_PROBE_TITLE'] === 'true') await seedProbeTitle(db.client);

  const tools = createHinaTools({
    db: db.client,
    library: library.service,
    titles: titles.service,
    recommendations: createRecommendationsService({ db: db.client, now }),
    users,
  });

  return {
    router,
    tools,
    async health() {
      try {
        await db.ping();
        return { ok: true, details: { sources: titles.gateway.status().primary.breaker } };
      } catch {
        return { ok: false };
      }
    },
    async onShutdown() {
      await db.close();
    },
  };
}

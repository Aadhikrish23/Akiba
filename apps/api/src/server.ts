import { createApp } from './app.js';
import { EnvError, loadEnv, type AppConfig } from './config/env.js';
import { readEnv } from './config/readEnv.js';
import { createDb } from './db/index.js';
import { createDbCheck, dbNotConfigured } from './lib/dbCheck.js';
import { createErrorReporter } from './lib/errorReport.js';
import { createLogger } from './lib/logger.js';
import { createShutdown } from './lib/shutdown.js';
import { MemoryRateLimitStore } from './middleware/rateLimit.js';
import { createAiModule, loadAiConfig, type AiConfig } from './modules/ai/index.js';
import { createAuthModule } from './modules/auth/index.js';
import { createAccountModule } from './modules/account/index.js';
import { createJobScheduler } from './jobs/index.js';
import { createInboxModule } from './modules/inbox/index.js';
import { createLibraryModule } from './modules/library/index.js';
import { createImportModule } from './modules/libraryImport/index.js';
import { createTitlesModule } from './modules/titles/index.js';
import { composeV1 } from './modules/v1.js';

/** How long shutdown waits for emails that are still on their way out. */
const BACKGROUND_DRAIN_MS = 5_000;

function loadConfigOrExit(): AppConfig {
  try {
    return loadEnv(readEnv());
  } catch (error) {
    // The logger needs config to exist, so a boot failure is written to stderr directly.
    console.error(error instanceof EnvError ? error.message : error);
    process.exit(1);
  }
}

function loadAiConfigOrExit(): AiConfig {
  try {
    return loadAiConfig(readEnv());
  } catch (error) {
    console.error(error instanceof EnvError ? error.message : error);
    process.exit(1);
  }
}

const config = loadConfigOrExit();
const aiConfig = loadAiConfigOrExit();
const logger = createLogger({ level: config.logLevel });

// Creating the handle does not connect, so the API still boots while the database is down and
// reports that through /ready.
const db =
  config.databaseUrl === undefined
    ? undefined
    : createDb({
        databaseUrl: config.databaseUrl,
        onPoolError: (error) => {
          logger.error({ err: error }, 'database pool error');
        },
      });

// One store for every limiter (per-IP in the app, per-IP and per-user in the auth module).
const rateLimitStore = new MemoryRateLimitStore();

// The auth module needs the database; without one (development only) `/v1` has no routes.
const auth =
  db === undefined
    ? undefined
    : await createAuthModule({ config, db: db.client, logger, rateLimitStore });
if (auth === undefined) {
  logger.warn('DATABASE_URL is not set: the /v1 routes are not available');
}

const titles =
  db === undefined || auth === undefined
    ? undefined
    : createTitlesModule({ config, db: db.client, logger, authenticated: auth.authenticated });

const library =
  db === undefined || auth === undefined
    ? undefined
    : createLibraryModule({ db: db.client, authenticated: auth.authenticated });

const inbox =
  db === undefined || auth === undefined
    ? undefined
    : createInboxModule({ db: db.client, authenticated: auth.authenticated });

// The library import (Settings → Import): routes, and the lookup step the scheduler runs.
const libraryImport =
  db === undefined || auth === undefined || titles === undefined
    ? undefined
    : createImportModule({
        db: db.client,
        gateway: titles.gateway,
        logger,
        authenticated: auth.authenticated,
        rateLimitStore,
        resolveInProcess: !config.jobs.enabled,
      });

// Background jobs (airing sync, inbox fan-out, metadata refresh, cleanup). One scheduler per
// process; an advisory lock per job keeps several processes from running the same one.
const scheduler =
  db === undefined || titles === undefined || !config.jobs.enabled
    ? undefined
    : createJobScheduler({
        db: db.client,
        gateway: titles.gateway,
        titles: titles.service,
        ...(libraryImport === undefined ? {} : { libraryImport: libraryImport.service }),
        logger,
      });
scheduler?.start();

const errorReporter = createErrorReporter({
  dsn: process.env['SENTRY_DSN'],
  environment: process.env['NODE_ENV'] ?? 'development',
});
const ai =
  db === undefined || auth === undefined || titles === undefined || library === undefined
    ? undefined
    : createAiModule({
        config: aiConfig,
        db: db.client,
        logger,
        authenticated: auth.authenticated,
        rateLimitStore,
        library: library.service,
        titles: titles.service,
        reporter: errorReporter,
      });
if (ai !== undefined) {
  // Names the route and models, never a URL or a key.
  logger.info(
    { ai: ai.state, route: aiConfig.nvidia?.route, models: aiConfig.nvidia?.models },
    'model provider',
  );
}

const account =
  db === undefined || auth === undefined
    ? undefined
    : createAccountModule({ config, db: db.client, auth, rateLimitStore });

const app = createApp({
  config,
  logger,
  rateLimitStore,
  checkDb: db === undefined ? dbNotConfigured : createDbCheck(db),
  ...(titles === undefined
    ? {}
    : {
        checkSources: () =>
          titles.gateway.status().primary.breaker === 'closed' ? 'ok' : 'degraded',
      }),
  ...(auth === undefined
    ? {}
    : {
        v1Router: composeV1(
          auth.router,
          ...(titles === undefined ? [] : [titles.router]),
          ...(library === undefined ? [] : [library.router]),
          ...(inbox === undefined ? [] : [inbox.router]),
          ...(account === undefined ? [] : [account.router]),
          ...(libraryImport === undefined ? [] : [libraryImport.router]),
          ...(ai === undefined ? [] : [ai.router]),
        ),
      }),
});

const server = app.listen(config.port, () => {
  logger.info({ port: config.port, nodeEnv: config.nodeEnv }, 'api listening');
  // Once, after boot, and never blocking it: warns about a configured model the provider retired.
  if (aiConfig.provider === 'nvidia') void ai?.checkModels();
});

server.on('error', (error) => {
  logger.fatal({ err: error }, 'server failed to start');
  process.exit(1);
});

const shutdown = createShutdown({
  server,
  logger,
  timeoutMs: config.shutdownTimeoutMs,
  ...(db === undefined
    ? {}
    : {
        onClose: async () => {
          // Let a job that is mid-run finish (bounded), and start no more.
          await scheduler?.stop();
          // Let emails that are on their way out finish before the pool goes away.
          // Bounded: a provider that never answers must not keep the process alive.
          if (auth !== undefined && !(await auth.background.idle(BACKGROUND_DRAIN_MS))) {
            logger.warn(
              { pending: auth.background.pending },
              'background work abandoned at shutdown',
            );
          }
          await db.close();
        },
      }),
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void shutdown(signal).then((exitCode) => {
      process.exit(exitCode);
    });
  });
}

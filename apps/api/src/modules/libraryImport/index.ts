import type { RequestHandler, Router } from 'express';
import type { DbClient } from '../../db/index.js';
import type { Logger } from '../../lib/logger.js';
import { createTitleResolver } from '../../mapping/index.js';
import type { RateLimitStore } from '../../middleware/rateLimit.js';
import type { SourceGateway } from '../../sources/index.js';
import { createImportRouter } from './import.routes.js';
import { createImportService, type ImportService } from './import.service.js';

export type { ImportService, ResolveSummary } from './import.service.js';

const IN_PROCESS_RESOLVE_MS = 5_000;
const IN_PROCESS_RETRY_MS = 8_000;
const IN_PROCESS_GIVE_UP_MS = 60_000;

export interface ImportModuleOptions {
  readonly db: DbClient;
  readonly gateway: SourceGateway;
  readonly logger: Logger;
  /** From the auth module: access token, live session, per-user limits. */
  readonly authenticated: readonly RequestHandler[];
  readonly rateLimitStore: RateLimitStore;
  readonly now?: () => Date;
  /**
   * Look titles up in this process, every few seconds. For when the scheduler is off (development):
   * without it a title Akiba has not seen would wait for a job that never runs.
   */
  readonly resolveInProcess?: boolean;
}

export interface ImportModule {
  readonly router: Router;
  readonly service: ImportService;
}

/** The library import: routes, and the service the `import-resolve` job runs. */
export function createImportModule(options: ImportModuleOptions): ImportModule {
  const now = options.now;
  const service = createImportService({
    db: options.db,
    gateway: options.gateway,
    resolver: createTitleResolver(options.db, now === undefined ? {} : { now }),
    logger: options.logger,
    ...(now === undefined ? {} : { now }),
    // With the scheduler off (development) nobody is waiting minutes between tries: give up on a
    // title nobody can vouch for after about a minute, not sixteen.
    ...(options.resolveInProcess === true
      ? { retryAfterMs: IN_PROCESS_RETRY_MS, giveUpAfterMs: IN_PROCESS_GIVE_UP_MS }
      : {}),
  });
  if (options.resolveInProcess === true) {
    let running = false;
    setInterval(() => {
      if (running) return;
      running = true;
      service
        .resolvePending()
        .catch((error: unknown) => {
          options.logger.warn({ err: error }, 'import: lookup run failed');
        })
        .finally(() => {
          running = false;
        });
    }, IN_PROCESS_RESOLVE_MS).unref();
  }
  return {
    router: createImportRouter({
      service,
      authenticated: options.authenticated,
      rateLimitStore: options.rateLimitStore,
      ...(now === undefined ? {} : { now: () => now().getTime() }),
    }),
    service,
  };
}

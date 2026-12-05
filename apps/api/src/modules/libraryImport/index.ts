import type { RequestHandler, Router } from 'express';
import type { DbClient } from '../../db/index.js';
import type { Logger } from '../../lib/logger.js';
import { createTitleResolver } from '../../mapping/index.js';
import type { RateLimitStore } from '../../middleware/rateLimit.js';
import type { SourceGateway } from '../../sources/index.js';
import { createImportRouter } from './import.routes.js';
import { createImportService, type ImportService } from './import.service.js';

export type { ImportService, ResolveSummary } from './import.service.js';

export interface ImportModuleOptions {
  readonly db: DbClient;
  readonly gateway: SourceGateway;
  readonly logger: Logger;
  /** From the auth module: access token, live session, per-user limits. */
  readonly authenticated: readonly RequestHandler[];
  readonly rateLimitStore: RateLimitStore;
  readonly now?: () => Date;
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
  });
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

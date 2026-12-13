import {
  IMPORT_MAX_BYTES,
  importPreviewQuerySchema,
  importStartQuerySchema,
  type ImportJobResponse,
  type ImportListResponse,
  type ImportPreviewResponse,
} from '@akiba/shared';
import express, { Router, type Request, type RequestHandler } from 'express';
import { getAuth } from '../../middleware/auth.js';
import { createRateLimiter, type RateLimitStore } from '../../middleware/rateLimit.js';
import { getValidated, validate } from '../../middleware/validate.js';
import { importEmptyBody, importFileTooLarge } from './errors.js';
import type { ImportService } from './import.service.js';

const previewSchemas = { query: importPreviewQuerySchema };
const startSchemas = { query: importStartQuerySchema };

/** Uploads started per person per hour (a preview and a start each count). */
export const IMPORT_UPLOADS_PER_HOUR = 30;

/**
 * Library import routes (doc 07 §6). The file is the raw request body (any content type except
 * JSON, which the app's own small-body parser would claim), capped at {@link IMPORT_MAX_BYTES}.
 */
export function createImportRouter(options: {
  readonly service: ImportService;
  readonly authenticated: readonly RequestHandler[];
  readonly rateLimitStore: RateLimitStore;
  readonly now?: () => number;
}): Router {
  const { service } = options;
  const router = Router();
  const priv: RequestHandler[] = [
    ...options.authenticated,
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      next();
    },
  ];

  const raw = express.raw({ type: () => true, limit: IMPORT_MAX_BYTES });
  const upload: RequestHandler = (req, res, next) => {
    raw(req, res, (error?: unknown) => {
      const status = (error as { status?: unknown } | undefined)?.status;
      next(status === 413 ? importFileTooLarge() : error);
    });
  };
  const fileOf = (req: Request): Buffer => {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw importEmptyBody();
    return body;
  };
  const uploadLimit = createRateLimiter({
    name: 'import',
    windowMs: 60 * 60 * 1000,
    max: IMPORT_UPLOADS_PER_HOUR,
    store: options.rateLimitStore,
    keyGenerator: (req) => getAuth(req.res as never).userId,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  router.post(
    '/me/import/preview',
    ...priv,
    uploadLimit,
    validate(previewSchemas),
    upload,
    async (req, res) => {
      const { source } = getValidated(res, previewSchemas).query;
      const body: ImportPreviewResponse = {
        data: await service.preview(getAuth(res).userId, source, fileOf(req)),
      };
      res.json(body);
    },
  );

  router.post(
    '/me/import',
    ...priv,
    uploadLimit,
    validate(startSchemas),
    upload,
    async (req, res) => {
      const { source, policy } = getValidated(res, startSchemas).query;
      const body: ImportJobResponse = {
        data: await service.start(getAuth(res).userId, source, policy, fileOf(req)),
      };
      res.status(202).json(body);
    },
  );

  router.get('/me/import', ...priv, async (_req, res) => {
    const body: ImportListResponse = { data: await service.list(getAuth(res).userId) };
    res.json(body);
  });

  router.get('/me/import/:id', ...priv, async (req, res) => {
    const body: ImportJobResponse = {
      data: await service.get(getAuth(res).userId, String(req.params['id'])),
    };
    res.json(body);
  });

  router.post('/me/import/:id/cancel', ...priv, async (req, res) => {
    const body: ImportJobResponse = {
      data: await service.cancel(getAuth(res).userId, String(req.params['id'])),
    };
    res.json(body);
  });

  router.get('/me/import/:id/report.csv', ...priv, async (req, res) => {
    const csv = await service.report(getAuth(res).userId, String(req.params['id']));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="akiba-import-not-found.csv"');
    res.send(csv);
  });

  return router;
}

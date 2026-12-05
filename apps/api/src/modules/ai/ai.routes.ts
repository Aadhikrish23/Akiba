import {
  dismissRecommendationRequestSchema,
  putAiConsentRequestSchema,
  recommendationsQuerySchema,
} from '@akiba/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { getAuth } from '../../middleware/auth.js';
import { getValidated, validate } from '../../middleware/validate.js';
import type { ConsentService } from './consent.js';
import type { RecommendationsService } from './recommendations/service.js';
import type { UsageService } from './usage.js';

const titleParams = { params: z.object({ titleId: z.uuid() }) };

/**
 * AI routes (doc 07 §8). Every one is authenticated and scoped by the caller's ID from the verified
 * token; nothing here accepts a user ID. Responses are private and never cached, because they are
 * built from the caller's own library.
 */
export function createAiRouter(options: {
  readonly authenticated: readonly RequestHandler[];
  /** Per-user limiter for the routes that can reach a model (in addition to the daily quota). */
  readonly limiter: RequestHandler;
  readonly available: boolean;
  readonly consent: ConsentService;
  readonly usage: UsageService;
  readonly recommendations: RecommendationsService;
}): Router {
  const router = Router();
  const guarded: RequestHandler[] = [
    ...options.authenticated,
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      next();
    },
  ];

  router.get('/me/ai-consent', ...guarded, async (_req, res) => {
    res.json({ data: await options.consent.get(getAuth(res).userId) });
  });

  const consentSchemas = { body: putAiConsentRequestSchema };
  router.put('/me/ai-consent', ...guarded, validate(consentSchemas), async (_req, res) => {
    const { body } = getValidated(res, consentSchemas);
    res.json({ data: await options.consent.put(getAuth(res).userId, body) });
  });

  router.get('/ai/status', ...guarded, async (_req, res) => {
    const { userId } = getAuth(res);
    const [quota, enabled] = await Promise.all([
      options.usage.status(userId),
      options.consent.isEnabled(userId, 'recommendations'),
    ]);
    res.json({
      data: {
        available: options.available,
        recommendations: options.available && enabled,
        quota: {
          limit: quota.limit,
          used: quota.used,
          resetsAt: quota.resetsAt.toISOString(),
        },
      },
    });
  });

  const listSchemas = { query: recommendationsQuerySchema };
  router.get(
    '/ai/recommendations',
    ...guarded,
    options.limiter,
    validate(listSchemas),
    async (_req, res) => {
      const { query } = getValidated(res, listSchemas);
      res.json(await options.recommendations.list(getAuth(res).userId, query));
    },
  );

  const dismissSchemas = { body: dismissRecommendationRequestSchema };
  router.post(
    '/ai/recommendations/dismiss',
    ...guarded,
    validate(dismissSchemas),
    async (_req, res) => {
      const { body } = getValidated(res, dismissSchemas);
      await options.recommendations.dismiss(getAuth(res).userId, body.titleId);
      res.status(204).end();
    },
  );

  router.delete(
    '/ai/recommendations/dismiss/:titleId',
    ...guarded,
    validate(titleParams),
    async (_req, res) => {
      const { params } = getValidated(res, titleParams);
      await options.recommendations.undismiss(getAuth(res).userId, params.titleId);
      res.status(204).end();
    },
  );

  return router;
}

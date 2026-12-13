import {
  chatRequestSchema,
  reportRequestSchema,
  dismissRecommendationRequestSchema,
  putAiConsentRequestSchema,
  recommendationsQuerySchema,
} from '@akiba/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { getAuth } from '../../middleware/auth.js';
import { getValidated, validate } from '../../middleware/validate.js';
import type { ActionsService } from './assistant/actions.js';
import type { AssistantService } from './assistant/service.js';
import type { ConsentService } from './consent.js';
import type { RecommendationsService } from './recommendations/service.js';
import type { UsageService } from './usage.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A malformed ID names nothing, so it is "not found" like any other unknown ID (not a 422). */
const uuidOr404 =
  (name: string): RequestHandler =>
  (req, _res, next) => {
    const value = req.params[name];
    next(typeof value === 'string' && UUID.test(value) ? undefined : notFound());
  };

const titleParams = { params: z.object({ titleId: z.uuid() }) };
const idParams = { params: z.object({ id: z.uuid() }) };

/**
 * AI routes (doc 07 §8). Every one is authenticated and scoped by the caller's ID from the verified
 * token; nothing here accepts a user ID. Responses are private and never cached, because they are
 * built from the caller's own library.
 */
export function createAiRouter(options: {
  readonly authenticated: readonly RequestHandler[];
  /** Per-user limiter for the routes that can reach a model (in addition to the daily quota). */
  readonly limiter: RequestHandler;
  /** Stricter per-user limiter for chat turns (each one is a model call). */
  readonly chatLimiter: RequestHandler;
  readonly available: boolean;
  readonly consent: ConsentService;
  readonly usage: UsageService;
  readonly recommendations: RecommendationsService;
  readonly assistant: AssistantService;
  readonly actions: ActionsService;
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
    const [quota, enabled, assistantOn] = await Promise.all([
      options.usage.status(userId),
      options.consent.isEnabled(userId, 'recommendations'),
      options.consent.isEnabled(userId, 'assistant'),
    ]);
    res.json({
      data: {
        available: options.available,
        recommendations: options.available && enabled,
        assistant: options.available && assistantOn,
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
    uuidOr404('titleId'),
    validate(titleParams),
    async (_req, res) => {
      const { params } = getValidated(res, titleParams);
      await options.recommendations.undismiss(getAuth(res).userId, params.titleId);
      res.status(204).end();
    },
  );

  const chatSchemas = { body: chatRequestSchema };
  router.post(
    '/ai/chat',
    ...guarded,
    options.chatLimiter,
    validate(chatSchemas),
    async (_req, res) => {
      const { body } = getValidated(res, chatSchemas);
      res.json(await options.assistant.chat(getAuth(res).userId, body));
    },
  );

  const reportSchemas = { body: reportRequestSchema };
  router.post(
    '/ai/report',
    ...guarded,
    options.chatLimiter,
    validate(reportSchemas),
    async (_req, res) => {
      const { body } = getValidated(res, reportSchemas);
      await options.assistant.report(getAuth(res).userId, body.messageId, body.note);
      res.status(204).end();
    },
  );

  router.get('/ai/conversations', ...guarded, async (_req, res) => {
    res.json({ data: await options.assistant.listConversations(getAuth(res).userId) });
  });

  router.get(
    '/ai/conversations/:id',
    ...guarded,
    uuidOr404('id'),
    validate(idParams),
    async (_req, res) => {
      const { params } = getValidated(res, idParams);
      res.json(await options.assistant.getConversation(getAuth(res).userId, params.id));
    },
  );

  router.delete(
    '/ai/conversations/:id',
    ...guarded,
    uuidOr404('id'),
    validate(idParams),
    async (_req, res) => {
      const { params } = getValidated(res, idParams);
      await options.assistant.deleteConversation(getAuth(res).userId, params.id);
      res.status(204).end();
    },
  );

  // Only these three routes change the library on the assistant's behalf, and only a button in
  // the app calls them: nothing typed into the chat reaches them.
  router.post(
    '/ai/actions/:id/confirm',
    ...guarded,
    uuidOr404('id'),
    validate(idParams),
    async (_req, res) => {
      const { params } = getValidated(res, idParams);
      res.json({ data: await options.actions.confirm(getAuth(res).userId, params.id) });
    },
  );
  router.post(
    '/ai/actions/:id/cancel',
    ...guarded,
    uuidOr404('id'),
    validate(idParams),
    async (_req, res) => {
      const { params } = getValidated(res, idParams);
      res.json({ data: await options.actions.cancel(getAuth(res).userId, params.id) });
    },
  );
  router.post(
    '/ai/actions/:id/undo',
    ...guarded,
    uuidOr404('id'),
    validate(idParams),
    async (_req, res) => {
      const { params } = getValidated(res, idParams);
      res.json({ data: await options.actions.undo(getAuth(res).userId, params.id) });
    },
  );

  return router;
}

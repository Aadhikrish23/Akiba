import type { RequestHandler, Response, Router } from 'express';
import type { DbClient } from '../../db/index.js';
import type { Logger } from '../../lib/logger.js';
import { getAuth } from '../../middleware/auth.js';
import { createRateLimiter, type RateLimitStore } from '../../middleware/rateLimit.js';
import type { LibraryService } from '../library/index.js';
import type { TitlesService } from '../titles/index.js';
import { createAiRouter } from './ai.routes.js';
import { createActionsService, type ActionsService } from './assistant/actions.js';
import { createAssistantService, type AssistantService } from './assistant/service.js';
import type { AiConfig } from './config.js';
import { createConsentService, type ConsentService } from './consent.js';
import { checkModelChain } from './provider/health.js';
import { createFakeProvider } from './provider/fake.js';
import { createNvidiaProvider } from './provider/nvidia.js';
import type { ErrorReporter } from '../../lib/errorReport.js';
import type { ModelProvider } from './provider/types.js';
import { createRecommendationsService } from './recommendations/service.js';
import { createUsageService, type UsageService } from './usage.js';

export { loadAiConfig, type AiConfig } from './config.js';
export type { ModelProvider } from './provider/types.js';

export interface AiModuleOptions {
  readonly config: AiConfig;
  readonly db: DbClient;
  readonly logger: Logger;
  /** From the auth module: access token, live session, per-user limits. */
  readonly authenticated: readonly RequestHandler[];
  readonly rateLimitStore: RateLimitStore;
  /** The assistant applies confirmed changes through the library service, like any other client. */
  readonly library: LibraryService;
  readonly titles: Pick<TitlesService, 'search'>;
  /** Tests pass a scripted provider; production builds one from the config (or none: `off`). */
  readonly provider?: ModelProvider | undefined;
  readonly now?: () => Date;
  /** Sentry (or nothing): technical failures and the reports users send. */
  readonly reporter?: ErrorReporter;
}

export interface AiModule {
  readonly router: Router;
  readonly provider: ModelProvider | undefined;
  readonly consent: ConsentService;
  readonly usage: UsageService;
  readonly assistant: AssistantService;
  readonly actions: ActionsService;
  /** Probe each configured model once and log a warning for any the provider retired. */
  checkModels(): Promise<unknown>;
  /** `off` when no model is configured: the app still runs and the deterministic picks work. */
  readonly state: 'on' | 'off';
}

/** The provider the configuration asks for, or `undefined` for `off`. */
export function createConfiguredProvider(
  config: AiConfig,
  logger: Logger,
): ModelProvider | undefined {
  if (config.provider === 'fake') return createFakeProvider();
  if (config.provider === 'nvidia' && config.nvidia !== undefined) {
    return createNvidiaProvider({
      baseUrl: config.nvidia.baseUrl,
      apiKey: config.nvidia.apiKey,
      models: config.nvidia.models,
      ...(config.nvidia.leadModel === undefined ? {} : { leadModel: config.nvidia.leadModel }),
      timeoutMs: config.timeoutMs,
      primaryTimeoutMs: config.primaryTimeoutMs,
      log: (event) => {
        logger.warn(event, 'ai provider');
      },
    });
  }
  return undefined;
}

/**
 * The AI module: consent, daily quota and the "For you" picks. With no provider configured it
 * still serves the consent screen and the deterministic picks; only the model-written reasons
 * are off.
 */
export function createAiModule(options: AiModuleOptions): AiModule {
  const { config, db, logger } = options;
  const provider =
    'provider' in options ? options.provider : createConfiguredProvider(config, logger);
  const now = options.now === undefined ? {} : { now: options.now };
  const consent = createConsentService({ db, available: provider !== undefined, ...now });
  const usage = createUsageService({
    db,
    limits: {
      dailyRequests: config.dailyRequestsPerUser,
      dailyOutputTokens: config.dailyOutputTokensPerUser,
    },
    ...now,
  });
  const recommendations = createRecommendationsService({
    db,
    provider,
    consent,
    usage,
    logger,
    cacheHours: config.recommendationCacheHours,
    ...now,
  });
  const actions = createActionsService({ db, library: options.library, ...now });
  const assistant = createAssistantService({
    db,
    provider,
    consent,
    usage,
    actions,
    titles: options.titles,
    recommendations,
    logger,
    ...(options.reporter === undefined ? {} : { reporter: options.reporter }),
    writeLeadIn: !('provider' in options) && config.provider === 'nvidia',
    ...now,
  });
  return {
    router: createAiRouter({
      authenticated: options.authenticated,
      limiter: createRateLimiter({
        name: 'ai-recommendations',
        windowMs: 60_000,
        max: 30,
        store: options.rateLimitStore,
        keyGenerator: (req) => getAuth(req.res as Response).userId,
      }),
      chatLimiter: createRateLimiter({
        name: 'ai-chat',
        windowMs: 60_000,
        max: 20,
        store: options.rateLimitStore,
        keyGenerator: (req) => getAuth(req.res as Response).userId,
      }),
      available: provider !== undefined,
      assistant,
      actions,
      consent,
      usage,
      recommendations,
    }),
    provider,
    consent,
    usage,
    assistant,
    actions,
    checkModels: () => checkModelChain(provider, logger),
    state: provider === undefined ? 'off' : 'on',
  };
}

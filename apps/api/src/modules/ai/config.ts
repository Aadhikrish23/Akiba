import { z } from 'zod';
import { EnvError } from '../../config/env.js';

/**
 * AI settings, parsed on their own from the environment so the rest of the API does not depend on
 * them: with nothing set, `provider` is `off` and every model feature simply reports itself
 * unavailable (the deterministic "For you" picks work regardless).
 *
 * Two ways to reach NVIDIA's OpenAI-compatible endpoint, with the same wire protocol:
 *  - directly: `NVIDIA_API_KEY` (+ optional `NVIDIA_BASE_URL`);
 *  - through keygate (the owner's key proxy, which holds the real key): `KEYGATE_URL`,
 *    `KEYGATE_TOKEN` and optionally `KEYGATE_PROJECT` (default `akiba`).
 * Secrets are validated by variable name and never echoed.
 */

export const NVIDIA_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

/**
 * Model chain defaults: the ones keygate allows for RoninArc (keygate.config.ts, 2026-11-22) and
 * that NVIDIA's public model list still shows. Set NVIDIA_MODEL / NVIDIA_FALLBACK_MODELS to change.
 */
export const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
export const DEFAULT_NVIDIA_FALLBACK_MODELS: readonly string[] = [
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
];

export const AI_PROVIDERS = ['off', 'nvidia', 'fake'] as const;
export type AiProviderName = (typeof AI_PROVIDERS)[number];

const empty = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

function integer(options: { min: number; max: number; fallback: number }) {
  const message = `must be an integer between ${options.min} and ${options.max}`;
  return z.preprocess(
    empty,
    z.coerce
      .number({ error: message })
      .int(message)
      .min(options.min, message)
      .max(options.max, message)
      .default(options.fallback),
  );
}

const httpUrl = (name: string) =>
  z.preprocess(
    empty,
    z
      .string()
      .refine(
        (value) => {
          try {
            const { protocol } = new URL(value);
            return protocol === 'http:' || protocol === 'https:';
          } catch {
            return false;
          }
        },
        { error: `${name} must be an absolute http(s) URL` },
      )
      .optional(),
  );

const secret = z.preprocess(
  empty,
  z.string().min(8, 'is too short to be a key').max(512).optional(),
);

const modelId = z
  .string()
  .regex(/^[A-Za-z0-9._\-/]{1,120}$/, 'must be a list of model ids such as vendor/model-name');

const modelList = z.preprocess(
  empty,
  z
    .string()
    .transform((raw) =>
      raw
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== ''),
    )
    .pipe(z.array(modelId))
    .optional(),
);

const schema = z
  .object({
    NODE_ENV: z.preprocess(
      empty,
      z.enum(['development', 'test', 'production']).default('development'),
    ),
    AI_PROVIDER: z.preprocess(
      empty,
      z.enum(AI_PROVIDERS, { error: `must be one of: ${AI_PROVIDERS.join(', ')}` }).default('off'),
    ),
    NVIDIA_API_KEY: secret,
    NVIDIA_BASE_URL: httpUrl('NVIDIA_BASE_URL'),
    KEYGATE_URL: httpUrl('KEYGATE_URL'),
    KEYGATE_TOKEN: secret,
    KEYGATE_PROJECT: z.preprocess(
      empty,
      z
        .string()
        .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'must be a lowercase project id such as akiba')
        .default('akiba'),
    ),
    NVIDIA_MODEL: z.preprocess(empty, modelId.optional()),
    NVIDIA_FALLBACK_MODELS: modelList,
    /** A small, fast model for the one-sentence lead-in (optional; the chain is used otherwise). */
    AI_LEAD_MODEL: z.preprocess(empty, modelId.optional()),
    AI_TIMEOUT_MS: integer({ min: 1_000, max: 120_000, fallback: 30_000 }),
    AI_PRIMARY_TIMEOUT_MS: integer({ min: 1_000, max: 120_000, fallback: 10_000 }),
    AI_DAILY_REQUESTS_PER_USER: integer({ min: 1, max: 10_000, fallback: 30 }),
    AI_DAILY_OUTPUT_TOKENS_PER_USER: integer({ min: 100, max: 10_000_000, fallback: 60_000 }),
    AI_RECOMMENDATION_CACHE_HOURS: integer({ min: 1, max: 24 * 14, fallback: 24 }),
  })
  .superRefine((env, context) => {
    if (env.AI_PROVIDER === 'fake' && env.NODE_ENV === 'production') {
      context.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message: 'may be fake only when NODE_ENV is development or test',
      });
    }
    if (env.AI_PROVIDER !== 'nvidia') return;
    const viaKeygate = env.KEYGATE_URL !== undefined;
    if (viaKeygate && env.NVIDIA_BASE_URL !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['NVIDIA_BASE_URL'],
        message: 'must not be set together with KEYGATE_URL (use one route to the model)',
      });
    }
    if (viaKeygate && env.KEYGATE_TOKEN === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['KEYGATE_TOKEN'],
        message: 'is required when KEYGATE_URL is set',
      });
    }
    if (!viaKeygate && env.NVIDIA_API_KEY === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['NVIDIA_API_KEY'],
        message: 'is required when AI_PROVIDER=nvidia (or set KEYGATE_URL and KEYGATE_TOKEN)',
      });
    }
  });

export interface NvidiaConfig {
  /** Base URL of the OpenAI-compatible API, without a trailing slash. */
  readonly baseUrl: string;
  /** Sent as `Authorization: Bearer`. A keygate token or the real key; never logged. */
  readonly apiKey: string;
  /** Primary model first, then the fallbacks in order. */
  readonly models: readonly string[];
  /** Small model for the lead-in sentence; unset means the normal chain. */
  readonly leadModel?: string;
  /** `direct` or `keygate`: for the start-up log line, never the URL or key. */
  readonly route: 'direct' | 'keygate';
}

export interface AiConfig {
  readonly provider: AiProviderName;
  /** Present only when `provider` is `nvidia`. */
  readonly nvidia: NvidiaConfig | undefined;
  /** Total budget for one model call (all attempts on one model). */
  readonly timeoutMs: number;
  /** Shorter budget for the first model of the chain, so a slow primary falls through quickly. */
  readonly primaryTimeoutMs: number;
  readonly dailyRequestsPerUser: number;
  readonly dailyOutputTokensPerUser: number;
  readonly recommendationCacheHours: number;
}

/** Parse the AI settings. Throws {@link EnvError} naming variables, never values. */
export function loadAiConfig(source: Record<string, string | undefined> = process.env): AiConfig {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`),
    );
  }
  const env = result.data;
  let nvidia: NvidiaConfig | undefined;
  if (env.AI_PROVIDER === 'nvidia') {
    const viaKeygate = env.KEYGATE_URL !== undefined;
    const models = [
      env.NVIDIA_MODEL ?? DEFAULT_NVIDIA_MODEL,
      ...(env.NVIDIA_FALLBACK_MODELS ?? DEFAULT_NVIDIA_FALLBACK_MODELS),
    ].filter((model, index, all) => all.indexOf(model) === index);
    nvidia = {
      baseUrl: viaKeygate
        ? `${(env.KEYGATE_URL ?? '').replace(/\/+$/, '')}/${env.KEYGATE_PROJECT}/nvidia`
        : (env.NVIDIA_BASE_URL ?? NVIDIA_DEFAULT_BASE_URL).replace(/\/+$/, ''),
      apiKey: (viaKeygate ? env.KEYGATE_TOKEN : env.NVIDIA_API_KEY) ?? '',
      models,
      ...(env.AI_LEAD_MODEL === undefined ? {} : { leadModel: env.AI_LEAD_MODEL }),
      route: viaKeygate ? 'keygate' : 'direct',
    };
  }
  return {
    provider: env.AI_PROVIDER,
    nvidia,
    timeoutMs: env.AI_TIMEOUT_MS,
    primaryTimeoutMs: Math.min(env.AI_PRIMARY_TIMEOUT_MS, env.AI_TIMEOUT_MS),
    dailyRequestsPerUser: env.AI_DAILY_REQUESTS_PER_USER,
    dailyOutputTokensPerUser: env.AI_DAILY_OUTPUT_TOKENS_PER_USER,
    recommendationCacheHours: env.AI_RECOMMENDATION_CACHE_HOURS,
  };
}

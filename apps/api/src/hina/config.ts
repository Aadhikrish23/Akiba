import { EnvError, loadEnv, type AppConfig } from '../config/env.js';
import { loadAiConfig, type AiConfig } from '../modules/ai/index.js';

/** The setting keys Akiba reads inside Hina, as listed under `config` in `hina.module.json`. */
export const HINA_CONFIG_KEYS = [
  'ANILIST_URL',
  'JIKAN_URL',
  'KITSU_URL',
  'SOURCE_TIMEOUT_MS',
  'AI_PROVIDER',
  'NVIDIA_API_KEY',
  'NVIDIA_BASE_URL',
  'NVIDIA_MODEL',
  'NVIDIA_FALLBACK_MODELS',
  'KEYGATE_URL',
  'KEYGATE_TOKEN',
  'KEYGATE_PROJECT',
  'AI_LEAD_MODEL',
  'AI_TIMEOUT_MS',
  'AI_PRIMARY_TIMEOUT_MS',
  'AI_DAILY_REQUESTS_PER_USER',
  'AI_DAILY_OUTPUT_TOKENS_PER_USER',
] as const;

/** The same validation the standalone server runs, over the values the host hands over (`ctx.config`) instead of `process.env`. */
export function configFrom(values: Readonly<Record<string, string | undefined>>): {
  readonly app: AppConfig;
  readonly ai: AiConfig;
} {
  const source: Record<string, string | undefined> = {
    // The host owns HTTP, sign-in, email, jobs and error detail; what is left to read is the catalog sources and AI.
    NODE_ENV: 'development',
    JOBS_ENABLED: 'false',
    SOURCE_ANILIST_URL: values['ANILIST_URL'],
    SOURCE_JIKAN_URL: values['JIKAN_URL'],
    SOURCE_KITSU_URL: values['KITSU_URL'],
    SOURCE_TIMEOUT_MS: values['SOURCE_TIMEOUT_MS'],
  };
  const aiSource: Record<string, string | undefined> = { NODE_ENV: 'development' };
  for (const key of HINA_CONFIG_KEYS) {
    if (!key.startsWith('AI_') && !key.startsWith('NVIDIA_') && !key.startsWith('KEYGATE_'))
      continue;
    aiSource[key] = values[key];
  }
  // Without a provider named, the picks still work and the assistant is simply not available.
  aiSource['AI_PROVIDER'] ??= 'off';
  try {
    return { app: loadEnv(source), ai: loadAiConfig(aiSource) };
  } catch (error) {
    if (error instanceof EnvError) throw error;
    throw error;
  }
}

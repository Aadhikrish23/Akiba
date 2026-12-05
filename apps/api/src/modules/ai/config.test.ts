import { describe, expect, it } from 'vitest';
import { EnvError } from '../../config/env.js';
import {
  DEFAULT_NVIDIA_FALLBACK_MODELS,
  DEFAULT_NVIDIA_MODEL,
  NVIDIA_DEFAULT_BASE_URL,
  loadAiConfig,
} from './config.js';

const KEY = 'nvapi-this-is-a-test-value-not-a-key';
const TOKEN = 'kg_akiba_test-token-value-not-real';

function issues(env: Record<string, string>): readonly string[] {
  try {
    loadAiConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvError);
    return (error as EnvError).issues;
  }
  throw new Error('expected the configuration to be refused');
}

describe('AI configuration', () => {
  it('boots with nothing set: the provider is off', () => {
    const config = loadAiConfig({});
    expect(config.provider).toBe('off');
    expect(config.nvidia).toBeUndefined();
    expect(config.dailyRequestsPerUser).toBe(30);
  });

  it('builds a direct NVIDIA route from the key, with the default chain', () => {
    const config = loadAiConfig({ AI_PROVIDER: 'nvidia', NVIDIA_API_KEY: KEY });
    expect(config.nvidia).toMatchObject({
      route: 'direct',
      baseUrl: NVIDIA_DEFAULT_BASE_URL,
      apiKey: KEY,
      models: [DEFAULT_NVIDIA_MODEL, ...DEFAULT_NVIDIA_FALLBACK_MODELS],
    });
  });

  it('builds a keygate route from URL, project and token (the token travels as the key)', () => {
    const config = loadAiConfig({
      AI_PROVIDER: 'nvidia',
      KEYGATE_URL: 'https://keygate.example.workers.dev/',
      KEYGATE_TOKEN: TOKEN,
    });
    expect(config.nvidia).toMatchObject({
      route: 'keygate',
      baseUrl: 'https://keygate.example.workers.dev/akiba/nvidia',
      apiKey: TOKEN,
    });
    expect(
      loadAiConfig({
        AI_PROVIDER: 'nvidia',
        KEYGATE_URL: 'https://keygate.example.workers.dev',
        KEYGATE_PROJECT: 'akiba-staging',
        KEYGATE_TOKEN: TOKEN,
      }).nvidia?.baseUrl,
    ).toBe('https://keygate.example.workers.dev/akiba-staging/nvidia');
  });

  it('takes the model chain from the environment and removes duplicates', () => {
    const config = loadAiConfig({
      AI_PROVIDER: 'nvidia',
      NVIDIA_API_KEY: KEY,
      NVIDIA_MODEL: 'nvidia/a',
      NVIDIA_FALLBACK_MODELS: 'nvidia/b, nvidia/a ,vendor/c',
    });
    expect(config.nvidia?.models).toEqual(['nvidia/a', 'nvidia/b', 'vendor/c']);
  });

  it('requires a key (or a keygate token) for nvidia, and names the variable, not the value', () => {
    expect(issues({ AI_PROVIDER: 'nvidia' }).join('\n')).toContain('NVIDIA_API_KEY');
    expect(
      issues({ AI_PROVIDER: 'nvidia', KEYGATE_URL: 'https://k.example.test' }).join('\n'),
    ).toContain('KEYGATE_TOKEN');
  });

  it('refuses two routes at once', () => {
    expect(
      issues({
        AI_PROVIDER: 'nvidia',
        KEYGATE_URL: 'https://k.example.test',
        KEYGATE_TOKEN: TOKEN,
        NVIDIA_BASE_URL: 'https://integrate.api.nvidia.com/v1',
      }).join('\n'),
    ).toContain('NVIDIA_BASE_URL');
  });

  it('refuses the fake provider in production', () => {
    expect(issues({ NODE_ENV: 'production', AI_PROVIDER: 'fake' }).join('\n')).toContain(
      'AI_PROVIDER',
    );
    expect(loadAiConfig({ NODE_ENV: 'test', AI_PROVIDER: 'fake' }).provider).toBe('fake');
  });

  it('never echoes a secret in an error', () => {
    const text = issues({
      AI_PROVIDER: 'nvidia',
      NVIDIA_API_KEY: KEY,
      NVIDIA_MODEL: 'not a model id!!',
      AI_TIMEOUT_MS: 'soon',
    }).join('\n');
    expect(text).not.toContain(KEY);
    expect(text).toContain('NVIDIA_MODEL');
    expect(text).toContain('AI_TIMEOUT_MS');
  });

  it('caps the primary budget at the total budget', () => {
    const config = loadAiConfig({ AI_TIMEOUT_MS: '5000', AI_PRIMARY_TIMEOUT_MS: '20000' });
    expect(config.primaryTimeoutMs).toBe(5_000);
  });
});

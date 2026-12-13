import { describe, expect, it, vi } from 'vitest';
import { createErrorReporter, parseDsn } from './errorReport.js';

describe('parseDsn', () => {
  it('reads key, host and project', () => {
    expect(parseDsn('https://abc123@o1.ingest.sentry.io/4507')).toEqual({
      storeUrl: 'https://o1.ingest.sentry.io/api/4507/store/',
      publicKey: 'abc123',
    });
  });
  it('rejects anything else', () => {
    expect(parseDsn('not a url')).toBeUndefined();
    expect(parseDsn('https://o1.ingest.sentry.io/4507')).toBeUndefined();
    expect(parseDsn('https://abc@host/notanumber')).toBeUndefined();
  });
});

describe('createErrorReporter', () => {
  it('does nothing without a DSN', () => {
    const fetchSpy = vi.fn();
    const reporter = createErrorReporter({ dsn: undefined, environment: 'test', fetch: fetchSpy });
    reporter.report({ level: 'error', message: 'x' });
    expect(reporter.enabled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts the event with the key in the auth header and never throws', async () => {
    const fetchSpy = vi.fn().mockRejectedValue(new Error('network down'));
    const reporter = createErrorReporter({
      dsn: 'https://abc123@o1.ingest.sentry.io/4507',
      environment: 'test',
      fetch: fetchSpy,
    });
    reporter.report({
      level: 'warning',
      message: 'assistant: unusable',
      tags: { kind: 'invalid' },
    });
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://o1.ingest.sentry.io/api/4507/store/');
    expect((init.headers as Record<string, string>)['x-sentry-auth']).toContain(
      'sentry_key=abc123',
    );
    expect(JSON.parse(init.body as string)).toMatchObject({
      message: 'assistant: unusable',
      tags: { kind: 'invalid' },
      environment: 'test',
    });
  });
});

/**
 * Error reports to Sentry over its HTTP API, with plain `fetch` (no SDK, like the model provider).
 * Off unless SENTRY_DSN is set. A report never throws and never waits: a failing report must not
 * break the request that caused it.
 *
 * Privacy: callers pass technical facts (kinds, model names, timings, field names). The text of
 * what a user typed is attached ONLY when that user pressed "Report a problem".
 */

export interface ErrorReport {
  readonly level: 'info' | 'warning' | 'error';
  readonly message: string;
  /** Short, low-cardinality labels Sentry can group and filter by. */
  readonly tags?: Readonly<Record<string, string>>;
  /** Free-form details; keep text the user typed out unless they chose to report. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  report(event: ErrorReport): void;
}

export interface ParsedDsn {
  readonly storeUrl: string;
  readonly publicKey: string;
}

/** `https://<key>@<host>/<project id>`; anything else is not a DSN. */
export function parseDsn(dsn: string): ParsedDsn | undefined {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, '').split('/').pop() ?? '';
    if (!/^https?:$/.test(url.protocol) || url.username === '' || !/^\d+$/.test(projectId)) {
      return undefined;
    }
    return {
      storeUrl: `${url.protocol}//${url.host}/api/${projectId}/store/`,
      publicKey: url.username,
    };
  } catch {
    return undefined;
  }
}

const NOOP: ErrorReporter = { enabled: false, report: () => undefined };

export function createErrorReporter(options: {
  readonly dsn: string | undefined;
  readonly environment: string;
  readonly release?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}): ErrorReporter {
  const parsed =
    options.dsn === undefined || options.dsn === '' ? undefined : parseDsn(options.dsn);
  if (parsed === undefined) return NOOP;
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  return {
    enabled: true,
    report(event) {
      const body = JSON.stringify({
        event_id: crypto.randomUUID().replace(/-/g, ''),
        timestamp: now().toISOString(),
        platform: 'node',
        level: event.level,
        logger: 'akiba-api',
        environment: options.environment,
        ...(options.release === undefined ? {} : { release: options.release }),
        message: event.message,
        tags: event.tags ?? {},
        extra: event.extra ?? {},
      });
      void doFetch(parsed.storeUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_client=akiba-api/1, sentry_key=${parsed.publicKey}`,
        },
        body,
        signal: AbortSignal.timeout(3_000),
      }).catch(() => undefined);
    },
  };
}

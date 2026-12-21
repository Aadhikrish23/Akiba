/**
 * The one place the API reads the process environment for its configuration. Only the standalone entries
 * (`server.ts`, `jobs/cli.ts`) call it; under Hina the host hands the values over as `ctx.config`.
 */
export function readEnv(): Record<string, string | undefined> {
  return process.env;
}

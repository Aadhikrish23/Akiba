import { ProviderError } from './types.js';

export interface ChainOptions {
  readonly models: readonly string[];
  /** How long a model that failed is skipped (RoninArc: 5 minutes). */
  readonly cooldownMs?: number;
  readonly now?: () => number;
  /** Called for every failed attempt, to log it. Gets no content, only ids and kinds. */
  readonly onFailure?: (failure: {
    model: string;
    kind: ProviderError['kind'];
    status: number | undefined;
    action: 'next' | 'stop' | 'retired';
  }) => void;
}

export interface ModelChain {
  /**
   * Run `attempt` on each usable model in order until one succeeds.
   *  - `retired` (404/410): the model is dropped until restart, the next one is tried;
   *  - `unauthorized` / `rate_limited` / `aborted`: the chain stops, because another model on the
   *    same key would fail the same way;
   *  - anything else (timeout, unavailable, bad response): the model sits out for the cooldown and
   *    the next one is tried.
   * If every model is out, the last failure is thrown (or `unavailable` if none ever ran).
   * `primary` is true for the first model of the configured chain, which gets the shorter budget.
   */
  run<T>(attempt: (model: string, primary: boolean) => Promise<T>): Promise<T>;
  /** For tests and health: which models are usable at `now`. */
  state(): { usable: string[]; retired: string[]; cooling: string[] };
  /** A health check found the model gone (404/410): skip it until restart. */
  markRetired(model: string): void;
}

export function createModelChain(options: ChainOptions): ModelChain {
  const cooldownMs = options.cooldownMs ?? 5 * 60_000;
  const now = options.now ?? Date.now;
  const retired = new Set<string>();
  const coolingUntil = new Map<string, number>();

  const usableNow = (model: string): boolean =>
    !retired.has(model) && (coolingUntil.get(model) ?? 0) <= now();

  return {
    async run(attempt) {
      let last: ProviderError | undefined;
      for (const model of options.models) {
        if (!usableNow(model)) continue;
        try {
          return await attempt(model, model === options.models[0]);
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          last = error;
          const stop =
            error.kind === 'unauthorized' ||
            error.kind === 'rate_limited' ||
            error.kind === 'aborted';
          if (error.kind === 'retired') retired.add(model);
          else if (!stop) coolingUntil.set(model, now() + cooldownMs);
          options.onFailure?.({
            model,
            kind: error.kind,
            status: error.status,
            action: stop ? 'stop' : error.kind === 'retired' ? 'retired' : 'next',
          });
          if (stop) throw error;
        }
      }
      throw (
        last ??
        new ProviderError('unavailable', 'no model is available right now (all are cooling down)')
      );
    },
    markRetired(model) {
      retired.add(model);
    },
    state() {
      return {
        usable: options.models.filter(usableNow),
        retired: options.models.filter((model) => retired.has(model)),
        cooling: options.models.filter((model) => !retired.has(model) && !usableNow(model)),
      };
    },
  };
}

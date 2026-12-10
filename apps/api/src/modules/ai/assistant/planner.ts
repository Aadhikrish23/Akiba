import type { ModelProvider } from '../provider/types.js';
import { ProviderError } from '../provider/types.js';
import { parsePlan, type Plan } from './plan.js';
import type { AssistantPrompt } from './prompt.js';

export type PlannerResult =
  | { readonly kind: 'plan'; readonly plan: Plan; readonly model: string; readonly calls: number }
  /** The model answered twice and neither answer was valid. Nothing was executed. */
  | {
      readonly kind: 'invalid';
      readonly model: string;
      readonly calls: number;
      /** Field names and rules that failed (never the model's text). */
      readonly problems: readonly string[];
    }
  /** The provider failed (timeout, retired model, down). */
  | {
      readonly kind: 'unavailable';
      readonly failure: ProviderError['kind'];
      readonly calls: number;
    };

/**
 * One model call per user turn, at low temperature, asked for strict JSON. An invalid answer gets
 * ONE repair attempt that names the problems (and never repeats the bad text back); a second
 * invalid answer is given up on. Nothing the model said is acted on until it passed the schema.
 *
 * `charge` is called before every model call and throws when the daily allowance is spent; a call
 * that fails at the provider is handed back through `refund`.
 */
export async function planTurn(options: {
  readonly provider: ModelProvider;
  readonly prompt: AssistantPrompt;
  readonly charge: () => Promise<void>;
  readonly refund: () => Promise<void>;
  readonly record: (usage: { inputTokens: number; outputTokens: number }) => Promise<void>;
  readonly signal?: AbortSignal;
}): Promise<PlannerResult> {
  const { provider, prompt } = options;
  let calls = 0;
  let model = '';
  let problems: readonly string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt === 1) {
      try {
        await options.charge();
      } catch {
        // The repair is not worth going over the allowance for: treat as invalid.
        return { kind: 'invalid', model, calls, problems };
      }
    }
    calls += 1;
    try {
      const result = await provider.complete({
        feature: 'assistant',
        maxOutputTokens: 700,
        json: true,
        temperature: 0.1,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
          ...(attempt === 0
            ? []
            : [
                {
                  role: 'user' as const,
                  content: `Your last reply was not valid (${problems.join('; ')}). Reply again with ONLY the JSON object described in the system message.`,
                },
              ]),
        ],
      });
      model = result.model;
      await options.record(result.usage);
      const parsed = parsePlan(result.text);
      if (parsed.ok) return { kind: 'plan', plan: parsed.plan, model, calls };
      problems = parsed.problems;
    } catch (error) {
      await options.refund().catch(() => undefined);
      return {
        kind: 'unavailable',
        failure: error instanceof ProviderError ? error.kind : 'bad_response',
        calls,
      };
    }
  }
  return { kind: 'invalid', model, calls, problems };
}

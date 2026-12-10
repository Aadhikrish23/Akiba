import { createModelChain, type ModelChain } from './chain.js';
import {
  ProviderError,
  type CompletionRequest,
  type CompletionResult,
  type ModelProvider,
  type ToolCall,
} from './types.js';

export interface NvidiaProviderOptions {
  /** `https://integrate.api.nvidia.com/v1` or a keygate route; no trailing slash. */
  readonly baseUrl: string;
  /** NVIDIA key or keygate token. Only ever placed in the Authorization header. */
  readonly apiKey: string;
  readonly models: readonly string[];
  /** Tried first for `assistant-lead` calls (a small, fast model); the chain follows if it fails. */
  readonly leadModel?: string;
  readonly timeoutMs: number;
  /** Budget for the first model; later ones get `timeoutMs`. */
  readonly primaryTimeoutMs: number;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly cooldownMs?: number;
  /** Receives ids and kinds only: never prompts, answers or the key. */
  readonly log?: (event: Record<string, unknown>) => void;
}

interface ChatCompletionBody {
  readonly choices?: readonly {
    readonly message?: {
      readonly content?: string | null;
      readonly tool_calls?: readonly {
        readonly id?: string;
        readonly function?: { readonly name?: string; readonly arguments?: string };
      }[];
    };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: { readonly prompt_tokens?: number; readonly completion_tokens?: number };
  readonly model?: string;
}

const RETRY_DELAY_MS = 400;

const FINISH: Record<string, CompletionResult['finishReason']> = {
  stop: 'stop',
  length: 'length',
  tool_calls: 'tool_calls',
  content_filter: 'content_filter',
};

/**
 * NVIDIA NIM through its OpenAI-compatible `/chat/completions`, with plain `fetch` (no SDK), a
 * budget per model, one retry of a transient failure, and the model chain (fallback, cooldown,
 * retired-model drop). Non-streaming: `stream: false` is sent explicitly, because keygate may also
 * force it.
 *
 * `chat_template_kwargs.thinking = false` stops hybrid-reasoning models from spending the token
 * budget on visible reasoning (RoninArc found this necessary).
 */
/** What a health probe found for one configured model. */
export interface ModelProbe {
  readonly model: string;
  readonly status: 'ok' | 'retired' | 'unauthorized' | 'rate_limited' | 'unavailable';
  readonly httpStatus: number | undefined;
}

export function createNvidiaProvider(options: NvidiaProviderOptions): ModelProvider & {
  readonly chain: ModelChain;
  /** One tiny call per configured model: finds a model the provider retired without anyone noticing. */
  probeModels(): Promise<ModelProbe[]>;
} {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = options.log ?? (() => undefined);
  const chain = createModelChain({
    models: options.models,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.cooldownMs === undefined ? {} : { cooldownMs: options.cooldownMs }),
    onFailure: (failure) => {
      // Warn in every environment: a chain that dies quietly was RoninArc's worst outage.
      log({ msg: 'model call failed', ...failure });
    },
  });

  async function once(
    model: string,
    request: CompletionRequest,
    timeoutMs: number,
  ): Promise<CompletionResult> {
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (request.signal !== undefined) signals.push(request.signal);
    let response: Response;
    try {
      response = await doFetch(`${options.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: request.messages.map((message) => ({
            role: message.role,
            content: message.content,
            ...(message.toolCallId === undefined ? {} : { tool_call_id: message.toolCallId }),
          })),
          temperature: request.temperature ?? 0,
          max_tokens: request.maxOutputTokens,
          stream: false,
          chat_template_kwargs: { thinking: false },
          ...(request.json === true ? { response_format: { type: 'json_object' } } : {}),
          ...(request.tools === undefined || request.tools.length === 0
            ? {}
            : {
                tools: request.tools.map((tool) => ({
                  type: 'function',
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                })),
              }),
        }),
        signal: AbortSignal.any(signals),
        redirect: 'error',
      });
    } catch (error) {
      if (request.signal?.aborted === true) {
        throw new ProviderError('aborted', 'the model call was aborted', { model, cause: error });
      }
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new ProviderError(
        timedOut ? 'timeout' : 'unavailable',
        timedOut ? `the model did not answer within ${timeoutMs} ms` : 'the model was unreachable',
        { model, cause: error },
      );
    }

    if (!response.ok) {
      // Drain without keeping the body: error bodies can echo parts of the request.
      await response.body?.cancel().catch(() => undefined);
      const status = response.status;
      const kind =
        status === 401 || status === 403
          ? 'unauthorized'
          : status === 429
            ? 'rate_limited'
            : status === 404 || status === 410
              ? 'retired'
              : 'unavailable';
      throw new ProviderError(kind, `the provider answered HTTP ${status}`, { status, model });
    }

    let body: ChatCompletionBody;
    try {
      body = (await response.json()) as ChatCompletionBody;
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new ProviderError(
        timedOut ? 'timeout' : 'bad_response',
        timedOut
          ? 'the model stopped answering mid-reply'
          : 'the provider returned a non-JSON body',
        { model, cause: error },
      );
    }
    const choice = body.choices?.[0];
    if (choice?.message === undefined) {
      throw new ProviderError('bad_response', 'the provider returned no choices', { model });
    }
    const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).flatMap((call, index) =>
      call.function?.name === undefined
        ? []
        : [
            {
              id: call.id ?? `call_${index}`,
              name: call.function.name,
              arguments: call.function.arguments ?? '{}',
            },
          ],
    );
    return {
      text: choice.message.content ?? '',
      toolCalls,
      model: body.model ?? model,
      usage: {
        inputTokens: body.usage?.prompt_tokens ?? 0,
        outputTokens: body.usage?.completion_tokens ?? 0,
      },
      finishReason: FINISH[choice.finish_reason ?? ''] ?? 'other',
    };
  }

  /** One attempt, plus one retry after a short pause for a transient failure. */
  async function withRetry(
    model: string,
    request: CompletionRequest,
    timeoutMs: number,
  ): Promise<CompletionResult> {
    try {
      return await once(model, request, timeoutMs);
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'unavailable') {
        await sleep(RETRY_DELAY_MS);
        return once(model, request, timeoutMs);
      }
      throw error;
    }
  }

  return {
    name: 'nvidia',
    chain,
    async probeModels() {
      const found: ModelProbe[] = [];
      for (const model of options.models) {
        try {
          await once(
            model,
            {
              feature: 'health',
              messages: [{ role: 'user', content: 'ping' }],
              maxOutputTokens: 1,
            },
            options.timeoutMs,
          );
          found.push({ model, status: 'ok', httpStatus: undefined });
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          const status =
            error.kind === 'timeout' || error.kind === 'bad_response' ? 'unavailable' : error.kind;
          found.push({
            model,
            status: status === 'aborted' ? 'unavailable' : status,
            httpStatus: error.status,
          });
          if (error.kind === 'retired') chain.markRetired(model);
          // The same key fails the same way on every model: stop instead of spending the rest.
          if (error.kind === 'unauthorized' || error.kind === 'rate_limited') break;
        }
      }
      return found;
    },
    complete: async (request) => {
      if (request.feature === 'assistant-lead' && options.leadModel !== undefined) {
        try {
          return await withRetry(options.leadModel, request, options.timeoutMs);
        } catch {
          // The small model failed: the normal chain answers instead.
        }
      }
      return chain.run((model, primary) =>
        withRetry(model, request, primary ? options.primaryTimeoutMs : options.timeoutMs),
      );
    },
  };
}

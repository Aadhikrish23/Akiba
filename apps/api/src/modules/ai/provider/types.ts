/**
 * The seam between Akiba and a model provider. Everything model-shaped in the API depends on this
 * interface only, so a provider can be swapped (or faked in tests) without touching the features.
 * No file here imports Express or the database.
 */

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  /** Set on `tool` messages: which call this answers. */
  readonly toolCallId?: string;
}

/** A function the model may ask to call. `parameters` is a JSON Schema object. */
export interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  /** The raw JSON text the model produced; the caller validates it (zod) before acting. */
  readonly arguments: string;
}

export interface CompletionRequest {
  /** Which feature asks, for logs and accounting. Never the content. */
  readonly feature: string;
  readonly messages: readonly ChatMessage[];
  readonly maxOutputTokens: number;
  /** 0 by default: the features here want repeatable output. */
  readonly temperature?: number;
  readonly tools?: readonly ToolDef[];
  /** Ask the provider to answer with one JSON object (providers that support it enforce it). */
  readonly json?: boolean;
  /** Aborts the call (client went away, server shutting down). */
  readonly signal?: AbortSignal;
}

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface CompletionResult {
  readonly text: string;
  readonly toolCalls: readonly ToolCall[];
  /** The model that actually answered (after any fallback). */
  readonly model: string;
  readonly usage: Usage;
  readonly finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other';
}

/** What a streaming call yields. Optional in the interface: only providers that stream implement it. */
export type ModelEvent =
  | { readonly type: 'text'; readonly delta: string }
  | { readonly type: 'tool_call'; readonly call: ToolCall }
  | { readonly type: 'done'; readonly result: CompletionResult };

export interface ModelProvider {
  readonly name: string;
  complete(request: CompletionRequest): Promise<CompletionResult>;
  /** Not implemented by the NVIDIA provider yet (streaming arrives with the assistant). */
  stream?(request: CompletionRequest): AsyncIterable<ModelEvent>;
}

export type ProviderErrorKind =
  /** The model did not answer within its budget. */
  | 'timeout'
  /** 401/403: the key or token is wrong or revoked. Retrying other models will not help. */
  | 'unauthorized'
  /** 429: a rate or daily limit (provider's or keygate's). Stops the chain. */
  | 'rate_limited'
  /** 404/410: the model is gone. Dropped from the chain until restart. */
  | 'retired'
  /** Network failure or a 5xx: try again, then the next model. */
  | 'unavailable'
  /** The call returned but the body was unusable (not JSON, no choices). */
  | 'bad_response'
  /** The caller aborted. */
  | 'aborted';

/** A provider failure. The message never contains prompts, answers or keys. */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status: number | undefined;
  readonly model: string | undefined;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    options: { status?: number | undefined; model?: string | undefined; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = options.status;
    this.model = options.model;
  }
}

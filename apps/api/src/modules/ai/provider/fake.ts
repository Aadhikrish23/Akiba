import {
  ProviderError,
  type CompletionRequest,
  type CompletionResult,
  type ModelEvent,
  type ModelProvider,
  type ProviderErrorKind,
} from './types.js';

/** One scripted reply: text, a failure, or code that decides from the request. */
export type FakeReply =
  | string
  | { readonly text: string; readonly inputTokens?: number; readonly outputTokens?: number }
  | { readonly fail: ProviderErrorKind; readonly status?: number }
  | { readonly hang: true }
  | ((request: CompletionRequest) => FakeReply);

export interface FakeProvider extends ModelProvider {
  /** Replies for the next calls, used in order, one per call. */
  enqueue(...replies: FakeReply[]): void;
  /** Every request received (for assertions on what was and was not sent). */
  readonly calls: readonly CompletionRequest[];
  /** Forget calls and queued replies. */
  reset(): void;
}

/**
 * The reply when nothing is queued. It reads the candidate ids out of a recommendations prompt
 * (`<item id="c3">`) and answers in the required shape, in the order given, so a development
 * server or an e2e run with `AI_PROVIDER=fake` shows the full path without a model.
 */
export function defaultFakeReply(request: CompletionRequest): string {
  const prompt = request.messages.map((message) => message.content).join('\n');
  const open = '<message><data>';
  const from = prompt.indexOf(open);
  if (from !== -1) {
    const to = prompt.indexOf('</data></message>', from);
    return assistantFakeReply(prompt.slice(from + open.length, to === -1 ? undefined : to));
  }
  const ids = [...prompt.matchAll(/<item id="(c\d+)">/g)].map((match) => match[1]);
  return JSON.stringify({
    picks: ids.map((id) => ({ id, reason: `Chosen by the fake model for ${id}.` })),
  });
}

const plan = (say: string, ...calls: object[]): string => JSON.stringify({ say, calls });

/**
 * A few keyword rules that stand in for a model when the assistant runs with `AI_PROVIDER=fake`
 * (development and the browser tests): "Rate X 8", "Mark X ep 12 watched", "backlog", "tonight".
 * Anything else gets a polite answer with no tool calls. It only ever proposes; nothing here can
 * confirm a change.
 */
export function assistantFakeReply(message: string): string {
  const words = message.split(' ').filter((word) => word !== '');
  const first = words[0]?.toLowerCase();
  const last = words[words.length - 1] ?? '';
  const lastNumber = Number(last);
  if (first === 'rate' && words.length >= 3 && Number.isInteger(lastNumber)) {
    return plan('I can rate that for you.', {
      tool: 'set_rating',
      title: words.slice(1, -1).join(' '),
      rating: lastNumber,
    });
  }
  const episode = Number(words[words.length - 2]);
  const marker = (words[words.length - 3] ?? '').toLowerCase();
  if (
    first === 'mark' &&
    last.toLowerCase() === 'watched' &&
    Number.isInteger(episode) &&
    (marker === 'ep' || marker === 'episode')
  ) {
    return plan('', { tool: 'set_progress', title: words.slice(1, -3).join(' '), episode });
  }
  const lower = message.toLowerCase();
  if (lower.includes('backlog')) {
    return plan('', { tool: 'my_library', status: 'planned', limit: 8 });
  }
  if (lower.includes('tonight') || lower.includes('what should i watch')) {
    return plan('', { tool: 'tonight' });
  }
  return plan('I can help with your anime list.');
}

/**
 * A scripted provider for tests and for `AI_PROVIDER=fake` (refused in production by the config).
 * It can answer with anything, including invalid JSON, hallucinated ids, an injected instruction
 * that it then "obeys", a provider failure of any kind, or a call that never returns until aborted.
 */
export function createFakeProvider(options: { readonly fallback?: FakeReply } = {}): FakeProvider {
  const queue: FakeReply[] = [];
  const calls: CompletionRequest[] = [];

  const resolve = async (request: CompletionRequest): Promise<CompletionResult> => {
    let reply: FakeReply = queue.shift() ?? options.fallback ?? defaultFakeReply;
    while (typeof reply === 'function') reply = reply(request);
    if (typeof reply === 'object' && 'fail' in reply) {
      throw new ProviderError(reply.fail, `fake provider failure: ${reply.fail}`, {
        status: reply.status,
        model: 'fake-model',
      });
    }
    if (typeof reply === 'object' && 'hang' in reply) {
      await new Promise<never>((_, reject) => {
        const abort = () => {
          reject(new ProviderError('aborted', 'aborted', { model: 'fake-model' }));
        };
        if (request.signal?.aborted === true) abort();
        request.signal?.addEventListener('abort', abort, { once: true });
      });
    }
    const text = typeof reply === 'string' ? reply : 'text' in reply ? reply.text : '';
    const inputTokens =
      typeof reply === 'object' && 'inputTokens' in reply && reply.inputTokens !== undefined
        ? reply.inputTokens
        : Math.ceil(request.messages.reduce((n, m) => n + m.content.length, 0) / 4);
    const outputTokens =
      typeof reply === 'object' && 'outputTokens' in reply && reply.outputTokens !== undefined
        ? reply.outputTokens
        : Math.ceil(text.length / 4);
    return {
      text,
      toolCalls: [],
      model: 'fake-model',
      usage: { inputTokens, outputTokens },
      finishReason: 'stop',
    };
  };

  return {
    name: 'fake',
    calls,
    enqueue: (...replies) => {
      queue.push(...replies);
    },
    reset: () => {
      queue.length = 0;
      calls.length = 0;
    },
    async complete(request) {
      calls.push(request);
      return resolve(request);
    },
    async *stream(request): AsyncIterable<ModelEvent> {
      calls.push(request);
      const result = await resolve(request);
      for (const word of result.text.split(/(?<=\s)/)) yield { type: 'text', delta: word };
      yield { type: 'done', result };
    },
  };
}

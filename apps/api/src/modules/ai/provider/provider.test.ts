import { describe, expect, it } from 'vitest';
import { createModelChain } from './chain.js';
import { createFakeProvider, defaultFakeReply } from './fake.js';
import { createNvidiaProvider } from './nvidia.js';
import { ProviderError, type CompletionRequest } from './types.js';

const SECRET = 'nvapi-test-secret-value-1234567890';
const request: CompletionRequest = {
  feature: 'test',
  messages: [
    { role: 'system', content: 'be brief' },
    { role: 'user', content: 'hello' },
  ],
  maxOutputTokens: 50,
};

const completion = (text: string, model = 'm1') =>
  new Response(
    JSON.stringify({
      model,
      choices: [{ message: { content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 3 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

interface Seen {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** A fetch that answers from a script and records what it was asked. */
function scripted(answers: (Response | Error | ((seen: Seen) => Response | Promise<Response>))[]) {
  const seen: Seen[] = [];
  const queue = [...answers];
  const fetchFn: typeof fetch = async (input, init) => {
    const entry: Seen = {
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body as string)) as Record<string, unknown>,
    };
    seen.push(entry);
    const next = queue.shift();
    if (next === undefined) throw new Error('unexpected extra call');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(entry) : next;
  };
  return { fetch: fetchFn, seen };
}

function nvidia(
  answers: Parameters<typeof scripted>[0],
  extra: { models?: string[]; now?: () => number } = {},
) {
  const net = scripted(answers);
  const warnings: Record<string, unknown>[] = [];
  const provider = createNvidiaProvider({
    baseUrl: 'https://nim.example.test/v1',
    apiKey: SECRET,
    models: extra.models ?? ['m1', 'm2'],
    timeoutMs: 1_000,
    primaryTimeoutMs: 500,
    fetch: net.fetch,
    sleep: () => Promise.resolve(),
    ...(extra.now === undefined ? {} : { now: extra.now }),
    log: (event) => warnings.push(event),
  });
  return { provider, net, warnings };
}

describe('NVIDIA provider (OpenAI-compatible chat endpoint)', () => {
  it('posts the documented body with the bearer key, thinking off, no streaming', async () => {
    const { provider, net } = nvidia([completion('hi')]);
    const result = await provider.complete(request);
    expect(result).toMatchObject({
      text: 'hi',
      model: 'm1',
      usage: { inputTokens: 11, outputTokens: 3 },
      finishReason: 'stop',
    });
    const [call] = net.seen;
    expect(call!.url).toBe('https://nim.example.test/v1/chat/completions');
    expect(call!.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(call!.body).toMatchObject({
      model: 'm1',
      temperature: 0,
      max_tokens: 50,
      stream: false,
      chat_template_kwargs: { thinking: false },
    });
    expect(call!.body['messages']).toEqual([
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hello' },
    ]);
  });

  it('retries a transient failure once on the same model, then answers', async () => {
    const { provider, net } = nvidia([new Response('', { status: 503 }), completion('ok')]);
    expect((await provider.complete(request)).text).toBe('ok');
    expect(net.seen.map((s) => s.body['model'])).toEqual(['m1', 'm1']);
  });

  it('falls through to the next model when the first keeps failing, and reports who answered', async () => {
    const { provider, net, warnings } = nvidia([
      new Response('', { status: 500 }),
      new Response('', { status: 500 }),
      completion('from two', 'm2'),
    ]);
    const result = await provider.complete(request);
    expect(result.model).toBe('m2');
    expect(net.seen.map((s) => s.body['model'])).toEqual(['m1', 'm1', 'm2']);
    // The failure is logged at warn level with ids only.
    expect(warnings).toEqual([
      { msg: 'model call failed', model: 'm1', kind: 'unavailable', status: 500, action: 'next' },
    ]);
  });

  it('drops a retired model (404/410) for good and uses the next one', async () => {
    const { provider, net } = nvidia([
      new Response('', { status: 410 }),
      completion('a', 'm2'),
      completion('b', 'm2'),
    ]);
    await provider.complete(request);
    await provider.complete(request);
    expect(net.seen.map((s) => s.body['model'])).toEqual(['m1', 'm2', 'm2']);
    expect(provider.chain.state().retired).toEqual(['m1']);
  });

  it('stops at once on 401 and on 429 (another model on the same key would fail the same way)', async () => {
    for (const [status, kind] of [
      [401, 'unauthorized'],
      [429, 'rate_limited'],
    ] as const) {
      const { provider, net } = nvidia([new Response('', { status })]);
      await expect(provider.complete(request)).rejects.toMatchObject({ kind, status });
      expect(net.seen).toHaveLength(1);
    }
  });

  it('gives the first model the short budget, then moves on to the next one', async () => {
    const queue = scripted([completion('late', 'm2')]);
    const provider = createNvidiaProvider({
      baseUrl: 'https://nim.example.test/v1',
      apiKey: SECRET,
      models: ['m1', 'm2'],
      timeoutMs: 1_000,
      primaryTimeoutMs: 20,
      fetch: async (input, init) =>
        String(init?.body as string).includes('"model":"m1"')
          ? new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(init.signal?.reason as Error);
              });
            })
          : queue.fetch(input, init),
      sleep: () => Promise.resolve(),
    });
    const started = Date.now();
    const result = await provider.complete(request);
    expect(result.model).toBe('m2');
    expect(Date.now() - started).toBeLessThan(900);
    expect(provider.chain.state().cooling).toEqual(['m1']);
  });

  it('reports timeouts as kind timeout when every model is slow', async () => {
    const slow: typeof fetch = (_input, init) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    const provider = createNvidiaProvider({
      baseUrl: 'https://nim.example.test/v1',
      apiKey: SECRET,
      models: ['m1'],
      timeoutMs: 30,
      primaryTimeoutMs: 30,
      fetch: slow,
      sleep: () => Promise.resolve(),
    });
    await expect(provider.complete(request)).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('treats an unusable body as bad_response, and a caller abort as aborted', async () => {
    const bad = nvidia([new Response('not json', { status: 200 })], { models: ['m1'] });
    await expect(bad.provider.complete(request)).rejects.toMatchObject({ kind: 'bad_response' });
    const empty = nvidia([new Response('{"choices":[]}', { status: 200 })], { models: ['m1'] });
    await expect(empty.provider.complete(request)).rejects.toMatchObject({ kind: 'bad_response' });

    const controller = new AbortController();
    controller.abort();
    const slow: typeof fetch = (_input, init) =>
      new Promise<Response>((_, reject) => {
        if (init?.signal?.aborted === true) reject(init.signal.reason as Error);
      });
    const provider = createNvidiaProvider({
      baseUrl: 'https://nim.example.test/v1',
      apiKey: SECRET,
      models: ['m1', 'm2'],
      timeoutMs: 1_000,
      primaryTimeoutMs: 1_000,
      fetch: slow,
      sleep: () => Promise.resolve(),
    });
    await expect(
      provider.complete({ ...request, signal: controller.signal }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('parses tool calls and passes tool definitions through', async () => {
    const { provider, net } = nvidia([
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [{ id: 't1', function: { name: 'search', arguments: '{"q":"x"}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200 },
      ),
    ]);
    const result = await provider.complete({
      ...request,
      tools: [{ name: 'search', description: 'find', parameters: { type: 'object' } }],
    });
    expect(result.toolCalls).toEqual([{ id: 't1', name: 'search', arguments: '{"q":"x"}' }]);
    expect(result.finishReason).toBe('tool_calls');
    expect(net.seen[0]!.body['tools']).toEqual([
      {
        type: 'function',
        function: { name: 'search', description: 'find', parameters: { type: 'object' } },
      },
    ]);
  });

  it('never puts the key, the prompt or the answer in an error message or a log event', async () => {
    const { provider, warnings } = nvidia(
      [new Response('echo hello ' + SECRET, { status: 500 }), new Response('', { status: 500 })],
      { models: ['m1'] },
    );
    const error = await provider.complete(request).catch((e: unknown) => e as ProviderError);
    expect(error).toBeInstanceOf(ProviderError);
    const text = JSON.stringify([(error as Error).message, (error as Error).stack, warnings]);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('hello');
  });
});

describe('model chain', () => {
  it('lets a cooled-down model back in after the cooldown', async () => {
    let now = 0;
    const chain = createModelChain({ models: ['a', 'b'], cooldownMs: 1_000, now: () => now });
    const attempted: string[] = [];
    const attempt = (model: string): Promise<string> => {
      attempted.push(model);
      return model === 'a' && now < 1_000
        ? Promise.reject(new ProviderError('timeout', 'slow'))
        : Promise.resolve(model);
    };
    expect(await chain.run(attempt)).toBe('b');
    expect(await chain.run(attempt)).toBe('b');
    now = 1_500;
    expect(await chain.run(attempt)).toBe('a');
    expect(attempted).toEqual(['a', 'b', 'b', 'a']);
  });

  it('fails clearly when every model is cooling down', async () => {
    const chain = createModelChain({ models: ['a'], cooldownMs: 1_000, now: () => 0 });
    await expect(
      chain.run(() => Promise.reject(new ProviderError('unavailable', 'down'))),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(chain.run(() => Promise.resolve(1))).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('does not swallow errors that are not provider errors', async () => {
    const chain = createModelChain({ models: ['a', 'b'] });
    await expect(chain.run(() => Promise.reject(new TypeError('bug')))).rejects.toThrow('bug');
  });
});

describe('fake provider', () => {
  it('answers from the queue in order, then from the fallback, and records every call', async () => {
    const fake = createFakeProvider({ fallback: 'default' });
    fake.enqueue('one', { text: 'two', outputTokens: 99 });
    expect((await fake.complete(request)).text).toBe('one');
    const second = await fake.complete(request);
    expect(second.text).toBe('two');
    expect(second.usage.outputTokens).toBe(99);
    expect((await fake.complete(request)).text).toBe('default');
    expect(fake.calls).toHaveLength(3);
  });

  it('can fail like a real provider and can hang until aborted', async () => {
    const fake = createFakeProvider();
    fake.enqueue({ fail: 'rate_limited', status: 429 });
    await expect(fake.complete(request)).rejects.toMatchObject({
      kind: 'rate_limited',
      status: 429,
    });
    fake.enqueue({ hang: true });
    const controller = new AbortController();
    const pending = fake.complete({ ...request, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('streams its answer as text events ending in done', async () => {
    const fake = createFakeProvider({ fallback: 'a b c' });
    const events = [];
    for await (const event of fake.stream!(request)) events.push(event);
    expect(events.map((e) => e.type)).toEqual(['text', 'text', 'text', 'done']);
  });

  it('by default answers a recommendations prompt in the required shape, in prompt order', () => {
    const text = defaultFakeReply({
      ...request,
      messages: [{ role: 'user', content: '<item id="c1">x</item>\n<item id="c2">y</item>' }],
    });
    expect(JSON.parse(text)).toEqual({
      picks: [
        { id: 'c1', reason: 'Chosen by the fake model for c1.' },
        { id: 'c2', reason: 'Chosen by the fake model for c2.' },
      ],
    });
  });
});

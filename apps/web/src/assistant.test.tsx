import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { LogEntry as LogEntryType } from './components/assistant/LogEntry';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

const logEntryRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('./components/assistant/LogEntry', async (importOriginal) => {
  const real = await importOriginal<{ LogEntry: typeof LogEntryType }>();
  return {
    ...real,
    LogEntry: (props: ComponentProps<typeof LogEntryType>) => {
      logEntryRenders.count += 1;
      return real.LogEntry(props);
    },
  };
});

/**
 * The assistant page, its proposal cards and the entry points, with the real API client over a
 * fake network. Requirement IDs: FR-AI-011..024 (chat, read answers, proposals, confirm, undo),
 * FR-AI-025 (quota, consent). doc 08 §5 (states) and §6 (accessibility).
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-08T10:00:00.000Z';
const LATER = '2099-12-08T11:00:00.000Z';
const NEXT_DAY = '2026-12-09T10:00:00.000Z';

const card = (n: number) => ({
  id: id(n),
  kind: 'tv',
  titleRomaji: `Pick ${n}`,
  titleEnglish: null,
  titleNative: null,
  coverUrl: null,
  format: 'TV',
  status: 'finished',
  episodesTotal: 12,
  season: 'fall',
  seasonYear: 2024,
  averageScore: 80,
  libraryStatus: null,
  libraryEntryId: null,
});

const step = (outcome: 'done' | 'failed' | null = null) => ({
  tool: 'set_rating',
  title: card(1),
  description: 'Rate Pick 1 8/10',
  rating: 8,
  outcome,
  note: null,
});
const action = (status: string, extra: Record<string, unknown> = {}) => ({
  id: id(50),
  status,
  steps: [step(status === 'confirmed' ? 'done' : null)],
  createdAt: NOW,
  expiresAt: LATER,
  undoableUntil: null,
  ...extra,
});
const message = (
  n: number,
  role: 'user' | 'assistant',
  content: string,
  extra: Record<string, unknown> = {},
) => ({
  id: id(n),
  role,
  content,
  createdAt: NOW,
  cards: [],
  actions: [],
  aiWritten: false,
  clarify: false,
  ...extra,
});

const status = (assistant: boolean, available = true) => ({
  data: {
    available,
    recommendations: false,
    assistant,
    quota: { limit: 30, used: 4, resetsAt: NEXT_DAY },
  },
});

function server(
  options: {
    assistant?: boolean;
    available?: boolean;
    chat?: (call: Call) => Response | Promise<Response>;
    actionCall?: (call: Call) => Response | Promise<Response>;
    conversations?: unknown[];
  } = {},
) {
  return signedInHandler({}, (call) => {
    if (call.path.endsWith('/ai/status'))
      return json(200, status(options.assistant ?? true, options.available ?? true));
    if (call.path.endsWith('/me/ai-consent') && call.method === 'GET')
      return json(200, {
        data: {
          features: { recommendations: false, assistant: options.assistant ?? true },
          acceptedPolicyVersion: 2,
          policy: { version: 2, items: ['What is never sent: reviews and notes.'] },
          available: options.available ?? true,
        },
      });
    if (call.path.endsWith('/ai/chat') && call.method === 'POST')
      return options.chat?.(call) ?? problem(404, 'NOT_FOUND');
    if (call.path.endsWith('/ai/conversations') && call.method === 'GET')
      return json(200, { data: options.conversations ?? [] });
    if (call.path.includes('/ai/conversations/') && call.method === 'DELETE')
      return new Response(null, { status: 204 });
    if (call.path.includes('/ai/actions/') && call.method === 'POST')
      return options.actionCall?.(call) ?? problem(404, 'NOT_FOUND');
    if (call.path.endsWith('/library') || call.path.includes('/library?'))
      return json(200, { data: [], nextCursor: null });
    return problem(404, 'NOT_FOUND');
  });
}

const chatBody = (reply: Record<string, unknown>, you = 'Rate Pick 1 8') => ({
  data: {
    conversationId: id(70),
    userMessage: message(60, 'user', you),
    message: reply,
    notice: null,
  },
});

const proposalReply = (status = 'proposed', extra: Record<string, unknown> = {}) =>
  message(61, 'assistant', 'I have prepared 1 change for you to check below.', {
    actions: [action(status, extra)],
  });

/** The old address: it goes Home and opens the panel, so this is also the quickest way to a chat. */
async function openAssistant(handler: ReturnType<typeof server>) {
  const app = renderApp({ route: '/assistant', handler });
  await screen.findByRole('heading', { name: 'Assistant' });
  return app;
}

const panel = (): HTMLElement => screen.getByRole('complementary', { name: 'Assistant' });
/** Accessibility violations inside the panel only (the page behind it has its own tests). */
const panelViolations = () => violations(panel());

/** Open the panel the way a visitor does: from the Ask button on a page. */
async function openFrom(route: string, handler: ReturnType<typeof server> = server()) {
  const app = renderApp({ route, handler });
  await app.user.click(
    await screen.findByRole('button', { name: 'Ask the assistant' }, { timeout: 5000 }),
  );
  await screen.findByRole('complementary', { name: 'Assistant' });
  return app;
}

async function send(app: Awaited<ReturnType<typeof openAssistant>>, text: string) {
  await app.user.type(screen.getByRole('textbox', { name: 'Message' }), text);
  await app.user.click(screen.getByRole('button', { name: 'Send' }));
}

describe('Assistant: entry points (the floating Ask button)', () => {
  const PAGES = ['/', '/schedule', '/discover', '/library', '/inbox', '/settings'];

  it.each(PAGES)(
    'is a round button in the corner of %s when AI is on, and not in the menu',
    async (route) => {
      const { container } = renderApp({ route, handler: server({ assistant: true }) });
      const ask = await screen.findByRole(
        'button',
        { name: 'Ask the assistant' },
        { timeout: 5000 },
      );
      expect(ask.textContent).toBe('Ask');
      expect(ask.getAttribute('aria-expanded')).toBe('false');
      // Outside the main navigation, and fixed to the corner.
      const nav = screen.getByRole('navigation', { name: 'Main' });
      expect(nav.contains(ask)).toBe(false);
      expect(within(nav).queryByRole('link', { name: 'Assistant' })).toBeNull();
      expect(ask.className).toContain('fixed');
      expect(ask.className).toContain('right-4');
      expect(container.querySelectorAll('[data-floating-ask]')).toHaveLength(1);
    },
  );

  it('sits above the phone tab bar, so it never covers it, and at the corner on a wide screen', async () => {
    renderApp({ route: '/library', handler: server({ assistant: true }) });
    const ask = await screen.findByRole('button', { name: 'Ask the assistant' }, { timeout: 5000 });
    // 80px plus the safe area at the bottom of a phone: clear of the tab bar. In the shell, the
    // page keeps room below its content so the button never hides the last row.
    expect(ask.className).toContain('bottom-[calc(80px+env(safe-area-inset-bottom))]');
    expect(ask.className).toContain('min-[880px]:bottom-8');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav.className).toContain('bottom-0');
    expect(nav.className).toContain('z-40');
  });

  it('has no page of its own any more: /assistant goes Home with the panel open', async () => {
    const { container } = renderApp({ route: '/assistant', handler: server({ assistant: true }) });
    const aside = await screen.findByRole('complementary', { name: 'Assistant' });
    // Home is behind it (its own heading), and the address is the Home one.
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
    expect(within(aside).getByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(container.querySelector('main')?.contains(aside)).toBe(false);
    await waitFor(() => {
      expect(document.activeElement).toBe(within(aside).getByRole('textbox', { name: 'Message' }));
    });
    // Looking at Home, not at an assistant page.
    expect(within(aside).getByText('Home')).toBeTruthy();
  });

  it.each([
    ['/', 'What should I watch tonight?'],
    ['/shelf', 'What should I watch tonight?'],
    ['/on-air', ''],
    ['/settings', ''],
  ] as const)(
    'opens the assistant from %s with the question as a hint: %j',
    async (route, prompt) => {
      const app = renderApp({ route, handler: server({ assistant: true }) });
      await app.user.click(
        await screen.findByRole('button', { name: 'Ask the assistant' }, { timeout: 5000 }),
      );
      await screen.findByRole('heading', { name: 'Assistant' });
      // The suggestion is only a hint in the empty box, never text to clear.
      const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
      expect(box.value).toBe('');
      expect(box.placeholder).toBe(prompt === '' ? 'Type a message…' : prompt);
    },
  );

  it('still shows the button when the assistant is off: its panel is where it gets turned on', async () => {
    await openFrom('/shelf', server({ assistant: false }));
    expect(await screen.findByRole('button', { name: 'Turn on assistant' })).toBeTruthy();
    expect(within(panel()).queryByRole('textbox', { name: 'Message' })).toBeNull();
  });

  it('shows nothing about it when no model is set up on the server', async () => {
    renderApp({ route: '/', handler: server({ available: false, assistant: false }) });
    await screen.findByRole('heading', { name: /Welcome/ });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('button', { name: 'Ask the assistant' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Assistant' })).toBeNull();
  });

  it('is not shown on pages that are not part of the signed-in app', async () => {
    renderApp({ route: '/login', handler: server({ assistant: true }) });
    await screen.findByRole('heading', { name: /Welcome|Log in|Sign in/i });
    expect(screen.queryByRole('button', { name: 'Ask the assistant' })).toBeNull();
  });

  it('has no accessibility violations with the button on the page', async () => {
    const app = renderApp({ route: '/library', handler: server({ assistant: true }) });
    await screen.findByRole('button', { name: 'Ask the assistant' }, { timeout: 5000 });
    expect(await violations(app.container)).toEqual([]);
  });

  it('turns the assistant on in place, for the policy version shown', async () => {
    let assistant = false;
    const rest = server();
    const app = renderApp({
      route: '/assistant',
      handler: (call) => {
        if (call.path.endsWith('/me/ai-consent')) {
          if (call.method === 'PUT') assistant = (call.body as { assistant: boolean }).assistant;
          return json(200, {
            data: {
              features: { recommendations: true, assistant },
              acceptedPolicyVersion: 2,
              policy: { version: 2, items: ['What is never sent: reviews and notes.'] },
              available: true,
            },
          });
        }
        if (call.path.endsWith('/ai/status')) return json(200, status(assistant));
        return rest(call);
      },
    });
    expect(await screen.findByText(/The assistant is off/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Settings/ })).toBeNull();
    // The policy sits behind a disclosure.
    const what = await screen.findByText('What the AI sees');
    expect(what.closest('details')?.textContent).toContain('What is never sent');
    expect(what.closest('details')?.open).toBe(false);
    expect(await panelViolations()).toEqual([]);
    await app.user.click(screen.getByRole('button', { name: 'Turn on assistant' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(app.calls.find((c) => c.method === 'PUT')?.body).toEqual({
      recommendations: true,
      assistant: true,
      policyVersion: 2,
    });
  });

  it('the chat header has Clear and nothing else: no Turn off, no Ready or Working status', async () => {
    const app = await openAssistant(
      server({ chat: () => json(200, chatBody(message(61, 'assistant', 'Hi there.'))) }),
    );
    const header = screen.getByRole('button', { name: 'Clear' }).closest('header');
    if (header === null) throw new Error('no chat header');
    // Clear, the pin button and Close: nothing else (no Turn off, no status).
    expect(
      within(header)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Clear', 'Pin beside the page', 'Close assistant']);
    expect(screen.queryByRole('button', { name: /turn off/i })).toBeNull();
    expect(screen.queryByText(/turn off/i)).toBeNull();
    expect(screen.queryByText('Ready')).toBeNull();
    expect(within(header).queryByRole('status')).toBeNull();
    // Nor does it appear while the assistant works.
    await send(app, 'hello');
    expect(await screen.findByText('Hi there.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /turn off/i })).toBeNull();
    expect(screen.queryByText(/^(Ready|Working on it…)$/)).toBeNull();
    expect(await panelViolations()).toEqual([]);
  });
});

describe('Assistant: chat', () => {
  it('shows What’s the move? with prompt lines and sends a question prompt on click', async () => {
    const app = await openAssistant(
      server({
        chat: () =>
          json(
            200,
            chatBody(
              message(61, 'assistant', 'Here is what is airing.', { cards: [card(2)] }),
              'What should I watch tonight?',
            ),
          ),
      }),
    );
    expect(screen.getByRole('heading', { name: 'What’s the move?' })).toBeTruthy();
    for (const text of [
      'What should I watch tonight?',
      'Show my backlog',
      'How many shows have I completed?',
      'What airs next?',
    ]) {
      expect(
        screen.getByRole('button', { name: new RegExp(text.replace('?', '\\?')) }),
      ).toBeTruthy();
    }
    await app.user.click(screen.getByRole('button', { name: /What should I watch tonight\?/ }));
    expect(await screen.findByText('Here is what is airing.')).toBeTruthy();
    expect(app.to('/ai/chat')[0]?.body).toEqual({ message: 'What should I watch tonight?' });
    // The answer sits in a polite live log, with the card linking to the title.
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(within(log).getByRole('link', { name: 'Pick 2' }).getAttribute('href')).toBe(
      `/title/${id(2)}`,
    );
    expect(within(log).getByText('You')).toBeTruthy();
    expect(within(log).getByText('Assistant')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'What’s the move?' })).toBeNull();
    expect(await panelViolations()).toEqual([]);
  });

  it('a change prompt only fills the box', async () => {
    const app = await openAssistant(server());
    const prompts = screen.getAllByRole('button', { name: /^(Add|Rate) / });
    expect(prompts.length).toBeGreaterThan(0);
    const first = prompts[0];
    if (first === undefined) throw new Error('no change prompt');
    await app.user.click(first);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).not.toBe(
      '',
    );
    expect(app.to('/ai/chat')).toHaveLength(0);
  });

  it('Clear needs a second click, then starts a fresh chat', async () => {
    const app = await openAssistant(
      server({ chat: () => json(200, chatBody(message(61, 'assistant', 'Hi there.'))) }),
    );
    // Nothing to clear yet.
    expect(screen.getByRole('button', { name: 'Clear' }).hasAttribute('disabled')).toBe(true);
    await send(app, 'hello');
    expect(await screen.findByText('Hi there.')).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('button', { name: 'Clear chat. Press again to confirm' })).toBeTruthy();
    expect(app.calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(screen.getByText('Hi there.')).toBeTruthy();
    await app.user.click(
      screen.getByRole('button', { name: 'Clear chat. Press again to confirm' }),
    );
    await waitFor(() => {
      expect(screen.queryByText('Hi there.')).toBeNull();
    });
    expect(app.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([
      `/v1/ai/conversations/${id(70)}`,
    ]);
    expect(screen.getByRole('heading', { name: 'What’s the move?' })).toBeTruthy();
    // The next message starts a new conversation.
    await send(app, 'again');
    await screen.findByText('Hi there.');
    expect(app.to('/ai/chat')[1]?.body).toEqual({ message: 'again' });
  });

  it('has no quota counter, earlier chats, AI label or intro paragraph', async () => {
    const app = await openAssistant(
      server({
        conversations: [{ id: id(70), title: 'Old chat', updatedAt: NOW }],
        chat: () => json(200, chatBody(message(61, 'assistant', 'Answer.', { aiWritten: true }))),
      }),
    );
    await send(app, 'hello');
    await screen.findByText('Answer.');
    expect(screen.queryByText(/Used today/)).toBeNull();
    expect(screen.queryByText(/Earlier chats/)).toBeNull();
    expect(screen.queryByText(/Old chat/)).toBeNull();
    expect(screen.queryByText(/Written by the AI assistant/)).toBeNull();
    expect(screen.queryByText(/Nothing changes by just typing/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete chat/ })).toBeNull();
    expect(app.to('/ai/conversations')).toHaveLength(0);
  });

  it('sends with Enter, keeps a new line on Shift+Enter, and continues the same conversation', async () => {
    let turn = 0;
    const app = await openAssistant(
      server({
        chat: () => {
          turn += 1;
          return json(200, chatBody(message(60 + turn * 2, 'assistant', `Answer ${turn}`)));
        },
      }),
    );
    const box = screen.getByRole('textbox', { name: 'Message' });
    await app.user.type(box, 'one{Shift>}{Enter}{/Shift}two');
    expect((box as HTMLTextAreaElement).value).toBe('one\ntwo');
    await app.user.keyboard('{Enter}');
    expect(await screen.findByText('Answer 1')).toBeTruthy();
    expect(app.to('/ai/chat')[0]?.body).toEqual({ message: 'one\ntwo' });
    expect((box as HTMLTextAreaElement).value).toBe('');
    await app.user.type(box, 'again{Enter}');
    expect(await screen.findByText('Answer 2')).toBeTruthy();
    expect(app.to('/ai/chat')[1]?.body).toEqual({ message: 'again', conversationId: id(70) });
    // Focus is back in the box after an answer.
    expect(document.activeElement).toBe(box);
  });

  it('shows tied titles as options and a click sends the chosen name', async () => {
    const app = await openAssistant(
      server({
        chat: () =>
          json(
            200,
            chatBody(
              message(61, 'assistant', 'Which one do you mean?', {
                cards: [card(2), card(3)],
                clarify: true,
              }),
              'rate pick 8',
            ),
          ),
      }),
    );
    await app.user.type(screen.getByLabelText('Message'), 'rate pick 8{Enter}');
    const option = await screen.findByRole('button', { name: /Pick 3/ });
    await app.user.click(option);
    const body = app.to('/ai/chat')[1]?.body as { message: string } | undefined;
    expect(body?.message).toContain('Pick 3');
    // One pick settles the first card (the fake server repeats the question in its own reply).
    const first = screen.getAllByRole('region', { name: 'Which one?' })[0];
    if (first === undefined) throw new Error('no card');
    await waitFor(() => {
      expect(
        within(first)
          .getByRole('button', { name: /Pick 2/ })
          .hasAttribute('disabled'),
      ).toBe(true);
    });
    const chosen = within(first).getByRole('button', { name: /Pick 3/ });
    expect(chosen.getAttribute('aria-pressed')).toBe('true');
    expect(chosen.textContent).toContain('TV · 2024');
  });

  it('sends a clean, labelled name for one of several entries that share a name', async () => {
    const part = (n: number, romaji: string, year: number) => ({
      ...card(n),
      titleRomaji: romaji,
      titleEnglish: null,
      titleNative: 'ミニ',
      seasonYear: year,
    });
    const shared = [part(2, 'Magic ●● Mini', 2023), part(3, 'Magic ●● Mini Part 2', 2025)].map(
      (c) => ({ ...c, titleEnglish: 'Magic Mini Anime' }),
    );
    const app = renderApp({
      route: '/assistant',
      handler: server({
        chat: () =>
          json(
            200,
            chatBody(
              message(61, 'assistant', 'Which one?', { cards: shared, clarify: true }),
              'add magic mini',
            ),
          ),
      }),
    });
    await app.user.type(await screen.findByLabelText('Message'), 'add magic mini{Enter}');
    await app.user.click(await screen.findByRole('button', { name: /Part 2/ }));
    const body = app.to('/ai/chat')[1]?.body as { message: string } | undefined;
    expect(body?.message).toBe('Magic Mini Anime (Part 2, 2025)');
  });

  it('shows a thinking indicator while waiting', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = renderApp({
      route: '/assistant',
      handler: async (call) => {
        if (call.path.endsWith('/ai/chat')) {
          await gate;
          return json(200, chatBody(message(61, 'assistant', 'Done thinking.')));
        }
        return server()(call);
      },
    });
    await screen.findByRole('heading', { name: 'Assistant' });
    await send(app, 'hello');
    expect(await screen.findByRole('status', { name: 'The assistant is working' })).toBeTruthy();
    release();
    expect(await screen.findByText('Done thinking.')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'The assistant is working' })).toBeNull();
  });

  it('quota error has no Retry, says so plainly, and keeps what was typed', async () => {
    const app = await openAssistant(
      server({ chat: () => problem(429, 'AI_QUOTA_EXCEEDED', {}, { 'retry-after': '3600' }) }),
    );
    await send(app, 'Show my backlog');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/used today’s AI allowance/);
    expect(within(alert).queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'Show my backlog',
    );
    expect(await panelViolations()).toEqual([]);
  });

  it('shows an error card with Retry when the request fails and Retry resends the same words', async () => {
    let calls = 0;
    const app = await openAssistant(
      server({
        chat: () => {
          calls += 1;
          return calls === 1
            ? problem(503, 'SERVICE_UNAVAILABLE')
            : json(200, chatBody(message(61, 'assistant', 'Back again.'), 'hello'));
        },
      }),
    );
    await send(app, 'hello');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toBe('');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'hello',
    );
    await app.user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Back again.')).toBeTruthy();
    expect(app.to('/ai/chat').map((c) => c.body)).toEqual([
      { message: 'hello' },
      { message: 'hello' },
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('');
  });

  it('offline keeps the typed text and offers Retry', async () => {
    const app = await openAssistant(server());
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      await send(app, 'hello');
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/You are offline/);
      expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
        'hello',
      );
      expect(app.to('/ai/chat')).toHaveLength(0);
    } finally {
      online.mockRestore();
    }
  });

  it('passes on the server’s notice when the assistant is not usable', async () => {
    const app = await openAssistant(
      server({
        chat: () =>
          json(200, {
            data: {
              conversationId: null,
              userMessage: null,
              notice: 'no_consent',
              message: message(61, 'assistant', 'The assistant is off. Turn it on in Settings.'),
            },
          }),
      }),
    );
    await send(app, 'hello');
    expect(await screen.findByText(/The assistant is off\. Turn it on in Settings/)).toBeTruthy();
  });

  it('does not send an empty message', async () => {
    const app = await openAssistant(server());
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    await app.user.type(screen.getByRole('textbox', { name: 'Message' }), '   ');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    expect(app.to('/ai/chat')).toHaveLength(0);
  });
});

describe('Assistant: proposals', () => {
  it('shows a proposal as words with Confirm and Cancel, and nothing is applied by chat', async () => {
    const app = await openAssistant(server({ chat: () => json(200, chatBody(proposalReply())) }));
    await send(app, 'Rate Pick 1 8');
    const proposal = await screen.findByRole('region', { name: 'Proposed change' });
    expect(within(proposal).getByText('Rate Pick 1 8/10')).toBeTruthy();
    expect(within(proposal).getByText(/Nothing has changed yet/)).toBeTruthy();
    expect(within(proposal).getByRole('button', { name: 'Confirm' })).toBeTruthy();
    expect(within(proposal).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(app.calls.some((c) => c.path.includes('/ai/actions/'))).toBe(false);
    expect(await panelViolations()).toEqual([]);
  });

  it('confirms with the button, then offers Undo, then undoes, with clear state text', async () => {
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(proposalReply())),
        actionCall: (call) =>
          call.path.endsWith('/confirm')
            ? json(200, { data: action('confirmed', { undoableUntil: NEXT_DAY }) })
            : json(200, { data: action('undone', { steps: [step('done')] }) }),
      }),
    );
    await send(app, 'Rate Pick 1 8');
    await app.user.click(await screen.findByRole('button', { name: 'Confirm' }));
    const applied = await screen.findByRole('region', { name: 'Change applied' });
    expect(within(applied).getByText('Applied to your shelf.')).toBeTruthy();
    expect(within(applied).getByText('(done)')).toBeTruthy();
    // The log column may shrink below its content, so long words wrap instead of widening it.
    expect(screen.getByRole('log').className).toContain('grid-cols-[minmax(0,1fr)]');
    expect(within(applied).getByText(/You can undo this until/)).toBeTruthy();
    expect(within(applied).queryByRole('button', { name: 'Confirm' })).toBeNull();
    // The keyboard lands on the card heading, not nowhere.
    // After Confirm the keyboard goes back to the input, so the next message can be typed.
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
    });
    expect(await panelViolations()).toEqual([]);

    await app.user.click(within(applied).getByRole('button', { name: 'Undo' }));
    const undone = await screen.findByRole('region', { name: 'Change undone' });
    expect(within(undone).getByText(/Your shelf is back as it was/)).toBeTruthy();
    expect(within(undone).queryByRole('button', { name: 'Undo' })).toBeNull();
    // An undone change is no longer "done".
    expect(within(undone).queryByText('(done)')).toBeNull();
    expect(app.calls.filter((c) => c.path.includes('/ai/actions/')).map((c) => c.path)).toEqual([
      `/v1/ai/actions/${id(50)}/confirm`,
      `/v1/ai/actions/${id(50)}/undo`,
    ]);
  });

  it('cancels a proposal and says nothing was changed', async () => {
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(proposalReply())),
        actionCall: () => json(200, { data: action('cancelled') }),
      }),
    );
    await send(app, 'Rate Pick 1 8');
    await app.user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const cancelled = await screen.findByRole('region', { name: 'Change cancelled' });
    expect(within(cancelled).getByText('Nothing was changed.')).toBeTruthy();
    expect(within(cancelled).queryByRole('button')).toBeNull();
  });

  it('shows an expired proposal as expired, without buttons', async () => {
    const app = await openAssistant(
      server({ chat: () => json(200, chatBody(proposalReply('expired'))) }),
    );
    await send(app, 'Rate Pick 1 8');
    const expired = await screen.findByRole('region', { name: 'Proposal expired' });
    expect(within(expired).getByText(/nothing was changed/)).toBeTruthy();
    expect(within(expired).queryByRole('button')).toBeNull();
  });

  it('shows the server’s reason when Undo is refused because the entry changed since', async () => {
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(proposalReply('confirmed', { undoableUntil: NEXT_DAY }))),
        actionCall: () =>
          problem(409, 'AI_UNDO_CONFLICT', {
            detail: 'Pick 1 was changed after this, so it was left as it is.',
          }),
      }),
    );
    await send(app, 'Rate Pick 1 8');
    await app.user.click(await screen.findByRole('button', { name: 'Undo' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Pick 1 was changed after this, so it was left as it is.');
    // Still confirmed, and can be tried again.
    expect(screen.getByRole('region', { name: 'Change applied' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });
});

describe('Assistant: round 2 fixes', () => {
  const gated = () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { gate, release: () => release() };
  };

  it('shows your message at once as sending, hides the empty state, then swaps in the server copy', async () => {
    const g = gated();
    const app = renderApp({
      route: '/assistant',
      handler: async (call) => {
        if (call.path.endsWith('/ai/chat')) {
          await g.gate;
          return json(200, chatBody(message(61, 'assistant', 'Reply.'), 'hello'));
        }
        return server()(call);
      },
    });
    await screen.findByRole('heading', { name: 'Assistant' });
    await send(app, 'hello');
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(within(log).getByText('hello')).toBeTruthy();
    expect(within(log).getByText('sending…')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'What’s the move?' })).toBeNull();
    // The draft is cleared at send time, and what is typed while waiting stays.
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(box.value).toBe('');
    await app.user.type(box, 'next one');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    g.release();
    await screen.findByText('Reply.');
    expect(within(log).queryByText('sending…')).toBeNull();
    expect(within(log).getAllByText('hello')).toHaveLength(1);
    expect(box.value).toBe('next one');
    expect(box.hasAttribute('disabled')).toBe(false);
  });

  it('keeps a failed message marked not sent, restores the draft, and Retry resends it', async () => {
    let calls = 0;
    const app = await openAssistant(
      server({
        chat: () => {
          calls += 1;
          return calls === 1
            ? problem(503, 'SERVICE_UNAVAILABLE')
            : json(200, chatBody(message(61, 'assistant', 'Back.'), 'hello'));
        },
      }),
    );
    await send(app, 'hello');
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByText('not sent')).toBeTruthy();
    await app.user.click(within(alert).getByRole('button', { name: 'Retry' }));
    await screen.findByText('Back.');
    expect(screen.queryByText('not sent')).toBeNull();
    expect(screen.getAllByText('hello')).toHaveLength(1);
  });

  it('keeps the chat after leaving the page and restores it from the server', async () => {
    const restored = {
      id: id(70),
      title: 'Chat',
      updatedAt: NOW,
      messages: [
        message(60, 'user', 'earlier question'),
        message(61, 'assistant', 'earlier answer'),
      ],
    };
    sessionStorage.setItem('akiba.assistant.conversation', id(70));
    const app = renderApp({
      route: '/assistant',
      handler: (call) =>
        call.path.endsWith(`/ai/conversations/${id(70)}`) && call.method === 'GET'
          ? json(200, { data: restored })
          : server()(call),
    });
    expect(await screen.findByText('earlier answer')).toBeTruthy();
    expect(screen.getByText('earlier question')).toBeTruthy();
    expect(app.to(`/ai/conversations/${id(70)}`)).toHaveLength(1);
  });

  it('treats a 404 on restore as an empty chat and forgets the id', async () => {
    sessionStorage.setItem('akiba.assistant.conversation', id(70));
    renderApp({ route: '/assistant', handler: server() });
    expect(await screen.findByRole('heading', { name: 'What’s the move?' })).toBeTruthy();
    await waitFor(() => {
      expect(sessionStorage.getItem('akiba.assistant.conversation')).toBeNull();
    });
  });

  it('Clear counts a 404 as success, keeps an unsent draft, and announces the confirm step', async () => {
    const app = renderApp({
      route: '/assistant',
      handler: (call) =>
        call.method === 'DELETE'
          ? problem(404, 'NOT_FOUND')
          : server({
              chat: () => json(200, chatBody(message(61, 'assistant', 'Hi there.'))),
            })(call),
    });
    await screen.findByRole('heading', { name: 'Assistant' });
    await send(app, 'hello');
    await screen.findByText('Hi there.');
    await app.user.type(screen.getByRole('textbox', { name: 'Message' }), 'half typed');
    await app.user.click(screen.getByRole('button', { name: 'Clear' }));
    await app.user.click(
      screen.getByRole('button', { name: 'Clear chat. Press again to confirm' }),
    );
    await waitFor(() => {
      expect(screen.queryByText('Hi there.')).toBeNull();
    });
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'half typed',
    );
    expect(sessionStorage.getItem('akiba.assistant.conversation')).toBeNull();
  });

  it('has one live region, and a focusable log', async () => {
    const app = await openAssistant(server({ chat: () => problem(503, 'SERVICE_UNAVAILABLE') }));
    await send(app, 'hello');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('aria-live')).toBe('off');
    expect(screen.getByRole('log', { name: 'Conversation' }).getAttribute('tabindex')).toBe('0');
    expect(await panelViolations()).toEqual([]);
  });

  it('a clarify message with one card shows a normal poster link', async () => {
    const app = await openAssistant(
      server({
        chat: () =>
          json(
            200,
            chatBody(message(61, 'assistant', 'Found it.', { cards: [card(2)], clarify: true })),
          ),
      }),
    );
    await send(app, 'hello');
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(await within(log).findByRole('link', { name: 'Pick 2' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Which one?' })).toBeNull();
  });

  it('puts the keyboard back in the input after Cancel', async () => {
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(proposalReply())),
        actionCall: () => json(200, { data: action('cancelled') }),
      }),
    );
    await send(app, 'Rate Pick 1 8');
    await app.user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await screen.findByRole('region', { name: 'Change cancelled' });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
    });
  });

  it('a remove proposal says Remove, and an overdue proposal shows Expired by itself', async () => {
    const remove = {
      ...action('proposed'),
      steps: [{ ...step(), tool: 'remove', description: 'Remove Pick 1 from your shelf' }],
    };
    const app = await openAssistant(
      server({
        chat: () =>
          json(200, chatBody(message(61, 'assistant', 'Check it.', { actions: [remove] }))),
      }),
    );
    await send(app, 'remove pick 1');
    const card1 = await screen.findByRole('region', { name: 'Proposed change' });
    expect(within(card1).getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(within(card1).queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  it('shows Expired without a click when the time has passed', async () => {
    const late = { ...action('proposed'), expiresAt: '2020-01-01T00:00:00.000Z' };
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(message(61, 'assistant', 'Check.', { actions: [late] }))),
      }),
    );
    await send(app, 'x');
    const expired = await screen.findByRole('region', { name: 'Proposal expired' });
    expect(within(expired).queryByRole('button')).toBeNull();
  });
});

describe('Assistant: fan-test round fixes', () => {
  const restoredChat = {
    id: id(70),
    title: 'Chat',
    updatedAt: NOW,
    messages: [message(60, 'user', 'earlier question'), message(61, 'assistant', 'earlier answer')],
  };
  const withRestore = (
    extra: Parameters<typeof server>[0] = {},
    conversation: () => unknown = () => restoredChat,
  ) => {
    const base = server(extra);
    return (call: Call) =>
      call.path.endsWith(`/ai/conversations/${id(70)}`) && call.method === 'GET'
        ? json(200, { data: conversation() })
        : base(call);
  };

  it('restores the chat when the page opens with the access already known (StrictMode)', async () => {
    sessionStorage.setItem('akiba.assistant.conversation', id(70));
    const app = await openFrom('/library', withRestore());
    expect(await screen.findByText('earlier answer')).toBeTruthy();
    expect(screen.getByText('earlier question')).toBeTruthy();
    // Restoring has ended: the empty state is not shown and sending works.
    expect(screen.queryByRole('heading', { name: 'What’s the move?' })).toBeNull();
    await app.user.type(screen.getByRole('textbox', { name: 'Message' }), 'hi');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false);
  });

  it('a proposal card turns to Change cancelled after a chat reply when the server cancelled it', async () => {
    let cancelled = false;
    const app = renderApp({
      route: '/assistant',
      handler: withRestore(
        {
          chat: (call) => {
            const body = call.body as { message: string };
            if (body.message === 'Rate Pick 1 8') return json(200, chatBody(proposalReply()));
            cancelled = true;
            return json(200, {
              data: {
                conversationId: id(70),
                userMessage: message(62, 'user', 'no'),
                message: message(63, 'assistant', 'Cancelled.'),
                notice: null,
              },
            });
          },
        },
        () => ({
          ...restoredChat,
          messages: [
            message(60, 'user', 'Rate Pick 1 8'),
            message(61, 'assistant', 'I have prepared 1 change for you to check below.', {
              actions: [action(cancelled ? 'cancelled' : 'proposed')],
            }),
            ...(cancelled
              ? [message(62, 'user', 'no'), message(63, 'assistant', 'Cancelled.')]
              : []),
          ],
        }),
      ),
    });
    await screen.findByRole('heading', { name: 'Assistant' });
    await send(app, 'Rate Pick 1 8');
    await screen.findByRole('region', { name: 'Proposed change' });
    await send(app, 'no');
    await screen.findByText('Cancelled.');
    await screen.findByRole('region', { name: 'Change cancelled' });
    expect(screen.queryByRole('region', { name: 'Proposed change' })).toBeNull();
    expect(screen.getAllByText('Cancelled.')).toHaveLength(1);
    expect(screen.getAllByRole('article')).toHaveLength(4);
  });

  it('shows the suggested question as a placeholder, so typing starts clean', async () => {
    const app = await openFrom('/shelf');
    const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(box.value).toBe('');
    expect(box.placeholder).toBe('What should I watch tonight?');
    await waitFor(() => {
      expect(document.activeElement).toBe(box);
    });
    await app.user.keyboard('Show my backlog');
    expect(box.value).toBe('Show my backlog');
  });

  it('keeps typing that starts right after pressing Cancel', async () => {
    const g = gatedAction();
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(proposalReply())),
        actionCall: async () => {
          await g.gate;
          return json(200, { data: action('cancelled') });
        },
      }),
    );
    await send(app, 'Rate Pick 1 8');
    await app.user.click(await screen.findByRole('button', { name: 'Cancel' }));
    // The request is still pending: focus is already in the box.
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(document.activeElement).toBe(box);
    await app.user.keyboard('typed at once');
    g.release();
    await screen.findByRole('region', { name: 'Change cancelled' });
    expect(box.value).toBe('typed at once');
    expect(document.activeElement).toBe(box);
  });

  it('keeps the box typeable and not greyed while a reply is pending', async () => {
    const g = gatedAction();
    const app = await openAssistant(
      server({
        chat: async () => {
          await g.gate;
          return json(200, chatBody(message(61, 'assistant', 'Reply.'), 'hello'));
        },
      }),
    );
    await send(app, 'hello');
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(box.disabled).toBe(false);
    expect(box.readOnly).toBe(false);
    expect(box.className).not.toMatch(/disabled|opacity/);
    await app.user.type(box, 'ahead');
    expect(box.value).toBe('ahead');
    g.release();
    await screen.findByText('Reply.');
    expect(box.value).toBe('ahead');
  });

  it('does not re-render the messages when the draft changes, and saves the draft after a pause', async () => {
    const app = await openAssistant(
      server({ chat: () => json(200, chatBody(message(61, 'assistant', 'Reply.'), 'hello')) }),
    );
    await send(app, 'hello');
    await screen.findByText('Reply.');
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await waitFor(() => {
      expect(document.activeElement).toBe(box);
    });
    const before = logEntryRenders.count;
    sessionStorage.removeItem('akiba.assistant.draft');
    fireEvent.change(box, { target: { value: 'a' } });
    fireEvent.change(box, { target: { value: 'ab' } });
    fireEvent.change(box, { target: { value: 'abc' } });
    expect(box.value).toBe('abc');
    expect(logEntryRenders.count).toBe(before);
    expect(sessionStorage.getItem('akiba.assistant.draft')).toBeNull();
    await waitFor(() => {
      expect(sessionStorage.getItem('akiba.assistant.draft')).toBe('abc');
    });
  });

  it('says so, outside the log, when a paste is cut to 1000 characters', async () => {
    const app = await openAssistant(server());
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await app.user.click(box);
    await app.user.paste('x'.repeat(1200));
    expect(box.value).toHaveLength(1000);
    const note = screen.getByText('Message shortened to 1000 characters');
    expect(note.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole('log', { name: 'Conversation' }).contains(note)).toBe(false);
    await app.user.type(box, '{Backspace}');
    expect(screen.queryByText('Message shortened to 1000 characters')).toBeNull();
  });
});

describe('Assistant: the side panel', () => {
  const closed = () =>
    waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    });

  it('the Ask button opens a panel beside the page, with the keyboard in the message box', async () => {
    const app = renderApp({ route: '/settings', handler: server() });
    const ask = await screen.findByRole('button', { name: 'Ask the assistant' }, { timeout: 5000 });
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    await app.user.click(ask);
    const aside = await screen.findByRole('complementary', { name: 'Assistant' });
    // Not a modal: a landmark beside the page, which stays in the page's reach.
    expect(aside.tagName).toBe('ASIDE');
    expect(aside.getAttribute('aria-modal')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(ask.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('main').getAttribute('aria-hidden')).toBeNull();
    const box = within(aside).getByRole('textbox', { name: 'Message' });
    await waitFor(() => {
      expect(document.activeElement).toBe(box);
    });
    // The page behind it is still there.
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
  });

  it('Escape closes it and the keyboard goes back to the Ask button', async () => {
    const app = await openFrom('/settings');
    const box = within(panel()).getByRole('textbox', { name: 'Message' });
    await waitFor(() => {
      expect(document.activeElement).toBe(box);
    });
    await app.user.keyboard('{Escape}');
    await closed();
    const ask = screen.getByRole('button', { name: 'Ask the assistant' });
    expect(ask.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(ask);
  });

  it('the Close button closes it and returns the keyboard to the Ask button', async () => {
    const app = await openFrom('/settings');
    await app.user.click(within(panel()).getByRole('button', { name: 'Close assistant' }));
    await closed();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask the assistant' }));
  });

  it('keeps the page usable: no focus trap, and Tab leaves the panel', async () => {
    const app = await openFrom('/settings');
    const inside = within(panel()).getAllByRole('button');
    inside[inside.length - 1]?.focus();
    await app.user.tab();
    await app.user.tab();
    expect(panel().contains(document.activeElement)).toBe(false);
    // The panel is still open: only Escape or Close closes it.
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeTruthy();
  });

  it('shows Clear, the pin button and Close, with no Turn off and no status', async () => {
    await openFrom('/settings');
    const header = within(panel()).getByRole('banner');
    expect(within(header).getByRole('heading', { name: 'Assistant' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Clear' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Close assistant' })).toBeTruthy();
    expect(within(panel()).queryByText(/turn off/i)).toBeNull();
    expect(within(header).queryByRole('status')).toBeNull();
    expect(within(panel()).queryByText(/^(Ready|Working)/)).toBeNull();
  });

  it('says which page it sits over and follows the route', async () => {
    const app = await openFrom('/settings');
    expect(within(panel()).getByText('Settings')).toBeTruthy();
    await app.user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Home' }),
    );
    await waitFor(() => {
      expect(within(panel()).getByText('Home')).toBeTruthy();
    });
    expect(within(panel()).queryByText('Settings')).toBeNull();
  });

  it('keeps the conversation across pages and across closing and opening the panel', async () => {
    const app = await openFrom(
      '/settings',
      server({
        chat: () => json(200, chatBody(message(61, 'assistant', 'Kept for you.'), 'hello')),
      }),
    );
    await send(app, 'hello');
    await screen.findByText('Kept for you.');
    // Another page: the panel stays open, and so does the chat.
    await app.user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Home' }),
    );
    await waitFor(() => {
      expect(within(panel()).getByText('Home')).toBeTruthy();
    });
    expect(within(panel()).getByText('Kept for you.')).toBeTruthy();
    // Closed and opened again: still there, and nothing was read back from the server.
    // (The one read of the chat so far is the refresh of proposal states after the reply.)
    const reads = () => app.calls.filter((c) => c.path.includes('/ai/conversations/')).length;
    const before = reads();
    await app.user.click(within(panel()).getByRole('button', { name: 'Close assistant' }));
    await closed();
    await app.user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(await screen.findByText('Kept for you.')).toBeTruthy();
    expect(within(panel()).getByText('hello')).toBeTruthy();
    expect(app.to('/ai/chat')).toHaveLength(1);
    expect(reads()).toBe(before);
  });

  it('keeps an unsent draft when the panel is closed and opened', async () => {
    const app = await openFrom('/settings');
    await app.user.type(within(panel()).getByRole('textbox', { name: 'Message' }), 'half');
    await app.user.click(within(panel()).getByRole('button', { name: 'Close assistant' }));
    await closed();
    await app.user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(
      within(
        await screen.findByRole('complementary', { name: 'Assistant' }),
      ).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value,
    ).toBe('half');
  });

  it('shows the Turn on screen inside the panel for an account that has it off', async () => {
    const app = await openFrom('/settings', server({ assistant: false }));
    const aside = panel();
    expect(within(aside).getByText(/The assistant is off/)).toBeTruthy();
    expect(within(aside).getByRole('button', { name: 'Turn on assistant' })).toBeTruthy();
    expect(within(aside).queryByRole('button', { name: 'Clear' })).toBeNull();
    expect(within(aside).getByRole('button', { name: 'Close assistant' })).toBeTruthy();
    expect(await panelViolations()).toEqual([]);
    // The page behind did not move.
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(app.calls.some((c) => c.path.endsWith('/ai/chat'))).toBe(false);
  });

  it('says the assistant is not set up when the server has no model (old address, no button)', async () => {
    renderApp({ route: '/assistant', handler: server({ available: false, assistant: false }) });
    const aside = await screen.findByRole('complementary', { name: 'Assistant' });
    expect(await within(aside).findByText(/not set up on this server/)).toBeTruthy();
    expect(within(aside).queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask the assistant' })).toBeNull();
  });

  it('shows the empty state whole, at the top, with no accessibility violations', async () => {
    await openFrom('/settings');
    const aside = panel();
    const heading = within(aside).getByRole('heading', { name: 'What’s the move?' });
    expect(heading.tagName).toBe('H3');
    expect(heading.className).not.toContain('h-title');
    // The intro is not centred inside a scroller (that is what clipped it).
    expect(heading.closest('section')?.className).toContain('content-start');
    expect(heading.closest('section')?.className).not.toContain('content-center');
    expect(await panelViolations()).toEqual([]);
  });

  it('pins beside the page and remembers it', async () => {
    const app = await openFrom('/settings');
    const frame = document.querySelector('[data-assistant-docked]');
    expect(frame?.getAttribute('data-assistant-docked')).toBe('false');
    const pin = within(panel()).getByRole('button', { name: 'Pin beside the page' });
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    await app.user.click(pin);
    expect(pin.getAttribute('aria-pressed')).toBe('true');
    expect(frame?.getAttribute('data-assistant-docked')).toBe('true');
    expect(localStorage.getItem('akiba.assistant.docked')).toBe('1');
    // Closing gives the page its room back; the choice stays for the next time.
    await app.user.keyboard('{Escape}');
    await closed();
    expect(frame?.getAttribute('data-assistant-docked')).toBe('false');
    await app.user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(
      within(await screen.findByRole('complementary', { name: 'Assistant' }))
        .getByRole('button', { name: 'Pin beside the page' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(frame?.getAttribute('data-assistant-docked')).toBe('true');
  });
});

function gatedAction() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release: () => release() };
}

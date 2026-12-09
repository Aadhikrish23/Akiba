import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * The assistant page, its proposal cards and the entry points, with the real API client over a
 * fake network. Requirement IDs: FR-AI-011..024 (chat, read answers, proposals, confirm, undo),
 * FR-AI-025 (quota, consent). doc 08 §5 (states) and §6 (accessibility).
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-08T10:00:00.000Z';
const LATER = '2026-12-08T11:00:00.000Z';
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
    chat?: (call: Call) => Response;
    actionCall?: (call: Call) => Response;
    conversations?: unknown[];
  } = {},
) {
  return signedInHandler({}, (call) => {
    if (call.path.endsWith('/ai/status'))
      return json(200, status(options.assistant ?? true, options.available ?? true));
    if (call.path.endsWith('/ai/chat') && call.method === 'POST')
      return options.chat?.(call) ?? problem(404, 'NOT_FOUND');
    if (call.path.endsWith('/ai/conversations') && call.method === 'GET')
      return json(200, { data: options.conversations ?? [] });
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

async function openAssistant(handler: ReturnType<typeof server>) {
  const app = renderApp({ route: '/assistant', handler });
  await screen.findByRole('heading', { name: 'Assistant' });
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
      const ask = await screen.findByRole('link', { name: 'Ask the assistant' }, { timeout: 5000 });
      expect(ask.getAttribute('href')).toBe('/assistant');
      expect(ask.textContent).toBe('Ask');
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
    const ask = await screen.findByRole('link', { name: 'Ask the assistant' }, { timeout: 5000 });
    // 88px plus the safe area at the bottom of a phone: clear of the tab bar. In the shell, the
    // page keeps room below its content so the button never hides the last row.
    expect(ask.className).toContain('bottom-[calc(88px+env(safe-area-inset-bottom))]');
    expect(ask.className).toContain('min-[880px]:bottom-8');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav.className).toContain('bottom-0');
    expect(nav.className).toContain('z-40');
  });

  it('is hidden on the assistant page itself', async () => {
    renderApp({ route: '/assistant', handler: server({ assistant: true }) });
    await screen.findByRole('heading', { name: 'Assistant' });
    expect(screen.queryByRole('link', { name: 'Ask the assistant' })).toBeNull();
  });

  it.each([
    ['/', 'What should I watch tonight?'],
    ['/discover', 'What should I watch tonight?'],
    ['/library', ''],
    ['/settings', ''],
  ] as const)('opens the assistant from %s with the question ready: %j', async (route, prompt) => {
    const app = renderApp({ route, handler: server({ assistant: true }) });
    await app.user.click(
      await screen.findByRole('link', { name: 'Ask the assistant' }, { timeout: 5000 }),
    );
    await screen.findByRole('heading', { name: 'Assistant' });
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      prompt,
    );
  });

  it('shows nothing, and no "Turn on AI features" link, when it is available but off: Settings has the switch', async () => {
    renderApp({ route: '/', handler: server({ assistant: false }) });
    await screen.findByRole('heading', { name: /Welcome/ });
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Turn on AI features' })).toBeNull();
    });
    expect(screen.queryByRole('link', { name: 'Ask the assistant' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Assistant' })).toBeNull();
  });

  it('shows nothing about it when no model is set up on the server', async () => {
    renderApp({ route: '/', handler: server({ available: false, assistant: false }) });
    await screen.findByRole('heading', { name: /Welcome/ });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('link', { name: 'Ask the assistant' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Assistant' })).toBeNull();
  });

  it('is not shown on pages that are not part of the signed-in app', async () => {
    renderApp({ route: '/login', handler: server({ assistant: true }) });
    await screen.findByRole('heading', { name: /Welcome|Log in|Sign in/i });
    expect(screen.queryByRole('link', { name: 'Ask the assistant' })).toBeNull();
  });

  it('has no accessibility violations with the button on the page', async () => {
    const app = renderApp({ route: '/library', handler: server({ assistant: true }) });
    await screen.findByRole('link', { name: 'Ask the assistant' }, { timeout: 5000 });
    expect(await violations(app.container)).toEqual([]);
  });

  it('explains on the page itself when it is off or not set up', async () => {
    const off = renderApp({ route: '/assistant', handler: server({ assistant: false }) });
    expect(await screen.findByText(/The assistant is off/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Turn on AI features in Settings/ })).toBeTruthy();
    expect(await violations(off.container)).toEqual([]);
  });
});

describe('Assistant: chat', () => {
  it('starts with the suggested prompts, and sends one with a click', async () => {
    const app = await openAssistant(
      server({
        chat: () =>
          json(
            200,
            chatBody(
              message(61, 'assistant', 'Here is what is airing.', {
                cards: [card(2)],
                aiWritten: true,
              }),
              'What should I watch tonight?',
            ),
          ),
      }),
    );
    for (const text of [
      'What should I watch tonight?',
      'Show my backlog',
      'How many shows have I completed?',
      'What airs next?',
    ]) {
      expect(screen.getByRole('button', { name: text })).toBeTruthy();
    }
    await app.user.click(screen.getByRole('button', { name: 'What should I watch tonight?' }));
    expect(await screen.findByText('Here is what is airing.')).toBeTruthy();
    expect(app.to('/ai/chat')[0]?.body).toEqual({ message: 'What should I watch tonight?' });
    // The answer sits in a polite live log, with the card linking to the title.
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(within(log).getByRole('link', { name: 'Pick 2' }).getAttribute('href')).toBe(
      `/title/${id(2)}`,
    );
    expect(within(log).getByText('Written by the AI assistant.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show my backlog' })).toBeNull();
    expect(await violations(app.container)).toEqual([]);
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
    expect(await screen.findByText('Thinking…')).toBeTruthy();
    release();
    expect(await screen.findByText('Done thinking.')).toBeTruthy();
    expect(screen.queryByText('Thinking…')).toBeNull();
  });

  it('says plainly when today’s allowance is spent, and keeps what was typed', async () => {
    const app = await openAssistant(
      server({ chat: () => problem(429, 'AI_QUOTA_EXCEEDED', {}, { 'retry-after': '3600' }) }),
    );
    await send(app, 'Show my backlog');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/used today’s AI allowance/);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'Show my backlog',
    );
    expect(await violations(app.container)).toEqual([]);
  });

  it('shows a calm error when the request fails, and the words are kept', async () => {
    const app = await openAssistant(server({ chat: () => problem(503, 'SERVICE_UNAVAILABLE') }));
    await send(app, 'hello');
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'hello',
    );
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
    expect(await violations(app.container)).toEqual([]);
  });

  it('confirms with the button, then offers Undo, then undoes, with clear state text', async () => {
    const app = await openAssistant(
      server({
        chat: () => json(200, chatBody(proposalReply())),
        actionCall: (call) =>
          call.path.endsWith('/confirm')
            ? json(200, { data: action('confirmed', { undoableUntil: NEXT_DAY }) })
            : json(200, { data: action('undone') }),
      }),
    );
    await send(app, 'Rate Pick 1 8');
    await app.user.click(await screen.findByRole('button', { name: 'Confirm' }));
    const applied = await screen.findByRole('region', { name: 'Change applied' });
    expect(within(applied).getByText('Applied to your list.')).toBeTruthy();
    expect(within(applied).getByText(/You can undo this until/)).toBeTruthy();
    expect(within(applied).queryByRole('button', { name: 'Confirm' })).toBeNull();
    // The keyboard lands on the card heading, not nowhere.
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(applied).getByRole('heading', { name: 'Change applied' }),
      );
    });
    expect(await violations(app.container)).toEqual([]);

    await app.user.click(within(applied).getByRole('button', { name: 'Undo' }));
    const undone = await screen.findByRole('region', { name: 'Change undone' });
    expect(within(undone).getByText(/Your list is back as it was/)).toBeTruthy();
    expect(within(undone).queryByRole('button', { name: 'Undo' })).toBeNull();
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

describe('Assistant: earlier chats', () => {
  const summary = { id: id(70), title: 'Rate Pick 1 8', updatedAt: NOW };

  it('lists earlier chats, opens one with its proposal, and deletes with a second step', async () => {
    let list = [summary];
    const app = renderApp({
      route: '/assistant',
      handler: signedInHandler({}, (call) => {
        if (call.path.endsWith('/ai/status')) return json(200, status(true));
        if (call.path.endsWith('/ai/conversations')) return json(200, { data: list });
        if (call.path.endsWith(`/ai/conversations/${id(70)}`) && call.method === 'GET')
          return json(200, {
            data: {
              ...summary,
              messages: [
                message(60, 'user', 'Rate Pick 1 8'),
                proposalReply('confirmed', { undoableUntil: NEXT_DAY }),
              ],
            },
          });
        if (call.path.endsWith(`/ai/conversations/${id(70)}`) && call.method === 'DELETE') {
          list = [];
          return new Response(null, { status: 204 });
        }
        return problem(404, 'NOT_FOUND');
      }),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Rate Pick 1 8' }));
    expect(await screen.findByRole('region', { name: 'Change applied' })).toBeTruthy();
    expect(screen.getByText(/kept for 30 days/)).toBeTruthy();

    await app.user.click(screen.getByRole('button', { name: 'Delete chat Rate Pick 1 8' }));
    expect(screen.getByText('Delete this chat?')).toBeTruthy();
    expect(app.calls.some((c) => c.method === 'DELETE')).toBe(false);
    await app.user.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Change applied' })).toBeNull();
    });
    expect(screen.queryByText('Earlier chats')).toBeNull();
    expect(screen.getByRole('button', { name: 'What airs next?' })).toBeTruthy();
  });
});

describe('Settings: assistant switch', () => {
  it('turns the assistant on for the policy version shown, keeping the other switch as it was', async () => {
    let assistant = false;
    const app = renderApp({
      route: '/settings',
      handler: signedInHandler({}, (call) => {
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
        return problem(404, 'NOT_FOUND');
      }),
    });
    const toggle = await screen.findByRole('checkbox', { name: /Turn on the assistant/ });
    await app.user.click(toggle);
    expect(await screen.findByText('Saved. The assistant is on.')).toBeTruthy();
    expect(app.calls.find((c) => c.method === 'PUT')?.body).toEqual({
      recommendations: true,
      assistant: true,
      policyVersion: 2,
    });
    // The shell re-reads the status, so the corner button appears without a reload.
    expect(
      await screen.findByRole('link', { name: 'Ask the assistant' }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(await violations(app.container)).toEqual([]);
  });
});

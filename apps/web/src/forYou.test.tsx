import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * The "For you" rail on Discover and the "AI features" section of Settings, with the real API
 * client over a fake network. Requirement IDs: FR-AI-001..005 (picks and reasons, dismiss),
 * FR-AI-006..009 (consent, policy text, revoke). doc 08 §5 (states) and §6 (accessibility).
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const card = (n: number) => ({
  id: id(n),
  kind: 'tv',
  titleRomaji: `Pick ${n}`,
  titleEnglish: null,
  titleNative: null,
  coverUrl: n === 1 ? null : `https://img.example.test/${n}.jpg`,
  format: 'TV',
  status: 'finished',
  episodesTotal: 12,
  season: 'fall',
  seasonYear: 2024,
  averageScore: 80,
  libraryStatus: null,
  libraryEntryId: null,
});
const pick = (n: number, source: 'engine' | 'ai' = 'engine') => ({
  title: card(n),
  reason:
    source === 'ai' ? `A model-written reason ${n}.` : `Because you rated Frieren 9, pick ${n}.`,
  source,
});
const recsBody = (items: unknown[], meta: Record<string, unknown> = {}) => ({
  data: items,
  meta: {
    state: 'ok',
    aiWritten: false,
    aiUnavailable: null,
    generatedAt: '2026-12-07T10:00:00.000Z',
    ...meta,
  },
});

const browse = () =>
  json(200, { data: [card(90)], nextCursor: null, meta: { stale: false, source: 'anilist' } });

function discoverServer(
  rail: (call: Call) => Response,
  extra: (call: Call) => Response | undefined = () => undefined,
) {
  return signedInHandler({}, (call) => {
    const override = extra(call);
    if (override !== undefined) return override;
    if (call.path.endsWith('/ai/recommendations') && call.method === 'GET') return rail(call);
    if (call.path.endsWith('/genres')) return json(200, { data: ['Action'] });
    if (call.path.includes('/titles/browse')) return browse();
    return problem(404, 'NOT_FOUND');
  });
}

describe('For you rail on Discover', () => {
  it('shows a skeleton, then cards with the title, the reason (as "Why") and a dismiss button, with no mention of AI', async () => {
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() => json(200, recsBody([pick(1), pick(2)]))),
    });
    expect(await screen.findByRole('status', { name: 'Loading picks for you' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Picks for you' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('link', { name: 'Pick 1' }).getAttribute('href')).toBe(
      `/title/${id(1)}`,
    );
    // The reason is plain text for everyone, introduced for screen readers by "Why:".
    expect(within(items[0]!).getByText('Because you rated Frieren 9, pick 1.')).toBeTruthy();
    expect(items[0]!.textContent).toContain('Why: ');
    expect(
      within(items[0]!).getByRole('button', { name: 'Not interested in Pick 1' }),
    ).toBeTruthy();
    // Deterministic picks never mention AI anywhere on the page.
    expect(document.body.textContent).not.toMatch(/\bAI\b|artificial|model/i);
    expect(app.to('/ai/recommendations')[0]!.search).toBe('?limit=12');
  });

  it('marks only the cards whose reason a model wrote, and says so once above the rail', async () => {
    renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() =>
        json(200, recsBody([pick(1, 'ai'), pick(2, 'engine')], { aiWritten: true })),
      ),
    });
    const list = await screen.findByRole('list', { name: 'Picks for you' });
    const [first, second] = within(list).getAllByRole('listitem');
    expect(within(first!).getByText('AI-written reason')).toBeTruthy();
    expect(within(second!).queryByText('AI-written reason')).toBeNull();
    expect(screen.getByText('Some reasons are written by an AI.')).toBeTruthy();
  });

  it('is keyboard usable: the dismiss button is reachable and works with Enter, and focus moves to the next card', async () => {
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(
        () => json(200, recsBody([pick(1), pick(2), pick(3)])),
        (call) =>
          call.method === 'POST' && call.path.endsWith('/dismiss')
            ? new Response(null, { status: 204 })
            : undefined,
      ),
    });
    const first = await screen.findByRole('button', { name: 'Not interested in Pick 1' });
    first.focus();
    await app.user.keyboard('{Enter}');
    expect(app.to('/ai/recommendations/dismiss')[0]!.body).toEqual({ titleId: id(1) });
    expect(screen.queryByRole('link', { name: 'Pick 1' })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Not interested in Pick 2' }),
      );
    });
    expect(screen.getByText(/Hidden “Pick 1”/)).toBeTruthy();
  });

  it('puts the card back with Undo, calling the API to remove the dismissal', async () => {
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(
        () => json(200, recsBody([pick(1), pick(2)])),
        (call) =>
          call.path.includes('/ai/recommendations/dismiss')
            ? new Response(null, { status: 204 })
            : undefined,
      ),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Not interested in Pick 1' }));
    await app.user.click(await screen.findByRole('button', { name: 'Undo' }));
    const list = screen.getByRole('list', { name: 'Picks for you' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByRole('link')[0]!.textContent).toBe('Pick 1');
    const undo = app.calls.find((call) => call.method === 'DELETE');
    expect(undo?.path).toContain(`/ai/recommendations/dismiss/${id(1)}`);
    expect(screen.queryByText(/Hidden “Pick 1”/)).toBeNull();
  });

  it('puts the card back and says so when the dismissal could not be saved', async () => {
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(
        () => json(200, recsBody([pick(1), pick(2)])),
        (call) =>
          call.method === 'POST' && call.path.endsWith('/dismiss')
            ? problem(500, 'INTERNAL_ERROR')
            : undefined,
      ),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Not interested in Pick 2' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not save that/);
    expect(screen.getByRole('link', { name: 'Pick 2' })).toBeTruthy();
  });

  it('says what to do when the list is too thin, and when there is nothing new', async () => {
    renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() => json(200, recsBody([], { state: 'not_enough_data' }))),
    });
    expect(await screen.findByText(/Add or rate a few shows/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Picks for you' })).toBeNull();
  });

  it('says there is nothing new when the list is complete', async () => {
    renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() => json(200, recsBody([]))),
    });
    expect(await screen.findByText(/Nothing new to suggest/)).toBeTruthy();
  });

  it('shows a quiet error with a retry that does not disturb the rest of Discover', async () => {
    let healthy = false;
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() =>
        healthy ? json(200, recsBody([pick(1)])) : problem(503, 'SERVICE_UNAVAILABLE'),
      ),
    });
    expect(await screen.findByText(/picks could not be loaded/)).toBeTruthy();
    // The rest of Discover is untouched: the filters and the tabs are still there.
    expect(screen.getByRole('combobox', { name: 'Format' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'For you', selected: true })).toBeTruthy();
    healthy = true;
    await app.user.click(screen.getByRole('button', { name: 'Reload picks' }));
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
  });

  it('has no accessibility violations on either tab', async () => {
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() =>
        json(200, recsBody([pick(1, 'ai'), pick(2)], { aiWritten: true })),
      ),
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    expect(await violations(app.container)).toEqual([]);
    // And the same page on the Browse tab.
    await app.user.click(screen.getByRole('tab', { name: 'Browse' }));
    await screen.findByRole('list', { name: 'Titles' });
    expect(screen.queryByRole('list', { name: 'Picks for you' })).toBeNull();
    expect(await violations(app.container)).toEqual([]);
  });

  it('does not ask for picks when a search is showing', async () => {
    const app = renderApp({
      route: '/discover?q=frieren&view=for-you',
      handler: discoverServer(
        () => json(200, recsBody([pick(1)])),
        (call) =>
          call.path.includes('/titles/search')
            ? json(200, {
                data: [card(91)],
                nextCursor: null,
                meta: { stale: false, source: 'anilist' },
              })
            : undefined,
      ),
    });
    await screen.findByRole('list', { name: 'Search results' });
    expect(screen.queryByRole('heading', { name: 'For you' })).toBeNull();
    expect(app.to('/ai/recommendations')).toHaveLength(0);
  });
});

describe('For you with the Discover filters (FR-AI-022)', () => {
  const asked = (app: ReturnType<typeof renderApp>) =>
    app.to('/ai/recommendations').map((call) => new URLSearchParams(call.search));

  it('asks for the picks with the same format, status and genres, the genre repeated', async () => {
    const app = renderApp({
      route: '/discover?view=for-you&format=movie&status=finished&genre=Action&genre=Comedy',
      handler: discoverServer(() => json(200, recsBody([pick(1)]))),
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    const sent = asked(app);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.get('format')).toBe('movie');
    expect(sent[0]!.get('status')).toBe('finished');
    expect(sent[0]!.getAll('genre')).toEqual(['Action', 'Comedy']);
  });

  it('asks again when a filter changes, once the ticking settles, and shows the new picks', async () => {
    const app = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer((call) =>
        json(
          200,
          recsBody(
            new URLSearchParams(call.search).getAll('genre').length > 0 ? [pick(2)] : [pick(1)],
          ),
        ),
      ),
    });
    await screen.findByRole('link', { name: 'Pick 1' });
    await app.user.click(screen.getByRole('button', { name: /^Genre/ }));
    await app.user.click(await screen.findByRole('option', { name: 'Action' }));
    expect(await screen.findByRole('link', { name: 'Pick 2' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Pick 1' })).toBeNull();
    expect(asked(app).at(-1)!.getAll('genre')).toEqual(['Action']);
    // Without a filter nothing extra is sent, as before.
    expect(asked(app)[0]!.toString()).toBe('limit=12');
  });

  it('says none of the picks match, and "Clear filters" asks again without them', async () => {
    const app = renderApp({
      route: '/discover?view=for-you&format=movie&genre=Action',
      handler: discoverServer((call) =>
        json(200, recsBody(call.search.includes('format') ? [] : [pick(1)])),
      ),
    });
    expect(await screen.findByText(/None of your picks match these filters/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Picks for you' })).toBeNull();
    await app.user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'Pick 1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    expect(asked(app).at(-1)!.toString()).toBe('limit=12');
  });

  it('does not blame the filters when the list is too thin, and offers no button for it', async () => {
    renderApp({
      route: '/discover?view=for-you&format=movie',
      handler: discoverServer(() => json(200, recsBody([], { state: 'not_enough_data' }))),
    });
    expect(await screen.findByText(/Add or rate a few shows/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('with no filters and nothing to suggest it still says so as before, with no button', async () => {
    renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() => json(200, recsBody([]))),
    });
    expect(await screen.findByText(/Nothing new to suggest/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('orders by best match unless another sort is chosen, and a sort keeps ties in match order', async () => {
    const scored = (n: number, score: number, year: number) => ({
      ...pick(n),
      title: { ...card(n), averageScore: score, seasonYear: year },
    });
    const body = recsBody([scored(1, 70, 2020), scored(2, 90, 2018), scored(3, 90, 2024)]);
    const links = () =>
      within(screen.getByRole('list', { name: 'Picks for you' }))
        .getAllByRole('link')
        .map((link) => link.textContent);

    const best = renderApp({
      route: '/discover?view=for-you',
      handler: discoverServer(() => json(200, body)),
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    expect(links()).toEqual(['Pick 1', 'Pick 2', 'Pick 3']);
    expect(screen.getByRole('combobox', { name: 'Sort by' }).textContent).toBe('Best match');
    // Picking a sort does not ask the server again: it is the same picks in another order.
    await best.user.click(screen.getByRole('combobox', { name: 'Sort by' }));
    await best.user.click(await screen.findByRole('option', { name: 'Highest rated' }));
    await waitFor(() => {
      expect(links()).toEqual(['Pick 2', 'Pick 3', 'Pick 1']);
    });
    expect(asked(best)).toHaveLength(1);
    await best.user.click(screen.getByRole('combobox', { name: 'Sort by' }));
    await best.user.click(await screen.findByRole('option', { name: 'Newest' }));
    await waitFor(() => {
      expect(links()).toEqual(['Pick 3', 'Pick 1', 'Pick 2']);
    });
  });

  it('still dismisses and undoes under a filter', async () => {
    const app = renderApp({
      route: '/discover?view=for-you&genre=Action',
      handler: discoverServer(
        () => json(200, recsBody([pick(1), pick(2)])),
        (call) =>
          call.path.includes('/ai/recommendations/dismiss')
            ? new Response(null, { status: 204 })
            : undefined,
      ),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Not interested in Pick 1' }));
    expect(screen.queryByRole('link', { name: 'Pick 1' })).toBeNull();
    await app.user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(
      within(screen.getByRole('list', { name: 'Picks for you' })).getAllByRole('link')[0]!
        .textContent,
    ).toBe('Pick 1');
  });
});

// ── Settings ─────────────────────────────────────────────────────────────────

const POLICY = {
  version: 2,
  items: ['What is sent: titles and ratings.', 'What is never sent: reviews and notes.'],
};
const consentBody = (recommendations: boolean, available = true, assistant = false) => ({
  data: {
    features: { recommendations, assistant },
    acceptedPolicyVersion: recommendations || assistant ? 2 : null,
    policy: POLICY,
    available,
  },
});
const statusBody = {
  data: {
    available: true,
    recommendations: false,
    assistant: false,
    quota: { limit: 30, used: 4, resetsAt: '2026-12-08T00:00:00.000Z' },
  },
};

function settingsServer(
  options: {
    initial?: boolean;
    available?: boolean;
    put?: (call: Call) => Response;
  } = {},
) {
  let enabled = options.initial ?? false;
  return signedInHandler({}, (call) => {
    if (call.path.endsWith('/me/ai-consent')) {
      if (call.method === 'PUT') {
        if (options.put !== undefined) return options.put(call);
        enabled = (call.body as { recommendations: boolean }).recommendations;
      }
      return json(200, consentBody(enabled, options.available ?? true));
    }
    if (call.path.endsWith('/ai/status')) return json(200, statusBody);
    return problem(404, 'NOT_FOUND');
  });
}

describe('Settings: AI features', () => {
  it('is off by default, explains what is sent, and shows today’s usage', async () => {
    const app = renderApp({ route: '/settings', handler: settingsServer() });
    const section = await screen.findByRole('region', { name: 'AI features' });
    const toggle = await within(section).findByRole('checkbox', {
      name: /Let an AI model write the reasons/,
    });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(within(section).getByText('What is never sent: reviews and notes.')).toBeTruthy();
    expect(within(section).getByText(/Used today: 4 of 30 AI requests/)).toBeTruthy();
    expect(section.textContent).toMatch(/picks on Discover are made from your own list/);
    expect(await violations(app.container)).toEqual([]);
  });

  it('turns it on for the policy version it showed, and says what happened', async () => {
    const app = renderApp({ route: '/settings', handler: settingsServer() });
    const toggle = await screen.findByRole('checkbox', {
      name: /Let an AI model write the reasons/,
    });
    await app.user.click(toggle);
    await waitFor(() => {
      expect(screen.getByText('Saved. AI-written reasons are on.')).toBeTruthy();
    });
    expect(app.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      recommendations: true,
      assistant: false,
      policyVersion: 2,
    });
    expect((toggle as HTMLInputElement).checked).toBe(true);
  });

  it('says that turning it off deletes the saved AI-written text', async () => {
    const app = renderApp({ route: '/settings', handler: settingsServer({ initial: true }) });
    const toggle = await screen.findByRole('checkbox', {
      name: /Let an AI model write the reasons/,
    });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await app.user.click(toggle);
    expect(
      await screen.findByText(/AI is off and the AI-written text saved for you was deleted/),
    ).toBeTruthy();
    expect((toggle as HTMLInputElement).checked).toBe(false);
  });

  it('puts the switch back and shows the problem when saving fails', async () => {
    const app = renderApp({
      route: '/settings',
      handler: settingsServer({ put: () => problem(500, 'INTERNAL_ERROR') }),
    });
    const toggle = await screen.findByRole('checkbox', {
      name: /Let an AI model write the reasons/,
    });
    await app.user.click(toggle);
    const section = screen.getByRole('region', { name: 'AI features' });
    expect((await within(section).findByRole('alert')).textContent).not.toBe('');
    await waitFor(() => {
      expect((toggle as HTMLInputElement).checked).toBe(false);
    });
  });

  it('reloads the text and asks again when the policy changed under an open page', async () => {
    const app = renderApp({
      route: '/settings',
      handler: settingsServer({ put: () => problem(409, 'AI_POLICY_OUTDATED') }),
    });
    await app.user.click(
      await screen.findByRole('checkbox', { name: /Let an AI model write the reasons/ }),
    );
    expect(await screen.findByText(/The text below changed while this page was open/)).toBeTruthy();
    await waitFor(() => {
      expect(
        app.to('/me/ai-consent').filter((call) => call.method === 'GET').length,
      ).toBeGreaterThanOrEqual(2);
    });
  });

  it('disables the switch and says why when the server has no model', async () => {
    renderApp({ route: '/settings', handler: settingsServer({ available: false }) });
    const toggle = await screen.findByRole('checkbox', {
      name: /Let an AI model write the reasons/,
    });
    expect((toggle as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/AI features are not set up on this server/)).toBeTruthy();
    expect(screen.queryByText(/Used today/)).toBeNull();
  });

  it('offers a retry when the settings cannot be loaded', async () => {
    let up = false;
    const app = renderApp({
      route: '/settings',
      handler: signedInHandler({}, (call) => {
        if (call.path.endsWith('/me/ai-consent'))
          return up ? json(200, consentBody(false)) : problem(503, 'SERVICE_UNAVAILABLE');
        if (call.path.endsWith('/ai/status')) return json(200, statusBody);
        return problem(404, 'NOT_FOUND');
      }),
    });
    const section = await screen.findByRole('region', { name: 'AI features' });
    await within(section).findByRole('alert');
    up = true;
    await app.user.click(within(section).getByRole('button', { name: 'Try again' }));
    expect(await within(section).findAllByRole('checkbox')).toHaveLength(2);
  });
});

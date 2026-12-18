import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { shortReason } from './components/ForYouRail';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * The "Picked for you" rail on the Shelf's Find more lens (the old Discover) with the real API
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

const FIND = '/shelf?lens=find';

const browse = () =>
  json(200, { data: [card(90)], nextCursor: null, meta: { stale: false, source: 'anilist' } });

function findServer(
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

describe('Shelf, Find more: the Picked for you rail', () => {
  it('shows a skeleton, then cards with the title, the reason (as "Why") and a dismiss button, with no mention of AI', async () => {
    const app = renderApp({
      route: FIND,
      handler: findServer(() => json(200, recsBody([pick(1), pick(2)]))),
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

  it('never labels a reason as written by an AI', async () => {
    renderApp({
      route: FIND,
      handler: findServer(() =>
        json(200, recsBody([pick(1, 'ai'), pick(2, 'engine')], { aiWritten: true })),
      ),
    });
    const list = await screen.findByRole('list', { name: 'Picks for you' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/AI-written|written by an AI/i);
  });

  it('is keyboard usable: the dismiss button is reachable and works with Enter, and focus moves to the next card', async () => {
    const app = renderApp({
      route: FIND,
      handler: findServer(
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
      route: FIND,
      handler: findServer(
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
      route: FIND,
      handler: findServer(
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
      route: FIND,
      handler: findServer(() => json(200, recsBody([], { state: 'not_enough_data' }))),
    });
    expect(await screen.findByText(/Add or rate a few shows/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Picks for you' })).toBeNull();
  });

  it('says there is nothing new when the list is complete', async () => {
    renderApp({
      route: FIND,
      handler: findServer(() => json(200, recsBody([]))),
    });
    expect(await screen.findByText(/Nothing new to suggest/)).toBeTruthy();
  });

  it('shows a quiet error with a retry that does not disturb the rest of Find more', async () => {
    let healthy = false;
    const app = renderApp({
      route: FIND,
      handler: findServer(() =>
        healthy ? json(200, recsBody([pick(1)])) : problem(503, 'SERVICE_UNAVAILABLE'),
      ),
    });
    expect(await screen.findByText(/picks could not be loaded/)).toBeTruthy();
    // The rest of Find more is untouched: the filters, the tabs and the catalogue are still there.
    expect(screen.getByRole('combobox', { name: 'Format' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Find more', selected: true })).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    healthy = true;
    await app.user.click(screen.getByRole('button', { name: 'Reload picks' }));
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
  });

  it('has no accessibility violations with the picks and the catalogue showing', async () => {
    const app = renderApp({
      route: FIND,
      handler: findServer(() => json(200, recsBody([pick(1, 'ai'), pick(2)], { aiWritten: true }))),
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    await screen.findByRole('list', { name: 'Titles' });
    expect(await violations(app.container)).toEqual([]);
  });

  it('does not ask for picks when a search is showing', async () => {
    const app = renderApp({
      route: `${FIND}&q=frieren`,
      handler: findServer(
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
    expect(screen.queryByRole('region', { name: 'Picked for you' })).toBeNull();
    expect(app.to('/ai/recommendations')).toHaveLength(0);
  });
});

describe('Shelf, Find more: picks follow the filters (FR-AI-022)', () => {
  const asked = (app: ReturnType<typeof renderApp>) =>
    app.to('/ai/recommendations').map((call) => new URLSearchParams(call.search));

  it('asks for the picks with the same format, status and genres, the genre repeated', async () => {
    const app = renderApp({
      route: `${FIND}&format=movie&status=finished&genre=Action&genre=Comedy`,
      handler: findServer(() => json(200, recsBody([pick(1)]))),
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
      route: FIND,
      handler: findServer((call) =>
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
      route: `${FIND}&format=movie&genre=Action`,
      handler: findServer((call) =>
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
      route: `${FIND}&format=movie`,
      handler: findServer(() => json(200, recsBody([], { state: 'not_enough_data' }))),
    });
    expect(await screen.findByText(/Add or rate a few shows/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('with no filters and nothing to suggest it still says so as before, with no button', async () => {
    renderApp({
      route: FIND,
      handler: findServer(() => json(200, recsBody([]))),
    });
    expect(await screen.findByText(/Nothing new to suggest/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('keeps the best-match order unless a sort is chosen, and a sort keeps ties in match order', async () => {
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
      route: FIND,
      handler: findServer(() => json(200, body)),
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    expect(links()).toEqual(['Pick 1', 'Pick 2', 'Pick 3']);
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
      route: `${FIND}&genre=Action`,
      handler: findServer(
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

describe('Shelf, Find more: short reasons', () => {
  it('shortens an engine reason to "Sequel to" or "Similar to" a title, and keeps other text', () => {
    expect(shortReason('Because you finished Cowboy Bebop, same genres: Action, Drama.')).toEqual({
      prefix: 'Similar to',
      text: 'Cowboy Bebop',
    });
    expect(shortReason('Because you rated Frieren 9, same genres: Fantasy.')).toEqual({
      prefix: 'Similar to',
      text: 'Frieren',
    });
    expect(shortReason('Sequel to Frieren, which you rated 9.')).toEqual({
      prefix: 'Sequel to',
      text: 'Frieren',
    });
    expect(shortReason('A model-written reason 1.')).toEqual({
      prefix: null,
      text: 'A model-written reason 1.',
    });
  });

  it('shows the reason on every pick, also when the one before has the same, with no genre tags', async () => {
    const same = (n: number, genres: string) => ({
      title: card(n),
      reason: `Because you finished Cowboy Bebop, same genres: ${genres}.`,
      source: 'engine' as const,
    });
    renderApp({
      route: FIND,
      handler: findServer(() => json(200, recsBody([same(1, 'Action, Drama'), same(2, 'Comedy')]))),
    });
    const list = await screen.findByRole('list', { name: 'Picks for you' });
    expect(within(list).getAllByText('Cowboy Bebop')).toHaveLength(2);
    expect(within(list).queryByText('Drama')).toBeNull();
    expect(within(list).queryByText('Comedy')).toBeNull();
    const [first, second] = within(list).getAllByRole('listitem');
    expect(first!.textContent).toContain('Similar to Cowboy Bebop');
    expect(second!.textContent).toContain('Similar to Cowboy Bebop');
    expect(first!.textContent).toContain('Why: Because you finished Cowboy Bebop');
    expect(second!.textContent).toContain('Why: Because you finished Cowboy Bebop');
  });
});

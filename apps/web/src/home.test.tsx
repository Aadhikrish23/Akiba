import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  countText,
  json,
  problem,
  renderApp,
  signedInHandler,
  violations,
  type Call,
} from './test/render';

/**
 * Home's arrangeable tickets (docs 07 §4, 08 key flow 1): the order Home shows, "Make featured",
 * its announcement, the single debounced save and the rollback. A drag itself needs a real
 * pointer and layout: it is in e2e/home.spec.ts.
 */

const id = (n: number) => `00000000-aaaa-4000-8000-${String(n).padStart(12, '0')}`;

const entry = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(n),
  title: {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    kind: 'tv',
    titleRomaji: `Show ${n}`,
    titleEnglish: null,
    titleNative: null,
    coverUrl: null,
    format: 'TV',
    status: 'finished',
    episodesTotal: 12,
    season: 'fall',
    seasonYear: 2024,
    averageScore: 80,
    libraryStatus: 'watching',
    libraryEntryId: id(n),
  },
  status: 'watching',
  progress: 3,
  effectiveTotal: 12,
  totalOverridden: false,
  rating: null,
  isFavorite: false,
  homeRank: null,
  alertsEnabled: null,
  startedAt: '2026-11-01T00:00:00.000Z',
  completedAt: null,
  addedAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
  ...extra,
});

const serve = (shows: unknown[], onOrder?: (call: Call) => Response) =>
  signedInHandler({}, (call) => {
    if (call.method === 'GET' && call.path.endsWith('/library'))
      return json(200, { data: shows, nextCursor: null });
    if (call.path.endsWith('/library/home-order') && onOrder !== undefined) return onOrder(call);
    return problem(404, 'NOT_FOUND');
  });

/** The titles on Home, in the order of the board. */
const board = (): string[] =>
  screen
    .getAllByRole('article')
    .map((card) => within(card).getByRole('heading', { level: 3 }).textContent ?? '');

const featuredTitle = () =>
  within(document.querySelector<HTMLElement>('[data-featured="true"]') ?? document.body).getByRole(
    'heading',
    { level: 3 },
  ).textContent;

describe('Home: arranging the tickets', () => {
  it('asks for the pins plus the recent ones, in the home order', async () => {
    const app = renderApp({ route: '/', handler: serve([entry(1)]) });
    await screen.findByRole('article');
    const request = app.to('/library').find((call) => call.method === 'GET');
    const query = new URLSearchParams(request?.search);
    expect(query.get('sort')).toBe('home');
    expect(query.get('status')).toBe('watching');
    // 12 pins and 8 recent: a pinned show can never fall off the end of the page.
    expect(query.get('limit')).toBe('20');
  });

  it('shows the pins first (rank 0 is the big ticket), then the rest, as the server listed them', async () => {
    renderApp({
      route: '/',
      handler: serve([entry(3, { homeRank: 0 }), entry(1, { homeRank: 1 }), entry(2), entry(4)]),
    });
    await screen.findAllByRole('article', {}, { timeout: 4000 });
    expect(board()).toEqual(['Show 3', 'Show 1', 'Show 2', 'Show 4']);
    expect(featuredTitle()).toBe('Show 3');
  });

  it('shows every pin and only the eight most recent of the others', async () => {
    const pins = Array.from({ length: 3 }, (_, i) => entry(i + 1, { homeRank: i }));
    const others = Array.from({ length: 17 }, (_, i) => entry(i + 4));
    renderApp({ route: '/', handler: serve([...pins, ...others]) });
    await screen.findAllByRole('article');
    expect(screen.getAllByRole('article')).toHaveLength(3 + 8);
    expect(board().slice(0, 3)).toEqual(['Show 1', 'Show 2', 'Show 3']);
  });

  it('the big ticket has a grip and no Make featured; every small one has both, with names', async () => {
    renderApp({ route: '/', handler: serve([entry(1), entry(2), entry(3)]) });
    await screen.findAllByRole('article');
    const [first, second] = screen.getAllByRole('article') as [HTMLElement, HTMLElement];
    expect(within(first).getByRole('button', { name: 'Drag Show 1 to rearrange' })).toBeTruthy();
    expect(within(first).queryByRole('button', { name: /Make featured/ })).toBeNull();
    expect(within(second).getByRole('button', { name: 'Drag Show 2 to rearrange' })).toBeTruthy();
    expect(within(second).getByRole('button', { name: 'Make featured: Show 2' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Make featured: / })).toHaveLength(2);
  });

  it('the grip cannot be mistaken for scroll on a phone (touch-action: none) and is a 44px target', async () => {
    renderApp({ route: '/', handler: serve([entry(1), entry(2)]) });
    await screen.findAllByRole('article');
    const grip = screen.getByRole('button', { name: 'Drag Show 2 to rearrange' });
    expect(grip.className).toMatch(/\btouch-none\b/);
    expect(grip.className).toMatch(/\bsize-11\b/);
  });

  it('Make featured moves that show to the big ticket at once, and the old one takes the first small spot', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2), entry(3), entry(4)], (call) =>
        json(200, { data: { entryIds: (call.body as { entryIds: string[] }).entryIds } }),
      ),
    });
    await screen.findAllByRole('article');
    await app.user.click(screen.getByRole('button', { name: 'Make featured: Show 3' }));
    expect(board()).toEqual(['Show 3', 'Show 1', 'Show 2', 'Show 4']);
    expect(featuredTitle()).toBe('Show 3');
    // Said out loud, for screen readers.
    expect(
      screen
        .getAllByRole('status')
        .some((node) => node.textContent === 'Show 3 is now the featured ticket.'),
    ).toBe(true);
  });

  it('keeps the keyboard user’s place: focus lands on the new big ticket’s grip', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2)], () => json(200, { data: { entryIds: [] } })),
    });
    await screen.findAllByRole('article');
    const button = screen.getByRole('button', { name: 'Make featured: Show 2' });
    button.focus();
    await app.user.keyboard('{Enter}');
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Drag Show 2 to rearrange');
    });
  });

  it('saves the arrangement in ONE request, after a short pause, as the pinned order', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2), entry(3), entry(4)], (call) =>
        json(200, { data: { entryIds: (call.body as { entryIds: string[] }).entryIds } }),
      ),
    });
    await screen.findAllByRole('article');
    await app.user.click(screen.getByRole('button', { name: 'Make featured: Show 3' }));
    // Nothing is sent while the user might still be rearranging.
    expect(app.to('/home-order')).toHaveLength(0);
    // A second change inside the pause rides along: still one request.
    await app.user.click(screen.getByRole('button', { name: 'Make featured: Show 4' }));
    await waitFor(() => {
      expect(app.to('/home-order')).toHaveLength(1);
    });
    expect(app.to('/home-order')[0]?.method).toBe('PUT');
    // Show 4 featured, then Show 3, Show 1 and Show 2 where the first change put them.
    expect(app.to('/home-order')[0]?.body).toEqual({ entryIds: [id(4), id(3), id(1), id(2)] });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(app.to('/home-order')).toHaveLength(1);
  });

  it('puts the tickets back and says so, calmly, when the save fails', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2), entry(3)], () => problem(500, 'INTERNAL_ERROR')),
    });
    await screen.findAllByRole('article');
    await app.user.click(screen.getByRole('button', { name: 'Make featured: Show 3' }));
    expect(board()).toEqual(['Show 3', 'Show 1', 'Show 2']);
    const alert = await screen.findByRole('alert', {}, { timeout: 4000 });
    expect(alert.textContent).toMatch(/could not save that arrangement/i);
    expect(board()).toEqual(['Show 1', 'Show 2', 'Show 3']);
  });

  it('a ticket moving to the big spot keeps its in-progress +1 (it is not remounted)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress')) {
          await gate;
          return json(200, {
            data: { ...entry(2, { progress: 4 }), review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        }
        return serve([entry(1), entry(2)], () => json(200, { data: { entryIds: [] } }))(call);
      },
    });
    await screen.findAllByRole('article');
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 2' }));
    const count = () => screen.getAllByTestId('episode-count').map((node) => countText(node));
    expect(count()[1]).toBe('4 / 12');
    await app.user.click(screen.getByRole('button', { name: 'Make featured: Show 2' }));
    // Show 2 is now first and still reads 4, while its +1 is still on its way to the server.
    expect(board()[0]).toBe('Show 2');
    expect(count()[0]).toBe('4 / 12');
    release();
  });

  it('has no accessibility violations a script can find', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1, { homeRank: 0 }), entry(2), entry(3)]),
    });
    await screen.findAllByRole('article');
    expect(await violations(app.container)).toEqual([]);
  });

  it('with nothing in progress there is no board', async () => {
    renderApp({ route: '/', handler: serve([]) });
    expect(await screen.findByText(/Nothing in progress/)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Drag / })).toHaveLength(0);
  });
});

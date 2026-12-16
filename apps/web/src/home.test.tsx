import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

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

/** The titles on Home, in the order of the rail (the first is the big ticket). */
const board = (): string[] =>
  within(screen.getByRole('list', { name: 'Now showing' }))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.mini__name')?.textContent ?? '');

/** The show on the big ticket. */
const featuredTitle = () =>
  within(screen.getByRole('article', { name: /^Now showing: / })).getByRole('heading', {
    level: 3,
  }).textContent;

const ready = () => screen.findByRole('list', { name: 'Now showing' }, { timeout: 4000 });

describe('Home: the cinema board', () => {
  it('asks for the pins plus the recent ones, in the home order', async () => {
    const app = renderApp({ route: '/', handler: serve([entry(1)]) });
    await ready();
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
    await ready();
    expect(board()).toEqual(['Show 3', 'Show 1', 'Show 2', 'Show 4']);
    expect(featuredTitle()).toBe('Show 3');
  });

  it('shows every pin and only the eight most recent of the others', async () => {
    const pins = Array.from({ length: 3 }, (_, i) => entry(i + 1, { homeRank: i }));
    const others = Array.from({ length: 17 }, (_, i) => entry(i + 4));
    renderApp({ route: '/', handler: serve([...pins, ...others]) });
    await ready();
    expect(board()).toHaveLength(3 + 8);
    expect(board().slice(0, 3)).toEqual(['Show 1', 'Show 2', 'Show 3']);
  });

  it('all small tickets but the one now showing are a Make featured button, with no drag grips', async () => {
    renderApp({ route: '/', handler: serve([entry(1), entry(2), entry(3)]) });
    await ready();
    expect(screen.getByRole('button', { name: /^Show 1, now showing/ }).ariaPressed).toBe('true');
    expect(screen.queryByRole('button', { name: /^Make featured: ?Show 1\b/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Make featured: ?Show 2\b/ }).ariaPressed).toBe(
      'false',
    );
    expect(screen.getAllByRole('button', { name: /^Make featured:/ })).toHaveLength(2);
    expect(screen.queryAllByRole('button', { name: /^Drag / })).toHaveLength(0);
  });

  it('the big ticket carries only the show, its numbers and the stub', async () => {
    renderApp({ route: '/', handler: serve([entry(1, { progress: 3 })]) });
    await ready();
    const ticket = screen.getByRole('article', { name: 'Now showing: Show 1' });
    expect(
      within(ticket).getByRole('spinbutton', { name: 'Episodes watched of Show 1' }).ariaValueNow,
    ).toBe('3');
    // The episode count comes from the catalogue and is not editable here.
    expect(within(ticket).getByTestId('episodes-total').textContent).toBe('12');
    expect(within(ticket).queryByRole('spinbutton', { name: /Episode count/ })).toBeNull();
    expect(within(ticket).getByText('EP 4')).toBeTruthy();
    expect(within(ticket).getByRole('button', { name: '+1 episode of Show 1' })).toBeTruthy();
    expect(within(ticket).queryByText(/Previously|Up next|note/i)).toBeNull();
  });

  it('the mouse wheel over the rail scrolls it sideways, and passes on at the ends', async () => {
    renderApp({ route: '/', handler: serve([entry(1), entry(2), entry(3)]) });
    await ready();
    const rail = screen.getByRole('list', { name: 'Now showing' });
    Object.defineProperty(rail, 'scrollWidth', { configurable: true, value: 1000 });
    Object.defineProperty(rail, 'clientWidth', { configurable: true, value: 400 });
    const down = new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true });
    rail.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    // It glides to 1.4 times the notch and settles there.
    await waitFor(
      () => {
        expect(rail.scrollLeft).toBe(168);
      },
      { timeout: 4000 },
    );
    rail.scrollLeft = 600;
    const past = new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true });
    rail.dispatchEvent(past);
    expect(past.defaultPrevented).toBe(false);
  });

  it('pressing a small ticket makes it the big one at once, and says so', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2), entry(3), entry(4)], (call) =>
        json(200, { data: { entryIds: (call.body as { entryIds: string[] }).entryIds } }),
      ),
    });
    await ready();
    await app.user.click(screen.getByRole('button', { name: /^Make featured: ?Show 3\b/ }));
    expect(board()).toEqual(['Show 3', 'Show 1', 'Show 2', 'Show 4']);
    expect(featuredTitle()).toBe('Show 3');
    expect(
      screen
        .getAllByRole('status')
        .some((node) => node.textContent === 'Show 3 is now the featured ticket.'),
    ).toBe(true);
  });

  it('keeps the keyboard user’s place: focus lands on the small ticket now showing', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2)], () => json(200, { data: { entryIds: [] } })),
    });
    await ready();
    screen.getByRole('button', { name: /^Make featured: ?Show 2\b/ }).focus();
    await app.user.keyboard('{Enter}');
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: /^Show 2, now showing/ }),
      );
    });
  });

  it('saves the arrangement in ONE request, after a short pause, as the pinned order', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2), entry(3), entry(4)], (call) =>
        json(200, { data: { entryIds: (call.body as { entryIds: string[] }).entryIds } }),
      ),
    });
    await ready();
    await app.user.click(screen.getByRole('button', { name: /^Make featured: ?Show 3\b/ }));
    // Nothing is sent while the user might still be rearranging.
    expect(app.to('/home-order')).toHaveLength(0);
    // A second change inside the pause rides along: still one request.
    await app.user.click(screen.getByRole('button', { name: /^Make featured: ?Show 4\b/ }));
    await waitFor(() => {
      expect(app.to('/home-order')).toHaveLength(1);
    });
    expect(app.to('/home-order')[0]?.method).toBe('PUT');
    expect(app.to('/home-order')[0]?.body).toEqual({ entryIds: [id(4), id(3), id(1), id(2)] });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(app.to('/home-order')).toHaveLength(1);
  });

  it('puts the tickets back and says so, calmly, when the save fails', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1), entry(2), entry(3)], () => problem(500, 'INTERNAL_ERROR')),
    });
    await ready();
    await app.user.click(screen.getByRole('button', { name: /^Make featured: ?Show 3\b/ }));
    expect(board()).toEqual(['Show 3', 'Show 1', 'Show 2']);
    const alert = await screen.findByRole('alert', {}, { timeout: 4000 });
    expect(alert.textContent).toMatch(/could not save that arrangement/i);
    expect(board()).toEqual(['Show 1', 'Show 2', 'Show 3']);
  });

  it('swapping tickets still saves after the big show was completed from its ticket', async () => {
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: {
              ...entry(1, { homeRank: 0, progress: 12, status: 'completed' }),
              review: null,
              notes: null,
              runs: [],
            },
            suggestComplete: false,
          });
        // The real server refuses a pin on anything that is not Watching.
        return serve(
          [entry(1, { homeRank: 0, progress: 11 }), entry(2, { homeRank: 1 }), entry(3)],
          (order) =>
            (order.body as { entryIds: string[] }).entryIds.includes(id(1))
              ? problem(422, 'VALIDATION_ERROR')
              : json(200, { data: { entryIds: (order.body as { entryIds: string[] }).entryIds } }),
        )(call);
      },
    });
    await ready();
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    await app.user.click(screen.getByRole('button', { name: /^Make featured: ?Show 2\b/ }));
    await waitFor(() => {
      expect(app.to('/home-order')).toHaveLength(1);
    });
    expect(app.to('/home-order')[0]?.body).toEqual({ entryIds: [id(2)] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(featuredTitle()).toBe('Show 2');
  });

  it('a +1 still on its way when you switch shows lands on that show’s small ticket', async () => {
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
            data: { ...entry(1, { progress: 4 }), review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        }
        return serve([entry(1), entry(2)], () => json(200, { data: { entryIds: [] } }))(call);
      },
    });
    await ready();
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 1' }));
    await app.user.click(screen.getByRole('button', { name: /^Make featured: ?Show 2\b/ }));
    expect(featuredTitle()).toBe('Show 2');
    release();
    await waitFor(() => {
      expect(document.getElementById(`mini-count-${id(1)}`)?.textContent).toMatch(/4 ?watched/);
    });
  });

  it('has no accessibility violations a script can find', async () => {
    const app = renderApp({
      route: '/',
      handler: serve([entry(1, { homeRank: 0 }), entry(2), entry(3)]),
    });
    await ready();
    expect(await violations(app.container)).toEqual([]);
  });

  it('with nothing in progress there is no board', async () => {
    renderApp({ route: '/', handler: serve([]) });
    expect(await screen.findByText(/Nothing in progress/)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Drag / })).toHaveLength(0);
  });
});

describe('Home: changing Watched on the ticket', () => {
  it('tap Watched, type a number, Enter: one request sets the count', async () => {
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: { ...entry(1, { progress: 7 }), review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        return serve([entry(1)])(call);
      },
    });
    await ready();
    const dial = screen.getByRole('spinbutton', { name: 'Episodes watched of Show 1' });
    await app.user.click(dial);
    const box = within(dial).getByRole('textbox');
    await app.user.clear(box);
    await app.user.type(box, '7{Enter}');
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ set: 7 });
    expect(dial.ariaValueNow).toBe('7');
  });

  it('arrow keys step the count, and the steps are saved once, after a pause', async () => {
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: { ...entry(1, { progress: 5 }), review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        return serve([entry(1)])(call);
      },
    });
    await ready();
    screen.getByRole('spinbutton', { name: 'Episodes watched of Show 1' }).focus();
    await app.user.keyboard('{ArrowUp}{ArrowUp}');
    expect(app.to('/progress')).toHaveLength(0);
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ set: 5 });
  });

  it('Home and End jump to 0 and to the last episode', async () => {
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: { ...entry(1, { progress: 12 }), review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        return serve([entry(1)])(call);
      },
    });
    await ready();
    const dial = screen.getByRole('spinbutton', { name: 'Episodes watched of Show 1' });
    dial.focus();
    await app.user.keyboard('{End}');
    expect(dial.ariaValueNow).toBe('12');
    await app.user.keyboard('{Home}');
    expect(dial.ariaValueNow).toBe('0');
  });

  it('a finished show can still be lowered: it goes back to Watching, then the count is set', async () => {
    const done = entry(1, { status: 'completed', progress: 12 });
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.method === 'PATCH' && call.path.includes('/library/'))
          return json(200, {
            data: { ...done, status: 'watching', review: null, notes: null, runs: [] },
          });
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: {
              ...done,
              status: 'watching',
              progress: 11,
              review: null,
              notes: null,
              runs: [],
            },
            suggestComplete: false,
          });
        return serve([done])(call);
      },
    });
    await ready();
    const dial = screen.getByRole('spinbutton', { name: 'Episodes watched of Show 1' });
    expect(dial.getAttribute('aria-disabled')).toBeNull();
    expect(screen.getByText(/lower Watched/i)).toBeTruthy();
    dial.focus();
    await app.user.keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ set: 11 });
    const patch = app.calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ status: 'watching' });
    await waitFor(() => {
      expect(screen.queryByText(/lower Watched/i)).toBeNull();
    });
  });

  it('a show with no episode count shows the aired count, as the shelf does', async () => {
    renderApp({
      route: '/',
      handler: serve([
        entry(1, { effectiveTotal: null, episodesAired: 10, status: 'watching', progress: 5 }),
      ]),
    });
    await ready();
    expect(screen.getByTestId('episodes-total').textContent).toBe('10');
  });

  it('typing more than has aired goes to the last aired episode and keeps saying why', async () => {
    const running = entry(1, { effectiveTotal: null, episodesAired: 10, progress: 5 });
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: { ...running, progress: 10, review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        return serve([running])(call);
      },
    });
    await ready();
    const dial = screen.getByRole('spinbutton', { name: 'Episodes watched of Show 1' });
    await app.user.click(dial);
    const box = within(dial).getByRole('textbox');
    await app.user.clear(box);
    await app.user.type(box, '15{Enter}');
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ set: 10 });
    expect(
      (await screen.findAllByText(/Only 10 episodes have aired so far. Watched is now 10./)).length,
    ).toBeGreaterThan(0);
  });

  it('a failed +1 replaces "stamped" in the live region with the error', async () => {
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/progress')) return problem(500, 'INTERNAL');
        return serve([entry(1)])(call);
      },
    });
    await ready();
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      const live = within(screen.getByRole('article', { name: /^Now showing/ })).getAllByRole(
        'status',
      );
      expect(live.some((node) => /stamped/.test(node.textContent ?? ''))).toBe(false);
    });
  });
});

describe('Home: Your taste follows what is saved on the ticket', () => {
  const tasteOf = (hours: number, episodes: number) => ({
    enough: true,
    genres: [
      { name: 'Drama', score: 100 },
      { name: 'Action', score: 70 },
      { name: 'Romance', score: 40 },
    ],
    topStudio: null,
    hours,
    episodes,
    finished: 4,
    meanRating: 8,
    favorites: [],
  });

  /** A server with one show on the ticket; `taste` answers each request for the taste, in order. */
  const withTaste = (taste: (n: number) => Response | Promise<Response>) => {
    let asked = 0;
    return async (call: Call) => {
      if (call.path.endsWith('/library/taste')) return taste(++asked);
      if (call.path.endsWith('/progress'))
        return json(200, {
          data: { ...entry(1, { progress: 4 }), review: null, notes: null, runs: [] },
          suggestComplete: false,
        });
      return serve([entry(1)])(call);
    };
  };

  // Not in StrictMode: it runs every effect twice in development, which would double the first request.
  const taste = (app: { to: (suffix: string) => Call[] }) => app.to('/library/taste');
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('asks for the taste once more after a save, once things have been quiet for a moment', async () => {
    const app = renderApp({
      route: '/',
      strict: false,
      handler: withTaste((n) => json(200, { data: tasteOf(10 * n, 100 * n) })),
    });
    await ready();
    await screen.findByText('100');
    expect(taste(app)).toHaveLength(1);
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    // Not at once: a burst of taps must not be a burst of requests.
    expect(taste(app)).toHaveLength(1);
    await waitFor(() => {
      expect(taste(app)).toHaveLength(2);
    });
    expect(await screen.findByText('200')).toBeTruthy();
    await pause(900);
    expect(taste(app)).toHaveLength(2);
  });

  it('a burst of saves is one request for the taste', async () => {
    const app = renderApp({
      route: '/',
      strict: false,
      handler: withTaste((n) => json(200, { data: tasteOf(10 * n, 100 * n) })),
    });
    await ready();
    await screen.findByText('100');
    const plus = screen.getByRole('button', { name: '+1 episode of Show 1' });
    await app.user.click(plus);
    await app.user.click(plus);
    await app.user.click(plus);
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(3);
    });
    await waitFor(() => {
      expect(taste(app)).toHaveLength(2);
    });
    await pause(900);
    expect(taste(app)).toHaveLength(2);
  });

  it('keeps the old numbers on screen while the new ones are on their way', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = renderApp({
      route: '/',
      strict: false,
      handler: withTaste(async (n) => {
        if (n > 1) await gate;
        return json(200, { data: tasteOf(10 * n, 100 * n) });
      }),
    });
    await ready();
    await screen.findByText('100');
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(taste(app)).toHaveLength(2);
    });
    const section = screen.getByRole('region', { name: /Your taste, the drama fan/ });
    expect(within(section).getByText('100')).toBeTruthy();
    release();
    expect(await screen.findByText('200')).toBeTruthy();
    expect(screen.queryByText('100')).toBeNull();
  });

  it('keeps the old numbers, without a word, when the new ones cannot be loaded', async () => {
    const app = renderApp({
      route: '/',
      strict: false,
      handler: withTaste((n) =>
        n === 1 ? json(200, { data: tasteOf(10, 100) }) : problem(500, 'INTERNAL_ERROR'),
      ),
    });
    await ready();
    await screen.findByText('100');
    await app.user.click(screen.getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(taste(app)).toHaveLength(2);
    });
    await pause(300);
    expect(screen.getByText('100')).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/i)).toBeNull();
  });
});

describe('Home: "Airing for you this week" follows what is saved on the ticket', () => {
  // Wednesday noon, UTC: episode 8 aired an hour ago. Only Date is faked: timers stay real.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('an episode logged on the big ticket leaves the line at once', async () => {
    const shows = [entry(1, { progress: 7 })];
    const app = renderApp({
      route: '/',
      handler: signedInHandler({ timeZone: 'UTC' }, (call) => {
        if (call.path.endsWith('/library/schedule'))
          return json(200, {
            data: [
              {
                entryId: id(1),
                title: shows[0]?.title,
                entryStatus: 'watching',
                episode: 8,
                airsAt: '2026-11-25T11:00:00.000Z',
                progress: 7,
                watched: false,
              },
            ],
            onBreak: [],
          });
        if (call.path.endsWith('/progress'))
          return json(200, {
            data: { ...entry(1, { progress: 8 }), review: null, notes: null, runs: [] },
            suggestComplete: false,
          });
        if (call.path.endsWith('/library/taste')) return problem(404, 'NOT_FOUND');
        return serve(shows)(call);
      }),
    });
    await ready();
    const bar = await screen.findByRole('region', { name: 'Airing for you this week' });
    expect(within(bar).getByRole('listitem').textContent).toContain('Ep 8 · Aired');
    await app.user.click(
      within(screen.getByRole('article', { name: /^Now showing: / })).getByRole('button', {
        name: '+1 episode of Show 1',
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Airing for you this week' })).toBeNull();
    });
  });

  it('prints each episode as a ticket: the show in the body, episode and time on the stub', async () => {
    const shows = [entry(1, { progress: 7 })];
    const slot = (episode: number, airsAt: string) => ({
      entryId: id(1),
      title: shows[0]?.title,
      entryStatus: 'watching',
      episode,
      airsAt,
      progress: 7,
      watched: false,
    });
    renderApp({
      route: '/',
      handler: signedInHandler({ timeZone: 'UTC' }, (call) => {
        if (call.path.endsWith('/library/schedule'))
          return json(200, {
            data: [slot(8, '2026-11-25T11:00:00.000Z'), slot(9, '2026-11-27T19:30:00.000Z')],
            onBreak: [],
          });
        if (call.path.endsWith('/library/taste')) return problem(404, 'NOT_FOUND');
        return serve(shows)(call);
      }),
    });
    await ready();
    const bar = await screen.findByRole('region', { name: 'Airing for you this week' });
    expect(within(bar).getByRole('link', { name: 'On air →' }).getAttribute('href')).toBe(
      '/on-air',
    );
    const [aired, soon, ...rest] = within(bar).getAllByRole('listitem');
    if (aired === undefined || soon === undefined) throw new Error('two tickets expected');
    expect(rest).toHaveLength(0);

    const airedStub = aired.querySelector('.airbar__stub');
    expect(airedStub?.textContent).toBe('Ep 8 · Aired+1');
    // The one-gesture log is on the stub, and only on the episode that is next.
    expect(
      airedStub?.contains(within(aired).getByRole('button', { name: /^\+1 episode of/ })),
    ).toBe(true);
    expect(within(soon).queryByRole('button')).toBeNull();
    expect(soon.querySelector('.airbar__stub')?.textContent).toBe('Ep 9 · Fri 19:30');
    for (const ticket of [aired, soon]) {
      const link = within(ticket).getByRole('link', { name: 'Show 1' });
      expect(link.getAttribute('href')).toBe(`/title/${String(shows[0]?.title.id)}`);
      expect(link.closest('.airbar__stub')).toBeNull();
    }
  });
});

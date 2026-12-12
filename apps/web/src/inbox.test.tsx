import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * T24: "Waiting for you" on the On air page (/on-air, which took over the Inbox page) and the unread
 * badge on its nav link, with the real API client over a fake network.
 * Requirement IDs: FR-NOTE-003 (list, mark read, mark all read, delete, unread count),
 * FR-NOTE-004 (alerts can be turned off), FR-NOTE-005 (nothing is pushed or emailed).
 */

/** A fixed "now" so "aired 5 d ago" never depends on the day the suite runs. Only Date is faked. */
const NOW = '2026-11-25T12:00:00.000Z';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const card = (n: number) => ({
  id: id(n),
  kind: 'tv',
  titleRomaji: `Show ${n}`,
  titleEnglish: null,
  titleNative: null,
  coverUrl: n === 1 ? null : `https://img.example.test/${n}.jpg`,
  format: 'TV',
  status: 'releasing',
  episodesTotal: 12,
  season: 'fall',
  seasonYear: 2026,
  averageScore: 80,
  libraryStatus: 'watching',
  libraryEntryId: id(500 + n),
});

const note = (n: number, extra: { readAt?: string | null } = {}) => ({
  id: id(100 + n),
  kind: 'episode_aired',
  createdAt: `2026-11-20T15:0${n}:00.000Z`,
  readAt: null as string | null,
  episode: { number: n + 6, airsAt: '2026-11-20T14:00:00.000Z' },
  title: card(n),
  ...extra,
});

interface Store {
  items: ReturnType<typeof note>[];
}

/** A server whose inbox is `store`, behaving like the real one. */
function inboxServer(
  store: Store,
  extra: (call: Call) => Response | undefined = () => undefined,
  me = {},
  schedule: unknown[] = [],
) {
  return signedInHandler(me, (call) => {
    const override = extra(call);
    if (override !== undefined) return override;
    const unread = () => store.items.filter((item) => item.readAt === null).length;
    if (call.path.endsWith('/library/schedule')) return json(200, { data: schedule, onBreak: [] });
    if (call.method === 'GET' && call.path.endsWith('/inbox/unread-count'))
      return json(200, { data: { count: unread() } });
    if (call.method === 'GET' && call.path.endsWith('/inbox')) {
      const onlyUnread = new URLSearchParams(call.search).get('unread') === 'true';
      const data = store.items.filter((item) => !onlyUnread || item.readAt === null);
      return json(200, { data, nextCursor: null });
    }
    if (call.method === 'POST' && call.path.endsWith('/inbox/read-all')) {
      const updated = unread();
      store.items = store.items.map((item) => ({
        ...item,
        readAt: item.readAt ?? '2026-11-25T12:00:00.000Z',
      }));
      return json(200, { data: { updated } });
    }
    if (call.method === 'POST' && call.path.endsWith('/inbox/episodes')) {
      const wanted = call.body as { titleId: string; episode: number };
      const known = store.items.find(
        (item) => item.title.id === wanted.titleId && item.episode.number === wanted.episode,
      );
      if (known !== undefined) known.readAt = known.readAt ?? '2026-11-25T12:00:00.000Z';
      else
        store.items.push({
          ...note(1),
          id: id(900 + store.items.length),
          readAt: '2026-11-25T12:00:00.000Z',
          episode: { number: wanted.episode, airsAt: '2026-11-20T14:00:00.000Z' },
          title: { ...card(1), id: wanted.titleId },
        });
      return json(200, {
        data: store.items.find(
          (item) => item.title.id === wanted.titleId && item.episode.number === wanted.episode,
        ),
      });
    }
    if (call.method === 'POST' && call.path.endsWith('/unread')) {
      const found = store.items.find((item) => call.path.includes(item.id));
      if (found === undefined) return problem(404, 'NOT_FOUND');
      found.readAt = null;
      return json(200, { data: found });
    }
    if (call.method === 'POST' && call.path.endsWith('/read')) {
      const found = store.items.find((item) => call.path.includes(item.id));
      if (found === undefined) return problem(404, 'NOT_FOUND');
      found.readAt = found.readAt ?? '2026-11-20T16:00:00.000Z';
      return json(200, { data: found });
    }
    if (call.method === 'DELETE') {
      store.items = store.items.filter((item) => !call.path.includes(item.id));
      return new Response(null, { status: 204 });
    }
    return problem(404, 'NOT_FOUND');
  });
}

const nav = () => screen.getByRole('navigation', { name: 'Main' });
const waiting = () => screen.findByRole('list', { name: 'Waiting episodes' });

describe('The unread badge (FR-NOTE-003)', () => {
  it('shows the count on the On air link, spoken as "unread", and nothing at zero', async () => {
    const store: Store = { items: [note(1), note(2), note(3)] };
    renderApp({ route: '/', handler: inboxServer(store) });
    const link = await within(await waitForNav()).findByRole('link', { name: 'On air 3 unread' });
    expect(link.getAttribute('href')).toBe('/on-air');
    store.items = [];
    await act(async () => {
      window.dispatchEvent(new Event('focus')); // coming back to the tab asks again
      await Promise.resolve();
    });
    expect(await within(nav()).findByRole('link', { name: 'On air' })).toBeTruthy();
  });

  it('the nav is Home, Shelf and On air', async () => {
    renderApp({ route: '/', handler: inboxServer({ items: [] }) });
    const links = within(await waitForNav()).getAllByRole('link');
    const names = links.map((link) => link.textContent?.trim());
    expect(names).toEqual(expect.arrayContaining(['Home', 'Shelf', 'On air']));
    expect(names).not.toContain('Inbox');
    expect(names).not.toContain('Schedule');
  });

  it('caps the number at 99+', async () => {
    renderApp({
      route: '/',
      handler: inboxServer({ items: [] }, (call) =>
        call.path.endsWith('/inbox/unread-count') ? json(200, { data: { count: 150 } }) : undefined,
      ),
    });
    expect(
      await within(await waitForNav()).findByRole('link', { name: 'On air 99+ unread' }),
    ).toBeTruthy();
  });

  it('keeps the last number when the server cannot be reached', async () => {
    let fail = false;
    const store: Store = { items: [note(1)] };
    renderApp({
      route: '/',
      handler: inboxServer(store, (call) =>
        fail && call.path.endsWith('/inbox/unread-count') ? problem(503, 'DOWN') : undefined,
      ),
    });
    await within(await waitForNav()).findByRole('link', { name: 'On air 1 unread' });
    fail = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(within(nav()).getByRole('link', { name: 'On air 1 unread' })).toBeTruthy();
  });
});

async function waitForNav() {
  await screen.findByRole('navigation', { name: 'Main' });
  return nav();
}

describe('Waiting for you, on the On air page (FR-NOTE-003)', () => {
  it('/inbox goes to /on-air', async () => {
    renderApp({ route: '/inbox', handler: inboxServer({ items: [note(1)] }) });
    expect(await screen.findByRole('heading', { level: 1, name: 'On air' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: /Waiting for you/ })).toBeTruthy();
  });

  it('lists each aired episode with its title, how long ago it aired, and marks read ones', async () => {
    const store: Store = { items: [note(1), note(2, { readAt: '2026-11-20T15:30:00.000Z' })] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    const list = await waiting();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1); // read ones are hidden by default
    expect(
      app.to('/inbox').some((call) => new URLSearchParams(call.search).get('unread') === 'true'),
    ).toBe(true);
    await app.user.click(screen.getByRole('checkbox', { name: 'Show read' }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Waiting episodes' })).getAllByRole('listitem'),
      ).toHaveLength(2);
    });
    const rows = within(screen.getByRole('list', { name: 'Waiting episodes' })).getAllByRole(
      'listitem',
    );
    expect(within(rows[0]!).getByRole('link', { name: 'Show 1' }).getAttribute('href')).toBe(
      `/title/${id(1)}`,
    );
    expect(within(rows[0]!).getByText(/Episode 7 · aired/)).toBeTruthy();
    expect(within(rows[0]!).queryByText('Read')).toBeNull();
    expect(within(rows[1]!).getByText('Read')).toBeTruthy();
    expect(within(rows[1]!).queryByRole('button', { name: /Mark as read/ })).toBeNull();
    const time = rows[0]!.querySelector('time')!;
    expect(time.getAttribute('datetime')).toBe('2026-11-20T14:00:00.000Z');
    expect(time.textContent).toBe('5 d ago');
  });

  it('"Show read" asks the server for everything again, without the unread filter', async () => {
    const store: Store = { items: [note(1, { readAt: '2026-11-20T15:30:00.000Z' })] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    expect(await screen.findByText(/All caught up/)).toBeTruthy();
    await app.user.click(screen.getByRole('checkbox', { name: 'Show read' }));
    await waiting();
    const lists = app.to('/inbox').filter((call) => call.method === 'GET');
    expect(new URLSearchParams(lists.at(-1)?.search).has('unread')).toBe(false);
    expect(new URLSearchParams(lists[0]?.search).get('unread')).toBe('true');
  });

  it('marks one as read at once, updates the badge, and tells a screen reader', async () => {
    const store: Store = { items: [note(1), note(2)] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    await within(await waitForNav()).findByRole('link', { name: 'On air 2 unread' });
    const button = await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' });
    await app.user.click(button);
    expect(within(nav()).getByRole('link', { name: 'On air 1 unread' })).toBeTruthy();
    expect(screen.getByText('Marked episode 7 of Show 1 as read.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark as read: episode 7 of Show 1' })).toBeNull();
    await waitFor(() => {
      expect(
        app.calls.some((call) => call.method === 'POST' && call.path.endsWith(`/${id(101)}/read`)),
      ).toBe(true);
    });
  });

  it('puts it back and says so when the server refuses', async () => {
    const store: Store = { items: [note(1)] };
    const app = renderApp({
      route: '/on-air',
      handler: inboxServer(store, (call) =>
        call.method === 'POST' && call.path.endsWith('/read') ? problem(500, 'BOOM') : undefined,
      ),
    });
    await app.user.click(
      await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/It was not marked as read/);
    expect(
      await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
    ).toBeTruthy();
  });

  it('marks everything as read, and the button only shows when more than one is unread', async () => {
    const store: Store = { items: [note(1), note(2), note(3)] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    await within(await waitForNav()).findByRole('link', { name: 'On air 3 unread' });
    await app.user.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    expect(await screen.findByText('Marked 3 as read.')).toBeTruthy();
    expect(within(nav()).getByRole('link', { name: 'On air' })).toBeTruthy();
    expect(screen.getByText(/All caught up/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
    expect(
      app.calls.some((call) => call.method === 'POST' && call.path.endsWith('/inbox/read-all')),
    ).toBe(true);
  });

  it('has no Mark all as read with a single unread one', async () => {
    renderApp({ route: '/on-air', handler: inboxServer({ items: [note(1)] }) });
    await within(await waitForNav()).findByRole('link', { name: 'On air 1 unread' });
    await waiting();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
  });

  it('deletes one, and puts it back with a message when the server refuses', async () => {
    const store: Store = { items: [note(1), note(2)] };
    let refuse = false;
    const app = renderApp({
      route: '/on-air',
      handler: inboxServer(store, (call) =>
        refuse && call.method === 'DELETE' ? problem(500, 'BOOM') : undefined,
      ),
    });
    await within(await waitForNav()).findByRole('link', { name: 'On air 2 unread' });
    await app.user.click(
      await screen.findByRole('button', { name: 'Remove episode 7 of Show 1 from Waiting' }),
    );
    expect(await screen.findByText('Removed episode 7 of Show 1 from Waiting.')).toBeTruthy();
    expect(within(await waiting()).getAllByRole('listitem')).toHaveLength(1);
    expect(within(nav()).getByRole('link', { name: 'On air 1 unread' })).toBeTruthy();

    refuse = true;
    await app.user.click(
      screen.getByRole('button', { name: 'Remove episode 8 of Show 2 from Waiting' }),
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/It was not removed/);
    expect(
      await screen.findByRole('button', { name: 'Remove episode 8 of Show 2 from Waiting' }),
    ).toBeTruthy();
  });

  it('opening a title marks it read, quietly', async () => {
    const store: Store = { items: [note(1)] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    await app.user.click(await screen.findByRole('link', { name: 'Show 1' }));
    await waitFor(() => {
      expect(app.calls.some((call) => call.method === 'POST' && call.path.endsWith('/read'))).toBe(
        true,
      );
    });
  });

  it('pages with Load more', async () => {
    const pages = [
      { data: [note(1), note(2)], nextCursor: 'next' },
      { data: [note(3)], nextCursor: null },
    ];
    const app = renderApp({
      route: '/on-air',
      handler: signedInHandler({}, (call) => {
        if (call.path.endsWith('/unread-count')) return json(200, { data: { count: 3 } });
        if (call.path.endsWith('/library/schedule')) return json(200, { data: [], onBreak: [] });
        if (call.path.endsWith('/inbox')) {
          return json(
            200,
            new URLSearchParams(call.search).get('cursor') === 'next' ? pages[1] : pages[0],
          );
        }
        return problem(404, 'NOT_FOUND');
      }),
    });
    await waiting();
    await app.user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Waiting episodes' })).getAllByRole('listitem'),
      ).toHaveLength(3);
    });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(new URLSearchParams(app.to('/inbox').at(-1)?.search).get('cursor')).toBe('next');
  });

  it('empty: says all caught up, and points to Settings when alerts are off', async () => {
    renderApp({
      route: '/on-air',
      handler: inboxServer({ items: [] }, undefined, { alertsEnabled: false }),
    });
    expect(await screen.findByText(/All caught up/)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Turn them on in Settings' }).getAttribute('href'),
    ).toBe('/settings');
  });

  it('empty with alerts on has no Settings link', async () => {
    renderApp({ route: '/on-air', handler: inboxServer({ items: [] }) });
    expect(await screen.findByText(/All caught up/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Turn them on in Settings' })).toBeNull();
  });

  it('an error offers Try again', async () => {
    let attempts = 0;
    const app = renderApp({
      route: '/on-air',
      strict: false,
      handler: inboxServer({ items: [note(1)] }, (call) => {
        if (call.method === 'GET' && call.path.endsWith('/inbox')) {
          attempts += 1;
          if (attempts === 1) return problem(403, 'FORBIDDEN');
        }
        return undefined;
      }),
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/\S/);
    await app.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await waiting()).toBeTruthy();
  });

  describe('+1 on an episode that is your next one', () => {
    const slotFor = (n: number, progress: number) => ({
      entryId: id(500 + n),
      title: card(n),
      entryStatus: 'watching',
      episode: n + 6,
      airsAt: '2026-11-20T14:00:00.000Z',
      progress,
      watched: false,
    });
    const logged = (progress: number) =>
      json(200, {
        data: {
          id: id(501),
          title: { ...card(1), coverColor: '#e4a128' },
          status: 'watching',
          progress,
          effectiveTotal: 12,
          totalOverridden: false,
          rating: null,
          isFavorite: false,
          alertsEnabled: null,
          startedAt: '2026-11-01T00:00:00.000Z',
          completedAt: null,
          addedAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
          review: null,
          notes: null,
          runs: [],
        },
        suggestComplete: false,
      });
    const withProgress = (store: Store, schedule: unknown[], reply: () => Response) =>
      inboxServer(
        store,
        (call) => (call.path.endsWith('/progress') ? reply() : undefined),
        {},
        schedule,
      );

    it('shows +1 instead of Mark as read, logs the episode and marks the notice read', async () => {
      const store: Store = { items: [note(1)] };
      const app = renderApp({
        route: '/on-air',
        handler: withProgress(store, [slotFor(1, 6)], () => logged(7)),
      });
      const plus = await screen.findByRole('button', { name: '+1 episode of Show 1' });
      expect(screen.queryByRole('button', { name: /Mark as read/ })).toBeNull();
      await app.user.click(plus);
      await waitFor(() => {
        expect(app.to('/progress').filter((call) => call.method === 'POST')).toHaveLength(1);
      });
      expect(app.to('/progress')[0]?.body).toEqual({ delta: 1 });
      expect(await screen.findByText('Show 1: episode 7 logged.')).toBeTruthy();
      await waitFor(() => {
        expect(
          app.calls.some(
            (call) => call.method === 'POST' && call.path.endsWith(`/${id(101)}/read`),
          ),
        ).toBe(true);
      });
      expect(screen.queryByRole('button', { name: '+1 episode of Show 1' })).toBeNull();
      expect(screen.getByText(/All caught up/)).toBeTruthy();
    });

    it('is not offered when it is not the next episode: Mark as read stays', async () => {
      renderApp({
        route: '/on-air',
        handler: withProgress({ items: [note(1)] }, [slotFor(1, 3)], () => logged(4)),
      });
      expect(
        await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: '+1 episode of Show 1' })).toBeNull();
    });

    it('a failed +1 says so and leaves the notice unread', async () => {
      const app = renderApp({
        route: '/on-air',
        handler: withProgress({ items: [note(1)] }, [slotFor(1, 6)], () => problem(500, 'BOOM')),
      });
      await app.user.click(await screen.findByRole('button', { name: '+1 episode of Show 1' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(/The episode was not logged/);
      expect(await screen.findByRole('button', { name: '+1 episode of Show 1' })).toBeTruthy();
      expect(app.calls.some((call) => call.method === 'POST' && call.path.endsWith('/read'))).toBe(
        false,
      );
    });
  });

  describe('episodes that aired for shows you are Watching, from the schedule', () => {
    // Aired five days ago (the clock is fixed), and you are on episode `progress`.
    const aired = (n: number, progress: number, entryStatus = 'watching') => ({
      entryId: id(500 + n),
      title: card(n),
      entryStatus,
      episode: n + 6,
      airsAt: '2026-11-20T14:00:00.000Z',
      progress,
      watched: progress >= n + 6,
    });

    it('lists an aired, unwatched episode even with no notification for it', async () => {
      renderApp({
        route: '/on-air',
        handler: inboxServer({ items: [] }, () => undefined, {}, [aired(1, 6)]),
      });
      const list = await waiting();
      const row = within(list).getByRole('listitem');
      expect(within(row).getByRole('link', { name: 'Show 1' })).toBeTruthy();
      expect(within(row).getByText(/Episode 7 · aired/)).toBeTruthy();
      expect(within(row).getByRole('button', { name: '+1 episode of Show 1' })).toBeTruthy();
      expect(screen.queryByText(/All caught up/)).toBeNull();
    });

    it('does not list it twice when a notification exists, read or not', async () => {
      const store: Store = { items: [note(1), note(2, { readAt: '2026-11-20T15:30:00.000Z' })] };
      renderApp({
        route: '/on-air',
        handler: inboxServer(store, () => undefined, {}, [aired(1, 6), aired(2, 7)]),
      });
      const list = await waiting();
      await waitFor(() => {
        expect(within(list).getAllByRole('listitem')).toHaveLength(1);
      });
      expect(within(list).getAllByRole('link', { name: 'Show 1' })).toHaveLength(1);
      expect(within(list).queryByRole('link', { name: 'Show 2' })).toBeNull();
    });

    it('leaves out episodes you have watched, shows on other shelves and episodes still to come', async () => {
      renderApp({
        route: '/on-air',
        handler: inboxServer({ items: [] }, () => undefined, {}, [
          aired(1, 7),
          aired(2, 0, 'planned'),
          { ...aired(3, 0), airsAt: '2026-11-26T14:00:00.000Z' },
        ]),
      });
      expect(await screen.findByText(/All caught up/)).toBeTruthy();
    });

    it('"Show read" lists a cleared schedule card, and Restore brings it back', async () => {
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer({ items: [] }, () => undefined, {}, [aired(1, 3)]),
      });
      await app.user.click(
        await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
      );
      expect(await screen.findByText(/All caught up/)).toBeTruthy();
      await app.user.click(screen.getByRole('checkbox', { name: 'Show read' }));
      const row = within(await waiting()).getByRole('listitem');
      expect(within(row).getByText('Read')).toBeTruthy();
      await app.user.click(within(row).getByRole('button', { name: /Restore: episode 7/ }));
      expect(
        await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
      ).toBeTruthy();
    });

    it('Mark all as read clears the schedule cards too', async () => {
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer({ items: [] }, () => undefined, {}, [aired(1, 3), aired(2, 3)]),
      });
      await app.user.click(await screen.findByRole('button', { name: 'Mark all as read' }));
      expect(await screen.findByText(/All caught up/)).toBeTruthy();
    });

    it('Mark as read is saved on the account, so another device sees it cleared too', async () => {
      const store: Store = { items: [] };
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer(store, () => undefined, {}, [aired(1, 3)]),
      });
      await app.user.click(
        await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
      );
      expect(await screen.findByText(/All caught up/)).toBeTruthy();
      const saved = app.calls.find((call) => call.path.endsWith('/inbox/episodes'));
      expect(saved?.body).toEqual({ titleId: id(1), episode: 7 });
      expect(store.items).toHaveLength(1);
      expect(store.items[0]?.readAt).not.toBeNull();
      expect(window.localStorage.getItem('akiba.onair.dismissed')).toBeNull();
    });

    it('a failed save puts the card back with a message', async () => {
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer(
          { items: [] },
          (call) => (call.path.endsWith('/inbox/episodes') ? problem(500, 'BOOM') : undefined),
          {},
          [aired(1, 3)],
        ),
      });
      await app.user.click(
        await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
      );
      expect((await screen.findByRole('alert')).textContent).toMatch(/It was not marked as read/);
      expect(
        await screen.findByRole('button', { name: 'Mark as read: episode 7 of Show 1' }),
      ).toBeTruthy();
    });

    it('moves what an older version kept in this browser to the account, once', async () => {
      window.localStorage.setItem('akiba.onair.dismissed', JSON.stringify([`${id(1)}:7`]));
      const store: Store = { items: [] };
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer(store, () => undefined, {}, [aired(1, 3)]),
      });
      expect(await screen.findByText(/All caught up/)).toBeTruthy();
      expect(
        app.calls.filter((call) => call.path.endsWith('/inbox/episodes')).map((call) => call.body),
      ).toEqual([{ titleId: id(1), episode: 7 }]);
      expect(window.localStorage.getItem('akiba.onair.dismissed')).toBeNull();
    });
  });

  it('focus goes to the heading after Mark all as read, and to the restored card after Restore', async () => {
    const store: Store = { items: [note(1), note(2)] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    await app.user.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { level: 2, name: /Waiting for you/ }),
      );
    });
    await app.user.click(screen.getByRole('checkbox', { name: 'Show read' }));
    await app.user.click(
      await screen.findByRole('button', { name: 'Restore: episode 7 of Show 1' }),
    );
    await waitFor(() => {
      expect(document.activeElement?.closest('li')?.textContent).toMatch(/Show 1/);
    });
    expect(store.items.find((item) => item.title.id === id(1))?.readAt).toBeNull();
  });

  it('a failed Remove keeps the card, says so, and does not announce a removal', async () => {
    const store: Store = { items: [note(1)] };
    const app = renderApp({
      route: '/on-air',
      handler: inboxServer(store, (call) =>
        call.method === 'DELETE' ? problem(500, 'BOOM') : undefined,
      ),
    });
    await app.user.click(
      await screen.findByRole('button', { name: /^Remove episode 7 of Show 1/ }),
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/It was not removed/);
    expect(await screen.findByRole('button', { name: /^Remove episode 7 of Show 1/ })).toBeTruthy();
    expect(screen.queryByText(/^Deleted episode/)).toBeNull();
  });

  describe('Restore all, under Show read', () => {
    const READ = { readAt: '2026-11-20T15:30:00.000Z' };
    const all = () => screen.queryByRole('button', { name: 'Restore all' });
    const showRead = async (app: ReturnType<typeof renderApp>) => {
      await app.user.click(await screen.findByRole('checkbox', { name: 'Show read' }));
    };

    it('is offered only for more than one read card, and only while Show read is on', async () => {
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer({ items: [note(1, READ), note(2)] }),
      });
      await waiting();
      expect(all()).toBeNull();
      await showRead(app);
      await screen.findByRole('button', { name: 'Restore: episode 7 of Show 1' });
      expect(all()).toBeNull();
    });

    it('brings every read card back, says so, and focuses the heading', async () => {
      const store: Store = { items: [note(1, READ), note(2, READ), note(3)] };
      const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
      await showRead(app);
      await app.user.click(await screen.findByRole('button', { name: 'Restore all' }));
      expect(await screen.findByText('Restored 2 episodes.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Restore/ })).toBeNull();
      expect(store.items.every((item) => item.readAt === null)).toBe(true);
      expect(within(nav()).getByRole('link', { name: 'On air 3 unread' })).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { level: 2, name: /Waiting for you/ }),
      );
    });

    it('includes read cards on pages not loaded yet', async () => {
      const store: Store = { items: [note(1, READ), note(2, READ), note(3, READ)] };
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer(store, (call) => {
          if (call.method !== 'GET' || !call.path.endsWith('/inbox')) return undefined;
          const query = new URLSearchParams(call.search);
          if (query.get('unread') === 'true') return undefined;
          return query.get('cursor') === 'next'
            ? json(200, { data: store.items.slice(2), nextCursor: null })
            : json(200, { data: store.items.slice(0, 2), nextCursor: 'next' });
        }),
      });
      await showRead(app);
      await app.user.click(await screen.findByRole('button', { name: 'Restore all' }));
      expect(await screen.findByText('Restored 3 episodes.')).toBeTruthy();
      expect(store.items.every((item) => item.readAt === null)).toBe(true);
    });

    it('puts the refused ones back and says how many', async () => {
      const store: Store = { items: [note(1, READ), note(2, READ), note(3, READ)] };
      const app = renderApp({
        route: '/on-air',
        handler: inboxServer(store, (call) =>
          call.path.endsWith(`/${id(102)}/unread`) ? problem(500, 'BOOM') : undefined,
        ),
      });
      await showRead(app);
      await app.user.click(await screen.findByRole('button', { name: 'Restore all' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(/1 episode was not restored/);
      expect(screen.getByRole('button', { name: 'Restore: episode 8 of Show 2' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Restore: episode 7 of Show 1' })).toBeNull();
      await waitFor(() => {
        expect(within(nav()).getByRole('link', { name: 'On air 2 unread' })).toBeTruthy();
      });
    });
  });

  it('moves focus to the next card after Mark as read, and to the heading after the last', async () => {
    const store: Store = { items: [note(1), note(2)] };
    const app = renderApp({ route: '/on-air', handler: inboxServer(store) });
    await app.user.click(await screen.findByRole('button', { name: /^Mark as read: episode 7/ }));
    await waitFor(() => {
      expect(document.activeElement?.closest('li')?.textContent).toMatch(/Show 2/);
    });
    await app.user.click(screen.getByRole('button', { name: /^Remove episode 8/ }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { level: 2, name: /Waiting for you/ }),
      );
    });
  });

  it('is free of automatically detectable accessibility problems', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: inboxServer({ items: [note(1), note(2, { readAt: '2026-11-20T15:30:00.000Z' })] }),
    });
    await waiting();
    await within(await waitForNav()).findByRole('link', { name: 'On air 1 unread' });
    expect(await violations(app.container)).toEqual([]);
  });
});

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * T18: Library, Home ("Continue watching" +1), and the shelf panel on the title page.
 * FR-LIB-001…007, FR-TRK-001…005, FR-REM-001…005; doc 08 key flows 1–4, §5 states, §6 accessibility.
 */

const ENTRY = '11111111-1111-4111-8111-111111111111';
const TITLE = '00000000-0000-4000-8000-000000000001';

const card = (n: number, extra: Record<string, unknown> = {}) => ({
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
  libraryEntryId: `00000000-aaaa-4000-8000-${String(n).padStart(12, '0')}`,
  ...extra,
});

const entry = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-aaaa-4000-8000-${String(n).padStart(12, '0')}`,
  title: card(n),
  status: 'watching',
  progress: 3,
  effectiveTotal: 12,
  totalOverridden: false,
  rating: null,
  isFavorite: false,
  alertsEnabled: null,
  startedAt: '2026-11-01T00:00:00.000Z',
  completedAt: null,
  addedAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
  ...extra,
});

const detail = (n: number, extra: Record<string, unknown> = {}) => ({
  ...entry(n),
  review: null,
  notes: null,
  runs: [
    {
      id: '33333333-3333-4333-8333-333333333331',
      runNumber: 1,
      startedAt: '2026-11-01T00:00:00.000Z',
      finishedAt: null,
      rating: null,
      progressAtEnd: null,
    },
  ],
  ...extra,
});

const list = (entries: unknown[]) => json(200, { data: entries, nextCursor: null });
const query = (call: Call) => new URLSearchParams(call.search);
const server = (routes: (call: Call) => Response | undefined) =>
  signedInHandler({}, (call) => routes(call) ?? problem(404, 'NOT_FOUND'));

describe('Home: continue watching (doc 08 key flow 1)', () => {
  /** The Watched number on the big ticket. */
  const watched = (name = 'Show 1') =>
    screen.getByRole('spinbutton', { name: `Episodes watched of ${name}` });

  it('shows the show being watched on the big ticket with its count and a +1, the rest as small tickets', async () => {
    renderApp({
      route: '/',
      handler: server((call) =>
        call.path.endsWith('/library') ? list([entry(1), entry(2, { progress: 11 })]) : undefined,
      ),
    });
    expect(await screen.findByRole('heading', { name: /Continue watching/ })).toBeTruthy();
    const ticket = await screen.findByRole('article', { name: 'Now showing: Show 1' });
    expect(watched().ariaValueNow).toBe('3');
    expect(within(ticket).getByRole('button', { name: '+1 episode of Show 1' })).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Now showing' })).getAllByRole('listitem'),
    ).toHaveLength(2);
  });

  it('+1 changes the count at once, then the server confirms', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = renderApp({
      route: '/',
      handler: async (call) => {
        if (call.path.endsWith('/auth/refresh'))
          return json(200, { accessToken: 'a', tokenType: 'Bearer', expiresIn: 900 });
        if (call.path.endsWith('/me')) return json(200, (await import('./test/render')).USER);
        if (call.path.endsWith('/library')) return list([entry(1)]);
        if (call.path.endsWith('/progress')) {
          await gate;
          return json(200, { data: detail(1, { progress: 4 }), suggestComplete: false });
        }
        return problem(404, 'NOT_FOUND');
      },
    });
    await app.user.click(await screen.findByRole('button', { name: '+1 episode of Show 1' }));
    // Optimistic: the number moved before the server answered.
    expect(watched().ariaValueNow).toBe('4');
    release();
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ delta: 1 });
    expect(watched().ariaValueNow).toBe('4');
  });

  it('puts the count back and says why when the server refuses', async () => {
    const app = renderApp({
      route: '/',
      handler: server((call) => {
        if (call.path.endsWith('/library')) return list([entry(1)]);
        if (call.path.endsWith('/progress')) return problem(500, 'INTERNAL_ERROR');
        return undefined;
      }),
    });
    await app.user.click(await screen.findByRole('button', { name: '+1 episode of Show 1' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Something went wrong on our side/,
    );
    expect(watched().ariaValueNow).toBe('3');
  });

  it('the final episode marks the show completed without asking, and +1 goes away', async () => {
    const app = renderApp({
      route: '/',
      handler: server((call) => {
        if (call.path.endsWith('/library')) return list([entry(1, { progress: 11 })]);
        if (call.path.endsWith('/progress'))
          return json(200, { data: detail(1, { progress: 12 }), suggestComplete: true });
        if (call.method === 'PATCH')
          return json(200, detail(1, { progress: 12, status: 'completed' }));
        return undefined;
      }),
    });
    await app.user.click(await screen.findByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '+1 episode of Show 1' })).toBeNull();
    });
    expect(app.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      status: 'completed',
    });
    expect(screen.queryByText(/Mark completed\?/)).toBeNull();
    expect(screen.queryByText(/You finished/)).toBeNull();
  });

  describe('changing the count where it stands (catching up without pressing +1 a thousand times)', () => {
    const serving = (shows: unknown[], onProgress?: (call: Call) => Response) =>
      server((call) => {
        if (call.path.endsWith('/library')) return list(shows);
        if (call.path.endsWith('/progress') && onProgress !== undefined) return onProgress(call);
        return undefined;
      });
    const typeIn = async (app: ReturnType<typeof renderApp>, text: string) => {
      const dial = await screen.findByRole('spinbutton', { name: 'Episodes watched of Show 1' });
      await app.user.click(dial);
      const field = within(dial).getByRole<HTMLInputElement>('textbox');
      await app.user.clear(field);
      await app.user.type(field, text);
      return field;
    };

    it('Escape puts the number back without asking the server', async () => {
      const app = renderApp({ route: '/', handler: serving([entry(1)]) });
      await typeIn(app, '9{Escape}');
      expect(watched().ariaValueNow).toBe('3');
      expect(app.to('/progress')).toHaveLength(0);
      // Focus returns on the next animation frame, so wait for it.
      await waitFor(() => {
        expect(document.activeElement).toBe(watched());
      });
    });

    it('only digits go in the box', async () => {
      const app = renderApp({ route: '/', handler: serving([entry(1)]) });
      const field = await typeIn(app, 'D1x0');
      expect(field.value).toBe('10');
    });

    it('explains a number past the total and does not save it', async () => {
      const app = renderApp({ route: '/', handler: serving([entry(1)]) });
      await typeIn(app, '13{Enter}');
      expect((await screen.findByRole('alert')).textContent).toBe('This show has 12 episodes.');
      expect(app.to('/progress')).toHaveLength(0);
      expect(watched().ariaValueNow).toBe('3');
    });

    it('a running season goes to what has aired when you type past it, and says so', async () => {
      const running = entry(1, { progress: 7, effectiveTotal: 12, episodesAired: 8 });
      const app = renderApp({
        route: '/',
        handler: serving([running], () =>
          json(200, {
            data: detail(1, { progress: 8, effectiveTotal: 12, episodesAired: 8 }),
            suggestComplete: false,
          }),
        ),
      });
      await typeIn(app, '10{Enter}');
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Only 8 episodes have aired so far. Watched is now 8.',
      );
      expect(app.to('/progress')[0]?.body).toEqual({ set: 8 });
      // The arrow keys stop at what has aired, too.
      watched().focus();
      await app.user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
      expect(watched().ariaValueNow).toBe('8');
    });

    it('a running season stops +1 at what has aired', async () => {
      const running = entry(1, { progress: 8, effectiveTotal: 12, episodesAired: 8 });
      renderApp({ route: '/', handler: serving([running]) });
      await screen.findByRole('article', { name: 'Now showing: Show 1' });
      expect(screen.queryByRole('button', { name: '+1 episode of Show 1' })).toBeNull();
      expect(screen.getByText('Caught up')).toBeTruthy();
    });

    it('a running show with no total can be set straight to the latest aired episode', async () => {
      const running = entry(1, { progress: 21, effectiveTotal: null, episodesAired: 1180 });
      const app = renderApp({
        route: '/',
        handler: serving([running], () =>
          json(200, {
            data: detail(1, { progress: 1180, effectiveTotal: null, episodesAired: 1180 }),
            suggestComplete: false,
          }),
        ),
      });
      await typeIn(app, '1180{Enter}');
      await waitFor(() => {
        expect(app.to('/progress')).toHaveLength(1);
      });
      expect(app.to('/progress')[0]?.body).toEqual({ set: 1180 });
      // Caught up: nothing to add with +1 until the next episode airs.
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: '+1 episode of Show 1' })).toBeNull();
      });
    });

    it('puts the number back and says why when the server refuses', async () => {
      const app = renderApp({
        route: '/',
        handler: serving([entry(1)], () => problem(500, 'INTERNAL_ERROR')),
      });
      await typeIn(app, '8{Enter}');
      expect((await screen.findByRole('alert')).textContent).toMatch(
        /Something went wrong on our side/,
      );
      await waitFor(() => {
        expect(watched().ariaValueNow).toBe('3');
      });
    });

    it('stays open once the title is completed, so a mis-tap can be lowered', async () => {
      renderApp({
        route: '/',
        handler: serving([entry(1, { status: 'completed', progress: 12 })]),
      });
      await screen.findByRole('article', { name: 'Now showing: Show 1' });
      expect(watched().getAttribute('aria-disabled')).toBeNull();
      expect(screen.getByText('COMPLETE')).toBeTruthy();
    });
  });

  it('says what to do when nothing is in progress', async () => {
    renderApp({
      route: '/',
      handler: server((call) => (call.path.endsWith('/library') ? list([]) : undefined)),
    });
    expect(await screen.findByText(/Nothing in progress/)).toBeTruthy();
  });
});

describe('the title language applies from the first paint', () => {
  const named = (language: 'romaji' | 'english' | 'native') => {
    const names = {
      titleRomaji: 'Shingeki no Kyojin',
      titleEnglish: 'Attack on Titan',
      titleNative: '進撃の巨人',
    };
    const shown = {
      romaji: names.titleRomaji,
      english: names.titleEnglish,
      native: names.titleNative,
    };
    return {
      language,
      shown: shown[language],
      handler: signedInHandler({ titleLanguage: language }, (call) =>
        call.path.endsWith('/library')
          ? list([entry(1, { title: card(1, names) })])
          : problem(404, 'NOT_FOUND'),
      ),
    };
  };

  it.each(['romaji', 'english', 'native'] as const)(
    'names a show in %s on a page that loads with the account',
    async (language) => {
      const { shown, handler } = named(language);
      renderApp({ route: '/', handler });
      expect(await screen.findByRole('link', { name: shown })).toBeTruthy();
    },
  );
});

describe('Shelf: my shelf (FR-LIB-003…005)', () => {
  const COUNTS_SHELF = {
    watching: 2,
    completed: 1,
    planned: 1,
    on_hold: 0,
    dropped: 0,
    favorites: 1,
  };
  const byStatus: Record<string, unknown[]> = {
    watching: [entry(1), entry(2, { progress: 11 })],
    completed: [entry(3, { status: 'completed', progress: 12, rating: 9 })],
    planned: [entry(4, { status: 'planned', progress: 0 })],
  };
  const shelfServer = (
    counts: Record<string, number> = COUNTS_SHELF,
    extra: (call: Call) => Response | undefined = () => undefined,
  ) =>
    server((call) => {
      const other = extra(call);
      if (other !== undefined) return other;
      if (call.path.endsWith('/genres')) return json(200, { data: ['Action', 'Comedy'] });
      if (call.path.endsWith('/library/counts')) return json(200, { data: counts });
      if (call.path.endsWith('/library/favorites')) return list([entry(1)]);
      if (call.path.endsWith('/library'))
        return list(byStatus[query(call).get('status') ?? ''] ?? []);
      return undefined;
    });
  const aisle = (name: string) => within(screen.getByRole('list', { name }));
  const listCalls = (app: { to: (path: string) => readonly Call[] }) =>
    app.to('/library').filter((call) => !call.path.endsWith('/counts'));

  it('shows one shelf per status with the shows as tapes; quiet shelves stay hidden', async () => {
    renderApp({ route: '/shelf', handler: shelfServer() });
    expect(await screen.findByRole('heading', { name: 'Now watching' })).toBeTruthy();
    for (const name of ['Up next', 'Seen it all', 'Favourites']) {
      expect(await screen.findByRole('heading', { name })).toBeTruthy();
    }
    expect(screen.queryByRole('heading', { name: 'On hold' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Left behind' })).toBeNull();
    expect(await screen.findByRole('list', { name: 'Now watching' })).toBeTruthy();
    expect(aisle('Now watching').getAllByRole('listitem')).toHaveLength(2);
    expect(
      aisle('Now watching')
        .getByRole('link', { name: 'Show 1, Watching, 3 of 12 watched' })
        .getAttribute('href'),
    ).toBe(`/title/${card(1).id}`);
    expect(
      aisle('Seen it all').getByRole('link', { name: /^Show 3, Completed.*rated 9$/ }),
    ).toBeTruthy();
    // No total beside the tab's name, and the count sits in the eyebrow, not in the heading.
    expect(screen.getByRole('tab', { name: 'My shelf' }).textContent).toBe('My shelf');
    expect(document.querySelector('.aisle__sign h2')?.textContent).not.toMatch(/\d/);
    expect(document.querySelector('.aisle__eyebrow')?.textContent).toMatch(/^視聴中 · 2/);
    expect(screen.getByRole('tab', { name: 'Find more' })).toBeTruthy();
  });

  it('+1 on a tape says the new count aloud and flashes it on the tape', async () => {
    renderApp({
      route: '/shelf',
      handler: shelfServer(COUNTS_SHELF, (call) =>
        call.path.endsWith('/progress')
          ? json(200, { data: detail(1, { progress: 4 }), suggestComplete: false })
          : undefined,
      ),
    });
    fireEvent.click(await screen.findByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(
        screen
          .getAllByRole('status')
          .some((node) => node.textContent === 'Show 1, 4 of 12 watched'),
      ).toBe(true);
    });
    expect(screen.getByText('4 of 12')).toBeTruthy();
  });

  it('each shelf asks for its own status, and favourites use their own list', async () => {
    const app = renderApp({ route: '/shelf', handler: shelfServer() });
    await screen.findByRole('list', { name: 'Favourites' });
    await screen.findByRole('list', { name: 'Seen it all' });
    const statuses = listCalls(app).map((call) => query(call).get('status'));
    expect(statuses).toEqual(expect.arrayContaining(['watching', 'planned', 'completed']));
    expect(app.to('/library/favorites').length).toBeGreaterThan(0);
    expect(query(app.to('/library/favorites')[0]!).get('limit')).toBe('24');
  });

  it('the filters in the address go to every shelf, and Clear filters drops them', async () => {
    const app = renderApp({
      route: '/shelf?genre=Comedy&format=tv&sort=rating',
      handler: shelfServer(),
    });
    await screen.findByRole('list', { name: 'Seen it all' });
    for (const call of [...listCalls(app), ...app.to('/library/favorites')]) {
      const asked = query(call);
      expect(asked.get('genre')).toBe('Comedy');
      expect(asked.get('format')).toBe('tv');
      expect(asked.get('sort')).toBe('rating');
    }
    await app.user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      const last = query(listCalls(app).at(-1)!);
      expect(last.get('genre')).toBeNull();
      expect(last.get('format')).toBeNull();
    });
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('choosing a genre, a format and a sort asks every shelf again with them', async () => {
    const app = renderApp({ route: '/shelf', handler: shelfServer() });
    await screen.findByRole('list', { name: 'Seen it all' });
    await app.user.click(screen.getByRole('combobox', { name: 'Genre' }));
    await app.user.click(await screen.findByRole('option', { name: 'Comedy' }));
    await app.user.click(screen.getByRole('combobox', { name: 'Format' }));
    await app.user.click(screen.getByRole('option', { name: 'Movie' }));
    await app.user.click(screen.getByRole('combobox', { name: 'Sort by' }));
    await app.user.click(screen.getByRole('option', { name: 'Your rating' }));
    await waitFor(() => {
      const last = query(listCalls(app).at(-1)!);
      expect(last.get('genre')).toBe('Comedy');
      expect(last.get('format')).toBe('movie');
      expect(last.get('sort')).toBe('rating');
    });
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy();
  });

  it('+1 on a watched show adds one episode', async () => {
    const app = renderApp({
      route: '/shelf',
      handler: shelfServer({ ...COUNTS_SHELF, favorites: 0 }, (call) =>
        call.path.endsWith('/progress')
          ? json(200, { data: detail(1, { progress: 4 }), suggestComplete: false })
          : undefined,
      ),
    });
    await screen.findByRole('list', { name: 'Now watching' });
    await app.user.click(
      within(await screen.findByRole('list', { name: 'Now watching' })).getByRole('button', {
        name: '+1 episode of Show 1',
      }),
    );
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ delta: 1 });
    expect(
      await screen.findByRole('link', { name: 'Show 1, Watching, 4 of 12 watched' }),
    ).toBeTruthy();
  });

  it('the final episode completes the show without asking and says so', async () => {
    const app = renderApp({
      route: '/shelf',
      handler: shelfServer({ ...COUNTS_SHELF, favorites: 0 }, (call) => {
        if (call.path.endsWith('/progress'))
          return json(200, { data: detail(2, { progress: 12 }), suggestComplete: true });
        if (call.method === 'PATCH')
          return json(200, { data: detail(2, { progress: 12, status: 'completed' }) });
        return undefined;
      }),
    });
    await app.user.click(await screen.findByRole('button', { name: '+1 episode of Show 2' }));
    await waitFor(() => {
      expect(app.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        status: 'completed',
      });
    });
    expect(await screen.findByText('Show 2 finished and marked completed.')).toBeTruthy();
    expect(screen.queryByText(/Mark completed\?/)).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '+1 episode of Show 2' })).toBeNull();
    });
  });

  it('a shelf with more shows has a More button that asks for the next page', async () => {
    const app = renderApp({
      route: '/shelf',
      handler: shelfServer({ ...COUNTS_SHELF, favorites: 0 }, (call) => {
        if (
          call.path.endsWith('/library') &&
          query(call).get('status') === 'watching' &&
          query(call).get('cursor') === null
        )
          return json(200, { data: [entry(1)], nextCursor: 'page-2' });
        if (
          call.path.endsWith('/library') &&
          query(call).get('status') === 'watching' &&
          query(call).get('cursor') === 'page-2'
        )
          return list([entry(5)]);
        return undefined;
      }),
    });
    await app.user.click(
      within(await screen.findByRole('list', { name: 'Now watching' })).getByRole('button', {
        name: 'More',
      }),
    );
    expect(await screen.findByRole('link', { name: /^Show 5, Watching/ })).toBeTruthy();
    expect(aisle('Now watching').getAllByRole('listitem')).toHaveLength(2);
    expect(aisle('Now watching').queryByRole('button', { name: 'More' })).toBeNull();
  });

  it('a shelf that fails says so and has its own Try again', async () => {
    let fail = true;
    const app = renderApp({
      route: '/shelf',
      handler: shelfServer({ ...COUNTS_SHELF, favorites: 0 }, (call) => {
        if (fail && call.path.endsWith('/library') && query(call).get('status') === 'completed')
          return problem(500, 'INTERNAL_ERROR');
        return undefined;
      }),
    });
    expect((await screen.findByText(/Something went wrong on our side/)).textContent).toBeTruthy();
    // The other shelves are fine.
    expect(await screen.findByRole('list', { name: 'Now watching' })).toBeTruthy();
    fail = false;
    await app.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Seen it all' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('an empty shelf says so, and with filters it says to change them', async () => {
    renderApp({
      route: '/shelf',
      handler: shelfServer({ ...COUNTS_SHELF, favorites: 0 }, (call) =>
        call.path.endsWith('/library') && query(call).get('status') === 'planned'
          ? list([])
          : undefined,
      ),
    });
    expect(await screen.findByText('Nothing planned yet.')).toBeTruthy();
    cleanup();
    renderApp({
      route: '/shelf?genre=Comedy',
      handler: shelfServer({ ...COUNTS_SHELF, favorites: 0 }, (call) =>
        call.path.endsWith('/library') && query(call).get('status') === 'planned'
          ? list([])
          : undefined,
      ),
    });
    expect(await screen.findByText('Nothing here with these filters.')).toBeTruthy();
  });

  it('empty shelf: one sentence and one action that opens Find more', async () => {
    renderApp({
      route: '/shelf',
      handler: shelfServer({
        watching: 0,
        completed: 0,
        planned: 0,
        on_hold: 0,
        dropped: 0,
        favorites: 0,
      }),
    });
    expect(await screen.findByText('Your shelf is empty.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Find something to watch' }).getAttribute('href')).toBe(
      '/shelf?lens=find',
    );
    expect(screen.queryByRole('heading', { name: 'Now watching' })).toBeNull();
  });

  it('the old /library address opens the shelf and drops the old tab', async () => {
    const app = renderApp({ route: '/library?tab=completed', handler: shelfServer() });
    expect(await screen.findByRole('heading', { name: 'Shelf', level: 1 })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Seen it all' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^My shelf/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(listCalls(app).every((call) => query(call).get('tab') === null)).toBe(true);
  });

  it('is free of automatically detectable accessibility problems', async () => {
    const app = renderApp({ route: '/shelf', handler: shelfServer() });
    await screen.findByRole('list', { name: 'Seen it all' });
    await screen.findByRole('list', { name: 'Favourites' });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('The shelf panel on a title page (doc 08 key flows 2–4)', () => {
  const titlePage = (
    libraryEntryId: string | null,
    extra: (call: Call) => Response | undefined = () => undefined,
  ) =>
    server((call) => {
      if (call.path.endsWith('/relations'))
        return json(200, { data: [], meta: { stale: false, source: 'cache' } });
      if (call.path.endsWith(`/titles/${TITLE}`)) {
        return json(200, {
          data: {
            ...card(1, {
              libraryEntryId,
              libraryStatus: libraryEntryId === null ? null : 'watching',
            }),
            synopsis: null,
            bannerUrl: null,
            durationMin: 24,
            startDate: null,
            endDate: null,
            popularity: 1,
            synonyms: [],
            genres: [],
            studios: [],
            nextAiring: null,
            franchiseId: null,
            streamingLinks: [{ site: 'Netflix', url: 'https://www.netflix.com/title/1' }],
          },
          meta: { stale: false, source: 'cache' },
        });
      }
      return extra(call);
    });

  it('adds the title with the chosen status', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: titlePage(null, (call) =>
        call.method === 'POST' && call.path.endsWith('/library')
          ? json(201, { data: detail(1) })
          : undefined,
      ),
    });
    await screen.findByRole('heading', { name: 'Add to your shelf' });
    await app.user.selectOptions(screen.getByLabelText('Status'), 'watching');
    await app.user.click(screen.getByRole('button', { name: 'Add to shelf' }));
    expect(await screen.findByRole('heading', { name: 'On your shelf' })).toBeTruthy();
    expect(
      app.calls.find((call) => call.method === 'POST' && call.path.endsWith('/library'))?.body,
    ).toEqual({ titleId: TITLE, status: 'watching' });
  });

  /** Alerts, episode count, review, viewings and Remove are folded under "More". */
  const openMore = async (app: ReturnType<typeof renderApp>) => {
    await app.user.click(await screen.findByRole('button', { name: /^More/ }));
  };

  const shelf = (
    overrides: Record<string, unknown> = {},
    extra: (call: Call) => Response | undefined = () => undefined,
  ) =>
    titlePage(ENTRY, (call) => {
      if (call.path.endsWith(`/library/${ENTRY}`) && call.method === 'GET')
        return json(200, { data: detail(1, overrides) });
      return extra(call);
    });

  it('rates, marks a favorite and saves a review', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) =>
        call.method === 'PATCH'
          ? json(200, { data: detail(1, call.body as Record<string, unknown>) })
          : undefined,
      ),
    });
    await screen.findByRole('heading', { name: 'On your shelf' });
    fireEvent.change(screen.getByRole('slider', { name: 'Your rating' }), {
      target: { value: '8' },
    });
    await waitFor(() => {
      expect(app.calls.find((call) => call.method === 'PATCH')?.body).toEqual({ rating: 8 });
    });
    await app.user.click(screen.getByLabelText('Favorite'));
    await openMore(app);
    await app.user.type(screen.getByLabelText('Your review (private)'), 'Lovely');
    await app.user.click(screen.getByRole('button', { name: 'Save review' }));
    await waitFor(() => {
      expect(
        app.calls.filter((call) => call.method === 'PATCH').map((call) => call.body),
      ).toContainEqual({ review: 'Lovely' });
    });
  });

  describe('the rating control (a slider, no dropdown)', () => {
    const patches = (app: { calls: readonly Call[] }) =>
      app.calls.filter((call) => call.method === 'PATCH').map((call) => call.body);
    const open = (patch?: (call: Call) => Response) =>
      renderApp({
        route: `/title/${TITLE}`,
        handler: shelf({ rating: 6 }, (call) =>
          call.method === 'PATCH'
            ? (patch?.(call) ??
              json(200, { data: detail(1, call.body as Record<string, unknown>) }))
            : undefined,
        ),
      });
    const slider = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Your rating' });
    const shown = () => document.querySelector('.rating__value')?.textContent;
    const slide = (n: number) => fireEvent.change(slider(), { target: { value: String(n) } });

    it('is a 0 to 10 slider showing the current rating', async () => {
      open();
      await screen.findByRole('heading', { name: 'On your shelf' });
      expect([slider().min, slider().max, slider().value]).toEqual(['0', '10', '6']);
      expect(slider().getAttribute('aria-valuetext')).toBe('6 out of 10');
      expect(shown()).toBe('6 / 10');
    });

    it('saves where the thumb is let go', async () => {
      const app = open();
      await screen.findByRole('heading', { name: 'On your shelf' });
      slide(9);
      await waitFor(() => {
        expect(patches(app)).toEqual([{ rating: 9 }]);
      });
      expect(shown()).toBe('9 / 10');
    });

    it('takes the rating away at zero', async () => {
      const app = open();
      await screen.findByRole('heading', { name: 'On your shelf' });
      slide(0);
      await waitFor(() => {
        expect(patches(app)).toEqual([{ rating: null }]);
      });
      expect(shown()).toBe('Not rated');
    });

    it('goes back to the saved rating and says so when the save is refused', async () => {
      const app = open(() => problem(409, 'CONFLICT'));
      await screen.findByRole('heading', { name: 'On your shelf' });
      slide(9);
      expect(await screen.findByRole('alert')).toBeTruthy();
      await waitFor(() => {
        expect(slider().value).toBe('6');
      });
      expect(shown()).toBe('6 / 10');
      expect(patches(app)).toHaveLength(1);
    });

    it('is free of automatically detectable accessibility problems', async () => {
      const app = open();
      await screen.findByRole('heading', { name: 'On your shelf' });
      expect(await violations(app.container)).toEqual([]);
    });
  });

  it('lets the reader turn episode alerts on or off for one title, or follow the account (FR-NOTE-004)', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) =>
        call.method === 'PATCH'
          ? json(200, { data: detail(1, call.body as Record<string, unknown>) })
          : undefined,
      ),
    });
    await openMore(app);
    const select = screen.getByLabelText('Episode alerts for this title');
    expect((select as HTMLSelectElement).value).toBe(''); // follows the account
    await app.user.selectOptions(select, 'Off');
    await waitFor(() => {
      expect(app.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        alertsEnabled: false,
      });
    });
    await app.user.selectOptions(screen.getByLabelText('Episode alerts for this title'), 'On');
    await app.user.selectOptions(
      screen.getByLabelText('Episode alerts for this title'),
      'Follow my account setting',
    );
    await waitFor(() => {
      expect(app.calls.filter((call) => call.method === 'PATCH').map((call) => call.body)).toEqual([
        { alertsEnabled: false },
        { alertsEnabled: true },
        { alertsEnabled: null },
      ]);
    });
  });

  it('offers no alert setting for a title that is not being watched', async () => {
    renderApp({ route: `/title/${TITLE}`, handler: shelf({ status: 'completed' }) });
    await screen.findByRole('heading', { name: 'On your shelf' });
    expect(screen.queryByLabelText('Episode alerts for this title')).toBeNull();
  });

  it('edits the episode count, shows it as Edited, and resets it', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) => {
        if (call.method === 'PUT')
          return json(200, { data: detail(1, { effectiveTotal: 24, totalOverridden: true }) });
        if (call.method === 'DELETE') return json(200, { data: detail(1) });
        return undefined;
      }),
    });
    await openMore(app);
    await app.user.click(screen.getByRole('button', { name: 'Edit episode count' }));
    const field = screen.getByLabelText('Number of episodes');
    await app.user.clear(field);
    await app.user.type(field, '24');
    await app.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Edited')).toBeTruthy();
    expect(app.calls.find((call) => call.method === 'PUT')?.body).toEqual({ total: 24 });
    await app.user.click(screen.getByRole('button', { name: /^Reset to/ }));
    await waitFor(() => {
      expect(screen.queryByText('Edited')).toBeNull();
    });
  });

  it('says what is wrong with an episode count, and keeps focus where the user was', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({ progress: 5 }, (call) =>
        call.method === 'PUT'
          ? json(200, {
              data: detail(1, { progress: 5, effectiveTotal: 24, totalOverridden: true }),
            })
          : undefined,
      ),
    });
    await openMore(app);
    await app.user.click(screen.getByRole('button', { name: 'Edit episode count' }));
    const field = screen.getByLabelText('Number of episodes');
    expect(document.activeElement).toBe(field); // focus moves into the editor
    const save = screen.getByRole('button', { name: 'Save' });
    for (const [typed, message] of [
      ['', /whole number of episodes, 1 or more/],
      ['3.5', /whole number of episodes, 1 or more/],
      ['-3', /whole number of episodes, 1 or more/],
      ['3', /watched 5 episodes/],
    ] as const) {
      await app.user.clear(field);
      if (typed !== '') await app.user.type(field, typed);
      await app.user.click(save);
      expect(await screen.findByText(message)).toBeTruthy();
    }
    expect(app.calls.some((call) => call.method === 'PUT')).toBe(false);
    await app.user.clear(field);
    await app.user.type(field, '24');
    await app.user.click(save);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Edit episode count' }),
      );
    });
  });

  it('Escape closes the episode count editor and puts focus back', async () => {
    const app = renderApp({ route: `/title/${TITLE}`, handler: shelf({}) });
    await openMore(app);
    await app.user.click(screen.getByRole('button', { name: 'Edit episode count' }));
    await app.user.keyboard('{Escape}');
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Edit episode count' }),
      );
    });
    expect(screen.queryByLabelText('Number of episodes')).toBeNull();
  });

  it('refuses 3.5 and -3 in the progress box with the whole-number message', async () => {
    const app = renderApp({ route: `/title/${TITLE}`, handler: shelf({ progress: 2 }) });
    await app.user.click(
      await screen.findByRole('button', { name: /change the episode you are up to/ }),
    );
    const box = await screen.findByLabelText(/Type the episode|Or type it/);
    for (const typed of ['3.5', '-3']) {
      await app.user.clear(box);
      await app.user.type(box, typed);
      await app.user.click(screen.getByRole('button', { name: 'Go' }));
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Enter a whole number, 0 or more.',
      );
    }
    expect(app.calls.some((call) => call.path.endsWith('/progress'))).toBe(false);
  });

  it('a quick double click on Favorite ends on the last click, saved in order', async () => {
    const sent: unknown[] = [];
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) => {
        if (call.method !== 'PATCH') return undefined;
        sent.push(call.body);
        return json(200, { data: detail(1, call.body as Record<string, unknown>) });
      }),
    });
    const heart = await screen.findByLabelText('Favorite');
    await app.user.dblClick(heart);
    await waitFor(() => {
      expect(sent).toEqual([{ isFavorite: true }, { isFavorite: false }]);
    });
    expect(screen.getByLabelText<HTMLInputElement>('Favorite').checked).toBe(false);
  });

  it('an airing show that is caught up says so, so 11 / 11 does not read as finished', async () => {
    renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({ progress: 11, effectiveTotal: 12, episodesAired: 11 }),
    });
    expect(await screen.findByText(/Up to date with what has aired/)).toBeTruthy();
    expect(screen.getByTestId('episode-count').textContent).toMatch(/11\s*\/\s*11\s*aired/);
  });

  it('confirms a saved review', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) =>
        call.method === 'PATCH'
          ? json(200, { data: detail(1, call.body as Record<string, unknown>) })
          : undefined,
      ),
    });
    await openMore(app);
    await app.user.type(screen.getByLabelText('Your review (private)'), 'Lovely');
    await app.user.click(screen.getByRole('button', { name: 'Save review' }));
    expect(await screen.findByText('Review saved.')).toBeTruthy();
    await app.user.type(screen.getByLabelText('Your review (private)'), '!');
    expect(screen.queryByText('Review saved.')).toBeNull();
  });

  it('the header button offers to watch again once the title is Completed', async () => {
    renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({ status: 'completed', progress: 12 }),
    });
    await screen.findByRole('heading', { name: 'On your shelf' });
    expect(await screen.findByRole('link', { name: /^Watch again on Netflix/ })).toBeTruthy();
  });

  it('a completed title offers Rewatch, and the new run appears in the viewings', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf(
        {
          status: 'completed',
          progress: 12,
          runs: [
            {
              id: '33333333-3333-4333-8333-333333333331',
              runNumber: 1,
              startedAt: '2026-11-01T00:00:00.000Z',
              finishedAt: '2026-11-05T00:00:00.000Z',
              rating: 8,
              progressAtEnd: 12,
            },
          ],
        },
        (call) =>
          call.method === 'POST' && call.path.endsWith('/runs')
            ? json(201, {
                data: detail(1, {
                  progress: 0,
                  runs: [
                    {
                      id: '33333333-3333-4333-8333-333333333331',
                      runNumber: 1,
                      startedAt: '2026-11-01T00:00:00.000Z',
                      finishedAt: '2026-11-05T00:00:00.000Z',
                      rating: 8,
                      progressAtEnd: 12,
                    },
                    {
                      id: '33333333-3333-4333-8333-333333333332',
                      runNumber: 2,
                      startedAt: '2026-11-18T00:00:00.000Z',
                      finishedAt: null,
                      rating: null,
                      progressAtEnd: null,
                    },
                  ],
                }),
              })
            : undefined,
      ),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Rewatch' }));
    await openMore(app);
    const viewings = await screen.findByRole('list', { name: 'Viewings' });
    expect(within(viewings).getAllByRole('listitem')).toHaveLength(2);
    expect(within(viewings).getByText(/Run 2: started 2026-11-18, in progress/)).toBeTruthy();
    expect(within(viewings).getByText(/Run 1: .*finished 2026-11-05, rated 8 \/ 10/)).toBeTruthy();
  });

  it('says "Completed" once on a finished title: the status field, then when it finished', async () => {
    renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({
        status: 'completed',
        progress: 12,
        completedAt: '2026-12-01T10:00:00.000Z',
      }),
    });
    expect(await screen.findByText('Finished 1 Dec 2026 · 12 of 12 episodes')).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>('Status').value).toBe('completed');
    // Only the status field's own option says it.
    expect(screen.queryAllByText(/Completed/).filter((node) => node.tagName !== 'OPTION')).toEqual(
      [],
    );
    expect(screen.getByRole('button', { name: 'Rewatch' })).toBeTruthy();
  });

  it('leaves the date out of that line when the finish date is not known', async () => {
    renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({ status: 'completed', progress: 12, completedAt: null }),
    });
    expect(await screen.findByText('12 of 12 episodes')).toBeTruthy();
  });

  it('folds the rarely used parts behind a "More" button that says what it controls', async () => {
    const app = renderApp({ route: `/title/${TITLE}`, handler: shelf() });
    await screen.findByRole('heading', { name: 'On your shelf' });
    const more = screen.getByRole('button', { name: /^More/ });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    const panel = document.getElementById(more.getAttribute('aria-controls') ?? '');
    expect(panel).not.toBeNull();
    // Folded at every width: the attribute hides it, not a breakpoint class.
    expect(panel?.hidden).toBe(true);
    expect(panel?.className).not.toMatch(/min-\[960px\]/);
    expect(more.className).not.toMatch(/min-\[960px\]/);
    expect(screen.queryByRole('button', { name: 'Edit episode count' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove from shelf' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save review' })).toBeNull();
    // What stays in view sits outside the panel; the rest is inside it.
    expect(panel?.contains(screen.getByLabelText('Your review (private)'))).toBe(true);
    expect(panel?.contains(screen.getByLabelText('Episode alerts for this title'))).toBe(true);
    expect(panel?.contains(screen.getByText('Edit episode count'))).toBe(true);
    expect(panel?.contains(screen.getByText('Remove from shelf'))).toBe(true);
    expect(panel?.contains(screen.getByRole('slider', { name: 'Your rating' }))).toBe(false);
    expect(panel?.contains(screen.getByLabelText('Favorite'))).toBe(false);
    expect(panel?.contains(screen.getByRole('button', { name: /^\+1 episode/ }))).toBe(false);
    await app.user.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.hidden).toBe(false);
    expect(screen.getByRole('button', { name: 'Remove from shelf' })).toBeTruthy();
    await app.user.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.hidden).toBe(true);
  });

  it('keeps a review draft when More closes, and when another field saves meanwhile', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) =>
        call.method === 'PATCH'
          ? json(200, { data: detail(1, call.body as Record<string, unknown>) })
          : undefined,
      ),
    });
    await openMore(app);
    await app.user.type(screen.getByLabelText('Your review (private)'), 'Half a thought');
    await openMore(app); // closes it
    await app.user.selectOptions(screen.getByLabelText('Status'), 'on_hold');
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLSelectElement>('Status').value).toBe('on_hold');
    });
    await openMore(app);
    expect(screen.getByLabelText<HTMLTextAreaElement>('Your review (private)').value).toBe(
      'Half a thought',
    );
  });

  it('removing asks first, keeps the viewings, and returns to "Add to your shelf"', async () => {
    const app = renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) =>
        call.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined,
      ),
    });
    await openMore(app);
    await app.user.click(screen.getByRole('button', { name: 'Remove from shelf' }));
    expect(screen.getByRole('alert').textContent).toMatch(/Your viewings are kept/);
    await app.user.click(screen.getByRole('button', { name: 'Yes, remove it' }));
    expect(await screen.findByRole('heading', { name: 'Add to your shelf' })).toBeTruthy();
  });

  it('the remove question takes focus on "Keep it", and Esc cancels back to the button', async () => {
    const app = renderApp({ route: `/title/${TITLE}`, handler: shelf() });
    const remove = () => screen.getByRole('button', { name: 'Remove from shelf' });
    await openMore(app);
    await app.user.click(remove());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }));
    await app.user.keyboard('{Escape}');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(remove());
    await app.user.click(remove());
    await app.user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(document.activeElement).toBe(remove());
  });

  it('says so when a change is refused', async () => {
    renderApp({
      route: `/title/${TITLE}`,
      handler: shelf({}, (call) =>
        call.method === 'PATCH' ? problem(409, 'CONFLICT') : undefined,
      ),
    });
    await screen.findByRole('heading', { name: 'On your shelf' });
    fireEvent.change(screen.getByRole('slider', { name: 'Your rating' }), {
      target: { value: '5' },
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('is free of automatically detectable accessibility problems', async () => {
    const app = renderApp({ route: `/title/${TITLE}`, handler: shelf() });
    await screen.findByRole('heading', { name: 'On your shelf' });
    expect(await violations(app.container)).toEqual([]);
  });
});

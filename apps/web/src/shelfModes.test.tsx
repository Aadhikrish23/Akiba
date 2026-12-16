import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * The Shelf's two modes as two labelled tabs with a hint, their empty and failed states, the
 * Filters button on a phone, the Japanese name and count above each row, and the one cover
 * placeholder (audit items 5, 8 and 11).
 */

const META = { stale: false, source: 'anilist' };
const FIND = '/shelf?lens=find';
const FRANCHISE = '00000000-0000-4000-8000-0000000000f1';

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
const entries = (items: unknown[]) => json(200, { data: items, nextCursor: null });
const titles = (items: unknown[]) => json(200, { data: items, nextCursor: null, meta: META });
const query = (call: Call) => new URLSearchParams(call.search);

const COUNTS = { watching: 2, completed: 0, planned: 1, on_hold: 0, dropped: 0, favorites: 0 };
const NO_COUNTS = { watching: 0, completed: 0, planned: 0, on_hold: 0, dropped: 0, favorites: 0 };

/** A signed-in server: a small shelf, the catalogue, no picks; `routes` goes first. */
const server = (
  counts: Record<string, number> = COUNTS,
  routes: (call: Call) => Response | undefined = () => undefined,
) =>
  signedInHandler({}, (call) => {
    const own = routes(call);
    if (own !== undefined) return own;
    if (call.path.endsWith('/genres')) return json(200, { data: ['Action', 'Comedy'] });
    if (call.path.endsWith('/library/counts')) return json(200, { data: counts });
    if (call.path.endsWith('/library/favorites')) return entries([]);
    if (call.path.endsWith('/library')) {
      const status = query(call).get('status');
      return entries(
        status === 'watching' ? [entry(1), entry(2)] : status === 'planned' ? [entry(3)] : [],
      );
    }
    if (call.path.includes('/titles/browse')) return titles([card(7, { libraryStatus: null })]);
    if (call.path.includes('/titles/current-season')) return titles([]);
    if (call.path.endsWith('/ai/recommendations'))
      return json(200, {
        data: [],
        meta: {
          state: 'not_enough_data',
          aiWritten: false,
          aiUnavailable: null,
          generatedAt: null,
        },
      });
    return problem(404, 'NOT_FOUND');
  });

/** A phone: the one media query the Shelf asks about matches. */
const onPhone = () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media.includes('max-width: 639px'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Shelf: two labelled tabs with a hint', () => {
  it('names both tabs and says what the open one is for', async () => {
    const app = renderApp({ route: '/shelf', handler: server() });
    expect(await screen.findByRole('tablist', { name: 'Shelf mode' })).toBeTruthy();
    expect(await screen.findByText("What you're tracking, by status.")).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'My shelf', selected: true })).toBeTruthy();
    expect(screen.getByRole('tabpanel').getAttribute('aria-describedby')).toBe('shelf-hint');

    await app.user.click(screen.getByRole('tab', { name: 'Find more' }));
    expect(
      await screen.findByText('Look through everything on AniList and add it to your shelf.'),
    ).toBeTruthy();
    expect(screen.queryByText("What you're tracking, by status.")).toBeNull();
    expect(screen.getByRole('tab', { name: 'Find more', selected: true })).toBeTruthy();
  });

  it('moves with Left, Right, Home and End, and the focus follows', async () => {
    const app = renderApp({ route: '/shelf', handler: server() });
    const mine = await screen.findByRole('tab', { name: 'My shelf' });
    mine.focus();
    await app.user.keyboard('{ArrowRight}');
    const find = screen.getByRole('tab', { name: 'Find more' });
    await waitFor(() => {
      expect(find.getAttribute('aria-selected')).toBe('true');
    });
    expect(document.activeElement).toBe(find);
    // Only the open tab is in the tab order.
    expect(find.getAttribute('tabindex')).toBe('0');
    expect(mine.getAttribute('tabindex')).toBe('-1');

    await app.user.keyboard('{Home}');
    await waitFor(() => {
      expect(mine.getAttribute('aria-selected')).toBe('true');
    });
    expect(document.activeElement).toBe(mine);

    await app.user.keyboard('{End}');
    await waitFor(() => {
      expect(find.getAttribute('aria-selected')).toBe('true');
    });
    expect(document.activeElement).toBe(find);

    // It wraps: Right from the last goes to the first.
    await app.user.keyboard('{ArrowRight}');
    await waitFor(() => {
      expect(mine.getAttribute('aria-selected')).toBe('true');
    });
  });

  it('Home on the tab that is already open keeps its filters', async () => {
    const app = renderApp({ route: '/shelf?genre=Comedy', handler: server() });
    await screen.findByRole('button', { name: 'Clear filters' });
    screen.getByRole('tab', { name: 'My shelf' }).focus();
    await app.user.keyboard('{Home}');
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy();
  });

  it('is free of accessibility problems in both modes', async () => {
    const app = renderApp({ route: '/shelf', handler: server() });
    await screen.findByRole('list', { name: 'Now watching' });
    expect(await violations(app.container)).toEqual([]);
    await app.user.click(screen.getByRole('tab', { name: 'Find more' }));
    await screen.findByRole('list', { name: 'Titles' });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Shelf: empty and failed states', () => {
  it('an empty shelf says what lands there and has one way into Find more', async () => {
    const app = renderApp({ route: '/shelf', handler: server(NO_COUNTS) });
    expect(await screen.findByText('Your shelf is empty.')).toBeTruthy();
    expect(screen.getByText(/Every show you start, plan or finish lands here/)).toBeTruthy();
    const open = screen.getByRole('link', { name: 'Find something to watch' });
    expect(open.getAttribute('href')).toBe('/shelf?lens=find');
    await app.user.click(open);
    expect(await screen.findByRole('tab', { name: 'Find more', selected: true })).toBeTruthy();
    expect(await violations(app.container)).toEqual([]);
  });

  it('a status with nothing in it says so and points at Find more', async () => {
    const app = renderApp({
      route: '/shelf',
      handler: server({ ...COUNTS, planned: 2 }, (call) =>
        call.path.endsWith('/library') && query(call).get('status') === 'planned'
          ? entries([])
          : undefined,
      ),
    });
    expect(await screen.findByText('Nothing planned yet.')).toBeTruthy();
    const next = screen.getByRole('region', { name: 'Up next' });
    expect(
      within(next)
        .getByRole('link', { name: /Find something to watch/ })
        .getAttribute('href'),
    ).toBe('/shelf?lens=find');
    expect(await violations(app.container)).toEqual([]);
  });

  it('with filters on, empty statuses say so and there is still one Clear filters', async () => {
    const app = renderApp({
      route: '/shelf?genre=Comedy',
      handler: server(COUNTS, (call) =>
        call.path.endsWith('/library') && query(call).get('status') === 'planned'
          ? entries([])
          : undefined,
      ),
    });
    const next = await screen.findByRole('region', { name: 'Up next' });
    expect(await within(next).findByText('Nothing here with these filters.')).toBeTruthy();
    // "Seen it all" is empty too: two quiet rows, but the filter bar owns the one button.
    expect(await screen.findAllByText('Nothing here with these filters.')).toHaveLength(2);
    expect(within(next).queryByRole('button', { name: 'Clear filters' })).toBeNull();
    await app.user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      const last = app.to('/library').at(-1);
      expect(last === undefined ? null : query(last).get('genre')).toBeNull();
    });
  });

  it('Find more with no results offers to clear the filters and to go back to the shelf', async () => {
    const app = renderApp({
      route: `${FIND}&genre=Comedy`,
      handler: server(COUNTS, (call) =>
        call.path.includes('/titles/browse') && query(call).has('genre') ? titles([]) : undefined,
      ),
    });
    expect(
      await screen.findByText('No titles match these filters. Remove one to see more.'),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to my shelf' }).getAttribute('href')).toBe(
      '/shelf',
    );
    await app.user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    expect(await violations(app.container)).toEqual([]);
  });

  it('a search with no results can be cleared', async () => {
    const app = renderApp({
      route: `${FIND}&q=zzzz`,
      handler: server(COUNTS, (call) =>
        call.path.includes('/titles/search') ? titles([]) : undefined,
      ),
    });
    expect(await screen.findByText(/Nothing matches “zzzz”/)).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    expect(screen.queryByText(/Nothing matches/)).toBeNull();
  });

  it('a catalogue that fails to load says so, and Try again loads it', async () => {
    let fail = true;
    const app = renderApp({
      route: FIND,
      handler: server(COUNTS, (call) =>
        call.path.includes('/titles/browse') && fail
          ? problem(503, 'UPSTREAM_UNAVAILABLE')
          : undefined,
      ),
    });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    expect(await violations(app.container)).toEqual([]);
    fail = false;
    await app.user.click(retry);
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
  });
});

describe('Shelf: filters on a phone', () => {
  it('on a wide screen the selects are in the page and there is no Filters button', async () => {
    renderApp({ route: '/shelf', handler: server() });
    expect(await screen.findByRole('combobox', { name: 'Genre' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Format' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
  });

  it('on a phone My shelf folds the three selects behind one Filters button', async () => {
    onPhone();
    const app = renderApp({ route: '/shelf', handler: server() });
    const button = await screen.findByRole('button', { name: 'Filters' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('combobox', { name: 'Genre' })).toBeNull();

    await app.user.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const panel = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(panel).not.toBeNull();
    for (const name of ['Genre', 'Format', 'Sort by']) {
      expect(within(panel!).getByRole('combobox', { name })).toBeTruthy();
    }
    expect(await violations(app.container)).toEqual([]);

    await app.user.click(button);
    expect(screen.queryByRole('combobox', { name: 'Genre' })).toBeNull();
  });

  it('shows how many filters are on, and keeps Clear filters in view', async () => {
    onPhone();
    const app = renderApp({ route: '/shelf?genre=Comedy&format=tv', handler: server() });
    expect(await screen.findByRole('button', { name: 'Filters · 2' })).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('button', { name: 'Filters' })).toBeTruthy();
  });

  it('on a phone Find more has the same one button, with its four selects inside', async () => {
    onPhone();
    const app = renderApp({ route: `${FIND}&format=tv&genre=Comedy`, handler: server() });
    const button = await screen.findByRole('button', { name: 'Filters · 2' });
    expect(screen.queryByRole('combobox', { name: 'Format' })).toBeNull();
    await app.user.click(button);
    expect(await screen.findByRole('combobox', { name: 'Format' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Airing status' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Genre/ })).toBeTruthy();
    // The active filters stay visible as chips.
    expect(screen.getByRole('button', { name: 'Remove filter Comedy' })).toBeTruthy();
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Shelf: the Japanese name and the count beside each row heading', () => {
  it('prints "視聴中 · 2" next to the heading, hidden from screen readers except the count', async () => {
    renderApp({ route: '/shelf', handler: server() });
    const row = await screen.findByRole('region', { name: 'Now watching' });
    const eyebrow = row.querySelector('.aisle__eyebrow');
    // The count comes with the shelf's counts, which may land after the row.
    await waitFor(() => {
      expect(eyebrow?.textContent).toMatch(/^視聴中 · 2/);
    });
    const japanese = eyebrow?.querySelector('[lang="ja"]');
    expect(japanese?.getAttribute('aria-hidden')).toBe('true');
    // The heading itself stays the English name; the eyebrow is not inside it.
    expect(within(row).getByRole('heading', { name: 'Now watching' })).toBeTruthy();
    expect(row.querySelector('h2')?.textContent).not.toMatch(/視聴中|\d/);
    // The Japanese label is no longer pushed to the far end of the row.
    expect(row.querySelector('.aisle__jp')).toBeNull();
    const up = screen.getByRole('region', { name: 'Up next' });
    expect(up.querySelector('.aisle__eyebrow')?.textContent).toMatch(/^予定 · 1/);
  });

  it('leaves the count out while filters are on (it is the whole shelf’s)', async () => {
    renderApp({ route: '/shelf?genre=Comedy', handler: server() });
    const row = await screen.findByRole('region', { name: 'Now watching' });
    expect(row.querySelector('.aisle__eyebrow')?.textContent).toBe('視聴中');
  });
});

describe('One cover placeholder', () => {
  it('a show with no cover on the shelf has the shared tile with its title', async () => {
    renderApp({ route: '/shelf', handler: server() });
    const list = await screen.findByRole('list', { name: 'Now watching' });
    const tiles = [...list.querySelectorAll<HTMLElement>('.cover-tile')];
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.textContent).toContain('Show 1');
    expect(tiles[0]?.style.getPropertyValue('--tile-hue')).not.toBe('');
    // The link names the show; the printed title is not announced a second time.
    expect(tiles[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(within(list).getAllByRole('link', { name: /^Show 1, Watching/ })).toHaveLength(1);
  });

  it('the catalogue grid uses the same tile for a single title and for a franchise stack', async () => {
    const info = {
      id: FRANCHISE,
      size: 4,
      seasons: 3,
      titleRomaji: 'My Hero Academia',
      titleEnglish: null,
      titleNative: null,
    };
    renderApp({
      route: FIND,
      handler: server(COUNTS, (call) =>
        call.path.includes('/titles/browse')
          ? titles([
              card(10, { libraryStatus: null, franchise: info }),
              card(11, { libraryStatus: null, franchise: info }),
              card(20, { libraryStatus: null }),
            ])
          : undefined,
      ),
    });
    const grid = await screen.findByRole('list', { name: 'Titles' });
    // One title: a poster ticket whose tile is named once.
    expect(within(grid).getAllByRole('img', { name: 'Show 20, no cover' })).toHaveLength(1);
    expect(grid.querySelector('.poster .cover-tile')).not.toBeNull();
    // A franchise: three cards in a stack, each on the tile, none of it a flat slab.
    const stack = grid.querySelectorAll('.ftile__card .cover-tile');
    expect(stack).toHaveLength(3);
    // The same title name gives the same hue on every card of the stack.
    const hues = new Set(
      [...stack].map((tile) => (tile as HTMLElement).style.getPropertyValue('--tile-hue')),
    );
    expect(hues.size).toBe(1);
    // Only the front card prints the name, and the whole stack is hidden from screen readers.
    expect(grid.querySelector('.ftile__art')?.getAttribute('aria-hidden')).toBe('true');
    cleanup();
  });
});

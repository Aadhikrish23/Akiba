import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  USER,
  json,
  problem,
  renderApp,
  signedInHandler,
  violations,
  type Call,
} from './test/render';

/**
 * T13: Discover, the seasonal chart and the title page, with the real API client over a fake
 * network. Requirement IDs: FR-DISC-001 (search), -002 (filters), -003 (season chart), -004/-005
 * (title page, relations), -006 (pagination), -007 (library status), -010 (stale labelling);
 * doc 08 §5 (states) and §6 (accessibility).
 */

const META = { stale: false, source: 'anilist' };

const card = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  kind: 'tv',
  titleRomaji: `Show ${n}`,
  titleEnglish: n % 2 === 0 ? `English ${n}` : null,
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
  ...extra,
});

const list = (cards: unknown[], extra: Record<string, unknown> = {}) =>
  json(200, { data: cards, nextCursor: null, meta: META, ...extra });

const detailOf = (n: number, extra: Record<string, unknown> = {}) => ({
  ...card(n),
  synopsis: 'First paragraph.\n\nSecond paragraph.',
  bannerUrl: null,
  durationMin: 24,
  startDate: '2024-10-05',
  endDate: null,
  popularity: 10,
  synonyms: [],
  genres: ['Action', 'Comedy'],
  studios: [{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Wit Studio', isMain: true }],
  nextAiring: null,
  franchiseId: null,
  ...extra,
});

const query = (call: Call): URLSearchParams => new URLSearchParams(call.search);

type App = ReturnType<typeof renderApp>;
/** Choose one entry of a single-choice filter (Format, Status, Sort by). */
async function pick(app: App, filter: string, option: string) {
  await app.user.click(screen.getByRole('combobox', { name: filter }));
  await app.user.click(await screen.findByRole('option', { name: option }));
}
/** Open the genre menu, tick one name and close it again. */
async function tick(app: App, genre: string) {
  await app.user.click(screen.getByRole('button', { name: /^Genre/ }));
  await app.user.click(await screen.findByRole('option', { name: genre }));
  await app.user.keyboard('{Escape}');
}

/** A signed-in server whose catalog endpoints are scripted by `routes`. */
function server(routes: (call: Call) => Response | undefined) {
  return signedInHandler({}, (call) => routes(call) ?? problem(404, 'NOT_FOUND'));
}

describe('Discover: browse (FR-DISC-002, FR-DISC-006)', () => {
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: ['Action', 'Comedy', 'Drama'] });
    if (call.path.includes('/titles/browse')) return list([card(1), card(2), card(3)]);
    return undefined;
  });

  it('shows a skeleton, then poster cards with the name, facts and a typographic stand-in for a missing cover', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    expect(await screen.findByRole('status', { name: 'Loading titles' })).toBeTruthy();
    const grid = await screen.findByRole('list', { name: 'Titles' });
    const articles = within(grid).getAllByRole('article');
    expect(articles).toHaveLength(3);
    // The name is one link per card (stretched link): the card's accessible entry point.
    const link = within(articles[0]!).getByRole('link', { name: 'Show 1' });
    expect(link.getAttribute('href')).toBe('/title/00000000-0000-4000-8000-000000000001');
    expect(within(articles[0]!).getByText('TV · 12 episodes · Fall 2024')).toBeTruthy();
    // No cover: the name is set in type on the placeholder, so nothing is empty.
    expect(within(articles[0]!).getAllByText('Show 1').length).toBeGreaterThanOrEqual(2);
    // Covers are decorative next to the name.
    expect(articles[1]!.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(app.to('/titles/browse').length).toBeGreaterThanOrEqual(1);
  });

  it('sends combined filters to the API (format + status + genre + sort)', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await pick(app, 'Format', 'TV');
    await pick(app, 'Status', 'Finished');
    await tick(app, 'Comedy');
    await pick(app, 'Sort by', 'Highest rated');
    await waitFor(() => {
      const last = app.to('/titles/browse').at(-1);
      expect(Object.fromEntries(query(last!))).toMatchObject({
        format: 'tv',
        status: 'finished',
        genre: 'Comedy',
        sort: 'score',
        limit: '24',
      });
    });
  });

  it('says what to do when nothing matches (one sentence)', async () => {
    renderApp({
      route: '/discover?genre=Drama',
      handler: server((call) =>
        call.path.includes('/titles/browse') ? list([]) : json(200, { data: [] }),
      ),
    });
    expect(
      await screen.findByText('No titles match these filters. Remove one to see more.'),
    ).toBeTruthy();
  });

  it('keeps the state in the address: a reload with filters in the URL applies them', async () => {
    const app = renderApp({ route: '/discover?format=movie&sort=start_date', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    expect(Object.fromEntries(query(app.to('/titles/browse')[0]!))).toMatchObject({
      format: 'movie',
      sort: 'start_date',
    });
    expect(screen.getByRole('combobox', { name: 'Format' }).textContent).toBe('Movie');
    expect(screen.getByRole('combobox', { name: 'Sort by' }).textContent).toBe('Newest');
  });

  it('ignores a filter value it does not know instead of sending it', async () => {
    const app = renderApp({ route: '/discover?format=film&sort=chaos', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const sent = Object.fromEntries(query(app.to('/titles/browse')[0]!));
    expect(sent).not.toHaveProperty('format');
    expect(sent).not.toHaveProperty('sort');
  });

  it('pages with "Load more" and never shows a title twice', async () => {
    const app = renderApp({
      route: '/discover',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (!call.path.includes('/titles/browse')) return undefined;
        return query(call).get('cursor') === null
          ? list([card(1), card(2)], { nextCursor: 'next' })
          : list([card(2), card(3)]); // 2 again: the source's pages can overlap
      }),
    });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Titles' })).getAllByRole('article'),
      ).toHaveLength(3);
    });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(query(app.to('/titles/browse').at(-1)!).get('cursor')).toBe('next');
  });

  it('keeps what is shown when "Load more" fails, and says so', async () => {
    const app = renderApp({
      route: '/discover',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (!call.path.includes('/titles/browse')) return undefined;
        return query(call).get('cursor') === null
          ? list([card(1)], { nextCursor: 'next' })
          : problem(500, 'INTERNAL_ERROR');
      }),
    });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText(/Something went wrong on our side/)).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Titles' })).getAllByRole('article'),
    ).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy(); // can try again
  });

  it('labels saved results as saved when the catalog is unreachable (FR-DISC-010)', async () => {
    renderApp({
      route: '/discover',
      handler: server((call) =>
        call.path.includes('/titles/browse')
          ? list([card(1)], { meta: { stale: true, source: 'cache' } })
          : json(200, { data: [] }),
      ),
    });
    expect(await screen.findByText(/Showing saved results/)).toBeTruthy();
  });

  it("shows the user's own status on the card in words (FR-DISC-007)", async () => {
    renderApp({
      route: '/discover',
      handler: server((call) =>
        call.path.includes('/titles/browse')
          ? list([card(1, { libraryStatus: 'on_hold' })])
          : json(200, { data: [] }),
      ),
    });
    expect(await screen.findByText('On hold')).toBeTruthy();
  });

  it('marks a completed title with a check on the cover, keeping the word for screen readers', async () => {
    const { container } = renderApp({
      route: '/discover',
      handler: server((call) =>
        call.path.includes('/titles/browse')
          ? list([card(1, { libraryStatus: 'completed' })])
          : json(200, { data: [] }),
      ),
    });
    expect(await screen.findByText('Completed')).toBeTruthy();
    expect(screen.getByText('Completed').closest('.cover-tick')).not.toBeNull();
    expect(container.querySelector('.poster__tag')).toBeNull();
  });

  it('reports a catalog outage plainly and lets the user retry', async () => {
    let healthy = false;
    const app = renderApp({
      route: '/discover',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (!call.path.includes('/titles/browse')) return undefined;
        return healthy ? list([card(1)]) : problem(503, 'SOURCES_UNAVAILABLE');
      }),
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/temporarily unavailable/);
    healthy = true;
    await app.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
  });

  it('is free of automatically detectable accessibility problems', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Discover: the seasons of one show are one tile', () => {
  const FRANCHISE = '00000000-0000-4000-8000-0000000000f1';
  const info = {
    id: FRANCHISE,
    size: 4,
    seasons: 3,
    titleRomaji: 'My Hero Academia',
    titleEnglish: 'Boku no Hero Academia (English)',
    titleNative: null,
  };
  const seasons = [10, 11, 12].map((n) => card(n, { franchise: info, seasonYear: 2016 + n - 10 }));
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: [] });
    if (call.path.includes('/titles/search')) return list([...seasons, card(20)]);
    return undefined;
  });
  const tileName = 'Franchise My Hero Academia 3 seasons · 1 movie, special or spin-off';

  it('shows the seasons as one tile named after the first, not one card each', async () => {
    renderApp({ route: '/discover?q=hero', handler: catalog });
    const tile = await screen.findByRole('link', { name: tileName });
    expect(tile.getAttribute('href')).toBe(`/franchise/${FRANCHISE}`);
    // The seasons are behind it, not beside it: only the other show is a card of its own.
    expect(screen.queryByRole('link', { name: 'Show 10' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Show 20' })).toBeTruthy();
  });

  it('is a plain link: nothing expands, and no season is fetched until the page is opened', async () => {
    const app = renderApp({ route: '/discover?q=hero', handler: catalog });
    await screen.findByRole('link', { name: tileName });
    expect(app.to('/franchises/').length).toBe(0);
    expect(screen.queryByRole('button', { name: /My Hero Academia/ })).toBeNull();
  });

  it('says how many of it you have in your library', async () => {
    renderApp({
      route: '/discover?q=hero',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (call.path.includes('/titles/search')) {
          return list([
            card(10, {
              franchise: info,
              libraryStatus: 'completed',
              libraryEntryId: '00000000-aaaa-4000-8000-0000000000e1',
            }),
            card(11, { franchise: info }),
          ]);
        }
        return undefined;
      }),
    });
    expect(await screen.findByRole('link', { name: `${tileName} 1 in your library` })).toBeTruthy();
  });

  it('shows a title whose franchise has only itself on the page as the franchise tile all the same', async () => {
    renderApp({
      route: '/discover?q=hero',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (call.path.includes('/titles/search')) {
          return list([card(10, { franchise: info }), card(20)]);
        }
        return undefined;
      }),
    });
    expect(await screen.findByRole('link', { name: /^Franchise My Hero Academia / })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Show 10' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Show 20' })).toBeTruthy();
  });

  it("stacks the franchise's own covers on the tile, however many of its titles are on the page", async () => {
    const covered = { ...info, covers: ['https://img.example/a.jpg', 'https://img.example/b.jpg'] };
    const { container } = renderApp({
      route: '/discover?q=hero',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (call.path.includes('/titles/search')) return list([card(10, { franchise: covered })]);
        return undefined;
      }),
    });
    await screen.findByRole('link', { name: /^Franchise My Hero Academia / });
    const covers = [...container.querySelectorAll('.ftile__art img')].map((img) =>
      img.getAttribute('src'),
    );
    // Always a stack of three: the two covers known are repeated to fill it.
    expect(covers).toEqual([
      'https://img.example/a.jpg',
      'https://img.example/b.jpg',
      'https://img.example/a.jpg',
    ]);
  });

  it('has no axe violations', async () => {
    const app = renderApp({ route: '/discover?q=hero', handler: catalog });
    await screen.findByRole('link', { name: tileName });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Discover: search (FR-DISC-001)', () => {
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: ['Action'] });
    if (call.path.includes('/titles/search')) return list([card(1), card(2)]);
    if (call.path.includes('/titles/browse')) return list([card(3)]);
    return undefined;
  });

  it('searches on submit, shows the query in the heading and puts it in the URL', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.type(screen.getByLabelText('Search by name'), 'attack on titan{enter}');
    expect(
      await screen.findByRole('heading', { name: 'Results for “attack on titan”' }),
    ).toBeTruthy();
    expect(query(app.to('/titles/search')[0]!).get('q')).toBe('attack on titan');
    expect(await screen.findByRole('list', { name: 'Search results' })).toBeTruthy();
  });

  it('searches as you type: once typing pauses, with no Enter, and not for every letter', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.type(screen.getByLabelText('Search by name'), 'naruto');
    expect(await screen.findByRole('heading', { name: 'Results for “naruto”' })).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Search results' })).toBeTruthy();
    expect(app.to('/titles/search').map((call) => query(call).get('q'))).toEqual(['naruto']);
  });

  it('does not take away a space you just typed, so a second word can follow', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const box = screen.getByLabelText<HTMLInputElement>('Search by name');
    await app.user.type(box, 'my hero ');
    await screen.findByRole('heading', { name: 'Results for “my hero”' });
    expect(box.value).toBe('my hero ');
    await app.user.type(box, 'academia');
    await screen.findByRole('heading', { name: 'Results for “my hero academia”' });
    expect(box.value).toBe('my hero academia');
  });

  it('emptying the box returns to browsing', async () => {
    const app = renderApp({ route: '/discover?q=attack', handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    await app.user.clear(screen.getByLabelText('Search by name'));
    expect(await screen.findByRole('heading', { name: 'Browse' })).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
  });

  it('turns off the filters search cannot use, and says why', async () => {
    renderApp({ route: '/discover?q=attack', handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Genre/ }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('combobox', { name: 'Status' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('combobox', { name: 'Sort by' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('combobox', { name: 'Format' }).disabled).toBe(
      false,
    );
    expect(screen.getByText(/apply when browsing/)).toBeTruthy();
  });

  it('"Clear search" returns to browsing, empties the box and puts the cursor back in it', async () => {
    const app = renderApp({ route: '/discover?q=attack', handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    await app.user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByRole('heading', { name: 'Browse' })).toBeTruthy();
    const box = screen.getByLabelText<HTMLInputElement>('Search by name');
    expect(box.value).toBe('');
    expect(document.activeElement).toBe(box);
    // Nothing left to clear, so the button goes too.
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it('has exactly one clear control, which appears with the first letter and works by keyboard', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    const box = screen.getByLabelText<HTMLInputElement>('Search by name');
    await app.user.type(box, 'nar');
    // Not yet searched (the pause has not passed), but the box already has something to clear.
    expect(screen.getAllByRole('button', { name: 'Clear search' })).toHaveLength(1);
    await app.user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Clear search' }));
    await app.user.keyboard('{Enter}');
    expect(box.value).toBe('');
    expect(document.activeElement).toBe(box);
    expect(await screen.findByRole('heading', { name: 'Browse' })).toBeTruthy();
  });

  it('a new search after clearing is not undone by the old one', async () => {
    const app = renderApp({ route: '/discover?q=attack', handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    await app.user.click(screen.getByRole('button', { name: 'Clear search' }));
    await screen.findByRole('heading', { name: 'Browse' });
    await app.user.type(screen.getByLabelText('Search by name'), 'naruto');
    expect(await screen.findByRole('heading', { name: 'Results for “naruto”' })).toBeTruthy();
  });

  it('opens the seasonal chart from a visible link that names the season it opens on', async () => {
    renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const link = screen.getByRole('link', { name: /^Seasonal chart/ });
    expect(link.getAttribute('href')).toBe('/discover/season');
    expect(link.textContent).toMatch(/Seasonal chart\s*(Winter|Spring|Summer|Fall) \d{4}/);
  });

  it('says so when a search finds nothing', async () => {
    renderApp({
      route: '/discover?q=zzzz',
      handler: server((call) =>
        call.path.includes('/titles/search') ? list([]) : json(200, { data: [] }),
      ),
    });
    expect(await screen.findByText(/Nothing matches “zzzz”/)).toBeTruthy();
  });

  it('a slow old search can never overwrite a newer one', async () => {
    let releaseSlow: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const app = renderApp({
      route: '/discover?q=old',
      handler: async (call) => {
        if (call.path.endsWith('/auth/refresh'))
          return json(200, { accessToken: 'a', tokenType: 'Bearer', expiresIn: 900 });
        if (call.path.endsWith('/me')) return json(200, USER);
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (call.path.includes('/titles/search')) {
          if (query(call).get('q') === 'old') {
            await slow;
            return list([card(7, { titleRomaji: 'Old Result' })]);
          }
          return list([card(8, { titleRomaji: 'New Result' })]);
        }
        return problem(404, 'NOT_FOUND');
      },
    });
    const box = await screen.findByLabelText('Search by name');
    await app.user.clear(box);
    await app.user.type(box, 'new{enter}');
    expect(await screen.findByText('New Result')).toBeTruthy();
    releaseSlow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText('Old Result')).toBeNull();
    expect(screen.getByText('New Result')).toBeTruthy();
  });
});

describe('Discover: results first, chips and the genre checklist (FR-DISC-011)', () => {
  const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama'];
  const pickCard = (n: number) => ({
    title: card(n, { titleRomaji: `Pick ${n}` }),
    reason: `Because of ${n}.`,
    source: 'engine',
  });
  const picks = () =>
    json(200, {
      data: [pickCard(31), pickCard(32)],
      meta: {
        state: 'ok',
        aiWritten: false,
        aiUnavailable: null,
        generatedAt: '2026-12-07T10:00:00.000Z',
      },
    });
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: GENRES });
    if (call.path.includes('/titles/search')) return list([card(5)]);
    if (call.path.includes('/titles/browse')) return list([card(1), card(2), card(3)]);
    if (call.path.endsWith('/ai/recommendations')) return picks();
    return undefined;
  });
  const lastBrowse = (app: App) => query(app.to('/titles/browse').at(-1)!);
  const picked = () =>
    within(screen.getByRole('list', { name: 'Active filters' }))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter((label) => label !== null);

  it('puts the results right under the filters, chips and tabs: no For you block in front of them', async () => {
    const app = renderApp({ route: '/discover?format=tv&genre=Action', handler: catalog });
    const grid = await screen.findByRole('list', { name: 'Titles' });
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const search = screen.getByRole('search', { name: 'Find titles' });
    const chips = screen.getByRole('list', { name: 'Active filters' });
    const tabs = screen.getByRole('tablist');
    expect(before(search, chips)).toBe(true);
    expect(before(chips, tabs)).toBe(true);
    expect(before(tabs, grid)).toBe(true);
    // The picks are one tab away, not above the list, and are not even asked for.
    expect(screen.queryByRole('heading', { name: 'For you' })).toBeNull();
    expect(app.to('/ai/recommendations')).toHaveLength(0);
    expect(screen.getByText('3 titles')).toBeTruthy();
  });

  it('shows every active filter as a chip, removes one on click, and clears all with one button', async () => {
    const app = renderApp({
      route: '/discover?format=tv&status=releasing&genre=Action&genre=Comedy&sort=score',
      handler: catalog,
    });
    await screen.findByRole('list', { name: 'Titles' });
    expect(picked()).toEqual([
      'Remove filter TV',
      'Remove filter Airing',
      'Remove filter Action',
      'Remove filter Comedy',
    ]);
    expect(lastBrowse(app).getAll('genre')).toEqual(['Action', 'Comedy']);

    await app.user.click(screen.getByRole('button', { name: 'Remove filter Comedy' }));
    await waitFor(() => {
      expect(lastBrowse(app).getAll('genre')).toEqual(['Action']);
    });
    expect(screen.getByRole('button', { name: /^Genre/ }).textContent).toBe('Action');

    await app.user.click(screen.getByRole('button', { name: 'Clear all' }));
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Active filters' })).toBeNull();
    });
    await waitFor(() => {
      const sent = Object.fromEntries(lastBrowse(app));
      expect(sent).not.toHaveProperty('format');
      expect(sent).not.toHaveProperty('status');
      expect(sent).not.toHaveProperty('genre');
      // Sorting is not a filter: it stays.
      expect(sent).toMatchObject({ sort: 'score' });
    });
    expect(screen.getByRole('combobox', { name: 'Format' }).textContent).toBe('Any format');
  });

  it('keeps every tick when two genres are ticked in quick succession', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.click(screen.getByRole('button', { name: /^Genre/ }));
    const drama = await screen.findByRole('option', { name: 'Drama' });
    const action = screen.getByRole('option', { name: 'Action' });
    // Two clicks before the address has had time to follow the first.
    fireEvent.click(drama);
    fireEvent.click(action);
    await waitFor(() => {
      expect(lastBrowse(app).getAll('genre')).toEqual(['Drama', 'Action']);
    });
    expect(screen.getByRole('button', { name: /^Genre/ }).textContent).toBe('Drama, Action');
  });

  it('sends the ticked genres as a repeated parameter and reads them back from the address', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.click(screen.getByRole('button', { name: /^Genre/ }));
    await app.user.click(await screen.findByRole('option', { name: 'Drama' }));
    await app.user.click(screen.getByRole('option', { name: 'Action' }));
    await app.user.click(screen.getByRole('option', { name: 'Comedy' }));
    expect(screen.getByRole('listbox')).toBeTruthy(); // still open after three ticks
    await waitFor(() => {
      expect(lastBrowse(app).getAll('genre')).toEqual(['Drama', 'Action', 'Comedy']);
    });
    expect(screen.getByRole('button', { name: /^Genre/ }).textContent).toBe('Drama +2');
    expect(
      screen.getByText((_, element) => element?.textContent === '3 selected · all must match'),
    ).toBeTruthy();
    expect(picked()).toContain('Remove filter Drama');
  });

  it('keeps an old link with one genre working, ignores repeats, and caps the list at five', async () => {
    const app = renderApp({
      route: '/discover?genre=Action&genre=action&genre=B&genre=C&genre=D&genre=E&genre=F',
      handler: catalog,
    });
    await screen.findByRole('list', { name: 'Titles' });
    expect(lastBrowse(app).getAll('genre')).toEqual(['Action', 'B', 'C', 'D', 'E']);
  });

  it('says nothing matches, and offers to clear the filters', async () => {
    const app = renderApp({
      route: '/discover?genre=Drama&genre=Action',
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: GENRES });
        if (call.path.includes('/titles/browse')) {
          return query(call).getAll('genre').length > 0 ? list([]) : list([card(1)]);
        }
        return undefined;
      }),
    });
    expect(
      await screen.findByText('No titles match these filters. Remove one to see more.'),
    ).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
  });

  it('offers Best match as a sort on the For you tab only', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const sortOptions = async () => {
      await app.user.click(screen.getByRole('combobox', { name: 'Sort by' }));
      const names = screen.getAllByRole('option').map((option) => option.textContent);
      await app.user.keyboard('{Escape}');
      return names;
    };
    expect(await sortOptions()).toEqual(['Most popular', 'Highest rated', 'Newest']);
    await app.user.click(screen.getByRole('tab', { name: 'For you' }));
    await screen.findByRole('list', { name: 'Picks for you' });
    expect(screen.getByRole('combobox', { name: 'Sort by' }).textContent).toBe('Best match');
    expect(await sortOptions()).toEqual(['Best match', 'Highest rated', 'Newest']);
  });

  it('switches between Browse and For you with the tabs, keeping the filters', async () => {
    const app = renderApp({ route: '/discover?format=tv&genre=Action', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const browse = screen.getByRole('tab', { name: 'Browse' });
    const forYou = screen.getByRole('tab', { name: 'For you' });
    expect(browse.getAttribute('aria-selected')).toBe('true');
    expect(forYou.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(browse.id);

    await app.user.click(forYou);
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Titles' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'For you' }).getAttribute('aria-selected')).toBe('true');
    expect(picked()).toEqual(['Remove filter TV', 'Remove filter Action']);

    await app.user.click(screen.getByRole('tab', { name: 'Browse' }));
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'For you' })).toBeNull();
  });

  it('moves between the tabs with Left and Right, and only the current tab is a tab stop', async () => {
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    screen.getByRole('tab', { name: 'Browse' }).focus();
    expect(screen.getByRole('tab', { name: 'For you' }).getAttribute('tabindex')).toBe('-1');
    await app.user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'For you' }));
    await app.user.keyboard('{ArrowLeft}');
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browse' }));
  });

  it('opens on For you when the address says so, and the picks follow the same filters', async () => {
    const app = renderApp({
      route: '/discover?view=for-you&format=tv&status=releasing&genre=Action&genre=Comedy',
      handler: catalog,
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    expect(screen.getByRole('tab', { name: 'For you' }).getAttribute('aria-selected')).toBe('true');
    const asked = query(app.to('/ai/recommendations')[0]!);
    expect(asked.get('format')).toBe('tv');
    expect(asked.get('status')).toBe('releasing');
    expect(asked.getAll('genre')).toEqual(['Action', 'Comedy']);
    expect(asked.get('limit')).toBe('12');
    // The browse list is not fetched behind the tab.
    expect(app.to('/titles/browse')).toHaveLength(0);
    expect(screen.getByText('Picked from your list · TV · Airing · Action, Comedy')).toBeTruthy();
  });

  it('remembers the last tab you chose, but the address wins', async () => {
    const first = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await first.user.click(screen.getByRole('tab', { name: 'For you' }));
    await screen.findByRole('list', { name: 'Picks for you' });
    expect(window.localStorage.getItem('akiba.discover.view')).toBe('for-you');
    cleanup();

    // A later visit with nothing in the address opens where you left off...
    renderApp({ route: '/discover', handler: catalog });
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
    cleanup();

    // ...a link that says Browse is Browse...
    renderApp({ route: '/discover?view=browse', handler: catalog });
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    cleanup();

    // ...and choosing Browse is remembered too, and survives a filter change (it is in the address).
    const again = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Picks for you' });
    await again.user.click(screen.getByRole('tab', { name: 'Browse' }));
    await screen.findByRole('list', { name: 'Titles' });
    expect(window.localStorage.getItem('akiba.discover.view')).toBe('browse');
    await pick(again, 'Format', 'Movie');
    await waitFor(() => {
      expect(lastBrowse(again).get('format')).toBe('movie');
    });
    expect(screen.queryByRole('list', { name: 'Picks for you' })).toBeNull();
  });

  it('a search is always the search results: no tabs, whatever tab was remembered', async () => {
    window.localStorage.setItem('akiba.discover.view', 'for-you');
    const app = renderApp({ route: '/discover?q=attack&view=for-you', handler: catalog });
    expect(await screen.findByRole('list', { name: 'Search results' })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Active filters' })).toBeNull();
    expect(app.to('/ai/recommendations')).toHaveLength(0);
  });

  it('works when the browser will not store the choice', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const app = renderApp({ route: '/discover', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.click(screen.getByRole('tab', { name: 'For you' }));
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
    spy.mockRestore();
  });

  it('has no accessibility violations with chips, tabs and the genre menu open', async () => {
    const app = renderApp({ route: '/discover?format=tv&genre=Action', handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await app.user.click(screen.getByRole('button', { name: /^Genre/ }));
    await screen.findByRole('listbox');
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Seasonal chart (FR-DISC-003)', () => {
  const catalog = server((call) =>
    call.path.includes('/seasons/')
      ? list([card(1), card(2)], {
          season: call.path.split('/').at(-1),
          seasonYear: Number(call.path.split('/').at(-2)),
        })
      : undefined,
  );

  it('shows a season with links to the seasons either side', async () => {
    const app = renderApp({ route: '/discover/season/2024/fall', handler: catalog });
    expect(await screen.findByRole('heading', { level: 1, name: 'Fall 2024' })).toBeTruthy();
    await screen.findByRole('list', { name: 'Fall 2024 titles' });
    const nav = screen.getByRole('navigation', { name: 'Seasons' });
    expect(within(nav).getByRole('link', { name: '← Summer 2024' }).getAttribute('href')).toBe(
      '/discover/season/2024/summer',
    );
    expect(within(nav).getByRole('link', { name: 'Winter 2025 →' }).getAttribute('href')).toBe(
      '/discover/season/2025/winter',
    );
    expect(app.to('/seasons/2024/fall').length).toBeGreaterThanOrEqual(1);
  });

  it('moves across a year boundary', async () => {
    renderApp({ route: '/discover/season/2024/winter', handler: catalog });
    const nav = await screen.findByRole('navigation', { name: 'Seasons' });
    expect(within(nav).getByRole('link', { name: '← Fall 2023' })).toBeTruthy();
  });

  it('sends an address that is not a season to the current one', async () => {
    renderApp({ route: '/discover/season/2024/autumn', handler: catalog });
    expect(
      await screen.findByRole('heading', { level: 1, name: /^(Winter|Spring|Summer|Fall) \d{4}$/ }),
    ).toBeTruthy();
  });

  it('is free of automatically detectable accessibility problems', async () => {
    const app = renderApp({ route: '/discover/season/2024/fall', handler: catalog });
    await screen.findByRole('list', { name: 'Fall 2024 titles' });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Title page (FR-DISC-004, FR-DISC-005, FR-DISC-007)', () => {
  const ID = '00000000-0000-4000-8000-000000000002';
  const catalog = (detail: Record<string, unknown> = {}, meta = META) =>
    server((call) => {
      if (call.path.endsWith('/relations')) {
        return json(200, {
          data: [
            { relationType: 'prequel', titles: [card(5, { titleRomaji: 'The First Season' })] },
            { relationType: 'sequel', titles: [card(6, { titleRomaji: 'The Next Season' })] },
          ],
          meta,
        });
      }
      if (call.path.endsWith(ID)) return json(200, { data: detailOf(2, detail), meta });
      return undefined;
    });

  it('shows names, facts, genres, synopsis in paragraphs and the related titles', async () => {
    const app = renderApp({ route: `/title/${ID}`, handler: catalog() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Show 2' })).toBeTruthy();
    expect(screen.getByText('English 2')).toBeTruthy();
    expect(screen.getByText('Wit Studio')).toBeTruthy();
    const genres = screen.getByRole('list', { name: 'Genres' });
    expect(
      within(genres)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Action', 'Comedy']);
    expect(screen.getByText('First paragraph.')).toBeTruthy();
    expect(screen.getByText('Second paragraph.')).toBeTruthy();
    // Facts as a definition list (term + value pairs).
    expect(screen.getByText('Episodes').nextElementSibling?.textContent).toBe('12 × 24 min');
    expect(screen.getByText('Season').nextElementSibling?.textContent).toBe('Fall 2024');
    // Related titles sit behind a tab; grouped, each a card linking to its own page.
    await app.user.click(await screen.findByRole('tab', { name: /^Related titles/ }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Before this' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'After this' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'The Next Season' }).getAttribute('href')).toBe(
      '/title/00000000-0000-4000-8000-000000000006',
    );
    expect(app.to(ID).length).toBeGreaterThanOrEqual(1);
  });

  it('opens on the characters; related titles are one tab away, and the counts are in the tabs', async () => {
    const app = renderApp({ route: `/title/${ID}`, handler: catalog() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Show 2' })).toBeTruthy();
    const characters = await screen.findByRole('tab', { name: /^Characters/ });
    expect(characters.getAttribute('aria-selected')).toBe('true');
    const related = await screen.findByRole('tab', { name: /^Related titles\s*2$/ });
    expect(related.getAttribute('aria-selected')).toBe('false');
    expect(screen.queryByRole('heading', { level: 3, name: 'Before this' })).toBeNull();
    await app.user.click(related);
    expect(related.getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { level: 3, name: 'After this' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Characters' })).toBeNull();
  });

  it('filters related titles by kind of relation', async () => {
    const app = renderApp({ route: `/title/${ID}`, handler: catalog() });
    await app.user.click(await screen.findByRole('tab', { name: /^Related titles/ }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Before this' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'After this' })).toBeTruthy();
    const chips = screen.getByRole('group', { name: 'Kind of relation' });
    await app.user.click(within(chips).getByRole('button', { name: 'After this · 1' }));
    expect(screen.queryByRole('heading', { level: 3, name: 'Before this' })).toBeNull();
    expect(screen.getByRole('link', { name: 'The Next Season' })).toBeTruthy();
    await app.user.click(within(chips).getByRole('button', { name: 'All · 2' }));
    expect(screen.getByRole('heading', { level: 3, name: 'Before this' })).toBeTruthy();
  });

  it('folds a long synopsis, and the rest is one click away', async () => {
    const app = renderApp({
      route: `/title/${ID}`,
      handler: catalog({
        synopsis: `${'A long first paragraph. '.repeat(20)}\n\nThe last paragraph.`,
      }),
    });
    const more = await screen.findByRole('button', { name: 'Read the rest' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await app.user.click(more);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  it('shows when the next episode airs', async () => {
    renderApp({
      route: `/title/${ID}`,
      handler: catalog({
        libraryStatus: 'watching',
        nextAiring: { episode: 8, airsAt: '2026-11-20T15:00:00.000Z' },
      }),
    });
    // The shelf itself (status, +1, rating…) is covered in library.test.tsx.
    expect(await screen.findByRole('heading', { name: 'Show 2' })).toBeTruthy();
    const airing = screen.getByText(/Episode 8 airs/);
    expect(airing.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-20T15:00:00.000Z');
  });

  it('says a releasing show is on a break when no next episode is announced', async () => {
    renderApp({
      route: `/title/${ID}`,
      handler: catalog({ status: 'releasing', nextAiring: null }),
    });
    expect(await screen.findByRole('heading', { name: 'Show 2' })).toBeTruthy();
    expect(screen.getByText('On a break · next episode date not announced')).toBeTruthy();
    expect(screen.queryByText(/airs/)).toBeNull();
  });

  it('says nothing about a break for a finished show, or one with a next episode', async () => {
    renderApp({
      route: `/title/${ID}`,
      handler: catalog({ status: 'finished', nextAiring: null }),
    });
    expect(await screen.findByRole('heading', { name: 'Show 2' })).toBeTruthy();
    expect(screen.queryByText(/On a break/)).toBeNull();
  });

  it('labels a saved copy (FR-DISC-010)', async () => {
    renderApp({ route: `/title/${ID}`, handler: catalog({}, { stale: true, source: 'cache' }) });
    expect(await screen.findByText(/This is the copy saved earlier/)).toBeTruthy();
  });

  it('a failed relation lookup does not hide the page', async () => {
    const app = renderApp({
      route: `/title/${ID}`,
      handler: server((call) => {
        if (call.path.endsWith('/relations')) return problem(503, 'SOURCES_UNAVAILABLE');
        if (call.path.endsWith(ID)) return json(200, { data: detailOf(2), meta: META });
        return undefined;
      }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Show 2' })).toBeTruthy();
    await app.user.click(await screen.findByRole('tab', { name: /^Related titles/ }));
    expect(await screen.findByText('Related titles could not be loaded just now.')).toBeTruthy();
  });

  it('says a missing title is missing, and links back', async () => {
    renderApp({ route: `/title/${ID}`, handler: server(() => problem(404, 'NOT_FOUND')) });
    expect(await screen.findByRole('heading', { name: 'Title not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Discover' })).toBeTruthy();
  });

  it('explains a title that was never saved and cannot be fetched', async () => {
    renderApp({
      route: `/title/${ID}`,
      handler: server(() => problem(503, 'SOURCES_UNAVAILABLE')),
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/has not been saved yet/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('sets the page title to the name of the title', async () => {
    renderApp({ route: `/title/${ID}`, handler: catalog() });
    await screen.findByRole('heading', { level: 1, name: 'Show 2' });
    await waitFor(() => {
      expect(document.title).toBe('Show 2 · Akiba');
    });
  });

  it('is free of automatically detectable accessibility problems', async () => {
    const app = renderApp({ route: `/title/${ID}`, handler: catalog() });
    await app.user.click(await screen.findByRole('tab', { name: /^Related titles/ }));
    await screen.findByRole('heading', { level: 3, name: 'Before this' });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('navigation', () => {
  it('lists Discover in the main navigation and marks it when current', async () => {
    renderApp({
      route: '/discover',
      handler: server((call) =>
        call.path.includes('/titles/browse') ? list([]) : json(200, { data: [] }),
      ),
    });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Discover' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });
});

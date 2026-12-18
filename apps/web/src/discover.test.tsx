import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
 * T13: the Shelf's Find more lens (the old Discover), the seasonal chart and the title page, with the real API client over a fake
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

const FIND = '/shelf?lens=find';

afterEach(() => {
  vi.useRealTimers();
});

/** One pick of "Picked for you": a title and the reason it was picked. */
const pickOf = (n: number) => ({
  title: card(n, { titleRomaji: `Pick ${n}` }),
  reason: `Because of ${n}.`,
  source: 'engine',
});
const recsBody = (items: unknown[]) => ({
  data: items,
  meta: {
    state: 'ok',
    aiWritten: false,
    aiUnavailable: null,
    generatedAt: '2026-12-07T10:00:00.000Z',
  },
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
  return signedInHandler({}, (call) => {
    const answer = routes(call);
    if (answer !== undefined) return answer;
    // Find more also shows picks for you; unless a test scripts them, there is one.
    if (call.path.endsWith('/ai/recommendations')) return json(200, recsBody([pickOf(31)]));
    return problem(404, 'NOT_FOUND');
  });
}

describe('Shelf, Find more: the catalogue (FR-DISC-002, FR-DISC-006)', () => {
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: ['Action', 'Comedy', 'Drama'] });
    if (call.path.includes('/titles/browse')) return list([card(1), card(2), card(3)]);
    return undefined;
  });

  it('a title with no cover gets a labelled stand-in tile with the name, and a cover that will not load is tried again, then replaced', async () => {
    const app = renderApp({ route: FIND, handler: catalog });
    const grid = await screen.findByRole('list', { name: 'Titles' });
    const articles = await within(grid).findAllByRole('article');
    // Show 1 has no cover at all.
    const plain = within(articles[0]!).getByRole('img', { name: 'Show 1, no cover' });
    expect(plain.textContent).toContain('No cover');
    // Show 2 has one; make it fail twice (the second ask is after a short pause).
    const img = articles[1]!.querySelector('img')!;
    fireEvent.error(img);
    await waitFor(
      () => {
        expect(articles[1]!.querySelector('img')).not.toBe(img);
      },
      { timeout: 3000 },
    );
    fireEvent.error(articles[1]!.querySelector('img')!);
    await waitFor(() => {
      expect(within(articles[1]!).getByRole('img', { name: /no cover/ })).toBeTruthy();
    });
    expect(app.to('/titles/browse').length).toBeGreaterThan(0);
  });

  it('shows a skeleton, then poster cards with the name, facts and a typographic stand-in for a missing cover', async () => {
    const app = renderApp({ route: FIND, handler: catalog });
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
    const app = renderApp({ route: FIND, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    await pick(app, 'Format', 'TV');
    await pick(app, 'Airing status', 'Finished');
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
      route: `${FIND}&genre=Drama`,
      handler: server((call) =>
        call.path.includes('/titles/browse') ? list([]) : json(200, { data: [] }),
      ),
    });
    expect(
      await screen.findByText('No titles match these filters. Remove one to see more.'),
    ).toBeTruthy();
  });

  it('keeps the state in the address: a reload with filters in the URL applies them', async () => {
    const app = renderApp({ route: `${FIND}&format=movie&sort=start_date`, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    expect(Object.fromEntries(query(app.to('/titles/browse')[0]!))).toMatchObject({
      format: 'movie',
      sort: 'start_date',
    });
    expect(screen.getByRole('combobox', { name: 'Format' }).textContent).toBe('Movie');
    expect(screen.getByRole('combobox', { name: 'Sort by' }).textContent).toBe('Newest');
  });

  it('ignores a filter value it does not know instead of sending it', async () => {
    const app = renderApp({ route: `${FIND}&format=film&sort=chaos`, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const sent = Object.fromEntries(query(app.to('/titles/browse')[0]!));
    expect(sent).not.toHaveProperty('format');
    expect(sent).not.toHaveProperty('sort');
  });

  it('pages with "Load more" and never shows a title twice', async () => {
    const app = renderApp({
      route: FIND,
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
      route: FIND,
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

  describe('where the browser can tell the end of the list is near', () => {
    /** The observers that are watching now; `reachEnd` tells each its element came into view. */
    let watching: Set<() => void>;
    const reachEnd = () => {
      act(() => {
        for (const notify of [...watching]) notify();
      });
    };

    beforeEach(() => {
      watching = new Set();
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          private readonly notify: () => void;
          constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
            this.notify = () => {
              callback([{ isIntersecting: true }]);
            };
          }
          observe() {
            watching.add(this.notify);
          }
          unobserve() {
            watching.delete(this.notify);
          }
          disconnect() {
            watching.delete(this.notify);
          }
        },
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('loads the next page by itself, with no button to press', async () => {
      const app = renderApp({
        route: FIND,
        handler: server((call) => {
          if (call.path.endsWith('/genres')) return json(200, { data: [] });
          if (!call.path.includes('/titles/browse')) return undefined;
          return query(call).get('cursor') === null
            ? list([card(1), card(2)], { nextCursor: 'next' })
            : list([card(3)]);
        }),
      });
      await screen.findByRole('list', { name: 'Titles' });
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
      expect(app.to('/titles/browse').some((call) => query(call).has('cursor'))).toBe(false);
      reachEnd();
      await waitFor(() => {
        expect(
          within(screen.getByRole('list', { name: 'Titles' })).getAllByRole('article'),
        ).toHaveLength(3);
      });
      expect(query(app.to('/titles/browse').at(-1)!).get('cursor')).toBe('next');
    });

    it('stops after a page fails, and offers the button instead of retrying in a loop', async () => {
      const app = renderApp({
        route: FIND,
        handler: server((call) => {
          if (call.path.endsWith('/genres')) return json(200, { data: [] });
          if (!call.path.includes('/titles/browse')) return undefined;
          return query(call).get('cursor') === null
            ? list([card(1)], { nextCursor: 'next' })
            : problem(500, 'INTERNAL_ERROR');
        }),
      });
      await screen.findByRole('list', { name: 'Titles' });
      reachEnd();
      expect(await screen.findByText(/Something went wrong on our side/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
      const asked = app.to('/titles/browse').length;
      reachEnd();
      expect(app.to('/titles/browse')).toHaveLength(asked);
    });
  });

  it('labels saved results as saved when the catalog is unreachable (FR-DISC-010)', async () => {
    renderApp({
      route: FIND,
      handler: server((call) =>
        call.path.includes('/titles/browse')
          ? list([card(1)], { meta: { stale: true, source: 'cache' } })
          : json(200, { data: [] }),
      ),
    });
    expect(await screen.findByText(/Showing saved results/)).toBeTruthy();
  });

  // The first answer to a search is Akiba's own copy, sent before the catalog has been asked.
  it('labels a search answered from the copy once the catalog turns out unreachable (FR-DISC-010)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let asked = 0;
    renderApp({
      route: `${FIND}&q=frieren`,
      handler: server((call) => {
        if (!call.path.includes('/titles/search')) return json(200, { data: [] });
        asked += 1;
        return list([card(1)], { meta: { stale: asked > 2, source: 'cache' } });
      }),
    });
    await screen.findByRole('list', { name: 'Search results' });
    expect(screen.queryByText(/Showing saved results/)).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(4_000));
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(await screen.findByText(/Showing saved results/)).toBeTruthy();
    expect(asked).toBe(3);
    // Once it is labelled there is nothing left to find out.
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(asked).toBe(3);
  });

  it("shows the user's own status on the card in words (FR-DISC-007)", async () => {
    renderApp({
      route: FIND,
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
      route: FIND,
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
      route: FIND,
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
    const app = renderApp({ route: FIND, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Shelf, Find more: the seasons of one show are one tile', () => {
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
    renderApp({ route: `${FIND}&q=hero`, handler: catalog });
    const tile = await screen.findByRole('link', { name: tileName });
    expect(tile.getAttribute('href')).toBe(`/franchise/${FRANCHISE}`);
    // The seasons are behind it, not beside it: only the other show is a card of its own.
    expect(screen.queryByRole('link', { name: 'Show 10' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Show 20' })).toBeTruthy();
  });

  it('is a plain link: nothing expands, and no season is fetched until the page is opened', async () => {
    const app = renderApp({ route: `${FIND}&q=hero`, handler: catalog });
    await screen.findByRole('link', { name: tileName });
    expect(app.to('/franchises/').length).toBe(0);
    expect(screen.queryByRole('button', { name: /My Hero Academia/ })).toBeNull();
  });

  it('says how many of it you have on your shelf', async () => {
    renderApp({
      route: `${FIND}&q=hero`,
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
    expect(await screen.findByRole('link', { name: `${tileName} 1 on your shelf` })).toBeTruthy();
  });

  it('shows a title whose franchise has only itself on the page as the franchise tile all the same', async () => {
    renderApp({
      route: `${FIND}&q=hero`,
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
      route: `${FIND}&q=hero`,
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
    const app = renderApp({ route: `${FIND}&q=hero`, handler: catalog });
    await screen.findByRole('link', { name: tileName });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('Shelf, Find more: search from the top bar (FR-DISC-001)', () => {
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: ['Action'] });
    if (call.path.includes('/titles/search')) return list([card(1), card(2)]);
    if (call.path.includes('/titles/browse')) return list([card(3)]);
    if (call.path.includes('/seasons/'))
      return list([card(4)], { season: 'fall', seasonYear: 2026 });
    return undefined;
  });

  it('shows the results of a q from the address under a heading that names it', async () => {
    const app = renderApp({ route: `${FIND}&q=attack%20on%20titan`, handler: catalog });
    expect(
      await screen.findByRole('heading', { name: 'Results for “attack on titan”' }),
    ).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Search results' })).toBeTruthy();
    expect(query(app.to('/titles/search')[0]!).get('q')).toBe('attack on titan');
    expect(app.to('/titles/browse')).toHaveLength(0);
  });

  it('shows the search as a chip, and removing it returns to the whole catalogue', async () => {
    const app = renderApp({ route: `${FIND}&q=attack`, handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    await app.user.click(screen.getByRole('button', { name: 'Remove filter “attack”' }));
    expect(await screen.findByRole('heading', { name: 'The whole catalogue' })).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Active filters' })).toBeNull();
  });

  it('turns off the filters search cannot use, and says why', async () => {
    renderApp({ route: `${FIND}&q=attack`, handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Genre/ }).disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('combobox', { name: 'Airing status' }).disabled,
    ).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('combobox', { name: 'Sort by' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('combobox', { name: 'Format' }).disabled).toBe(
      false,
    );
    expect(screen.getByText(/apply when browsing/)).toBeTruthy();
  });

  it('shows neither the picks nor this season while a search is showing', async () => {
    const app = renderApp({ route: `${FIND}&q=attack`, handler: catalog });
    await screen.findByRole('list', { name: 'Search results' });
    expect(screen.queryByRole('region', { name: 'Picked for you' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'This season' })).toBeNull();
    expect(app.to('/ai/recommendations')).toHaveLength(0);
  });

  it('opens the seasonal chart from a visible link on the This season shelf', async () => {
    renderApp({ route: FIND, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const link = await screen.findByRole('link', { name: /^Seasonal chart/ });
    expect(link.getAttribute('href')).toBe('/discover/season');
    expect(screen.getByRole('list', { name: 'This season' })).toBeTruthy();
  });

  it('hides This season once any filter is on', async () => {
    renderApp({ route: `${FIND}&format=tv`, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    expect(screen.queryByRole('link', { name: /^Seasonal chart/ })).toBeNull();
  });

  it('says so when a search finds nothing', async () => {
    renderApp({
      route: `${FIND}&q=zzzz`,
      handler: server((call) =>
        call.path.includes('/titles/search') ? list([]) : json(200, { data: [] }),
      ),
    });
    expect(await screen.findByText(/Nothing matches “zzzz”/)).toBeTruthy();
  });

  it('a slow old search can never overwrite what is shown after the chip is removed', async () => {
    let releaseSlow: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const app = renderApp({
      route: `${FIND}&q=old`,
      handler: async (call) => {
        if (call.path.endsWith('/auth/refresh'))
          return json(200, { accessToken: 'a', tokenType: 'Bearer', expiresIn: 900 });
        if (call.path.endsWith('/me')) return json(200, USER);
        if (call.path.endsWith('/genres')) return json(200, { data: [] });
        if (call.path.endsWith('/ai/recommendations')) return json(200, recsBody([]));
        if (call.path.includes('/titles/search')) {
          await slow;
          return list([card(7, { titleRomaji: 'Old Result' })]);
        }
        if (call.path.includes('/titles/browse')) {
          return list([card(8, { titleRomaji: 'New Result' })]);
        }
        return problem(404, 'NOT_FOUND');
      },
    });
    await app.user.click(await screen.findByRole('button', { name: 'Remove filter “old”' }));
    expect(await screen.findByRole('link', { name: 'New Result' })).toBeTruthy();
    releaseSlow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText('Old Result')).toBeNull();
    expect(screen.getByRole('link', { name: 'New Result' })).toBeTruthy();
  });
});

describe('Shelf: the lens tabs', () => {
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: [] });
    if (call.path.includes('/titles/browse')) return list([card(1)]);
    return undefined;
  });

  it('shows Find more as the selected tab when the address says so', async () => {
    renderApp({ route: FIND, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    const find = screen.getByRole('tab', { name: 'Find more' });
    expect(find.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /^My shelf/ }).getAttribute('aria-selected')).toBe(
      'false',
    );
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(find.id);
    expect(find.getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('tab', { name: /^My shelf/ }).getAttribute('tabindex')).toBe('-1');
  });

  it('moves between the lenses with Left and Right', async () => {
    const app = renderApp({ route: FIND, handler: catalog });
    await screen.findByRole('list', { name: 'Titles' });
    screen.getByRole('tab', { name: 'Find more' }).focus();
    await app.user.keyboard('{ArrowLeft}');
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /^My shelf/ }).getAttribute('aria-selected')).toBe(
        'true',
      );
    });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^My shelf/ }));
    await app.user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Find more' }));
  });
});

describe('Shelf, Find more: results, chips and the genre checklist (FR-DISC-011)', () => {
  const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama'];
  const catalog = server((call) => {
    if (call.path.endsWith('/genres')) return json(200, { data: GENRES });
    if (call.path.includes('/titles/search')) return list([card(5)]);
    if (call.path.includes('/titles/browse')) return list([card(1), card(2), card(3)]);
    return undefined;
  });
  const lastBrowse = (app: App) => query(app.to('/titles/browse').at(-1)!);
  const picked = () =>
    within(screen.getByRole('list', { name: 'Active filters' }))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter((label) => label !== null);

  it('stacks the filters, the chips, the picks and then the catalogue results', async () => {
    const app = renderApp({ route: `${FIND}&format=tv&genre=Action`, handler: catalog });
    const grid = await screen.findByRole('list', { name: 'Titles' });
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const format = screen.getByRole('combobox', { name: 'Format' });
    const chips = screen.getByRole('list', { name: 'Active filters' });
    const picks = screen.getByRole('region', { name: 'Picked for you' });
    expect(before(format, chips)).toBe(true);
    expect(before(chips, picks)).toBe(true);
    expect(before(picks, grid)).toBe(true);
    expect(screen.getByRole('heading', { name: 'The whole catalogue' })).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
    expect(app.to('/ai/recommendations')).toHaveLength(1);
    expect(screen.getByText('3 titles')).toBeTruthy();
  });

  it('shows every active filter as a chip, removes one on click, and clears all with one button', async () => {
    const app = renderApp({
      route: `${FIND}&format=tv&status=releasing&genre=Action&genre=Comedy&sort=score`,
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
    const app = renderApp({ route: FIND, handler: catalog });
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
    const app = renderApp({ route: FIND, handler: catalog });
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
      route: `${FIND}&genre=Action&genre=action&genre=B&genre=C&genre=D&genre=E&genre=F`,
      handler: catalog,
    });
    await screen.findByRole('list', { name: 'Titles' });
    expect(lastBrowse(app).getAll('genre')).toEqual(['Action', 'B', 'C', 'D', 'E']);
  });

  it('says nothing matches, and offers to clear the filters', async () => {
    const app = renderApp({
      route: `${FIND}&genre=Drama&genre=Action`,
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
    // The picks rail has the same button when its picks are filtered away; here it has picks.
    await app.user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
  });

  it('offers Most popular, Highest rated and Newest, and the picks follow the sort chosen', async () => {
    const scored = (n: number, score: number, year: number) => ({
      ...pickOf(n),
      title: { ...card(n), titleRomaji: `Pick ${n}`, averageScore: score, seasonYear: year },
    });
    const body = recsBody([scored(31, 70, 2020), scored(32, 90, 2018), scored(33, 90, 2024)]);
    const app = renderApp({
      route: FIND,
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: GENRES });
        if (call.path.includes('/titles/browse')) return list([card(1)]);
        if (call.path.endsWith('/ai/recommendations')) return json(200, body);
        return undefined;
      }),
    });
    const links = () =>
      within(screen.getByRole('list', { name: 'Picks for you' }))
        .getAllByRole('link')
        .map((link) => link.textContent);
    await screen.findByRole('list', { name: 'Picks for you' });
    // Without a sort the picks keep the order the server ranked them in (best match).
    expect(links()).toEqual(['Pick 31', 'Pick 32', 'Pick 33']);
    await app.user.click(screen.getByRole('combobox', { name: 'Sort by' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Most popular',
      'Highest rated',
      'Newest',
    ]);
    await app.user.click(screen.getByRole('option', { name: 'Highest rated' }));
    await waitFor(() => {
      expect(links()).toEqual(['Pick 32', 'Pick 33', 'Pick 31']);
    });
    // The same picks in another order: the server is not asked again for them.
    expect(app.to('/ai/recommendations')).toHaveLength(1);
  });

  it('asks for the picks with the same filters as the catalogue below', async () => {
    const app = renderApp({
      route: `${FIND}&format=tv&status=releasing&genre=Action&genre=Comedy`,
      handler: catalog,
    });
    await screen.findByRole('list', { name: 'Picks for you' });
    const asked = query(app.to('/ai/recommendations')[0]!);
    expect(asked.get('format')).toBe('tv');
    expect(asked.get('status')).toBe('releasing');
    expect(asked.getAll('genre')).toEqual(['Action', 'Comedy']);
    expect(asked.get('limit')).toBe('12');
    expect(screen.getByText('TV · Airing · Action, Comedy')).toBeTruthy();
    await screen.findByRole('list', { name: 'Titles' });
    expect(lastBrowse(app).get('format')).toBe('tv');
  });

  it('reports a failing picks rail quietly, with a retry, and leaves the catalogue alone', async () => {
    let healthy = false;
    const app = renderApp({
      route: FIND,
      handler: server((call) => {
        if (call.path.endsWith('/genres')) return json(200, { data: GENRES });
        if (call.path.includes('/titles/browse')) return list([card(1)]);
        if (call.path.endsWith('/ai/recommendations')) {
          return healthy ? json(200, recsBody([pickOf(31)])) : problem(503, 'SERVICE_UNAVAILABLE');
        }
        return undefined;
      }),
    });
    expect(await screen.findByText(/picks could not be loaded/)).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Titles' })).toBeTruthy();
    healthy = true;
    await app.user.click(screen.getByRole('button', { name: 'Reload picks' }));
    expect(await screen.findByRole('list', { name: 'Picks for you' })).toBeTruthy();
  });

  it('redirects an old Discover address to Find more, keeping the filters and dropping the view', async () => {
    const app = renderApp({
      route: '/discover?view=for-you&format=tv&genre=Action',
      handler: catalog,
    });
    await screen.findByRole('list', { name: 'Titles' });
    expect(screen.getByRole('tab', { name: 'Find more' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(picked()).toEqual(['Remove filter TV', 'Remove filter Action']);
    const sent = lastBrowse(app);
    expect(sent.get('format')).toBe('tv');
    expect(sent.getAll('genre')).toEqual(['Action']);
    expect(sent.has('view')).toBe(false);
  });

  it('redirects an old Discover search to the Find more results', async () => {
    renderApp({ route: '/discover?q=attack', handler: catalog });
    expect(await screen.findByRole('heading', { name: 'Results for “attack”' })).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Search results' })).toBeTruthy();
  });

  it('has no accessibility violations with chips and the genre menu open', async () => {
    const app = renderApp({ route: `${FIND}&format=tv&genre=Action`, handler: catalog });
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
    expect(screen.getByRole('link', { name: 'Back to Find more' })).toBeTruthy();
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
  it('lists Home, Shelf and On air in the main navigation and marks Shelf when current', async () => {
    renderApp({
      route: FIND,
      handler: server((call) =>
        call.path.includes('/titles/browse') ? list([]) : json(200, { data: [] }),
      ),
    });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Shelf' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Home' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'On air' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'Discover' })).toBeNull();
  });
});

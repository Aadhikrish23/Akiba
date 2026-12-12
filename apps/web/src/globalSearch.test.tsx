import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, renderApp, signedInHandler, violations, type Call } from './test/render';

/**
 * The search overlay in the top bar (opened with the button, `/` or Ctrl+K): your own shows first,
 * then the catalogue with Plan and Watch, then genres, which open the Shelf filtered. Real API
 * client over a fake network.
 */

const META = { stale: false, source: 'anilist' };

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
  libraryStatus: null,
  libraryEntryId: null,
  ...extra,
});

const entry = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-aaaa-4000-8000-${String(n).padStart(12, '0')}`,
  title: card(n, { libraryStatus: 'watching' }),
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

/** The full entry the server answers with after a change. */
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

const query = (call: Call): URLSearchParams => new URLSearchParams(call.search);

interface Script {
  readonly mine?: unknown[];
  readonly titles?: unknown[];
  readonly genres?: string[];
  readonly extra?: (call: Call) => Response | undefined;
}

/** A signed-in server: Show 1 is on the shelf (watching), Show 2 and Show 3 are not. */
function server(script: Script = {}) {
  const { mine = [entry(1)], titles = [card(1), card(2), card(3)], genres = [] } = script;
  return signedInHandler({}, (call) => {
    const override = script.extra?.(call);
    if (override !== undefined) return override;
    if (call.path.endsWith('/genres')) return json(200, { data: genres });
    if (call.method === 'GET' && call.path.endsWith('/library')) {
      return json(200, { data: mine, nextCursor: null });
    }
    if (call.path.includes('/titles/search')) {
      return json(200, { data: titles, nextCursor: null, meta: META });
    }
    return problem(404, 'NOT_FOUND');
  });
}

const OPEN = { name: /Search shows and genres/ };
const trigger = () => screen.findByRole('button', OPEN);

async function openByButton(
  handler: Parameters<typeof renderApp>[0] extends infer O
    ? NonNullable<O extends { handler?: infer H } ? H : never>
    : never,
) {
  const app = renderApp({ route: '/shelf?lens=find', handler });
  await app.user.click(await trigger());
  const dialog = await screen.findByRole('dialog');
  return { app, dialog };
}

async function search(app: ReturnType<typeof renderApp>, text: string) {
  await app.user.type(screen.getByRole('searchbox', { name: 'Search shows and genres' }), text);
}

describe('Global search: opening and closing', () => {
  it('opens from the top bar button, with the cursor in the search box', async () => {
    const { dialog } = await openByButton(server());
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const box = within(dialog).getByRole('searchbox', { name: 'Search shows and genres' });
    await waitFor(() => {
      expect(document.activeElement).toBe(box);
    });
    expect(screen.getByRole('button', OPEN).getAttribute('aria-expanded')).toBe('true');
  });

  it('opens with the / key from anywhere on the page', async () => {
    const app = renderApp({ route: '/shelf?lens=find', handler: server() });
    await trigger();
    await app.user.keyboard('/');
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('opens with Ctrl+K', async () => {
    const app = renderApp({ route: '/shelf?lens=find', handler: server() });
    await trigger();
    await app.user.keyboard('{Control>}k{/Control}');
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('does not steal the / key while typing in a field', async () => {
    const app = renderApp({ route: '/shelf?lens=find', handler: server() });
    await trigger();
    const field = document.createElement('input');
    document.body.append(field);
    try {
      field.focus();
      await app.user.keyboard('/');
      expect(field.value).toBe('/');
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      field.remove();
    }
  });

  it('closes with Escape and puts focus back on the button that opened it', async () => {
    const { app } = await openByButton(server());
    await app.user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(screen.getByRole('button', OPEN));
  });

  it('closes from the Esc button and from the scrim', async () => {
    const { app } = await openByButton(server());
    await app.user.click(screen.getByRole('button', { name: 'Esc' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await app.user.click(screen.getByRole('button', OPEN));
    await screen.findByRole('dialog');
    await app.user.click(screen.getByRole('button', { name: 'Close search' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

describe('Global search: results', () => {
  it('shows your own shows first with their status and a +1 while you are watching them', async () => {
    const { app, dialog } = await openByButton(
      server({
        extra: (call) =>
          call.path.endsWith('/progress')
            ? json(200, {
                data: detail(1, { progress: 4 }),
                suggestComplete: false,
              })
            : undefined,
      }),
    );
    await search(app, 'show');
    const mine = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    const hit = within(mine).getByRole('link', { name: 'Show 1' });
    expect(hit.getAttribute('href')).toBe('/title/00000000-0000-4000-8000-000000000001');
    expect(within(mine).getByText('Watching')).toBeTruthy();
    expect(mine.textContent).toContain('3 of 12 watched');
    // The library was asked with the same words.
    expect(query(app.to('/library')[0]!).get('q')).toBe('show');

    await app.user.click(within(mine).getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]!.body).toEqual({ delta: 1 });
    await waitFor(() => {
      expect(mine.textContent).toContain('4 of 12 watched');
    });
  });

  it('gives a finished show its status but no +1', async () => {
    const { app, dialog } = await openByButton(
      server({ mine: [entry(1, { status: 'completed', progress: 12 })] }),
    );
    await search(app, 'show');
    const mine = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    expect(within(mine).getByText('Completed')).toBeTruthy();
    expect(within(mine).queryByRole('button', { name: /\+1 episode/ })).toBeNull();
  });

  it('shows the rest of the catalogue with Plan and Watch, and not a show twice', async () => {
    const { app, dialog } = await openByButton(server());
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    // Show 1 is on the shelf, so it is listed there and not here.
    expect(within(catalogue).queryByRole('link', { name: 'Show 1' })).toBeNull();
    expect(within(catalogue).getByRole('link', { name: 'Show 2' })).toBeTruthy();
    expect(within(catalogue).getByRole('link', { name: 'Show 3' })).toBeTruthy();
    expect(within(catalogue).getAllByRole('button', { name: /^Plan / })).toHaveLength(2);
    expect(query(app.to('/titles/search')[0]!).get('q')).toBe('show');
  });

  it('Plan puts the show on the shelf as planned and shows the new status', async () => {
    const { app, dialog } = await openByButton(
      server({
        extra: (call) =>
          call.method === 'POST' && call.path.endsWith('/library')
            ? json(201, { data: detail(2, { status: 'planned', progress: 0 }) })
            : undefined,
      }),
    );
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.click(within(catalogue).getByRole('button', { name: 'Plan Show 2' }));
    const shelf = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    expect(within(shelf).getByText('Planned')).toBeTruthy();
    const posts = app.to('/library').filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      titleId: '00000000-0000-4000-8000-000000000002',
      status: 'planned',
    });
    expect(within(catalogue).queryByRole('button', { name: 'Plan Show 2' })).toBeNull();
    // Show 3 is untouched.
    expect(within(catalogue).getByRole('button', { name: 'Plan Show 3' })).toBeTruthy();
  });

  it('Watch puts the show on the shelf as watching', async () => {
    const { app, dialog } = await openByButton(
      server({
        extra: (call) =>
          call.method === 'POST' && call.path.endsWith('/library')
            ? json(201, { data: detail(3, { progress: 0 }) })
            : undefined,
      }),
    );
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.click(within(catalogue).getByRole('button', { name: 'Watch Show 3' }));
    const shelf = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    expect(within(shelf).getAllByText('Watching').length).toBeGreaterThan(0);
    const posts = app.to('/library').filter((call) => call.method === 'POST');
    expect(posts[0]!.body).toEqual({
      titleId: '00000000-0000-4000-8000-000000000003',
      status: 'watching',
    });
  });

  it('says so when adding fails, and keeps the buttons', async () => {
    const { app, dialog } = await openByButton(
      server({
        extra: (call) =>
          call.method === 'POST' && call.path.endsWith('/library')
            ? problem(500, 'INTERNAL_ERROR')
            : undefined,
      }),
    );
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.click(within(catalogue).getByRole('button', { name: 'Plan Show 2' }));
    expect((await within(catalogue).findByRole('alert')).textContent).not.toBe('');
    expect(within(catalogue).getByRole('button', { name: 'Plan Show 2' })).toBeTruthy();
  });

  it('lists matching genres as links that open the Shelf filtered by that genre', async () => {
    const { app, dialog } = await openByButton(server({ genres: ['Romance', 'Action'] }));
    await search(app, 'rom');
    const genres = await within(dialog).findByRole('region', { name: 'Genre matches' });
    const link = within(genres).getByRole('link', { name: 'Romance' });
    expect(link.getAttribute('href')).toBe('/shelf?lens=find&genre=Romance');
    expect(within(genres).queryByRole('link', { name: 'Action' })).toBeNull();
  });

  it('follows a genre link to the Shelf with that genre ticked, and closes', async () => {
    const { app } = await openByButton(server({ genres: ['Romance'] }));
    await search(app, 'rom');
    await app.user.click(await screen.findByRole('link', { name: 'Romance' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(await screen.findByRole('button', { name: 'Remove filter Romance' })).toBeTruthy();
  });

  it('offers "See every result" to the Find more lens with the words typed', async () => {
    const { app, dialog } = await openByButton(server());
    await search(app, 'show 2');
    const all = await within(dialog).findByRole('link', { name: /^See every result/ });
    expect(all.getAttribute('href')).toBe('/shelf?lens=find&q=show%202');
  });

  it('says so when nothing matches', async () => {
    const { app, dialog } = await openByButton(server({ mine: [], titles: [] }));
    await search(app, 'zzzz');
    expect(await within(dialog).findByText(/Nothing matches “zzzz”/)).toBeTruthy();
    expect(within(dialog).queryByRole('link', { name: /^See every result/ })).toBeNull();
  });

  it('reports a failing search plainly', async () => {
    const { app, dialog } = await openByButton(
      server({
        extra: (call) =>
          call.path.includes('/titles/search') ? problem(503, 'SOURCES_UNAVAILABLE') : undefined,
      }),
    );
    await search(app, 'show');
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(
      /Something went wrong|unavailable/i,
    );
  });
});

describe('Global search: scopes', () => {
  async function ready() {
    const opened = await openByButton(server({ genres: ['Showcase'] }));
    await search(opened.app, 'show');
    await within(opened.dialog).findByRole('region', { name: 'In the catalogue' });
    return opened;
  }

  it('offers Everything, My shelf and Not on my shelf as a radio group, Everything first', async () => {
    const { dialog } = await openByButton(server());
    const group = within(dialog).getByRole('radiogroup', { name: 'Search in' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.textContent)).toEqual([
      'Everything',
      'My shelf',
      'Not on my shelf',
    ]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ]);
  });

  it('shows only your own shows under My shelf, with no catalogue and no genres', async () => {
    const { app, dialog } = await ready();
    expect(within(dialog).getByRole('region', { name: 'Genre matches' })).toBeTruthy();
    await app.user.click(within(dialog).getByRole('radio', { name: 'My shelf' }));
    expect(
      within(dialog).getByRole('radio', { name: 'My shelf' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(within(dialog).getByRole('region', { name: 'Results on your shelf' })).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: 'In the catalogue' })).toBeNull();
    expect(within(dialog).queryByRole('region', { name: 'Genre matches' })).toBeNull();
    expect(within(dialog).queryByRole('link', { name: /^See every result/ })).toBeNull();
  });

  it('hides your own shows under Not on my shelf', async () => {
    const { app, dialog } = await ready();
    await app.user.click(within(dialog).getByRole('radio', { name: 'Not on my shelf' }));
    expect(within(dialog).queryByRole('region', { name: 'Results on your shelf' })).toBeNull();
    const catalogue = within(dialog).getByRole('region', { name: 'In the catalogue' });
    expect(within(catalogue).getByRole('link', { name: 'Show 2' })).toBeTruthy();
  });

  it('brings everything back under Everything', async () => {
    const { app, dialog } = await ready();
    await app.user.click(within(dialog).getByRole('radio', { name: 'My shelf' }));
    await app.user.click(within(dialog).getByRole('radio', { name: 'Everything' }));
    expect(within(dialog).getByRole('region', { name: 'Results on your shelf' })).toBeTruthy();
    expect(within(dialog).getByRole('region', { name: 'In the catalogue' })).toBeTruthy();
  });
});

describe('Global search: keyboard and accessibility', () => {
  it('moves into the results with ArrowDown, down the list, and back to the box with ArrowUp', async () => {
    const { app, dialog } = await openByButton(server());
    await search(app, 'show');
    await within(dialog).findByRole('region', { name: 'In the catalogue' });
    const box = within(dialog).getByRole('searchbox', { name: 'Search shows and genres' });
    expect(document.activeElement).toBe(box);

    await app.user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(within(dialog).getByRole('link', { name: 'Show 1' }));
    await app.user.keyboard('{ArrowDown}');
    expect(document.activeElement).not.toBe(box);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await app.user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(within(dialog).getByRole('link', { name: 'Show 1' }));
    await app.user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(box);
  });

  it('opens the first result with Enter in the box', async () => {
    const { app } = await openByButton(server());
    await search(app, 'show');
    await screen.findByRole('region', { name: 'Results on your shelf' });
    await app.user.keyboard('{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // The title page asked for Show 1.
    await waitFor(() => {
      expect(
        app.calls.some((call) =>
          call.path.endsWith('/titles/00000000-0000-4000-8000-000000000001'),
        ),
      ).toBe(true);
    });
  });

  it('has no accessibility violations with results showing', async () => {
    const { app, dialog } = await openByButton(server({ genres: ['Showcase'] }));
    await search(app, 'show');
    await within(dialog).findByRole('region', { name: 'In the catalogue' });
    // The overlay is rendered into the body, outside the app's own container.
    expect(await violations(document.body)).toEqual([]);
  });

  it('has no accessibility violations when idle', async () => {
    await openByButton(server());
    expect(await violations(document.body)).toEqual([]);
  });
});

describe('Global search: after adding, stale answers, long text', () => {
  const adding = (n: number, status: string) => (call: Call) =>
    call.method === 'POST' && call.path.endsWith('/library')
      ? json(201, {
          data: detail(n, { status, progress: 0, title: card(n, { libraryStatus: status }) }),
        })
      : undefined;

  it('keeps the focus in the dialog after Plan, and Escape still closes', async () => {
    const { app, dialog } = await openByButton(server({ extra: adding(2, 'planned') }));
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.click(within(catalogue).getByRole('button', { name: 'Plan Show 2' }));
    const shelf = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    await waitFor(() => {
      expect(shelf.contains(document.activeElement)).toBe(true);
    });
    expect(within(shelf).getByText('Planned')).toBeTruthy();
    await app.user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('closes with Escape even when the focus has fallen to the page', async () => {
    const { app } = await openByButton(server());
    (document.activeElement as HTMLElement).blur();
    await app.user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('moves a watched show to "On your shelf" with a +1', async () => {
    const { app, dialog } = await openByButton(server({ extra: adding(3, 'watching') }));
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.click(within(catalogue).getByRole('button', { name: 'Watch Show 3' }));
    const shelf = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    expect(within(shelf).getByRole('link', { name: 'Show 3' })).toBeTruthy();
    expect(within(shelf).getByRole('button', { name: '+1 episode of Show 3' })).toBeTruthy();
    expect(
      within(await within(dialog).findByRole('region', { name: 'In the catalogue' })).queryByRole(
        'link',
        { name: 'Show 3' },
      ),
    ).toBeNull();
  });

  it('disables rows from an earlier query until the newer results arrive', async () => {
    const base = server();
    const { app, dialog } = await openByButton(async (call) => {
      if (call.path.includes('/titles/search') && query(call).get('q') === 'show 2') {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      return base(call);
    });
    await search(app, 'show');
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.type(screen.getByRole('searchbox'), ' 2');
    expect(
      within(catalogue).getByRole('button', { name: 'Plan Show 2' }).closest('[inert]'),
    ).not.toBeNull();
    expect(await within(dialog).findByText('Searching…')).toBeTruthy();
  });

  it('caps the box at 100 characters and shows a counter', async () => {
    const { app } = await openByButton(server());
    const box = screen.getByRole<HTMLInputElement>('searchbox');
    await app.user.click(box);
    await app.user.paste('a'.repeat(20000));
    expect(box.value).toHaveLength(100);
    expect(screen.getByText('100/100')).toBeTruthy();
  });

  it('opens empty with the last search under Recent', async () => {
    const { app, dialog } = await openByButton(server());
    await search(app, 'show');
    await within(dialog).findByRole('region', { name: 'In the catalogue' });
    await app.user.keyboard('{Escape}');
    await app.user.click(screen.getByRole('button', OPEN));
    const box = await screen.findByRole<HTMLInputElement>('searchbox');
    expect(box.value).toBe('');
    expect(await screen.findByRole('button', { name: 'show' })).toBeTruthy();
  });

  it('keeps a search under Recent only when it found something, was short and had words', async () => {
    const long = 'a very long search that nobody would want to see again '.repeat(2).slice(0, 80);
    const base = server({ mine: [], titles: [card(2)] });
    const { app } = await openByButton((call) =>
      call.path.includes('/titles/search') && query(call).get('q') === 'zzzz'
        ? json(200, { data: [], nextCursor: null, meta: META })
        : base(call),
    );
    for (const [text, answer] of [
      ['zzzz', /Nothing matches/],
      ['!!!', /See every result/],
      [long, /See every result/],
      ['show', /See every result/],
    ] as const) {
      await app.user.click(await screen.findByRole('searchbox'));
      await app.user.paste(text);
      await screen.findByText(answer);
      await app.user.keyboard('{Escape}');
      await app.user.click(screen.getByRole('button', OPEN));
    }
    expect(await screen.findByRole('button', { name: 'show' })).toBeTruthy();
    for (const junk of ['zzzz', '!!!', long.trim()]) {
      expect(screen.queryByRole('button', { name: junk })).toBeNull();
    }
  });

  it('drops junk already stored under Recent', async () => {
    localStorage.setItem(
      'akiba.recentSearches',
      JSON.stringify(['🎉🎉', 'x'.repeat(300), 'naruto']),
    );
    const { dialog } = await openByButton(server());
    expect(within(dialog).getByRole('button', { name: 'naruto' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '🎉🎉' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'x'.repeat(300) })).toBeNull();
  });

  it('stands a show with no cover on a tile with its title, not one letter', async () => {
    const { app, dialog } = await openByButton(
      server({ mine: [], titles: [card(7, { titleRomaji: 'Nichijou' })] }),
    );
    await search(app, 'nichi');
    const row = (await within(dialog).findByRole('link', { name: 'Nichijou' })).closest('li')!;
    expect(row.querySelector('.cover-ph-name')?.textContent).toBe('Nichijou');
  });

  it('puts a genre the words name before the shows', async () => {
    const { app, dialog } = await openByButton(server({ genres: ['Show'] }));
    await search(app, 'show');
    const genres = await within(dialog).findByRole('region', { name: 'Genre matches' });
    const catalogue = await within(dialog).findByRole('region', { name: 'In the catalogue' });
    expect(
      genres.compareDocumentPosition(catalogue) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows a readable name for a title made of masked symbols', async () => {
    const { app, dialog } = await openByButton(
      server({
        mine: [],
        titles: [card(5, { titleRomaji: '●● no Mahou', titleEnglish: 'Frieren: Magic' })],
      }),
    );
    await search(app, 'fri');
    expect(await within(dialog).findByRole('link', { name: /Frieren: Magic/ })).toBeTruthy();
  });

  it('opens with / while a checkbox has the focus', async () => {
    const app = renderApp({ route: '/shelf?lens=find', handler: server() });
    await trigger();
    const box = document.createElement('input');
    box.type = 'checkbox';
    document.body.append(box);
    try {
      box.focus();
      await app.user.keyboard('/');
      expect(await screen.findByRole('dialog')).toBeTruthy();
    } finally {
      box.remove();
    }
  });

  it('never shows a raw source label such as TV_SHORT', async () => {
    const { app, dialog } = await openByButton(
      server({
        mine: [],
        titles: [card(6, { kind: 'tv_short', format: 'TV_SHORT', episodesTotal: 13 })],
      }),
    );
    await search(app, 'show');
    const row = (await within(dialog).findByRole('link', { name: 'Show 6' })).closest('li')!;
    expect(row.textContent).toContain('TV short');
    expect(row.textContent).not.toMatch(/TV_SHORT/);
  });

  it('shows your own shows before the catalogue has answered', async () => {
    const base = server();
    const { app, dialog } = await openByButton(async (call) => {
      if (call.path.includes('/titles/search')) {
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      return base(call);
    });
    await search(app, 'show');
    const shelf = await within(dialog).findByRole('region', { name: 'Results on your shelf' });
    expect(within(dialog).queryByRole('region', { name: 'In the catalogue' })).toBeNull();
    expect(within(shelf).getByRole('link', { name: 'Show 1' })).toBeTruthy();
    expect(await within(dialog).findByRole('region', { name: 'In the catalogue' })).toBeTruthy();
  });
});

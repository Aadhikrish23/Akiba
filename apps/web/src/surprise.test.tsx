import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, renderApp, signedInHandler } from './test/render';

/** "Surprise me" on Home: one pick on a ticket, kept into Plan to watch only when asked. */

const id = '00000000-0000-4000-8000-000000000001';
const picks = (data: unknown[], state = 'ok') =>
  json(200, {
    data,
    meta: { state, aiWritten: false, aiUnavailable: null, generatedAt: '2026-12-10T10:00:00.000Z' },
  });
const pick = {
  title: {
    id,
    kind: 'tv',
    titleRomaji: 'Lucky One',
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
  },
  reason: 'Because you rated Frieren 9.',
  source: 'engine',
};

const server = (answer: () => Response) =>
  signedInHandler({}, (call) => {
    if (call.path.endsWith('/ai/recommendations')) return answer();
    if (call.path.includes('/library')) {
      return call.method === 'GET'
        ? json(200, { data: [], nextCursor: null })
        : problem(500, 'INTERNAL');
    }
    return problem(404, 'NOT_FOUND');
  });

describe('Surprise me', () => {
  it('asks only when pressed, shows the pick with its reason, and says when keeping fails', async () => {
    const app = renderApp({ route: '/', handler: server(() => picks([pick])) });
    const go = await screen.findByRole('button', { name: 'Print me a ticket' });
    expect(app.to('/ai/recommendations')).toHaveLength(0);
    await app.user.click(screen.getByRole('button', { name: 'Drama' }));
    await app.user.click(go);
    const box = await screen.findByRole('dialog', { name: 'Your surprise pick' });
    expect(await within(box).findByRole('link', { name: 'Lucky One' })).toBeTruthy();
    expect(
      within(box).getByText(
        'It fits your Drama mood: Drama is one of its genres. Because you rated Frieren 9.',
      ),
    ).toBeTruthy();
    const asked = app.to('/ai/recommendations')[0]!.search;
    expect(asked).toContain('mode=surprise');
    expect(asked).toContain('genre=Drama');
    await app.user.click(within(box).getByRole('button', { name: 'Keep ticket' }));
    expect(await within(box).findByRole('alert')).toBeTruthy();
    await app.user.click(within(box).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Your surprise pick' })).toBeNull();
  });

  it('says why the pick fits the mood even when the reason already names that genre', async () => {
    const app = renderApp({
      route: '/',
      handler: server(() => picks([{ ...pick, reason: 'Same genres: Comedy, Action.' }])),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Comedy' }));
    await app.user.click(screen.getByRole('button', { name: 'Print me a ticket' }));
    expect(
      await screen.findByText(
        'It fits your Comedy mood: Comedy is one of its genres. Same genres: Comedy, Action.',
      ),
    ).toBeTruthy();
  });

  it('says what to do when there is not enough to go on', async () => {
    const app = renderApp({
      route: '/',
      handler: server(() => picks([], 'not_enough_data')),
    });
    await app.user.click(await screen.findByRole('button', { name: 'Print me a ticket' }));
    expect(await screen.findByText(/Add or rate a few shows first/)).toBeTruthy();
  });
});

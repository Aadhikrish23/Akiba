import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, renderApp, signedInHandler } from './test/render';

/** "Your taste" on Home: genres, totals and favourites from the library, or a nudge to watch more. */

const card = (id: string, name: string) => ({
  id,
  kind: 'tv',
  titleRomaji: name,
  titleEnglish: null,
  titleNative: null,
  coverUrl: `https://img.example/${id}.jpg`,
  format: 'TV',
  status: 'finished',
  episodesTotal: 12,
  season: 'fall',
  seasonYear: 2024,
  averageScore: 80,
  libraryStatus: 'completed',
  libraryEntryId: null,
});

const server = (taste: unknown) =>
  signedInHandler({}, (call) => {
    if (call.path.endsWith('/library/taste')) return json(200, { data: taste });
    if (call.path.includes('/library')) return json(200, { data: [], nextCursor: null });
    return problem(404, 'NOT_FOUND');
  });

describe('Your taste', () => {
  it('names the top genre, draws the chart, and shows totals and favourites', async () => {
    renderApp({
      route: '/',
      handler: server({
        enough: true,
        genres: [
          { name: 'Drama', score: 100 },
          { name: 'Action', score: 70 },
          { name: 'Romance', score: 40 },
        ],
        topStudio: 'Studio One',
        hours: 1234,
        episodes: 2900,
        finished: 41,
        meanRating: 8.25,
        favorites: [
          { title: card('00000000-0000-4000-8000-000000000001', 'Best One'), rating: 10 },
        ],
      }),
    });
    const section = await screen.findByRole('region', { name: /Your taste, the drama fan/ });
    expect(
      within(section).getByRole('img', { name: /Genre chart: Drama 100%, Action 70%/ }),
    ).toBeTruthy();
    expect(within(section).getByText('1,234')).toBeTruthy();
    expect(within(section).getByText('41')).toBeTruthy();
    expect(within(section).getByText(/You lean drama, action and romance\./)).toBeTruthy();
    expect(within(section).getByText(/most watched studio is Studio One/)).toBeTruthy();
    expect(within(section).getByRole('img', { name: 'Best One, rated 10' })).toBeTruthy();
  });

  it('asks for a few more shows instead of guessing', async () => {
    renderApp({
      route: '/',
      handler: server({
        enough: false,
        genres: [],
        topStudio: null,
        hours: 0,
        episodes: 0,
        finished: 0,
        meanRating: null,
        favorites: [],
      }),
    });
    const section = await screen.findByRole('region', { name: 'Your taste' });
    expect(within(section).getByText(/Watch or finish a few shows/)).toBeTruthy();
    expect(within(section).getByRole('link', { name: 'Find more' }).getAttribute('href')).toBe(
      '/shelf?lens=find',
    );
    expect(within(section).queryByRole('img')).toBeNull();
  });
});

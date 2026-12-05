import { describe, expect, it } from 'vitest';
import { FakeNet, ManualTime, jsonResponse } from '../../testing/sources.js';
import { createAniListAdapter } from './anilistAdapter.js';

/** The bulk lookup the library import uses: titles by AniList or MyAnimeList ID, 50 a request. */

const media = (id: number, idMal: number | null) => ({
  id,
  idMal,
  title: { romaji: `Title ${id}`, english: null, native: null },
  format: 'TV',
  status: 'FINISHED',
  episodes: 12,
});

function adapterFor(net: FakeNet) {
  const time = new ManualTime();
  return createAniListAdapter({
    fetch: net.fetch,
    now: time.now,
    sleep: time.sleep,
    random: () => 0,
    requestsPerMinute: 6000,
  });
}

describe('AniList adapter: getTitlesByIds', () => {
  it('asks by MyAnimeList ID with idMal_in and returns normalised titles', async () => {
    const net = new FakeNet(() =>
      jsonResponse(200, {
        data: {
          Page: {
            pageInfo: { currentPage: 1, hasNextPage: false },
            media: [media(16498, 16498), media(5114, 5114)],
          },
        },
      }),
    );
    const found = await adapterFor(net).getTitlesByIds?.('mal', ['16498', '5114', '999']);
    expect(found?.map((title) => title.externalIds)).toEqual([
      { anilist: '16498', mal: '16498' },
      { anilist: '5114', mal: '5114' },
    ]);
    expect(net.requests).toHaveLength(1);
    expect(net.requests[0]?.body?.['query']).toContain('idMal_in: $idMals');
    expect(net.variables(0)).toEqual({ idMals: [16498, 5114, 999], page: 1, perPage: 50 });
  });

  it('asks by AniList ID with id_in', async () => {
    const net = new FakeNet(() =>
      jsonResponse(200, {
        data: {
          Page: { pageInfo: { currentPage: 1, hasNextPage: false }, media: [media(7, null)] },
        },
      }),
    );
    const found = await adapterFor(net).getTitlesByIds?.('anilist', ['7']);
    expect(found?.[0]?.externalIds).toEqual({ anilist: '7' });
    expect(net.variables(0)).toEqual({ ids: [7], page: 1, perPage: 50 });
  });

  it('sends at most 50 IDs a request, drops duplicates and anything that is not an ID', async () => {
    const net = new FakeNet(() =>
      jsonResponse(200, {
        data: { Page: { pageInfo: { currentPage: 1, hasNextPage: false }, media: [] } },
      }),
    );
    const ids = Array.from({ length: 120 }, (_, index) => String(index + 1));
    await adapterFor(net).getTitlesByIds?.('mal', [...ids, '5', 'abc', '-3', '0']);
    expect(net.requests).toHaveLength(3);
    expect(
      net.requests.map(
        (request) => (request.body?.['variables'] as { idMals: number[] }).idMals.length,
      ),
    ).toEqual([50, 50, 20]);
  });

  it('makes no request for no usable IDs', async () => {
    const net = new FakeNet(() => jsonResponse(500, {}));
    expect(await adapterFor(net).getTitlesByIds?.('mal', ['x'])).toEqual([]);
    expect(net.requests).toHaveLength(0);
  });

  it('fails as a source error when AniList is down, so the caller can wait', async () => {
    const net = new FakeNet(() => jsonResponse(503, {}));
    await expect(adapterFor(net).getTitlesByIds?.('mal', ['1'])).rejects.toMatchObject({
      source: 'anilist',
    });
  });
});

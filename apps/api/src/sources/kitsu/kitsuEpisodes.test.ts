import { describe, expect, it } from 'vitest';
import { createAniListAdapter } from '../anilist/anilistAdapter.js';
import { SourceGateway, SourcesUnavailableError } from '../gateway.js';
import { createJikanAdapter } from '../jikan/jikanAdapter.js';
import { createKitsuEpisodes } from './kitsuEpisodes.js';

/** Kitsu for episode names and synopses, and what happens when it or Jikan cannot answer. */

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/vnd.api+json' },
  });

const mapping = { data: [], included: [{ type: 'anime', id: '12' }] };
const episode = (number: number, synopsis: string | null, title: string | null = 'A name') => ({
  data: [{ attributes: { number, canonicalTitle: title, synopsis, description: null } }],
});

const quick = { sleep: () => Promise.resolve(), random: () => 0, requestsPerMinute: 60_000 };

const net = (answer: (url: URL) => Response) => {
  const seen: { url: URL; accept: string | undefined }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    seen.push({ url, accept: (init?.headers as Record<string, string> | undefined)?.['Accept'] });
    return Promise.resolve(answer(url));
  };
  return { fetch, seen };
};

const kitsuNet = (synopsis: string | null = 'What happens.') =>
  net((url) => json(url.pathname.endsWith('/mappings') ? mapping : episode(1, synopsis)));

describe('Kitsu episodes', () => {
  it('finds the show by its MyAnimeList id, asks for the one episode, and speaks JSON:API', async () => {
    const fake = kitsuNet();
    const kitsu = createKitsuEpisodes({ fetch: fake.fetch, ...quick });
    expect(await kitsu.getEpisode('21', 1)).toEqual({
      episode: 1,
      name: 'A name',
      synopsis: 'What happens.',
    });
    expect(fake.seen[0]!.url.searchParams.get('filter[externalId]')).toBe('21');
    expect(fake.seen[1]!.url.searchParams.get('filter[mediaId]')).toBe('12');
    expect(fake.seen[1]!.url.searchParams.get('filter[number]')).toBe('1');
    expect(fake.seen.every((call) => call.accept === 'application/vnd.api+json')).toBe(true);
    // The show's id is looked up once.
    await kitsu.getEpisode('21', 1);
    expect(fake.seen.filter((call) => call.url.pathname.endsWith('/mappings'))).toHaveLength(1);
  });

  it('says nothing for a show Kitsu does not have, or an episode with no name and no text', async () => {
    const unknown = net(() => json({ data: [], included: [] }));
    expect(
      await createKitsuEpisodes({ fetch: unknown.fetch, ...quick }).getEpisode('5', 1),
    ).toBeNull();
    const empty = net((url) =>
      json(url.pathname.endsWith('/mappings') ? mapping : episode(1, null, null)),
    );
    expect(
      await createKitsuEpisodes({ fetch: empty.fetch, ...quick }).getEpisode('5', 1),
    ).toBeNull();
  });

  const gatewayWith = (kitsu: typeof fetch, jikan: typeof fetch) =>
    new SourceGateway({
      primary: createAniListAdapter({ ...quick }),
      fallback: createJikanAdapter({ fetch: jikan, ...quick }),
      episodes: createKitsuEpisodes({ fetch: kitsu, ...quick }),
    });
  const down = net(() => json({}, 503));

  it('asks Kitsu first, and does not bother Jikan when it answers', async () => {
    const jikan = net(() => json({}, 503));
    const gateway = gatewayWith(kitsuNet().fetch, jikan.fetch);
    expect((await gateway.getEpisode({ mal: '21' }, 1)).data?.synopsis).toBe('What happens.');
    expect(jikan.seen).toHaveLength(0);
  });

  it('turns to Jikan when Kitsu cannot be reached', async () => {
    const jikan = net(() => json({ data: { title: 'From Jikan', synopsis: 'Its text.' } }));
    const gateway = gatewayWith(down.fetch, jikan.fetch);
    expect((await gateway.getEpisode({ mal: '21' }, 1)).data?.name).toBe('From Jikan');
  });

  it('answers "nothing" when one of them could say so, and fails only when neither could', async () => {
    const nothing = net(() => json({ data: [], included: [] }));
    expect((await gatewayWith(nothing.fetch, down.fetch).getEpisode({ mal: '21' }, 1)).data).toBe(
      null,
    );
    await expect(
      gatewayWith(down.fetch, down.fetch).getEpisode({ mal: '21' }, 1),
    ).rejects.toBeInstanceOf(SourcesUnavailableError);
  });
});

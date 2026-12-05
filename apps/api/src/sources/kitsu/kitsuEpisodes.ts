import { z } from 'zod';
import {
  CircuitBreaker,
  TokenBucket,
  createHttpJson,
  createResilientClient,
  realSleep,
  type Clock,
  type Sleep,
} from '../resilience.js';
import { cleanString, plainText } from '../text.js';
import { SourceError, type EpisodeSource } from '../types.js';

/**
 * Episode names and synopses from Kitsu (a public JSON:API, no key). It is asked by MyAnimeList id:
 * Kitsu publishes the mapping to its own ids. Only episodes: titles, search and airing stay with
 * AniList and Jikan.
 */

export const KITSU_URL = 'https://kitsu.io/api/edge';
const ACCEPT = 'application/vnd.api+json';

export interface KitsuOptions {
  readonly url?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly now?: Clock;
  readonly sleep?: Sleep;
  readonly random?: () => number;
  readonly requestsPerMinute?: number;
  readonly userAgent?: string;
}

const mappingSchema = z.object({
  included: z.array(z.object({ type: z.string(), id: z.string() })).nullish(),
});
const episodesSchema = z.object({
  data: z.array(
    z.object({
      attributes: z.object({
        number: z.number().nullish(),
        canonicalTitle: z.string().nullish(),
        synopsis: z.string().nullish(),
        description: z.string().nullish(),
      }),
    }),
  ),
});

export function createKitsuEpisodes(options: KitsuOptions = {}): EpisodeSource {
  const base = (options.url ?? KITSU_URL).replace(/\/+$/, '');
  const httpJson = createHttpJson({
    source: 'kitsu',
    accept: ACCEPT,
    timeoutMs: options.timeoutMs ?? 5_000,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
  });
  const client = createResilientClient({
    source: 'kitsu',
    bucket: new TokenBucket({
      capacity: 4,
      refillPerSecond: (options.requestsPerMinute ?? 60) / 60,
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    breaker: new CircuitBreaker({
      source: 'kitsu',
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    sleep: options.sleep ?? realSleep,
    retries: 1,
    ...(options.random === undefined ? {} : { random: options.random }),
  });

  async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const url = `${base}${path}`;
    return client.run(url, async () => {
      const { status, json } = await httpJson(url);
      const result = schema.safeParse(json);
      if (status >= 400 || !result.success) {
        throw new SourceError({
          source: 'kitsu',
          kind: 'bad_response',
          message: `kitsu answered ${status} with an unexpected body`,
          status,
        });
      }
      return result.data;
    });
  }

  // A show's Kitsu id never changes, so it is looked up once.
  const ids = new Map<string, string | null>();
  async function kitsuId(malId: number): Promise<string | null> {
    const key = String(malId);
    const known = ids.get(key);
    if (known !== undefined) return known;
    const body = await get(
      `/mappings?filter%5BexternalSite%5D=myanimelist%2Fanime&filter%5BexternalId%5D=${key}&include=item`,
      mappingSchema,
    );
    const found = body.included?.find((item) => item.type === 'anime')?.id ?? null;
    ids.set(key, found);
    return found;
  }

  return {
    name: 'kitsu',
    async getEpisode(externalId, episode) {
      const malId = Number(externalId);
      if (!Number.isInteger(malId) || malId <= 0 || !Number.isInteger(episode) || episode <= 0) {
        return null;
      }
      const id = await kitsuId(malId);
      if (id === null) return null;
      const body = await get(
        `/episodes?filter%5BmediaType%5D=Anime&filter%5BmediaId%5D=${encodeURIComponent(id)}&filter%5Bnumber%5D=${episode}`,
        episodesSchema,
      );
      const found = body.data.find((item) => item.attributes.number === episode)?.attributes;
      if (found === undefined) return null;
      const name = cleanString(found.canonicalTitle);
      const synopsis = plainText(found.synopsis ?? found.description);
      return name === null && synopsis === null ? null : { episode, name, synopsis };
    },
  };
}

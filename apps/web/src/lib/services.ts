/**
 * Where a title can be watched: the streaming services that list it, one link each. The reader may
 * keep the service they use, on this device (like the theme), and the Watch button then goes there.
 */

const KEY = 'akiba.watchService';

/**
 * The services offered, in the order they are listed. Others AniList lists (YouTube channels,
 * regional sites) are left out: they are not where the show itself is watched.
 */
export const KNOWN_SERVICES = [
  'Crunchyroll',
  'Netflix',
  'Hulu',
  'Prime Video',
  'Disney+',
  'Hotstar',
  'HIDIVE',
] as const;

// Order matters: "Disney+ Hotstar" is Hotstar.
const ALIASES: readonly (readonly [RegExp, string])[] = [
  [/crunchyroll/i, 'Crunchyroll'],
  [/netflix/i, 'Netflix'],
  [/hulu/i, 'Hulu'],
  [/hotstar/i, 'Hotstar'],
  [/amazon|prime/i, 'Prime Video'],
  [/disney/i, 'Disney+'],
  [/hidive/i, 'HIDIVE'],
];

/** One name per service, whatever AniList calls it ("Amazon", "Disney Plus"…), or null if not offered. */
export function serviceName(site: string): string | null {
  return ALIASES.find(([pattern]) => pattern.test(site))?.[1] ?? null;
}

export interface WatchService {
  readonly name: string;
  readonly href: string;
}

/** The services that list a title: one link per service, the web links only, in the usual order. */
export function watchServices(
  links: readonly { readonly site: string; readonly url: string }[],
  crunchyrollUrl: string | null,
): WatchService[] {
  const found = new Map<string, string>();
  const all =
    crunchyrollUrl === null ? links : [{ site: 'Crunchyroll', url: crunchyrollUrl }, ...links];
  for (const link of all) {
    const name = serviceName(link.site);
    if (name !== null && !found.has(name) && /^https?:\/\//i.test(link.url)) {
      found.set(name, link.url);
    }
  }
  return KNOWN_SERVICES.flatMap((name) => {
    const href = found.get(name);
    return href === undefined ? [] : [{ name, href }];
  });
}

/** The service the reader chose to remember, if any. */
export function readChoice(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveChoice(name: string | null): void {
  try {
    if (name === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, name);
  } catch {
    // The choice still applies for this visit.
  }
}

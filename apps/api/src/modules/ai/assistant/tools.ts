import {
  ENTRY_LABEL,
  titleNameIn,
  type AlertChoice,
  type EntryStatus,
  type TitleCard,
} from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import { AIRING_ROWS_FOR_COUNT, entrySelect, episodesAired, toEntry } from '../../library/view.js';
import { loadCards, localSearchIds } from '../../titles/catalog.js';
import type { TitlesService } from '../../titles/index.js';
import { buildTasteProfile } from '../recommendations/tasteProfile.js';
import type { RecommendationsService } from '../recommendations/service.js';
import type { LibraryFact } from '../recommendations/types.js';
import { isLocalId, nameScore } from './names.js';
import type { StatsFocus, ToolCallPlan } from './plan.js';
import type { ShelfItem, Viewer } from './shelf.js';

/** A write the model asked for, once validated and checked against the shelf. */
export interface StoredStep {
  readonly tool:
    'add_to_library' | 'set_status' | 'set_progress' | 'set_rating' | 'set_alerts' | 'remove';
  readonly titleId: string;
  readonly status?: EntryStatus;
  readonly episode?: number;
  readonly rating?: number;
  readonly alerts?: AlertChoice;
  /** What pressing Confirm will do, in words, built by code. */
  readonly description: string;
}

/** A title the user picked on a "which one?" earlier in this chat. */
export interface ChosenTitle {
  readonly titleId: string;
  readonly name: string;
  readonly names: readonly string[];
  /** When other entries share the name: what tells this one apart ("Part 2 · ONA · 2025 · 6 episodes"). */
  readonly detail?: string;
}

export interface ToolContext {
  readonly db: DbClient;
  readonly viewer: Viewer;
  readonly shelf: readonly ShelfItem[];
  /** Local ids the prompt showed (`l1`...) and what they stand for. */
  readonly localIds: ReadonlyMap<string, ShelfItem>;
  readonly titles: Pick<TitlesService, 'search'>;
  readonly recommendations: Pick<RecommendationsService, 'list'>;
  readonly now: Date;
  /** The option the user just clicked after a "which one?": that title, whatever the name matches. */
  readonly picked?: ChosenTitle;
  /** Titles picked earlier in this chat: asking about the same name again does not ask again. */
  readonly chosen?: readonly ChosenTitle[];
  /** The rating number the user typed when it is outside 1 to 10 (said in the card). */
  readonly ratingSaid?: number;
  /** What the message asked for: genres, length, "not on my list". Recommendations are filtered by it. */
  readonly wants?: RecWants;
  /** The mood of the message: a cosy one keeps heavy shows out of new picks. */
  readonly mood?: string | undefined;
}

/** Limits a recommendation request carries, read from the user's words by code. */
export interface RecWants {
  readonly genres?: readonly string[];
  readonly maxEpisodes?: number;
  /** "shorter than <like>": the length of the seed title is the cap. */
  readonly shorterThanSeed?: boolean;
  /** A title that matches any one of the genres is enough (a mood, not a list of musts). */
  readonly anyGenre?: boolean;
  /** Genres to leave out. */
  readonly avoid?: readonly string[];
  /** The time the user has: a film must fit in it, a series can be any length. */
  readonly maxMinutes?: number;
  /** Words of a theme that is not a genre ("time travel"): found in the synopsis. */
  readonly themes?: readonly string[];
  /** Genres that rank first when several fit (cosy moods: slice of life). */
  readonly prefer?: readonly string[];
}

export interface TurnOutput {
  readonly cards: TitleCard[];
  readonly lines: string[];
  readonly steps: StoredStep[];
  /** True when a title reference was ambiguous this turn. */
  readonly clarify: boolean;
  /** Read tools that ran and writes that were proposed, by name: for logs. */
  readonly tools: string[];
}

const MAX_CARDS = 24;
const MAX_STEPS = 10;
const MINUTES_PER_EPISODE = 24;

type Resolved =
  | {
      readonly kind: 'found';
      readonly titleId: string;
      readonly name: string;
      readonly item: ShelfItem | undefined;
    }
  | { readonly kind: 'ambiguous'; readonly cards: TitleCard[]; readonly query: string }
  | { readonly kind: 'none'; readonly query: string };

const cardNames = (card: TitleCard): string[] =>
  [card.titleRomaji, card.titleEnglish, card.titleNative].filter((n): n is string => n !== null);

const quote = (name: string): string => `“${name}”`;

/**
 * Turn what the model wrote for a title into a real one. A local id means a shelf title the prompt
 * showed; anything else is a name, matched against the shelf first and then the catalogue. The
 * model never supplies a database id, so nothing it invents can point at a real row by accident.
 */
export async function resolveTitle(
  ctx: ToolContext,
  ref: string,
  retried = false,
): Promise<Resolved> {
  if (isLocalId(ref)) {
    const item = ctx.localIds.get(ref.trim());
    return item === undefined
      ? { kind: 'none', query: ref }
      : { kind: 'found', titleId: item.titleId, name: item.name, item };
  }
  if (ctx.picked !== undefined && nameScore(ref, ctx.picked.names) >= 0.7) {
    const { titleId, name } = ctx.picked;
    return { kind: 'found', titleId, name, item: ctx.shelf.find((i) => i.titleId === titleId) };
  }
  const remembered = ctx.chosen?.find((choice) => nameScore(ref, choice.names) >= 0.7);
  if (remembered !== undefined) {
    const { titleId, name } = remembered;
    return { kind: 'found', titleId, name, item: ctx.shelf.find((i) => i.titleId === titleId) };
  }
  const scored = ctx.shelf
    .map((item) => ({ item, score: nameScore(ref, item.names) }))
    .filter((entry) => entry.score >= 0.7)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.item.status === 'watching') - Number(a.item.status === 'watching') ||
        b.item.progress - a.item.progress,
    );
  const top = scored[0];
  if (top !== undefined) {
    // A name shared by several shelf titles ("my hero academia": three seasons) is a question,
    // unless the words already pick a season.
    const picksSeason = /season|part|cour|\bs\d|\d(?:st|nd|rd|th)/i.test(ref);
    const tied = scored.filter((entry) => (picksSeason ? entry.score === top.score : true));
    if (tied.length === 1) {
      return { kind: 'found', titleId: top.item.titleId, name: top.item.name, item: top.item };
    }
    const cards = await loadCards(
      ctx.db,
      tied.slice(0, 4).map((entry) => entry.item.titleId),
      ctx.viewer.userId,
      true,
    );
    return { kind: 'ambiguous', cards, query: ref };
  }
  // The catalogue this server already holds first (no network); then the metadata sources.
  const localIds = await localSearchIds(
    ctx.db,
    ref,
    { includeAdult: ctx.viewer.showAdult },
    0,
    5,
  ).catch(() => [] as string[]);
  const local = await loadCards(ctx.db, localIds, ctx.viewer.userId, ctx.viewer.showAdult);
  const localRanked = local
    .map((card) => ({ card, score: nameScore(ref, cardNames(card)) }))
    .sort((a, b) => b.score - a.score);
  let found: TitleCard[] = local;
  if (!((localRanked[0]?.score ?? 0) >= 0.85 && (localRanked[1]?.score ?? 0) < 0.85)) {
    try {
      const remote = (await ctx.titles.search(ctx.viewer.userId, { q: ref, limit: 5 })).data;
      found = [...local, ...remote.filter((card) => !local.some((l) => l.id === card.id))];
    } catch {
      // Sources down: what the local catalogue found is all there is.
    }
  }
  const ranked = found
    .map((card) => ({ card, score: nameScore(ref, cardNames(card)) }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  // Two near-equal matches (a franchise's seasons, say) are a question, not a coin toss.
  const second = ranked[1]?.score ?? 0;
  // Entries that share a name (a show's parts, all "Mini Anime") cannot be told apart by the words:
  // ask. The same goes when the hint words had to be stripped to find anything.
  const runnerUp = ranked[1];
  const lookAlike =
    best !== undefined &&
    runnerUp !== undefined &&
    runnerUp.score >= 0.85 &&
    (retried ||
      titleNameIn(best.card, ctx.viewer.language) ===
        titleNameIn(runnerUp.card, ctx.viewer.language) ||
      (best.card.titleEnglish !== null && best.card.titleEnglish === runnerUp.card.titleEnglish));
  if (
    best !== undefined &&
    best.score >= 0.7 &&
    !lookAlike &&
    second < best.score &&
    !(second >= 0.7 && best.score - second < 0.1 && best.score < 0.99)
  ) {
    const onShelf = ctx.shelf.find((item) => item.titleId === best.card.id);
    return {
      kind: 'found',
      titleId: best.card.id,
      name: titleNameIn(best.card, ctx.viewer.language),
      item: onShelf,
    };
  }
  const near = ranked.filter((entry) => entry.score >= 0.7).map((entry) => entry.card);
  if (near.length > 0) return { kind: 'ambiguous', cards: near.slice(0, 4), query: ref };
  // "frieren mahou spinoff thing": hint words are not part of a name; look again without them.
  const bare = ref
    .replace(
      /\b(?:the|that|this|spin-?offs?|spin off|thing|one|movie|film|ova|ona|special|anime|show|series)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (bare !== '' && bare.toLowerCase() !== ref.trim().toLowerCase() && !retried) {
    return resolveTitle(ctx, bare, true);
  }
  return { kind: 'none', query: ref };
}

const unresolvedLine = (resolved: Exclude<Resolved, { kind: 'found' }>): string =>
  resolved.kind === 'ambiguous'
    ? `“${resolved.query}” could be more than one title. Which did you mean?`
    : `I could not find a title called “${resolved.query}”.`;

const when = (at: Date, timeZone: string): string => {
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  };
  try {
    return at.toLocaleString('en-GB', { ...options, timeZone });
  } catch {
    return at.toLocaleString('en-GB', { ...options, timeZone: 'UTC' });
  }
};

const progressText = (item: Pick<ShelfItem, 'progress' | 'total'>): string =>
  `${item.progress}${item.total === null ? '' : `/${item.total}`}`;

// ── Read tools: run at once, answer from the database ───────────────────────────────────────

async function readSearch(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'search' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  let found: TitleCard[];
  try {
    found = (await ctx.titles.search(ctx.viewer.userId, { q: call.query, limit: call.limit ?? 6 }))
      .data;
  } catch {
    return {
      cards: [],
      lines: ['The catalogue search is not available right now. Try again later.'],
    };
  }
  const best = found[0];
  // "when does frieren s2 come out": the answer is that season's release, not a count of results.
  const release =
    best !== undefined && /\b(?:season|s)\s*\d|\d(?:st|nd|rd|th) season/i.test(call.query)
      ? await releaseLine(ctx, best)
      : undefined;
  return {
    cards: found.slice(0, call.limit ?? 6),
    lines:
      found.length === 0
        ? [`Nothing matched “${call.query}”.`]
        : [
            ...(release === undefined ? [] : [release]),
            `${found.length} result${found.length === 1 ? '' : 's'} for “${call.query}”.`,
          ],
  };
}

const RELEASE_STATE: Record<string, string> = {
  finished: 'has finished airing',
  releasing: 'is airing now',
  hiatus: 'is on hiatus',
  cancelled: 'was cancelled',
};

async function releaseLine(ctx: ToolContext, card: TitleCard): Promise<string | undefined> {
  const row = await ctx.db.title.findFirst({
    where: { id: card.id },
    select: {
      status: true,
      season: true,
      seasonYear: true,
      airingEpisodes: {
        where: { airsAt: { gt: ctx.now } },
        orderBy: { airsAt: 'asc' },
        take: 12,
        select: { episodeNumber: true, airsAt: true },
      },
    },
  });
  if (row === null) return undefined;
  const aired = await airedCount(ctx, card.id, row.status);
  const name = quote(titleNameIn(card, ctx.viewer.language));
  const slot =
    row.season === null || row.seasonYear === null
      ? undefined
      : `${row.season.toLowerCase()} ${row.seasonYear}`;
  if (row.status === 'not_yet_released')
    return `${name} is not out yet${slot === undefined ? ' and has no date' : `; it is scheduled for ${slot}`}.`;
  const state = RELEASE_STATE[row.status] ?? 'is out';
  const next = row.airingEpisodes.find((r) => aired === null || r.episodeNumber > aired);
  return `${name} ${state}${slot === undefined ? '' : ` (${slot})`}${next === undefined ? '' : `; next episode ${next.episodeNumber} on ${when(next.airsAt, ctx.viewer.timeZone)}`}.`;
}

async function readLibrary(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'my_library' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  const limit = call.limit ?? 8;
  const where = {
    userId: ctx.viewer.userId,
    removedAt: null,
    ...(call.status === undefined ? {} : { status: call.status }),
    ...(call.min_rating === undefined ? {} : { rating: { gte: call.min_rating } }),
    title: {
      ...(ctx.viewer.showAdult ? {} : { isAdult: false }),
      ...(call.genre === undefined
        ? {}
        : {
            genres: {
              some: { genre: { name: { equals: call.genre, mode: 'insensitive' as const } } },
            },
          }),
    },
  };
  const rows = await ctx.db.libraryEntry.findMany({
    where,
    orderBy:
      call.sort === 'rating'
        ? [{ rating: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }, { id: 'asc' }]
        : call.sort === 'title'
          ? [{ title: { titleRomaji: 'asc' } }, { id: 'asc' }]
          : [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: limit + 1,
    select: entrySelect(ctx.viewer.userId),
  });
  const shown = rows.slice(0, limit).map((row) => toEntry(row));
  const lines = shown.map(
    (entry) =>
      `${titleNameIn(entry.title, ctx.viewer.language)}: ${ENTRY_LABEL[entry.status]}, episode ${progressText({ progress: entry.progress, total: entry.effectiveTotal })}${entry.rating === null ? '' : `, rated ${entry.rating}/10`}`,
  );
  if (shown.length === 0) lines.push('Nothing on your shelf matches that.');
  else if (rows.length > limit) {
    const total = await ctx.db.libraryEntry.count({ where });
    lines.push(`Showing the first ${limit} of ${total}.`);
  }
  return { cards: shown.map((entry) => entry.title), lines };
}

/** Episodes of a running show that have aired, counted the way the shelf counts them. */
async function airedCount(
  ctx: ToolContext,
  titleId: string,
  status: string,
): Promise<number | null> {
  if (status !== 'releasing') return null;
  const rows = await ctx.db.airingEpisode.findMany({
    where: { titleId },
    orderBy: { episodeNumber: 'desc' },
    take: AIRING_ROWS_FOR_COUNT,
    select: { episodeNumber: true, airsAt: true },
  });
  return episodesAired({ status, airingEpisodes: rows }, ctx.now);
}

async function readDetails(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'title_details' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'> & { clarify?: boolean; toldNext?: string }> {
  const resolved = await resolveTitle(ctx, call.title);
  if (resolved.kind !== 'found') {
    return {
      cards: resolved.kind === 'ambiguous' ? resolved.cards : [],
      lines: [unresolvedLine(resolved)],
      clarify: resolved.kind === 'ambiguous',
    };
  }
  const row = await ctx.db.title.findFirst({
    where: { id: resolved.titleId, ...(ctx.viewer.showAdult ? {} : { isAdult: false }) },
    select: {
      format: true,
      status: true,
      episodesTotal: true,
      seasonYear: true,
      season: true,
      averageScore: true,
      genres: { select: { genre: { select: { name: true } } } },
      airingEpisodes: {
        where: { airsAt: { gt: ctx.now } },
        orderBy: { airsAt: 'asc' },
        take: 12,
        select: { episodeNumber: true, airsAt: true },
      },
    },
  });
  const cards = await loadCards(
    ctx.db,
    [resolved.titleId],
    ctx.viewer.userId,
    ctx.viewer.showAdult,
  );
  if (row === null) return { cards: [], lines: [`I could not find “${call.title}”.`] };
  const facts = [
    row.format ?? undefined,
    row.seasonYear === null ? undefined : String(row.seasonYear),
    row.episodesTotal === null ? undefined : `${row.episodesTotal} episodes`,
    row.averageScore === null ? undefined : `average score ${row.averageScore}/100`,
    row.genres.length === 0
      ? undefined
      : row.genres
          .map((g) => g.genre.name)
          .sort()
          .join(', '),
  ].filter((fact): fact is string => fact !== undefined);
  // The same count the title page and the shelf use: the user's own total, else the source's,
  // else how many episodes of a running show have aired.
  const aired = await airedCount(ctx, resolved.titleId, row.status);
  const total = resolved.item?.total ?? row.episodesTotal ?? aired;
  // A row that is "upcoming" but not past the aired count is stale data, not the next episode.
  const next = row.airingEpisodes.find((r) => aired === null || r.episodeNumber > aired);
  const lines = [`${quote(resolved.name)}: ${facts.join(' · ') || 'no details cached yet'}.`];
  const airing: Record<string, string> = {
    finished: 'Finished airing.',
    releasing: 'Still airing.',
    not_yet_released: `Not out yet${row.season === null || row.seasonYear === null ? '' : `; scheduled for ${row.season.toLowerCase()} ${row.seasonYear}`}.`,
    hiatus: 'On hiatus.',
    cancelled: 'Cancelled.',
  };
  lines.push(airing[row.status] ?? 'Air status unknown.');
  if (row.episodesTotal === null && (resolved.item?.total ?? null) === null && aired !== null) {
    lines.push(`${aired} episodes have aired so far and the total is not fixed yet.`);
  } else if (total === null) {
    lines.push('The total episode count is not known.');
  }
  if (row.status === 'finished' && call.title !== undefined) {
    // "Is Gintama finished?" matched one season: say there may be more, instead of "the series is done".
    const siblings = await localSearchIds(
      ctx.db,
      call.title,
      { includeAdult: ctx.viewer.showAdult },
      0,
      8,
    ).catch(() => [] as string[]);
    if (siblings.filter((id) => id !== resolved.titleId).length > 0) {
      lines.push(
        'That is one season or entry: the catalogue has other entries under this name, so the whole series may not be finished.',
      );
    }
  }
  if (next !== undefined) {
    lines.push(`Next episode: ${next.episodeNumber}, ${when(next.airsAt, ctx.viewer.timeZone)}.`);
  }
  if (row.averageScore !== null) {
    const score = row.averageScore;
    lines.push(
      score >= 85
        ? `Fans rate it very highly (${score}/100).`
        : score >= 75
          ? `It is well liked (${score}/100).`
          : score >= 65
            ? `Opinions are fairly mixed (${score}/100).`
            : `It is not a crowd favourite (${score}/100).`,
    );
  }
  if (resolved.item === undefined)
    lines.push('It is not on your shelf yet, so you have watched 0 episodes.');
  if (resolved.item !== undefined) {
    lines.push(
      `You have watched ${resolved.item.progress}${total === null ? '' : ` of ${total}`} episodes (${ENTRY_LABEL[resolved.item.status]}${resolved.item.status === 'completed' && row.status === 'releasing' ? ', though it is still airing' : ''})${resolved.item.rating === null ? '' : `, rated ${resolved.item.rating}/10`}.`,
    );
  }
  return { cards, lines, ...(next === undefined ? {} : { toldNext: resolved.titleId }) };
}

async function readAiring(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'airing_next' }>,
  /** Titles whose next episode this answer already gives: not said a second time. */
  told: ReadonlySet<string>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'> & { clarify?: boolean }> {
  let titleIds: string[];
  if (call.title !== undefined) {
    const resolved = await resolveTitle(ctx, call.title);
    if (resolved.kind !== 'found') {
      return {
        cards: resolved.kind === 'ambiguous' ? resolved.cards : [],
        lines: [unresolvedLine(resolved)],
        clarify: resolved.kind === 'ambiguous',
      };
    }
    if (told.has(resolved.titleId)) return { cards: [], lines: [] };
    titleIds = [resolved.titleId];
  } else {
    titleIds = ctx.shelf
      .filter((item) => item.status === 'watching' || item.status === 'planned')
      .map((item) => item.titleId);
  }
  const fetched = await ctx.db.airingEpisode.findMany({
    where: {
      titleId: { in: titleIds },
      airsAt: { gt: ctx.now, lt: new Date(ctx.now.getTime() + 7 * 24 * 3_600_000) },
    },
    orderBy: [{ airsAt: 'asc' }, { episodeNumber: 'asc' }],
    take: (call.limit ?? 8) * 2,
    select: { titleId: true, episodeNumber: true, airsAt: true },
  });
  // An "upcoming" row at or below the aired count is stale data: it is not shown as next.
  const airedBy = new Map<string, number | null>();
  for (const id of new Set(fetched.map((r) => r.titleId))) {
    const status =
      ctx.shelf.find((i) => i.titleId === id)?.airing === false ? 'finished' : 'releasing';
    airedBy.set(id, await airedCount(ctx, id, status));
  }
  const rows = fetched
    .filter((r) => {
      const aired = airedBy.get(r.titleId) ?? null;
      return (aired === null || r.episodeNumber > aired) && !told.has(r.titleId);
    })
    .slice(0, call.limit ?? 8);
  const names = new Map(ctx.shelf.map((item) => [item.titleId, item.name]));
  const missing = rows.map((r) => r.titleId).filter((id) => !names.has(id));
  const extra = await loadCards(ctx.db, missing, ctx.viewer.userId, ctx.viewer.showAdult);
  for (const card of extra) names.set(card.id, titleNameIn(card, ctx.viewer.language));
  const ids = [...new Set(rows.map((r) => r.titleId))];
  const cards = await loadCards(ctx.db, ids, ctx.viewer.userId, ctx.viewer.showAdult);
  const lines = rows.map(
    (r) =>
      `${quote(names.get(r.titleId) ?? 'Untitled')} episode ${r.episodeNumber}: ${when(r.airsAt, ctx.viewer.timeZone)}`,
  );
  if (lines.length === 0) {
    lines.push('No episodes of your shows are scheduled in the next 7 days.');
    // Say when the next one is, so "nothing this week" is not a dead end.
    const later = await ctx.db.airingEpisode.findFirst({
      where: {
        titleId: { in: titleIds },
        airsAt: { gte: new Date(ctx.now.getTime() + 7 * 24 * 3_600_000) },
      },
      orderBy: { airsAt: 'asc' },
      select: { titleId: true, episodeNumber: true, airsAt: true },
    });
    if (later !== null && !told.has(later.titleId)) {
      const nextName =
        ctx.shelf.find((i) => i.titleId === later.titleId)?.name ??
        (await loadCards(ctx.db, [later.titleId], ctx.viewer.userId, ctx.viewer.showAdult)).map(
          (card) => titleNameIn(card, ctx.viewer.language),
        )[0] ??
        'Untitled';
      lines.push(
        `The next one after that: ${quote(nextName)} episode ${later.episodeNumber}, ${when(later.airsAt, ctx.viewer.timeZone)}.`,
      );
    }
  }
  return { cards, lines };
}

const hasWants = (wants: RecWants | undefined): wants is RecWants =>
  wants !== undefined &&
  ((wants.genres?.length ?? 0) > 0 ||
    (wants.themes?.length ?? 0) > 0 ||
    wants.maxEpisodes !== undefined ||
    wants.maxMinutes !== undefined ||
    wants.shorterThanSeed === true);

/** A cosy evening is slice of life and comedy, never a fight, a match or a heavy drama. */
const COSY_GENRES = ['Slice of Life', 'Iyashikei', 'Comedy'];
const COSY_AVOID = ['drama', 'sports'];

/** Names that say "this follows something else". */
const LATER_NAME =
  /\bthe final\b|\bfinal season\b|\b(?:season|part) [2-9]\b|\b[2-9](?:nd|rd|th) season\b|\s(?:II|III|IV)\b/i;

/**
 * Of these picks, the ones that continue a story the user has not finished: the second season of a
 * show they never started is not a suggestion. A finished prequel on the shelf lets it through.
 */
async function laterEntries(
  ctx: ToolContext,
  rows: readonly { id: string; titleRomaji: string | null; titleEnglish: string | null }[],
): Promise<Set<string>> {
  const ids = rows.map((row) => row.id);
  const [back, forward] = await Promise.all([
    ctx.db.titleRelation.findMany({
      where: { fromTitleId: { in: ids }, relationType: 'prequel', toTitle: { kind: 'tv' } },
      select: { fromTitleId: true, toTitleId: true },
    }),
    ctx.db.titleRelation.findMany({
      where: { toTitleId: { in: ids }, relationType: 'sequel', fromTitle: { kind: 'tv' } },
      select: { fromTitleId: true, toTitleId: true },
    }),
  ]);
  const links = [
    ...back.map((r) => ({ later: r.fromTitleId, before: r.toTitleId })),
    ...forward.map((r) => ({ later: r.toTitleId, before: r.fromTitleId })),
  ];
  const finished = new Set(
    ctx.shelf.filter((item) => item.status === 'completed').map((item) => item.titleId),
  );
  const out = new Set<string>();
  for (const row of rows) {
    const before = links.filter((link) => link.later === row.id);
    if (before.some((link) => finished.has(link.before))) continue;
    const named = [row.titleRomaji, row.titleEnglish].some((n) => n !== null && LATER_NAME.test(n));
    if (before.length > 0 || named) out.add(row.id);
  }
  return out;
}

/** A film longer than the time the user has, or a clip when they asked for an evening's watch. */
const overTime = (
  row: { kind: string; episodesTotal: number | null; durationMin: number | null },
  maxMinutes: number | undefined,
): boolean =>
  maxMinutes !== undefined &&
  (row.kind === 'music' ||
    (row.kind === 'movie' && (row.durationMin ?? Infinity) > maxMinutes + 15));

/**
 * Picks that are not on the shelf and fit what was asked: the genres named, a length limit, and
 * (when a title was named) what it shares with that title. Each pick says why in concrete terms.
 */
async function readConstrained(
  ctx: ToolContext,
  likeRef: string | undefined,
  limit: number,
  wants: RecWants,
): Promise<Pick<TurnOutput, 'cards' | 'lines'> | undefined> {
  let seed: { id: string; name: string; genres: string[]; total: number | null } | undefined;
  if (likeRef !== undefined) {
    const resolved = await resolveTitle(ctx, likeRef);
    if (resolved.kind === 'found') {
      const row = await ctx.db.title.findUnique({
        where: { id: resolved.titleId },
        select: { episodesTotal: true, genres: { select: { genre: { select: { name: true } } } } },
      });
      seed = {
        id: resolved.titleId,
        name: resolved.name,
        genres: (row?.genres ?? []).map((g) => g.genre.name),
        total: resolved.item?.total ?? row?.episodesTotal ?? null,
      };
    }
  }
  const asked = [...(wants.genres ?? [])];
  const cosy = ctx.mood === 'chill';
  const askedNames = asked.map((g) => g.toLowerCase());
  const avoid = [
    ...(wants.avoid ?? []),
    ...(cosy ? [...(MOOD_AVOID['chill'] ?? []), ...COSY_AVOID] : []),
    // "Slice of life" means quiet days: an action show that carries the label is not one.
    ...(askedNames.includes('slice of life') ? ['action'] : []),
  ].filter((genre) => !askedNames.includes(genre));
  // Hours limit one sitting (films), not how many episodes a series may have.
  const maxEpisodes =
    (wants.maxMinutes === undefined ? wants.maxEpisodes : undefined) ??
    (wants.shorterThanSeed === true && seed?.total != null
      ? Math.max(1, seed.total - 1)
      : undefined);
  const themes = [...(wants.themes ?? [])];
  const wanted = [...new Set([...asked, ...(seed?.genres ?? [])])];
  const lookFor = wanted.length === 0 && cosy ? [...COSY_GENRES] : wanted;
  if (
    lookFor.length === 0 &&
    themes.length === 0 &&
    maxEpisodes === undefined &&
    wants.maxMinutes === undefined
  )
    return undefined;
  const onShelf = new Set(ctx.shelf.map((item) => item.titleId));
  const rows = await ctx.db.title.findMany({
    where: {
      id: { notIn: [...onShelf, ...(seed === undefined ? [] : [seed.id])] },
      ...(ctx.viewer.showAdult ? {} : { isAdult: false }),
      ...(maxEpisodes === undefined ? {} : { episodesTotal: { lte: maxEpisodes, gte: 1 } }),
      ...(avoid.length === 0
        ? {}
        : {
            NOT: {
              genres: {
                some: {
                  genre: {
                    OR: avoid.map((name) => ({
                      name: { contains: name, mode: 'insensitive' as const },
                    })),
                  },
                },
              },
            },
          }),
      ...(lookFor.length === 0 && themes.length === 0
        ? {}
        : {
            OR: [
              ...(lookFor.length === 0
                ? []
                : [
                    {
                      genres: {
                        some: { genre: { name: { in: lookFor, mode: 'insensitive' as const } } },
                      },
                    },
                  ]),
              ...themes.map((word) => ({
                synopsis: { contains: word, mode: 'insensitive' as const },
              })),
            ],
          }),
    },
    orderBy: { averageScore: { sort: 'desc', nulls: 'last' } },
    take: 160,
    select: {
      id: true,
      synopsis: true,
      episodesTotal: true,
      averageScore: true,
      kind: true,
      durationMin: true,
      titleRomaji: true,
      titleEnglish: true,
      genres: { select: { genre: { select: { name: true } } } },
    },
  });
  const lower = (list: readonly string[]): string[] => list.map((g) => g.toLowerCase());
  const askedLower = lower(asked);
  const seedLower = lower(seed?.genres ?? []);
  const later = await laterEntries(ctx, rows);
  const usable = rows.filter((row) => !later.has(row.id) && !overTime(row, wants.maxMinutes));
  const scored = usable.map((row) => {
    const names = row.genres.map((g) => g.genre.name);
    const mine = lower(names);
    return {
      id: row.id,
      names,
      total: row.episodesTotal,
      score: row.averageScore,
      askedHit: askedLower.filter((g) => mine.includes(g)).length,
      themeHit: themes.some((word) =>
        (row.synopsis ?? '').toLowerCase().includes(word.toLowerCase()),
      ),
      preferHit: lower(wants.prefer ?? []).some((g) => mine.includes(g)),
      seedHit: seedLower.filter((g) => mine.includes(g)),
    };
  });
  // Every named genre first; if too few match all of them, those that match some.
  const need = wants.anyGenre === true ? 1 : askedLower.length;
  const themed = themes.length === 0 ? scored : scored.filter((r) => r.themeHit);
  const base = themed.length > 0 ? themed : scored;
  const full = base.filter((r) => r.askedHit >= need);
  const pool = (
    full.length >= Math.min(limit, 3)
      ? full
      : base.filter((r) => r.askedHit > 0 || askedLower.length === 0)
  )
    .filter(
      (r) =>
        askedLower.length > 0 ||
        themes.length > 0 ||
        r.seedHit.length >= Math.min(2, seedLower.length),
    )
    .sort(
      (a, b) =>
        Number(b.themeHit) - Number(a.themeHit) ||
        Number(b.preferHit) - Number(a.preferHit) ||
        b.askedHit - a.askedHit ||
        b.seedHit.length - a.seedHit.length ||
        (b.score ?? 0) - (a.score ?? 0),
    )
    .slice(0, limit);
  const partial = askedLower.length > 0 && full.length < Math.min(limit, 3);
  const asking = [
    asked.length > 0 ? asked.join(', ') : undefined,
    cosy && asked.length === 0 ? 'cosy' : undefined,
    maxEpisodes === undefined ? undefined : `${maxEpisodes} episodes or fewer`,
    wants.maxMinutes === undefined ? undefined : 'no long films',
    themes.length === 0 ? undefined : `about ${(wants.themes ?? []).slice(0, 1).join('')}`,
    seed === undefined ? undefined : `like ${quote(seed.name)}`,
  ].filter((part): part is string => part !== undefined);
  if (pool.length === 0) {
    return {
      cards: [],
      lines: [`Nothing off your shelf fits ${asking.join(', ')}. Try loosening one of those.`],
    };
  }
  const cards = await loadCards(
    ctx.db,
    pool.map((r) => r.id),
    ctx.viewer.userId,
    ctx.viewer.showAdult,
  );
  const byId = new Map(pool.map((r) => [r.id, r]));
  return {
    cards,
    lines: [
      `Not on your shelf, ${asking.join(', ')}${partial ? ' (few matched every genre, so these match at least one)' : ''}:`,
      ...cards.map((card) => {
        const r = byId.get(card.id);
        const bits = [
          r === undefined ? undefined : r.names.slice(0, 3).join(', '),
          r?.total == null ? undefined : `${r.total} episode${r.total === 1 ? '' : 's'}`,
          r?.score == null ? undefined : `score ${r.score}/100`,
          r !== undefined && seed !== undefined && r.seedHit.length > 0
            ? `shares ${r.seedHit.join(', ')} with ${quote(seed.name)}`
            : undefined,
        ].filter((b): b is string => b !== undefined && b !== '');
        return `${quote(titleNameIn(card, ctx.viewer.language))}: ${bits.join(' · ')}.`;
      }),
    ],
  };
}

/** Titles that share a given title's genres, best rated first, that are not on the shelf. */
async function readSimilar(
  ctx: ToolContext,
  ref: string,
  limit: number,
): Promise<Pick<TurnOutput, 'cards' | 'lines'> | undefined> {
  const resolved = await resolveTitle(ctx, ref);
  if (resolved.kind !== 'found') return undefined;
  const seed = await ctx.db.title.findUnique({
    where: { id: resolved.titleId },
    select: { genres: { select: { genre: { select: { name: true } } } } },
  });
  const genres = (seed?.genres ?? []).map((g) => g.genre.name);
  if (genres.length === 0) return undefined;
  const onShelf = new Set(ctx.shelf.map((item) => item.titleId));
  const rows = await ctx.db.title.findMany({
    where: {
      id: { notIn: [resolved.titleId, ...onShelf] },
      ...(ctx.viewer.showAdult ? {} : { isAdult: false }),
      genres: { some: { genre: { name: { in: genres } } } },
    },
    orderBy: { averageScore: { sort: 'desc', nulls: 'last' } },
    take: 80,
    select: { id: true, genres: { select: { genre: { select: { name: true } } } } },
  });
  const ranked = rows
    .map((row) => ({
      id: row.id,
      shared: row.genres.map((g) => g.genre.name).filter((name) => genres.includes(name)),
    }))
    .filter((row) => row.shared.length >= Math.min(2, genres.length))
    .sort((a, b) => b.shared.length - a.shared.length)
    .slice(0, limit);
  if (ranked.length === 0) return undefined;
  const cards = await loadCards(
    ctx.db,
    ranked.map((row) => row.id),
    ctx.viewer.userId,
    ctx.viewer.showAdult,
  );
  const shared = new Map(ranked.map((row) => [row.id, row.shared]));
  return {
    cards,
    lines: [
      `Similar to ${quote(resolved.name)}, and not on your shelf:`,
      ...cards.map(
        (card) =>
          `${quote(titleNameIn(card, ctx.viewer.language))}: shares ${(shared.get(card.id) ?? []).join(', ')}.`,
      ),
    ],
  };
}

async function readRecommendations(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'recommendations' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  if (hasWants(ctx.wants) || ctx.mood === 'chill') {
    const constrained = await readConstrained(ctx, call.like, call.limit ?? 5, ctx.wants ?? {});
    if (constrained !== undefined) return constrained;
  }
  if (call.like !== undefined) {
    const similar = await readSimilar(ctx, call.like, call.limit ?? 5);
    if (similar !== undefined) return similar;
  }
  const result = await ctx.recommendations.list(ctx.viewer.userId, { limit: call.limit ?? 5 });
  if (result.meta.state === 'not_enough_data') {
    return {
      cards: [],
      lines: ['Add and rate a few titles first, then I can tell what you would like.'],
    };
  }
  return {
    cards: result.data.map((item) => item.title),
    lines:
      result.data.length === 0
        ? ['I have nothing new to suggest right now.']
        : result.data.map(
            (item) => `${quote(titleNameIn(item.title, ctx.viewer.language))}: ${item.reason}`,
          ),
  };
}

function readStats(ctx: ToolContext, focus?: StatsFocus): Pick<TurnOutput, 'cards' | 'lines'> {
  const shelf = ctx.shelf;
  if (shelf.length === 0) return { cards: [], lines: ['Your shelf is empty.'] };
  const count = (status: EntryStatus): number => shelf.filter((i) => i.status === status).length;
  const rated = shelf.filter((i) => i.rating !== null);
  const average =
    rated.length === 0
      ? undefined
      : Math.round((rated.reduce((sum, i) => sum + (i.rating ?? 0), 0) / rated.length) * 10) / 10;
  const episodes = shelf.reduce((sum, i) => sum + i.progress, 0);
  const hours = Math.round((episodes * MINUTES_PER_EPISODE) / 60);
  const left = shelf
    .filter((i) => i.status === 'watching' && i.total !== null)
    .reduce((sum, i) => sum + Math.max((i.total ?? 0) - i.progress, 0), 0);
  const facts: LibraryFact[] = shelf.map((i) => ({
    titleId: i.titleId,
    name: i.name,
    year: i.year,
    status: i.status,
    rating: i.rating,
    isFavorite: i.isFavorite,
    genres: i.genres,
    studios: [],
  }));
  const profile = buildTasteProfile(facts);
  const withTotal = shelf
    .filter(
      (i) =>
        (i.status === 'watching' || i.status === 'planned' || i.status === 'on_hold') &&
        i.total !== null,
    )
    .map((i) => ({ item: i, left: Math.max((i.total ?? 0) - i.progress, 0) }))
    .sort((a, b) => b.left - a.left);
  const mostLeft = withTotal[0];
  const topRated = [...rated].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];
  const lines = [
    `${shelf.length} titles: ${count('watching')} watching, ${count('completed')} completed, ${count('planned')} planned, ${count('on_hold')} on hold, ${count('dropped')} dropped.`,
    average === undefined
      ? 'You have not rated anything yet.'
      : `Average rating ${average}/10 across ${rated.length} rated title${rated.length === 1 ? '' : 's'}.`,
    `About ${hours} hours watched (${episodes} episodes, estimated at ${MINUTES_PER_EPISODE} minutes each).`,
    `Backlog: ${count('planned')} planned, and ${left} episode${left === 1 ? '' : 's'} left to watch in what you are watching (counting episodes that have not aired yet).`,
  ];
  const taste =
    profile.topGenres.length > 0
      ? `Genres you lean towards: ${profile.topGenres.slice(0, 4).join(', ')} (from genres only; tags are not stored).`
      : undefined;
  if (focus !== undefined) {
    // [counts, rating, hours, backlog] are lines 0..3; a question about one of them gets only it.
    const picked = {
      counts: lines[0],
      rating: lines[1],
      hours: lines[2],
      backlog: lines[3],
      taste,
      mostLeft:
        mostLeft === undefined || mostLeft.left === 0
          ? 'No unfinished show with a known episode total.'
          : `Most episodes left: ${quote(mostLeft.item.name)}, ${mostLeft.left} to go (${mostLeft.item.progress}/${mostLeft.item.total ?? '?'}).`,
      topRated:
        topRated === undefined
          ? 'You have not rated anything yet.'
          : `Highest rated: ${quote(topRated.name)}, ${topRated.rating}/10.`,
    };
    const only = picked[focus];
    return {
      cards: [],
      lines: only === undefined ? ['Not enough ratings or genres yet to say.'] : [only],
    };
  }
  if (taste !== undefined) lines.push(taste);
  return { cards: [], lines };
}

/** Genres that spoil a mood: a show that is mostly gore and fighting is not a chill watch. */
const MOOD_AVOID: Record<string, readonly string[]> = {
  chill: ['action', 'gore', 'horror', 'thriller', 'psychological', 'ecchi'],
  hype: ['slice of life', 'iyashikei'],
  emotional: ['ecchi', 'parody'],
  funny: ['horror', 'gore', 'psychological'],
  scary: ['comedy', 'slice of life', 'romance'],
};

const moodFit = (genres: readonly string[], mood: string): number => {
  const lower = genres.map((g) => g.toLowerCase());
  const fits = lower.filter((g) => (MOODS[mood] ?? []).includes(g)).length;
  const clashes = lower.filter((g) => (MOOD_AVOID[mood] ?? []).includes(g)).length;
  return fits - 2 * clashes;
};

/** A mood picks from the watching shows with episodes waiting AND the plan-to-watch shelf, by genre fit. */
async function readMood(
  ctx: ToolContext,
  mood: string,
  waiting: readonly { item: ShelfItem; behind: number; fit: number }[],
  filter: TonightFilter = {},
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  const candidates = [
    ...waiting
      .filter((row) => !hasAvoided(row.item.genres, filter.avoid))
      .map((row) => ({ item: row.item, fit: row.fit, behind: row.behind })),
    ...ctx.shelf
      .filter((i) => i.status === 'planned' && passes(i, filter))
      .map((item) => ({ item, fit: moodFit(item.genres, mood), behind: 0 })),
  ]
    .filter((row) => row.fit > 0)
    .sort(
      (a, b) =>
        b.fit - a.fit ||
        Number(b.behind > 0) - Number(a.behind > 0) ||
        b.item.updatedAt.getTime() - a.item.updatedAt.getTime(),
    )
    .slice(0, 5);
  const extra =
    candidates.length >= 3 ? [] : await catalogueForMood(ctx, mood, filter, 4 - candidates.length);
  if (candidates.length === 0 && extra.length === 0) {
    // A mood's own fallback is the plain picks: the message's genre limits belong to the mood.
    const plain: ToolContext = { ...ctx, wants: {} };
    // With a length or avoid limit the plain picks would ignore it: search the catalogue by them.
    const limited =
      MOODS[mood] !== undefined
        ? await readConstrained(ctx, undefined, 5, {
            genres: [...(MOODS[mood] ?? [])].map((g) => g.replace(/\b\w/g, (c) => c.toUpperCase())),
            anyGenre: true,
            avoid: [...(filter.avoid ?? []), ...(MOOD_AVOID[mood] ?? [])],
            ...(filter.maxMinutes === undefined ? {} : { maxMinutes: filter.maxMinutes }),
            ...(mood === 'chill' ? { prefer: ['Slice of Life', 'Iyashikei', 'Comedy'] } : {}),
            ...(filter.maxEpisodes === undefined ? {} : { maxEpisodes: filter.maxEpisodes }),
          })
        : undefined;
    // With a length limit the plain picks would ignore it, so an empty search is said honestly.
    const recs =
      limited !== undefined &&
      (limited.cards.length > 0 ||
        filter.maxEpisodes !== undefined ||
        filter.maxMinutes !== undefined)
        ? limited
        : await readRecommendations(plain, { tool: 'recommendations', limit: 5 });
    return {
      cards: recs.cards,
      lines: [
        `Nothing on your shelf is clearly ${mood}. From the catalogue, you might like:`,
        ...recs.lines,
      ],
    };
  }
  const lines = [`Picked for ${/^[aeiou]/.test(mood) ? 'an' : 'a'} ${mood} mood:`];
  for (const row of candidates) {
    const why = row.item.genres.slice(0, 3).join(', ');
    lines.push(
      row.behind > 0
        ? `${quote(row.item.name)}: ${row.behind} episode${row.behind === 1 ? '' : 's'} waiting (${row.item.progress === 0 ? 'not started' : `you are on ${row.item.progress}`})${why === '' ? '' : `, ${why}`}.`
        : `On your plan-to-watch shelf: ${quote(row.item.name)}${why === '' ? '' : ` (${why})`}.`,
    );
  }
  const extraCards = await loadCards(
    ctx.db,
    extra.map((row) => row.id),
    ctx.viewer.userId,
    ctx.viewer.showAdult,
  );
  const why = new Map(extra.map((row) => [row.id, row.genres]));
  for (const card of extraCards) {
    lines.push(
      `New to you: ${quote(titleNameIn(card, ctx.viewer.language))}, well rated and fits a ${mood} mood (${(why.get(card.id) ?? []).join(', ')}).`,
    );
  }
  return {
    cards: [
      ...(await loadCards(
        ctx.db,
        candidates.map((row) => row.item.titleId),
        ctx.viewer.userId,
        ctx.viewer.showAdult,
      )),
      ...extraCards,
    ],
    lines,
  };
}

/** Well-rated titles off the shelf whose genres fit a mood (and its limits), to fill a thin list. */
async function catalogueForMood(
  ctx: ToolContext,
  mood: string | undefined,
  filter: TonightFilter,
  count: number,
): Promise<{ id: string; genres: string[] }[]> {
  // A cosy evening is slice of life and comedy, not "fantasy": the broad mood list is too loose.
  const fits =
    mood === undefined
      ? []
      : mood === 'chill'
        ? ['slice of life', 'iyashikei', 'comedy']
        : [...(MOODS[mood] ?? [])];
  if ((mood !== undefined && fits.length === 0) || count <= 0) return [];
  const moodAvoid =
    mood === undefined
      ? []
      : [...(MOOD_AVOID[mood] ?? []), ...(mood === 'chill' ? COSY_AVOID : [])];
  const avoidAll = [...(filter.avoid ?? []), ...moodAvoid];
  const onShelf = ctx.shelf.map((item) => item.titleId);
  const rows = await ctx.db.title.findMany({
    where: {
      id: { notIn: onShelf },
      ...(ctx.viewer.showAdult ? {} : { isAdult: false }),
      ...(filter.maxEpisodes === undefined ? {} : { episodesTotal: { lte: filter.maxEpisodes } }),
      ...(filter.finishedOnly === true ? { status: 'finished' as const } : {}),
      ...(avoidAll.length === 0
        ? {}
        : {
            NOT: {
              genres: {
                some: {
                  genre: {
                    OR: avoidAll.map((name) => ({
                      name: { contains: name, mode: 'insensitive' as const },
                    })),
                  },
                },
              },
            },
          }),
      ...(fits.length === 0
        ? {}
        : { genres: { some: { genre: { name: { in: fits, mode: 'insensitive' as const } } } } }),
    },
    orderBy: { averageScore: { sort: 'desc', nulls: 'last' } },
    take: 80,
    select: {
      id: true,
      kind: true,
      episodesTotal: true,
      durationMin: true,
      titleRomaji: true,
      titleEnglish: true,
      genres: { select: { genre: { select: { name: true } } } },
    },
  });
  const later = await laterEntries(ctx, rows);
  return rows
    .filter((row) => !later.has(row.id) && !overTime(row, filter.maxMinutes))
    .map((row) => ({ id: row.id, genres: row.genres.map((g) => g.genre.name) }))
    .filter((row) => mood === undefined || moodFit(row.genres, mood) > 0)
    .slice(0, count);
}

const MOODS: Record<string, readonly string[]> = {
  chill: ['slice of life', 'comedy', 'romance', 'fantasy', 'iyashikei', 'music'],
  hype: ['action', 'adventure', 'sports', 'sci-fi', 'thriller', 'mecha'],
  emotional: ['drama', 'romance', 'psychological', 'supernatural', 'mystery'],
  funny: ['comedy', 'parody'],
  scary: ['horror', 'thriller', 'psychological', 'mystery', 'supernatural'],
};

interface TonightFilter {
  readonly avoid?: readonly string[] | undefined;
  readonly maxEpisodes?: number | undefined;
  readonly finishedOnly?: boolean | undefined;
  readonly maxMinutes?: number | undefined;
}

const hasAvoided = (genres: readonly string[], avoid: readonly string[] | undefined): boolean =>
  avoid !== undefined &&
  genres.some((genre) => avoid.some((word) => genre.toLowerCase().includes(word.toLowerCase())));

const passes = (item: ShelfItem, filter: TonightFilter): boolean =>
  !hasAvoided(item.genres, filter.avoid) &&
  (filter.maxEpisodes === undefined || (item.total !== null && item.total <= filter.maxEpisodes)) &&
  (filter.finishedOnly !== true || !item.airing);

async function readTonight(
  ctx: ToolContext,
  mood?: string,
  filter: TonightFilter = {},
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  const watching = ctx.shelf.filter((i) => i.status === 'watching' && passes(i, filter));
  const ids = watching.map((i) => i.titleId);
  const endOfDay = new Date(ctx.now.getTime() + 24 * 3_600_000);
  const aired = await ctx.db.airingEpisode.groupBy({
    by: ['titleId'],
    where: { titleId: { in: ids }, airsAt: { lte: ctx.now } },
    _max: { episodeNumber: true },
  });
  const airedMax = new Map(aired.map((row) => [row.titleId, row._max.episodeNumber ?? 0]));
  const laterRows = await ctx.db.airingEpisode.findMany({
    where: { titleId: { in: ids }, airsAt: { gt: ctx.now, lte: endOfDay } },
    orderBy: { airsAt: 'asc' },
    take: 10,
    select: { titleId: true, episodeNumber: true, airsAt: true },
  });
  // One source for "next": a row at or below the aired count is stale, not the next episode.
  const later: typeof laterRows = [];
  for (const row of laterRows) {
    const aired = await airedCount(ctx, row.titleId, 'releasing');
    if (aired === null || row.episodeNumber > aired) later.push(row);
    if (later.length >= 5) break;
  }
  const waiting = watching
    .map((item) => {
      const available = item.airing
        ? (airedMax.get(item.titleId) ?? item.total ?? 0)
        : (item.total ?? 0);
      return {
        item,
        behind: Math.max(Math.min(available, item.total ?? available) - item.progress, 0),
      };
    })
    .filter((row) => row.behind > 0)
    .map((row) => ({
      ...row,
      fit: mood === undefined ? 0 : moodFit(row.item.genres, mood),
    }))
    .sort((a, b) => b.fit - a.fit || b.item.updatedAt.getTime() - a.item.updatedAt.getTime())
    .slice(0, 5);
  if (mood !== undefined) return readMood(ctx, mood, waiting, filter);
  const lines: string[] = [];
  for (const row of waiting) {
    lines.push(
      `${quote(row.item.name)}: ${row.behind} episode${row.behind === 1 ? '' : 's'} waiting (${row.item.progress === 0 ? 'not started' : `you are on ${row.item.progress}`}).`,
    );
  }
  const names = new Map(ctx.shelf.map((item) => [item.titleId, item.name]));
  for (const row of later) {
    lines.push(
      `Airing in the next 24 hours: ${quote(names.get(row.titleId) ?? 'Untitled')} episode ${row.episodeNumber}, ${when(row.airsAt, ctx.viewer.timeZone)}.`,
    );
  }
  const planned = ctx.shelf
    .filter((i) => i.status === 'planned' && passes(i, filter))
    .slice(0, Math.max(0, 3 - waiting.length));
  for (const item of planned) lines.push(`On your plan-to-watch shelf: ${quote(item.name)}.`);
  const limited =
    filter.maxMinutes !== undefined ||
    filter.maxEpisodes !== undefined ||
    filter.finishedOnly === true ||
    (filter.avoid?.length ?? 0) > 0;
  const extra =
    limited && waiting.length + planned.length < 3
      ? await catalogueForMood(ctx, undefined, filter, 4 - waiting.length - planned.length)
      : [];
  const extraCards = await loadCards(
    ctx.db,
    extra.map((row) => row.id),
    ctx.viewer.userId,
    ctx.viewer.showAdult,
  );
  for (const card of extraCards) {
    lines.push(
      `New to you: ${quote(titleNameIn(card, ctx.viewer.language))}, well rated${filter.maxEpisodes === undefined ? '' : ` and ${filter.maxEpisodes} episodes or fewer`}${filter.finishedOnly === true ? ', already finished' : ''}.`,
    );
  }
  if (lines.length === 0)
    lines.push('You are all caught up and nothing is queued. Ask for recommendations?');
  const cardIds = [...waiting.map((r) => r.item.titleId), ...planned.map((i) => i.titleId)];
  return {
    cards: [
      ...(await loadCards(ctx.db, cardIds, ctx.viewer.userId, ctx.viewer.showAdult)),
      ...extraCards,
    ],
    lines,
  };
}

// ── Write tools: checked against the shelf, then proposed (never run here) ───────────────────

interface Projected {
  onShelf: boolean;
  status: EntryStatus;
  progress: number;
  rating: number | null;
  alerts: boolean | null;
}

const ALERTS: Record<AlertChoice, boolean | null> = { on: true, off: false, default: null };

async function titleFacts(
  ctx: ToolContext,
  titleId: string,
  item: ShelfItem | undefined,
): Promise<{ total: number | null; aired: number | null; releasing: boolean }> {
  const row = await ctx.db.title.findUnique({
    where: { id: titleId },
    select: { episodesTotal: true, status: true },
  });
  const total = item?.total ?? row?.episodesTotal ?? null;
  const releasing = row?.status === 'releasing';
  let aired: number | null = null;
  if (releasing) {
    const max = await ctx.db.airingEpisode.aggregate({
      where: { titleId, airsAt: { lte: ctx.now } },
      _max: { episodeNumber: true },
    });
    aired = max._max.episodeNumber;
  }
  return { total, aired, releasing };
}

/** "(you said 15; ratings go from 1 to 10)" when the typed number was outside the range. */
const ratingNote = (ctx: ToolContext, rating: number): string =>
  ctx.ratingSaid !== undefined && ctx.ratingSaid !== rating
    ? ` (you said ${ctx.ratingSaid}; ratings go from 1 to 10)`
    : '';

export async function runCalls(
  ctx: ToolContext,
  calls: readonly ToolCallPlan[],
): Promise<TurnOutput> {
  const cards = new Map<string, TitleCard>();
  const lines: string[] = [];
  const steps: StoredStep[] = [];
  const tools: string[] = [];
  const projection = new Map<string, Projected>();
  const nameOf = new Map<string, string>();
  let clarify = false;

  const addCards = (list: readonly TitleCard[]): void => {
    for (const card of list) if (cards.size < MAX_CARDS) cards.set(card.id, card);
  };
  const project = (titleId: string): Projected => {
    const known = projection.get(titleId);
    if (known !== undefined) return known;
    const item = ctx.shelf.find((i) => i.titleId === titleId);
    const fresh: Projected =
      item === undefined
        ? { onShelf: false, status: 'planned', progress: 0, rating: null, alerts: null }
        : {
            onShelf: true,
            status: item.status,
            progress: item.progress,
            rating: item.rating,
            alerts: item.alertsEnabled,
          };
    projection.set(titleId, fresh);
    return fresh;
  };

  const told = new Set<string>();
  // Title lookups go first, so the airing list knows what they have already said.
  const ordered = [...calls].sort(
    (a, b) => Number(a.tool === 'airing_next') - Number(b.tool === 'airing_next'),
  );

  for (const call of ordered) {
    switch (call.tool) {
      case 'search':
      case 'my_library':
      case 'title_details':
      case 'airing_next':
      case 'recommendations':
      case 'stats':
      case 'tonight': {
        tools.push(call.tool);
        const out =
          call.tool === 'search'
            ? await readSearch(ctx, call)
            : call.tool === 'my_library'
              ? await readLibrary(ctx, call)
              : call.tool === 'title_details'
                ? await readDetails(ctx, call)
                : call.tool === 'airing_next'
                  ? await readAiring(ctx, call, told)
                  : call.tool === 'recommendations'
                    ? await readRecommendations(ctx, call)
                    : call.tool === 'stats'
                      ? readStats(ctx, call.focus)
                      : await readTonight(ctx, call.mood, {
                          ...(ctx.wants?.maxMinutes === undefined
                            ? { maxEpisodes: call.max_episodes }
                            : { maxMinutes: ctx.wants.maxMinutes }),
                          finishedOnly: call.finished_only,
                          avoid: call.avoid,
                        });
        if ('clarify' in out && out.clarify === true) {
          // One question at a time: the first "which one?" is asked, later ones wait for the answer.
          if (clarify) break;
          clarify = true;
        }
        if ('toldNext' in out && typeof out.toldNext === 'string') told.add(out.toldNext);
        addCards(out.cards);
        lines.push(...out.lines);
        break;
      }
      default: {
        tools.push(call.tool);
        if (steps.length >= MAX_STEPS) {
          lines.push(
            'That is more changes than I can propose at once; ask for the rest separately.',
          );
          break;
        }
        const resolved = await resolveTitle(ctx, call.title);
        if (resolved.kind !== 'found') {
          if (resolved.kind === 'ambiguous') {
            if (clarify) break;
            clarify = true;
            addCards(resolved.cards);
          }
          lines.push(unresolvedLine(resolved));
          break;
        }
        const { titleId, name, item } = resolved;
        nameOf.set(titleId, name);
        const state = project(titleId);
        const detail = [ctx.picked, ...(ctx.chosen ?? [])].find(
          (choice) => choice?.titleId === titleId && choice.detail !== undefined,
        )?.detail;
        const label = `${quote(name)}${detail === undefined ? '' : ` (${detail})`}`;
        const skip = (reason: string): void => {
          lines.push(`${label}: ${reason}`);
        };
        let step: StoredStep | undefined;
        if (call.tool === 'add_to_library') {
          if (state.onShelf) {
            skip(`already on your shelf (${ENTRY_LABEL[state.status]}).`);
            break;
          }
          step = {
            tool: 'add_to_library',
            titleId,
            status: call.status,
            description: `Add ${label} to your shelf as ${ENTRY_LABEL[call.status]}`,
          };
          const facts = await titleFacts(ctx, titleId, item);
          state.onShelf = true;
          state.status = call.status;
          state.progress = call.status === 'completed' ? (facts.total ?? 0) : 0;
          state.rating = null;
          state.alerts = null;
        } else if (!state.onShelf && (call.tool === 'set_rating' || call.tool === 'set_progress')) {
          // Rating or logging episodes of a title that is not on the shelf: add it in the same card.
          const addStatus: EntryStatus = call.tool === 'set_rating' ? 'completed' : 'watching';
          steps.push({
            tool: 'add_to_library',
            titleId,
            status: addStatus,
            description: `Add ${label} to your shelf as ${ENTRY_LABEL[addStatus]}`,
          });
          state.onShelf = true;
          state.status = addStatus;
          state.progress = 0;
          const facts = await titleFacts(ctx, titleId, item);
          if (addStatus === 'completed') state.progress = facts.total ?? 0;
          // Fall through to the rating / progress step below by re-running this call on the new state.
          if (call.tool === 'set_rating') {
            steps.push({
              tool: 'set_rating',
              titleId,
              rating: call.rating,
              description: `Rate ${label} ${call.rating}/10${ratingNote(ctx, call.rating)}`,
            });
            state.rating = call.rating;
          } else {
            const cap = [facts.total, facts.aired].filter((n): n is number => n !== null);
            const episode = cap.length === 0 ? call.episode : Math.min(call.episode, ...cap);
            steps.push({
              tool: 'set_progress',
              titleId,
              episode,
              description: `Set ${label} to episode ${episode}${facts.total === null ? '' : ` of ${facts.total}`}`,
            });
            state.progress = episode;
          }
          break;
        } else if (!state.onShelf) {
          skip('not on your shelf yet. Add it first.');
          break;
        } else if (call.tool === 'remove') {
          step = { tool: 'remove', titleId, description: `Remove ${label} from your shelf` };
          state.onShelf = false;
        } else if (call.tool === 'set_status') {
          if (state.status === call.status) {
            skip(`already ${ENTRY_LABEL[call.status]}.`);
            break;
          }
          step = {
            tool: 'set_status',
            titleId,
            status: call.status,
            description: `Change ${label} from ${ENTRY_LABEL[state.status]} to ${ENTRY_LABEL[call.status]}`,
          };
          if (call.status === 'completed') {
            const facts = await titleFacts(ctx, titleId, item);
            state.progress = facts.total ?? state.progress;
          }
          state.status = call.status;
        } else if (call.tool === 'set_progress') {
          const facts = await titleFacts(ctx, titleId, item);
          if (state.status === 'completed') {
            if (facts.total !== null && call.episode >= facts.total) {
              skip(`is already Completed (all ${facts.total} episodes).`);
              break;
            }
            // Going back into a finished show: one card moves it back to Watching, then sets the episode.
            steps.push({
              tool: 'set_status',
              titleId,
              status: 'watching',
              description: `Move ${label} from Completed back to Watching`,
            });
            state.status = 'watching';
          }
          const caps = [facts.total, facts.aired].filter((n): n is number => n !== null);
          const cap = caps.length === 0 ? null : Math.min(...caps);
          const episode = cap === null ? call.episode : Math.min(call.episode, cap);
          if (episode === state.progress) {
            skip(`already at episode ${episode}.`);
            break;
          }
          const capped =
            episode === call.episode
              ? ''
              : ` (you said ${call.episode}; ${facts.aired !== null && facts.aired <= (facts.total ?? Infinity) ? `only ${facts.aired} have aired` : `it has ${facts.total} episodes`})`;
          step = {
            tool: 'set_progress',
            titleId,
            episode,
            description: `Set ${label} to episode ${episode}${facts.total === null ? '' : ` of ${facts.total}`}${capped}`,
          };
          state.progress = episode;
        } else if (call.tool === 'set_rating') {
          if (state.rating === call.rating) {
            skip(`already rated ${call.rating}/10.`);
            break;
          }
          step = {
            tool: 'set_rating',
            titleId,
            rating: call.rating,
            description: `Rate ${label} ${call.rating}/10${ratingNote(ctx, call.rating)}`,
          };
          state.rating = call.rating;
        } else {
          const next = ALERTS[call.alerts];
          if (state.alerts === next) {
            skip(
              `alerts are already ${call.alerts === 'default' ? 'on your default' : call.alerts}.`,
            );
            break;
          }
          step = {
            tool: 'set_alerts',
            titleId,
            alerts: call.alerts,
            description:
              call.alerts === 'default'
                ? `Use your default alert setting for ${label}`
                : `Turn episode alerts ${call.alerts} for ${label}`,
          };
          state.alerts = next;
        }
        steps.push(step);
        break;
      }
    }
  }
  // While a question is open nothing is proposed: the answer re-runs the whole request.
  const finalSteps = clarify ? [] : steps;
  return {
    cards: [...cards.values()],
    lines: [...new Set(lines)],
    steps: finalSteps,
    tools,
    clarify,
  };
}

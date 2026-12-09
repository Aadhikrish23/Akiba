import {
  ENTRY_LABEL,
  titleNameIn,
  type AlertChoice,
  type EntryStatus,
  type TitleCard,
} from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import { entrySelect, toEntry } from '../../library/view.js';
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

export interface ToolContext {
  readonly db: DbClient;
  readonly viewer: Viewer;
  readonly shelf: readonly ShelfItem[];
  /** Local ids the prompt showed (`l1`...) and what they stand for. */
  readonly localIds: ReadonlyMap<string, ShelfItem>;
  readonly titles: Pick<TitlesService, 'search'>;
  readonly recommendations: Pick<RecommendationsService, 'list'>;
  readonly now: Date;
}

export interface TurnOutput {
  readonly cards: TitleCard[];
  readonly lines: string[];
  readonly steps: StoredStep[];
  /** Read tools that ran and writes that were proposed, by name: for logs. */
  readonly tools: string[];
}

const MAX_CARDS = 12;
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
export async function resolveTitle(ctx: ToolContext, ref: string): Promise<Resolved> {
  if (isLocalId(ref)) {
    const item = ctx.localIds.get(ref.trim());
    return item === undefined
      ? { kind: 'none', query: ref }
      : { kind: 'found', titleId: item.titleId, name: item.name, item };
  }
  const scored = ctx.shelf
    .map((item) => ({ item, score: nameScore(ref, item.names) }))
    .filter((entry) => entry.score >= 0.7)
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (top !== undefined) {
    const tied = scored.filter((entry) => entry.score === top.score);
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
  if (
    best !== undefined &&
    best.score >= 0.7 &&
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
  return {
    cards: found.slice(0, call.limit ?? 6),
    lines:
      found.length === 0
        ? [`Nothing matched “${call.query}”.`]
        : [`${found.length} result${found.length === 1 ? '' : 's'} for “${call.query}”.`],
  };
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

async function readDetails(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'title_details' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  const resolved = await resolveTitle(ctx, call.title);
  if (resolved.kind !== 'found') {
    return {
      cards: resolved.kind === 'ambiguous' ? resolved.cards : [],
      lines: [unresolvedLine(resolved)],
    };
  }
  const row = await ctx.db.title.findFirst({
    where: { id: resolved.titleId, ...(ctx.viewer.showAdult ? {} : { isAdult: false }) },
    select: {
      format: true,
      status: true,
      episodesTotal: true,
      seasonYear: true,
      averageScore: true,
      genres: { select: { genre: { select: { name: true } } } },
      airingEpisodes: {
        where: { airsAt: { gt: ctx.now } },
        orderBy: { airsAt: 'asc' },
        take: 1,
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
  const next = row.airingEpisodes[0];
  const lines = [`${quote(resolved.name)}: ${facts.join(' · ') || 'no details cached yet'}.`];
  if (next !== undefined) {
    lines.push(`Next episode: ${next.episodeNumber}, ${when(next.airsAt, ctx.viewer.timeZone)}.`);
  }
  if (resolved.item !== undefined) {
    lines.push(
      `On your shelf: ${ENTRY_LABEL[resolved.item.status]}, episode ${progressText(resolved.item)}${resolved.item.rating === null ? '' : `, rated ${resolved.item.rating}/10`}.`,
    );
  }
  return { cards, lines };
}

async function readAiring(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'airing_next' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  let titleIds: string[];
  if (call.title !== undefined) {
    const resolved = await resolveTitle(ctx, call.title);
    if (resolved.kind !== 'found') {
      return {
        cards: resolved.kind === 'ambiguous' ? resolved.cards : [],
        lines: [unresolvedLine(resolved)],
      };
    }
    titleIds = [resolved.titleId];
  } else {
    titleIds = ctx.shelf
      .filter((item) => item.status === 'watching' || item.status === 'planned')
      .map((item) => item.titleId);
  }
  const rows = await ctx.db.airingEpisode.findMany({
    where: {
      titleId: { in: titleIds },
      airsAt: { gt: ctx.now, lt: new Date(ctx.now.getTime() + 7 * 24 * 3_600_000) },
    },
    orderBy: [{ airsAt: 'asc' }, { episodeNumber: 'asc' }],
    take: call.limit ?? 8,
    select: { titleId: true, episodeNumber: true, airsAt: true },
  });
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
  if (lines.length === 0) lines.push('No episodes of your shows are scheduled in the next 7 days.');
  return { cards, lines };
}

async function readRecommendations(
  ctx: ToolContext,
  call: Extract<ToolCallPlan, { tool: 'recommendations' }>,
): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  const result = await ctx.recommendations.list(
    ctx.viewer.userId,
    { limit: call.limit ?? 5 },
    { useModel: false },
  );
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

async function readTonight(ctx: ToolContext): Promise<Pick<TurnOutput, 'cards' | 'lines'>> {
  const watching = ctx.shelf.filter((i) => i.status === 'watching');
  const ids = watching.map((i) => i.titleId);
  const endOfDay = new Date(ctx.now.getTime() + 24 * 3_600_000);
  const aired = await ctx.db.airingEpisode.groupBy({
    by: ['titleId'],
    where: { titleId: { in: ids }, airsAt: { lte: ctx.now } },
    _max: { episodeNumber: true },
  });
  const airedMax = new Map(aired.map((row) => [row.titleId, row._max.episodeNumber ?? 0]));
  const later = await ctx.db.airingEpisode.findMany({
    where: { titleId: { in: ids }, airsAt: { gt: ctx.now, lte: endOfDay } },
    orderBy: { airsAt: 'asc' },
    take: 5,
    select: { titleId: true, episodeNumber: true, airsAt: true },
  });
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
    .sort((a, b) => b.item.updatedAt.getTime() - a.item.updatedAt.getTime())
    .slice(0, 5);
  const lines: string[] = [];
  for (const row of waiting) {
    lines.push(
      `${quote(row.item.name)}: ${row.behind} episode${row.behind === 1 ? '' : 's'} waiting (you are on ${row.item.progress}).`,
    );
  }
  const names = new Map(ctx.shelf.map((item) => [item.titleId, item.name]));
  for (const row of later) {
    lines.push(
      `Airing in the next 24 hours: ${quote(names.get(row.titleId) ?? 'Untitled')} episode ${row.episodeNumber}, ${when(row.airsAt, ctx.viewer.timeZone)}.`,
    );
  }
  const planned = ctx.shelf
    .filter((i) => i.status === 'planned')
    .slice(0, Math.max(0, 3 - waiting.length));
  for (const item of planned) lines.push(`On your plan-to-watch list: ${quote(item.name)}.`);
  if (lines.length === 0)
    lines.push('You are all caught up and nothing is queued. Ask for recommendations?');
  const cardIds = [...waiting.map((r) => r.item.titleId), ...planned.map((i) => i.titleId)];
  return {
    cards: await loadCards(ctx.db, cardIds, ctx.viewer.userId, ctx.viewer.showAdult),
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

  for (const call of calls) {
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
                  ? await readAiring(ctx, call)
                  : call.tool === 'recommendations'
                    ? await readRecommendations(ctx, call)
                    : call.tool === 'stats'
                      ? readStats(ctx, call.focus)
                      : await readTonight(ctx);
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
          if (resolved.kind === 'ambiguous') addCards(resolved.cards);
          lines.push(unresolvedLine(resolved));
          break;
        }
        const { titleId, name, item } = resolved;
        nameOf.set(titleId, name);
        const state = project(titleId);
        const label = quote(name);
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
          if (state.status === 'completed') {
            skip('is Completed. Change its status first if you want to log episodes.');
            break;
          }
          const facts = await titleFacts(ctx, titleId, item);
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
            description: `Rate ${label} ${call.rating}/10`,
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
  return { cards: [...cards.values()], lines, steps, tools };
}

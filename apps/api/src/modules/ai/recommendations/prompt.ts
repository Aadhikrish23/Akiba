import { DATA_RULE, dataBlock, estimateTokens } from '../context/data.js';
import type { Anchor, CandidateFact } from './types.js';

/** Bump when the text below changes: it is part of the cache key, so old answers are not reused. */
export const RECOMMENDATION_PROMPT_VERSION = 'rec-1';

export interface PromptInput {
  readonly anchors: readonly Anchor[];
  readonly topGenres: readonly string[];
  readonly candidates: readonly CandidateFact[];
  /** Picks to ask for at most. */
  readonly picks: number;
  /** Character budget for the user message (about 4 characters per token). */
  readonly maxChars?: number;
}

export interface BuiltPrompt {
  readonly system: string;
  readonly user: string;
  /** Local id (`c3`) -> Akiba title ID. The only ids the model may answer with. */
  readonly candidateIds: ReadonlyMap<string, string>;
  /** What was kept, after trimming to the budget: the counts, never text. */
  readonly counts: { readonly anchors: number; readonly candidates: number };
  readonly approxTokens: number;
}

export const DEFAULT_PROMPT_CHARS = 6_000;
const MAX_ANCHORS = 15;
const MAX_CANDIDATES = 30;

const yearOf = (year: number | null): string => (year === null ? '' : ` (${year})`);

function system(picks: number): string {
  return [
    'You choose and explain anime picks for one person. You are given titles from their list and a list of candidates, each with a local id.',
    DATA_RULE,
    `Choose up to ${picks} candidates that fit their taste best, best first. Use ONLY candidate ids exactly as given (c1, c2, ...). Never invent a title or an id.`,
    'For each, write one plain-text reason of at most 160 characters that mentions something true from the list or the candidate (a title they liked, a shared genre). No links, no markdown, no emoji, no claims about plot or quality that are not in the data.',
    'Answer with JSON only, in exactly this shape: {"picks":[{"id":"c1","reason":"..."}]}',
  ].join('\n');
}

function render(
  anchors: readonly Anchor[],
  topGenres: readonly string[],
  candidates: readonly CandidateFact[],
  picks: number,
): { user: string; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const lines: string[] = ['<library>'];
  anchors.forEach((anchor, index) => {
    const attrs = [
      `id="l${index + 1}"`,
      `status="${anchor.status}"`,
      anchor.rating === null ? '' : `rating="${anchor.rating}"`,
      anchor.isFavorite ? 'favorite="yes"' : '',
    ]
      .filter((part) => part !== '')
      .join(' ');
    lines.push(`<item ${attrs}>${dataBlock(`${anchor.name}${yearOf(anchor.year)}`, 80)}</item>`);
  });
  lines.push('</library>');
  lines.push(
    `<liked_genres>${topGenres
      .slice(0, 8)
      .map((genre) => dataBlock(genre, 30))
      .join(' ')}</liked_genres>`,
  );
  lines.push('<candidates>');
  candidates.forEach((candidate, index) => {
    const id = `c${index + 1}`;
    ids.set(id, candidate.titleId);
    const genres = candidate.genres.slice(0, 5).join(', ');
    lines.push(
      `<item id="${id}">${dataBlock(`${candidate.name}${yearOf(candidate.year)}`, 80)} ${dataBlock(genres, 80)}</item>`,
    );
  });
  lines.push('</candidates>');
  lines.push(`Pick up to ${picks} candidate ids and answer with the JSON.`);
  return { user: lines.join('\n'), ids };
}

/**
 * Build the recommendation prompt (plan §5.5): a compact digest, not the library. Reviews, notes,
 * synopses, account details and ids other than the local ones are never included. When the
 * message is over budget it is trimmed in a fixed order (weakest candidates and anchors last in,
 * first out) until it fits.
 */
export function buildRecommendationPrompt(input: PromptInput): BuiltPrompt {
  const maxChars = input.maxChars ?? DEFAULT_PROMPT_CHARS;
  let anchors = input.anchors.slice(0, MAX_ANCHORS);
  let candidates = input.candidates.slice(0, MAX_CANDIDATES);
  let built = render(anchors, input.topGenres, candidates, input.picks);
  while (built.user.length > maxChars && (candidates.length > 5 || anchors.length > 3)) {
    if (candidates.length > 5 && candidates.length >= anchors.length) {
      candidates = candidates.slice(0, -1);
    } else {
      anchors = anchors.slice(0, -1);
    }
    built = render(anchors, input.topGenres, candidates, input.picks);
  }
  const systemText = system(input.picks);
  return {
    system: systemText,
    user: built.user,
    candidateIds: built.ids,
    counts: { anchors: anchors.length, candidates: candidates.length },
    approxTokens: estimateTokens(systemText) + estimateTokens(built.user),
  };
}

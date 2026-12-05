import { RECOMMENDATION_REASON_MAX_LENGTH } from '@akiba/shared';
import { cmp, isHiddenGenre } from './tasteProfile.js';
import type { Anchor, CandidateFact, ScoredCandidate, TasteProfile } from './types.js';

/**
 * Scores catalog candidates against a taste profile and writes a short reason from data (plan §5.4).
 * Pure and deterministic: the same inputs give the same order and the same words. The model, when
 * the user allows it, may only re-order and re-word what this returns.
 *
 * score = genre fit (sum of the user's genre affinities, softened by sqrt(genre count))
 *       + 0.25 x studio affinity
 *       + 0.6 x average score (0-100 as 0-1; 60 when unknown)
 *       + up to 0.15 for popularity (log scale)
 *       + 0.8 when it continues something the user liked.
 * A candidate with no liked genre and no liked prequel is dropped.
 */

const name = (text: string): string => (text.length > 60 ? `${text.slice(0, 59)}…` : text);

function shared(a: readonly string[], b: ReadonlySet<string>): string[] {
  return a.filter((genre) => b.has(genre));
}

function bestAnchor(candidate: CandidateFact, anchors: readonly Anchor[]) {
  const genres = new Set(candidate.genres.filter((genre) => !isHiddenGenre(genre)));
  let best: { anchor: Anchor; overlap: string[] } | undefined;
  for (const anchor of anchors) {
    const overlap = shared(anchor.genres, genres);
    if (overlap.length === 0) continue;
    if (
      best === undefined ||
      overlap.length > best.overlap.length ||
      (overlap.length === best.overlap.length && anchor.signal > best.anchor.signal)
    ) {
      best = { anchor, overlap };
    }
  }
  return best;
}

function anchorPhrase(anchor: Anchor): string {
  if (anchor.rating !== null) return `you rated ${name(anchor.name)} ${anchor.rating}`;
  if (anchor.isFavorite) return `you favourited ${name(anchor.name)}`;
  return anchor.status === 'watching'
    ? `you are watching ${name(anchor.name)}`
    : `you finished ${name(anchor.name)}`;
}

export function reasonFor(
  candidate: CandidateFact,
  profile: TasteProfile,
  likedGenres: ReadonlySet<string>,
): string {
  const byId = new Map(profile.anchors.map((anchor) => [anchor.titleId, anchor]));
  const prequel = candidate.sequelOf
    .map((id) => byId.get(id))
    .filter((anchor): anchor is Anchor => anchor !== undefined)
    .sort((a, b) => b.signal - a.signal || cmp(a.titleId, b.titleId))[0];
  let reason: string;
  if (prequel !== undefined) {
    reason =
      prequel.rating !== null
        ? `Sequel to ${name(prequel.name)}, which you rated ${prequel.rating}.`
        : `Sequel to ${name(prequel.name)}, which ${prequel.isFavorite ? 'you favourited' : 'you finished'}.`;
  } else {
    const best = bestAnchor(candidate, profile.anchors);
    if (best !== undefined) {
      reason = `Because ${anchorPhrase(best.anchor)}, same genres: ${best.overlap.slice(0, 3).join(', ')}.`;
    } else {
      const fit = shared(candidate.genres, likedGenres).slice(0, 3);
      reason = `Matches genres you rate highly: ${fit.join(', ')}.`;
    }
  }
  return reason.length > RECOMMENDATION_REASON_MAX_LENGTH
    ? `${reason.slice(0, RECOMMENDATION_REASON_MAX_LENGTH - 1)}…`
    : reason;
}

export function scoreCandidates(
  candidates: readonly CandidateFact[],
  profile: TasteProfile,
): ScoredCandidate[] {
  const liked = new Set(profile.topGenres);
  const likedAnchorIds = new Set(profile.anchors.map((anchor) => anchor.titleId));
  const scored: ScoredCandidate[] = [];
  for (const candidate of candidates) {
    const genres = candidate.genres.filter((genre) => !isHiddenGenre(genre));
    const genreFit =
      genres.reduce((sum, genre) => sum + (profile.genreAffinity.get(genre) ?? 0), 0) /
      Math.sqrt(Math.max(1, genres.length));
    const continues = candidate.sequelOf.some((id) => likedAnchorIds.has(id));
    const likesAGenre = genres.some((genre) => liked.has(genre));
    if (!continues && !(likesAGenre && genreFit > 0)) continue;
    const studio = Math.max(
      0,
      ...candidate.studios.map((studio) => profile.studioAffinity.get(studio) ?? 0),
    );
    const quality = ((candidate.averageScore ?? 60) / 100) * 0.6;
    const popularity = Math.min(1, Math.log10((candidate.popularity ?? 0) + 1) / 5) * 0.15;
    const score = genreFit + 0.25 * studio + quality + popularity + (continues ? 0.8 : 0);
    scored.push({ candidate, score, reason: reasonFor({ ...candidate, genres }, profile, liked) });
  }
  return scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.candidate.popularity ?? 0) - (a.candidate.popularity ?? 0) ||
      cmp(a.candidate.titleId, b.candidate.titleId),
  );
}

import { RECOMMENDATION_REASON_MAX_LENGTH } from '@akiba/shared';
import { z } from 'zod';

const answerSchema = z.object({
  picks: z.array(z.object({ id: z.unknown(), reason: z.unknown() })).max(100),
});

export interface ValidatedPick {
  readonly titleId: string;
  readonly reason: string;
}

export interface Validation {
  readonly picks: readonly ValidatedPick[];
  /** How many items were thrown away (unknown id, duplicate, bad reason). A count, never text. */
  readonly rejected: number;
}

// eslint-disable-next-line no-control-regex -- strips control characters on purpose
const CONTROL = /[\u0000-\u001f\u007f]/g;
const URLISH = /(https?:|www\.|\]\(|[a-z0-9-]+\.(com|net|org|io|jp|dev|app|xyz)\b)/i;
const MARKUP = /[<>`]|^\s*[-*#]/;

/** Pull a JSON object out of an answer that may be wrapped in a code fence or in a sentence. */
function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)?.[1] ?? trimmed;
  try {
    return JSON.parse(fenced);
  } catch {
    const start = fenced.indexOf('{');
    const end = fenced.lastIndexOf('}');
    if (start === -1 || end <= start) return undefined;
    try {
      return JSON.parse(fenced.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}

/**
 * Check a model answer against the candidate set it was given (plan §5.4 step 3). Only the
 * server's ids are accepted: an id that is not in `candidateIds` (a made-up one, a real title
 * name, a UUID from elsewhere), a duplicate, or a reason that is empty, too long, contains a link
 * or markup, is dropped. The answer's titles are never read: cards come from the database.
 * Returns `undefined` when the answer is not usable at all (not JSON, wrong shape).
 */
export function validateRecommendationAnswer(
  text: string,
  candidateIds: ReadonlyMap<string, string>,
): Validation | undefined {
  const parsed = answerSchema.safeParse(extractJson(text));
  if (!parsed.success) return undefined;
  const seen = new Set<string>();
  const picks: ValidatedPick[] = [];
  let rejected = 0;
  for (const item of parsed.data.picks) {
    const titleId = typeof item.id === 'string' ? candidateIds.get(item.id) : undefined;
    const reason =
      typeof item.reason === 'string'
        ? item.reason.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
        : '';
    if (
      titleId === undefined ||
      seen.has(titleId) ||
      reason === '' ||
      reason.length > RECOMMENDATION_REASON_MAX_LENGTH ||
      URLISH.test(reason) ||
      MARKUP.test(reason)
    ) {
      rejected += 1;
      continue;
    }
    seen.add(titleId);
    picks.push({ titleId, reason });
  }
  return { picks, rejected };
}

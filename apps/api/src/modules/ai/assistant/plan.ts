import { entryStatusSchema, alertChoiceSchema } from '@akiba/shared';
import { z } from 'zod';

/**
 * What the model may answer with (plan §5.6): one JSON object, `{ "say": "...", "calls": [...] }`.
 * The set of tools is closed: a tool that is not listed here does not exist, so there is no way
 * to say "confirm", "delete everything" or anything else outside it. Unknown keys are dropped;
 * a wrong type, a wrong tool name or a value out of range makes the whole answer invalid.
 *
 * `title` is either a local id the server put in the prompt (`l3`, a shelf title) or the title as
 * the user wrote it. The server resolves it; the model never supplies a database id.
 */
/** Which part of the shelf summary a question is about; unset means all of it. */
export const STATS_FOCI = [
  'counts',
  'rating',
  'hours',
  'backlog',
  'taste',
  'mostLeft',
  'topRated',
] as const;
export type StatsFocus = (typeof STATS_FOCI)[number];

const title = z.string().trim().min(1).max(100);
const limit = z.number().int().min(1).max(12).optional();

export const READ_TOOLS = [
  'search',
  'my_library',
  'title_details',
  'airing_next',
  'recommendations',
  'stats',
  'tonight',
] as const;

const callSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('search'), query: title, limit }),
  z.object({
    tool: z.literal('my_library'),
    status: entryStatusSchema.optional(),
    genre: z.string().trim().min(1).max(50).optional(),
    min_rating: z.number().int().min(1).max(10).optional(),
    sort: z.enum(['updated', 'rating', 'title']).optional(),
    limit,
  }),
  z.object({ tool: z.literal('title_details'), title }),
  z.object({ tool: z.literal('airing_next'), title: title.optional(), limit }),
  z.object({ tool: z.literal('recommendations'), like: title.optional(), limit }),
  z.object({ tool: z.literal('stats'), focus: z.enum(STATS_FOCI).optional() }),
  z.object({
    tool: z.literal('tonight'),
    mood: z.enum(['chill', 'hype', 'emotional', 'funny', 'scary']).optional(),
    /** Only titles with at most this many episodes ("something short", "under 15 episodes"). */
    max_episodes: z.number().int().min(1).max(2_000).optional(),
    /** Skip shows that are still airing ("nothing weekly"). */
    finished_only: z.boolean().optional(),
    /** Genres to leave out ("nothing with gore", "no romance"). */
    avoid: z.array(z.string().trim().min(1).max(30)).max(5).optional(),
  }),
  z.object({ tool: z.literal('add_to_library'), title, status: entryStatusSchema }),
  z.object({ tool: z.literal('set_status'), title, status: entryStatusSchema }),
  z.object({
    tool: z.literal('set_progress'),
    title,
    episode: z.number().int().min(0).max(5_000),
  }),
  z.object({ tool: z.literal('set_rating'), title, rating: z.number().int().min(1).max(10) }),
  z.object({ tool: z.literal('set_alerts'), title, alerts: alertChoiceSchema }),
  z.object({ tool: z.literal('remove'), title }),
]);
export type ToolCallPlan = z.infer<typeof callSchema>;

export const planSchema = z.object({
  /** A sentence or two in the model's own words. Plain text; shown labelled as AI-written. */
  say: z
    .string()
    .trim()
    .max(600)
    .nullish()
    .transform((value) => value ?? ''),
  calls: z
    .array(callSchema)
    .max(10)
    .nullish()
    .transform((value) => value ?? []),
});
export type Plan = z.infer<typeof planSchema>;

/** The JSON object in a model reply, which may be wrapped in a code fence or a sentence. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
  } catch {
    return undefined;
  }
}

export type ParsedPlan =
  | { readonly ok: true; readonly plan: Plan }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Parse and validate; the problems name fields, never echo the model's text. */
export function parsePlan(text: string): ParsedPlan {
  const json = extractJson(text);
  if (json === undefined) return { ok: false, problems: ['the reply was not a JSON object'] };
  const result = planSchema.safeParse(json);
  if (result.success) return { ok: true, plan: result.data };
  return {
    ok: false,
    problems: result.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'reply'}: ${issue.message.slice(0, 80)}`),
  };
}

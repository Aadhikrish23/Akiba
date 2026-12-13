import { recentFocus } from './focus.js';
import { READ_TOOLS, STATS_FOCI, type Plan, type StatsFocus, type ToolCallPlan } from './plan.js';
import type { AssistantPrompt } from './prompt.js';
import type { ShelfItem } from './shelf.js';

/**
 * What code decides instead of the model. The prompt asks for both, but a model does not always
 * listen: it has counted the shelf list wrong, and planned a waiting change a second time when the
 * user typed "confirm".
 */

const GO_AHEAD = new Set(['yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'confirm', 'approve', 'apply', 'proceed', 'do', 'go']); // prettier-ignore
const FILLER = new Set(['it', 'that', 'this', 'them', 'these', 'all', 'everything', 'ahead', 'please', 'and', 'now', 'the', 'change', 'changes']); // prettier-ignore

/** A message that only says "go on": it names no title, number or new request. */
export function isBareConfirmation(message: string): boolean {
  const words: string[] = message.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return (
    words.some((word) => GO_AHEAD.has(word)) &&
    words.every((word) => GO_AHEAD.has(word) || FILLER.has(word))
  );
}

const COUNTS = [
  /\bhow many (?:[\w-]+ ){0,2}?(?:shows?|titles?|anime|series|entries|movies?|hours)\b/i,
  /\bhow many (?:have i|did i|am i|do i have)\b/i,
  /\bhow much (?:time|have i watched)\b/i,
];
const ABOUT_ME = /\b(?:i|my|i've|ive)\b/i;

const isShelfCount = (message: string): boolean =>
  ABOUT_ME.test(message) && COUNTS.some((pattern) => pattern.test(message));

/** Every part of the summary a question asks about (several when it asks several things). */
export function statsFoci(message: string): StatsFocus[] {
  const text = message.toLowerCase();
  const foci: StatsFocus[] = [];
  if (/\b(?:hours?|hrs?|time)\b/.test(text)) foci.push('hours');
  if (/\b(?:average|rating|rated|score)\b/.test(text)) foci.push('rating');
  if (/\b(?:backlog|left|remaining|waiting)\b/.test(text)) foci.push('backlog');
  if (/\b(?:genres?|taste|favou?rite)\b/.test(text)) foci.push('taste');
  if (/\b(?:completed|finished|planned|dropped|on hold|shows?|titles?|anime|series|entries)\b/.test(text)) foci.push('counts'); // prettier-ignore
  if (foci.length === 0 && /\bwatching\b/.test(text)) foci.push('counts');
  return foci.length > 1
    ? foci.sort((a, b) => STATS_FOCI.indexOf(a) - STATS_FOCI.indexOf(b))
    : foci;
}

/** The one part of the summary a question asks about, when it names exactly one (else all of it). */
export function statsFocus(message: string): StatsFocus | undefined {
  const foci = statsFoci(message);
  return foci.length === 1 ? foci[0] : undefined;
}

/** What code knows about who "it" is, beyond the words of the message. */
export interface Grounding {
  /** The message is about a title already being discussed, not about the whole shelf. */
  readonly followUp?: boolean;
  /** What to pass to a tool as the title (a shelf id such as "l3", or a name) for that follow-up. */
  readonly referent?: string;
  /** What to pass for a bare "it" / "that one" (focus, else the first card). */
  readonly pronounReferent?: string;
  /** The message names a shelf title in its own words (not just "it"). */
  readonly namesTitle?: boolean;
  /** The title the message points at by position ("the second one"), when it does. */
  readonly ordinalReferent?: string;
  /** The shelf name behind a local id (`l3`), so a plan's titles can be compared with the words. */
  readonly nameOf?: (title: string) => string;
}

const PRONOUN =
  /\b(?:it|that|this|them|these|those|that one|this one|the (?:first|second|third|fourth|fifth|last) one)\b/i;
const WHOLE_SHELF =
  /\b(?:shows?|titles?|anime|animes|series|entries|hours?|hrs?|movies?|list|shelf|library|total|all)\b/i;
const ORDINALS: readonly [RegExp, number][] = [
  [/\b(?:first|1st)(?: one)?\b/i, 0],
  [/\b(?:second|2nd)(?: one)?\b/i, 1],
  [/\b(?:third|3rd)(?: one)?\b/i, 2],
  [/\b(?:fourth|4th)(?: one)?\b/i, 3],
  [/\b(?:fifth|5th)(?: one)?\b/i, 4],
];

/**
 * Which title "it" or "the second one" stands for, and whether a message is a follow-up about a
 * title (so a count question is about that title, not the whole shelf).
 */
export function groundingFor(
  message: string,
  prompt: Pick<AssistantPrompt, 'focus' | 'cards' | 'localIds'>,
  shelf: readonly ShelfItem[],
): Grounding {
  const cardRef = (index: number): string | undefined => {
    const card = prompt.cards[index];
    return card === undefined ? undefined : (card.local ?? card.name);
  };
  const ordinal = ORDINALS.find(([pattern]) => pattern.test(message));
  const ordinalRef = /\bthe last one\b/i.test(message)
    ? cardRef(prompt.cards.length - 1)
    : ordinal === undefined
      ? undefined
      : cardRef(ordinal[1]);
  const named = recentFocus(shelf, [{ role: 'user', content: message }], [])[0];
  const namedLocal =
    named === undefined
      ? undefined
      : [...prompt.localIds.entries()].find(([, item]) => item.titleId === named)?.[0];
  const pronounReferent = prompt.focus[0] ?? cardRef(0);
  const hasReferent = prompt.focus.length > 0 || prompt.cards.length === 1;
  const followUp =
    ordinalRef !== undefined ||
    PRONOUN.test(message) ||
    named !== undefined ||
    (hasReferent && !WHOLE_SHELF.test(message));
  const referent = ordinalRef ?? namedLocal ?? pronounReferent;
  return {
    followUp,
    namesTitle: named !== undefined,
    nameOf: (title) => prompt.localIds.get(title)?.name ?? title,
    ...(ordinalRef === undefined ? {} : { ordinalReferent: ordinalRef }),
    ...(referent === undefined ? {} : { referent }),
    ...(pronounReferent === undefined ? {} : { pronounReferent }),
  };
}

// ── Air status and sequels: about ONE title, answered by a tool, never by the model's offer ──

const STATUS_QUESTION =
  /\b(?:(?:still|already|currently|done|finished|finish|fully) airing|still (?:going|running|ongoing|coming out)|airing (?:or|still)|ongoing or|finished airing)\b/i;
const STATUS_TAIL =
  /\s+(?:still\s+|already\s+|currently\s+|fully\s+)?(?:done|finished|airing|ongoing|going|running|over|ended|complete|completed)\b.*$/i;

/** The title in "is X done airing" / "is X still airing or finished" (undefined for "is it ..."). */
function statusTitle(message: string): string | undefined {
  const text = message
    .replace(/[?!.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:hey |so |and |but )?(?:is|has|did|does|are|was)\s+/i, '')
    .replace(STATUS_TAIL, '')
    .replace(/^(?:the )?(?:anime |show |series )?/i, '')
    .replace(/\s+(?:anime|show|series)$/i, '')
    .trim();
  if (text === '' || /^(?:it|that|this|that one|this one)$/i.test(text)) return undefined;
  return text;
}

const SEQUEL =
  /\b(?:when|what (?:day|date)|how long)\b.*?\b(?:does|is|will|do|until|til|till)\s+(?<title>[\p{L}\p{N}'!:;. -]+?)\s+(?:(?:s|season\s*|part\s*)(?<n1>\d{1,2})|(?<n2>\d{1,2})(?:st|nd|rd|th) season)\b.*?\b(?:come|coming|out|release|released|air|airs|start|starts|premiere|premieres|drop|drops|begin)\b/iu;

/** "when does frieren s2 come out" -> the catalogue query that finds that season. */
function sequelQuery(message: string): string | undefined {
  const groups = SEQUEL.exec(message.replace(/[?!]+/g, ' '))?.groups;
  if (groups === undefined) return undefined;
  const n = groups['n1'] ?? groups['n2'];
  const title = (groups['title'] ?? '').replace(/\s+/g, ' ').trim();
  if (n === undefined || title === '' || /^(?:it|that|this)$/i.test(title)) return undefined;
  return `${title} season ${n}`;
}

// ── Moods: a feeling in the message sets the mood of "tonight" ────────────────────────────────

type Mood = 'chill' | 'hype' | 'emotional' | 'funny' | 'scary';
const MOOD_WORDS: readonly [Mood, RegExp][] = [
  [
    'chill',
    /\b(?:tired|exhausted|sleepy|drained|long day|chill|chilled|chilling|relax\w*|cozy|cosy|calm|laid[- ]back|wholesome|slice of life|relajad\w*|tranquil\w*|tranquill\w*)\b/i,
  ],
  [
    'hype',
    /\b(?:hype|hyped|action|intense|exciting|adrenaline|epic|fight\w*|emocionante|acci[oó]n)\b/i,
  ],
  ['emotional', /\b(?:sad|emotional|cry|crying|tearjerker|feels|heartbreaking|triste|llorar)\b/i],
  [
    'funny',
    /\b(?:funny|comedy|comedic|laugh\w*|hilarious|lighthearted|divertid\w*|gracios\w*|mazedaar|hasne)\b/i,
  ],
];
const ASKS_PICK =
  /\b(?:watch|something|anything|recommend|suggest|tonight|in the mood|mood for|pick|need)\b/i;

/** The mood a message asks for (the earliest mood word wins), if any. */
export function moodOf(message: string): Mood | undefined {
  let best: { mood: Mood; at: number } | undefined;
  for (const [mood, pattern] of MOOD_WORDS) {
    const at = pattern.exec(message)?.index;
    if (at !== undefined && (best === undefined || at < best.at)) best = { mood, at };
  }
  return best?.mood;
}

const isRead = (call: ToolCallPlan): boolean =>
  (READ_TOOLS as readonly string[]).includes(call.tool);

// ── Gibberish gets the English help text, whatever language the chat used before ──────────────

const INTERJECTIONS = new Set([
  'hmm',
  'hm',
  'mm',
  'mhm',
  'shh',
  'brr',
  'pfft',
  'psst',
  'tsk',
  'xd',
  'rn',
  'tv',
  'cr',
  'nvm',
  'idk',
  'wtf',
  'tbh',
  'brb',
]);
const KEYBOARD_RUN = /asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|zxcv|xcvb|cvbn|vbnm|qaz|wsx/i;
/** Keyboard mashing: no real words in it. Conservative: one real-looking word makes it text. */
export function looksLikeGibberish(message: string): boolean {
  const tokens = message.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (tokens.length === 0) return message.trim() !== '' && !/\p{N}/u.test(message);
  return tokens.every((token) => {
    if (!/^[a-z]+$/.test(token) || INTERJECTIONS.has(token)) return false;
    if (token.length <= 2) return !/[aeiouy]/.test(token);
    const vowels = (token.match(/[aeiouy]/g) ?? []).length;
    return (
      KEYBOARD_RUN.test(token) ||
      /(.)\1{3,}/.test(token) ||
      /[^aeiouy]{5,}/.test(token) ||
      vowels / token.length < 0.2
    );
  });
}

/** For "how many ... have I", the numbers come from the shelf and the model's sentence is dropped. */
export function groundPlan(message: string, input: Plan, grounding: Grounding = {}): Plan {
  let plan = input;
  // The model's own sentence next to a stats read ("I can't count...") adds nothing and reads oddly.
  if (plan.calls.some((call) => call.tool === 'stats') && plan.say !== '')
    plan = { ...plan, say: '' };
  // A change is checked and explained by code (it may refuse, cap or ask). The model's sentence
  // about it can only contradict that, or promise "nothing changes", which the app says itself.
  if (
    plan.say !== '' &&
    plan.calls.some((call) => !(READ_TOOLS as readonly string[]).includes(call.tool))
  )
    plan = { ...plan, say: '' };
  // "Picked for a ... mood:" already introduces a tonight answer; the model's lead-in repeats it.
  if (
    plan.calls.some((call) => call.tool === 'tonight') &&
    plan.say !== '' &&
    !looksNonEnglish(message)
  )
    plan = { ...plan, say: '' };
  plan = dropRetracted(message, plan, grounding);
  plan = dropInventedSeason(message, plan, grounding);
  plan = fixStatusQuestion(message, plan, grounding);
  plan = fixOpinion(message, plan, grounding);
  plan = fixBacklogList(message, plan);
  plan = fixSequelQuestion(message, plan);
  plan = fixMood(message, plan);
  plan = fixLongAsk(message, plan);
  plan = fixTonightLimits(message, plan);
  plan = fixLike(message, plan);
  plan = fixNewPicks(message, plan);
  plan = fixAdd(message, plan, grounding);
  plan = fixSuperlatives(message, plan);
  plan = fixNamedOpinion(message, plan);
  plan = dedupeReads(plan);
  if (plan.calls.length === 0 && plan.say !== '' && looksLikeGibberish(message))
    return { say: '', calls: [] };
  if (!isShelfCount(message)) return plan;
  // "mark frieren completed, and how many shows have I completed": the title is named, but the
  // count is about the whole shelf, so it is answered from the shelf as well.
  const both = grounding.namesTitle === true && WHOLE_SHELF.test(message);
  if (grounding.followUp === true && !both) return aboutOneTitle(plan, grounding);
  const foci = statsFoci(message);
  const others = plan.calls.filter((call) => call.tool !== 'stats');
  const stats: Plan['calls'] =
    foci.length === 0 ? [{ tool: 'stats' }] : foci.map((focus) => ({ tool: 'stats', focus }));
  return { say: '', calls: [...stats, ...others] };
}

/** "and how many have I seen" about a title being discussed: that title's details, not the shelf dump. */
function aboutOneTitle(plan: Plan, grounding: Grounding): Plan {
  const kept = plan.calls.filter((call) => call.tool !== 'stats');
  const about = kept.some((call) => call.tool === 'title_details' || call.tool === 'my_library');
  if (about) return { ...plan, say: '', calls: kept };
  if (grounding.referent === undefined) return { ...plan, calls: kept };
  return { say: '', calls: [{ tool: 'title_details', title: grounding.referent }, ...kept] };
}

function fixStatusQuestion(message: string, plan: Plan, grounding: Grounding): Plan {
  if (!STATUS_QUESTION.test(message)) return plan;
  const title = statusTitle(message) ?? grounding.pronounReferent;
  if (title === undefined) return plan;
  const asked = plan.calls.find((call) => call.tool === 'title_details');
  const calls: ToolCallPlan[] = asked === undefined ? [{ tool: 'title_details', title }] : [asked];
  return { say: '', calls };
}

function fixSequelQuestion(message: string, plan: Plan): Plan {
  const query = sequelQuery(message);
  if (query === undefined) return plan;
  const found = plan.calls.find(
    (call) =>
      call.tool === 'search' && /\b(?:season|s)\s*\d|\d(?:st|nd|rd|th) season/i.test(call.query),
  );
  return { say: '', calls: [found ?? { tool: 'search', query }] };
}

function fixMood(message: string, plan: Plan): Plan {
  const mood = moodOf(message);
  if (mood === undefined) return plan;
  if (plan.calls.some((call) => !isRead(call))) return plan;
  if (isShelfCount(message)) return plan;
  if (plan.calls.some((call) => call.tool === 'stats' || (call.tool === 'my_library' && call.genre !== undefined))) return plan; // prettier-ignore
  const tonight = plan.calls.find((call) => call.tool === 'tonight');
  if (tonight !== undefined) {
    return {
      say: plan.say,
      calls: plan.calls.map((call) => (call.tool === 'tonight' ? { ...call, mood } : call)),
    };
  }
  if (!ASKS_PICK.test(message)) return plan;
  // A mood is asked of tonight's picks; the model's generic recommendations would ignore it.
  // ("something like Frieren" is a different question and keeps the recommendations.)
  if (
    plan.calls.some((call) => call.tool === 'recommendations') &&
    /\b(?:like|similar to)\s+\S/i.test(message)
  )
    return plan;
  const lookups = plan.calls.filter(
    (call) => call.tool === 'search' || call.tool === 'title_details',
  );
  return { say: '', calls: [...lookups, { tool: 'tonight', mood }] };
}

const OPINION =
  /\b(?:is|are|was|how is|how are)\s+(?:it|that|this|that one|this one|the (?:first|second|third|fourth|fifth|last) one|they|those|these)\s+(?:any |really |actually |pretty |very )?(?:good|great|worth|decent|bad|fun|popular|scary|sad|funny|long|any good)\b|\bworth (?:watching|a watch|it)\b|\bshould i (?:watch|start|try) (?:it|that|this|that one|this one|the (?:first|second|third|fourth|fifth|last) one)\b/i;

/** "is it good" / "is the second one any good": about the title the chat is on, by a title lookup. */
function fixOpinion(message: string, plan: Plan, grounding: Grounding): Plan {
  if (!OPINION.test(message)) return plan;
  const title = grounding.ordinalReferent ?? grounding.pronounReferent;
  if (title === undefined) return plan;
  const looked = plan.calls.filter((call) => call.tool === 'title_details');
  if (grounding.ordinalReferent !== undefined && looked.length <= 1)
    return { say: '', calls: [{ tool: 'title_details', title }] };
  if (looked.length > 0 || plan.calls.some((call) => !isRead(call))) return plan;
  return { say: '', calls: [{ tool: 'title_details', title }] };
}

const CORRECTION =
  /\b(?:wait,? no|no,? wait|wait|actually|scratch that|sorry|oops|i meant?|never ?mind that|no no)\b[ ,:;-]*/gi;
const STOP_WORDS = new Set(['the', 'and', 'season', 'part', 'of', 'no', 'to', 'rate', 'mark', 'add', 'drop', 'remove']); // prettier-ignore
const wordsOf = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP_WORDS.has(w)));

/**
 * "rate Dandadan 8 wait no, rate My Hero 7": what comes before the correction is taken back, so a
 * change to a title named only there is dropped. Titles named after it (or in both) stay.
 */
function dropRetracted(message: string, plan: Plan, grounding: Grounding): Plan {
  const marks = [...message.matchAll(CORRECTION)];
  const mark = marks.at(-1);
  if (mark === undefined || mark.index === undefined) return plan;
  const before = wordsOf(message.slice(0, mark.index));
  const after = wordsOf(message.slice(mark.index + mark[0].length));
  if (after.size === 0) return plan;
  const writes = plan.calls.filter((call) => !isRead(call));
  if (writes.length < 2) return plan;
  const named = (call: ToolCallPlan): Set<string> =>
    wordsOf(
      'title' in call && call.title !== undefined
        ? (grounding.nameOf?.(call.title) ?? call.title)
        : '',
    );
  const retracted = (call: ToolCallPlan): boolean => {
    const own = [...named(call)];
    return own.some((w) => before.has(w)) && !own.some((w) => after.has(w));
  };
  const kept = plan.calls.filter((call) => isRead(call) || !retracted(call));
  return kept.some((call) => !isRead(call)) ? { ...plan, calls: kept } : plan;
}

const SEASON_SUFFIX =
  /[ :,-]*(?:(?:season|part|cour)[ ]*[0-9]+|[0-9]+(?:st|nd|rd|th)[ ]+season|s[0-9]+)$/i;
const SEASON_WORD = /\bseason|part|cour|s[0-9]+|[0-9]+(?:st|nd|rd|th)\b/i;

/**
 * "rate my hero 7": the user named no season, so a model that picked "Season 3" on its own must not
 * decide for them. The title goes in as the user's base name and the app asks which one.
 */
function dropInventedSeason(message: string, plan: Plan, grounding: Grounding): Plan {
  if (SEASON_WORD.test(message)) return plan;
  let changed = false;
  const calls = plan.calls.map((call): ToolCallPlan => {
    if (isRead(call) || !('title' in call) || call.title === undefined) return call;
    const name = grounding.nameOf?.(call.title) ?? call.title;
    const base = name.replace(SEASON_SUFFIX, '').trim();
    if (base === name || base === '') return call;
    changed = true;
    return { ...call, title: base };
  });
  return changed ? { ...plan, calls } : plan;
}

const BACKLOG_LIST = /\bbacklog\b/i;
const BACKLOG_ASK = /\b(?:show|list|see|display|view|open|pull up|what(?:'s| is| are)?|give me)\b/i;

/** "Show my backlog" is a list of the plan-to-watch shelf, not the stats summary. */
function fixBacklogList(message: string, plan: Plan): Plan {
  if (!BACKLOG_LIST.test(message) || !BACKLOG_ASK.test(message)) return plan;
  if (/\bhow (?:many|much|long)\b/i.test(message)) return plan;
  if (!plan.calls.some((call) => call.tool === 'stats')) return plan;
  const rest = plan.calls.filter((call) => call.tool !== 'stats');
  const listed = rest.some((call) => call.tool === 'my_library' || call.tool === 'tonight');
  return {
    say: '',
    calls: listed ? rest : [{ tool: 'my_library', status: 'planned' }, ...rest],
  };
}

const LIKE =
  /(?:^|\b(?:something|anything|shows?|anime|more|stuff|titles?|recommend\w*|suggest\w*|watch)\b[^?.!]*?)\b(?:like|similar to|reminds? me of)\s+(?<t>[^?.!,]+)/i;
/** "what should I watch after steins gate": picks that follow on from that title. */
const AFTER =
  /\b(?:watch|something|anything|recommend\w*|suggest\w*|next)\b[^?.!]{0,30}\bafter\s+(?<t>[^?.!,]+?)(?=\s+(?:i|but|and|what|something|please)\b|[?.!,]|$)/i;
const NOT_SIMILARITY =
  /\b(?:i|we|you|id|i'd|would|do|did|feel|looks?|look|sounds?|really|dont|don't) (?:would |really |also |kind of )?like\b/i;

/** "something like Frieren": picks that share that title's genres, with reasons that say so. */
function fixLike(message: string, plan: Plan): Plan {
  if (NOT_SIMILARITY.test(message) && !/similar to/i.test(message)) return plan;
  const title = LIKE.exec(message)
    ?.groups?.['t']?.replace(/\s+(?:please|pls|plz|thanks|thx|now|tonight)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const similar =
    title ??
    /\bsimilar to\s+(?<t>[^?.!,]+)/i.exec(message)?.groups?.['t']?.trim() ??
    AFTER.exec(message)?.groups?.['t']?.trim();
  if (similar === undefined || similar === '' || /^(?:it|that|this|them)$/i.test(similar))
    return plan;
  if (plan.calls.some((call) => !isRead(call))) return plan;
  return { say: '', calls: [{ tool: 'recommendations', like: similar.slice(0, 100) }] };
}

const NAMED_OPINION =
  /\b(?:is|was|are)\s+(?<t>[^?.!,]+?)\s+(?:any |really |actually |pretty |very )?(?:good|great|worth(?: it| watching| my time| a watch)?|decent)(?:\b|$)/i;
const REFERENCE =
  /^(?:it|that|this|that one|this one|they|those|these|the (?:first|second|third|fourth|fifth|last) one)$/i;

/** "is dandadan any good": that title's details (score and verdict), not a list of search hits. */
function fixNamedOpinion(message: string, plan: Plan): Plan {
  const title = NAMED_OPINION.exec(message)?.groups?.['t']?.replace(/\s+/g, ' ').trim();
  if (title === undefined || title === '' || REFERENCE.test(title)) return plan;
  if (plan.calls.some((call) => !isRead(call))) return plan;
  return { say: '', calls: [{ tool: 'title_details', title: title.slice(0, 100) }] };
}

/** The same read twice (the model repeating itself) shows its answer twice. */
function dedupeReads(plan: Plan): Plan {
  const seen = new Set<string>();
  const calls = plan.calls.filter((call) => {
    if (!isRead(call)) return true;
    const key = JSON.stringify(call);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return calls.length === plan.calls.length ? plan : { ...plan, calls };
}

const NON_ENGLISH =
  /[^ -~\n\t]|\b(?:hola|quiero|algo|para|esta noche|recomi[a-z]*|yaar|kuch|dikhao|aaj|bonjour|je veux|ich|bitte|por favor|que|qué|cual|cuál|cuantos|cuántos|dame|muestrame|noche|hoy|mis|tengo|veo|episodios|capitulos|estoy|donde|cuando|cómo|quoi|regarder|soir|mes|quelle|welche|meine|heute|abend)\b/i;
/** A message in another language keeps the model's sentence, which is written in that language. */
export const looksNonEnglish = (message: string): boolean =>
  NON_ENGLISH.test(message.replace(/[‘’“”–—…]/g, "'"));

const PICK_INTENT =
  /\b(?:what (?:should|do) i (?:watch|start|binge)|something to (?:watch|binge)|recommend|suggest|tonight|start with|binge)\b/i;

/**
 * A long message that asks what to watch is a request for picks, not a title: the model has been
 * seen to search for the whole message as if it were a name.
 */
function fixLongAsk(message: string, plan: Plan): Plan {
  const limits = hasLimits(message);
  if (
    !PICK_INTENT.test(message) &&
    !(limits && /\b(?:something|anything|shows?|anime)\b/i.test(message))
  )
    return plan;
  if (message.length < 60 && !limits) return plan;
  if (plan.calls.some((call) => !isRead(call) || call.tool === 'tonight')) return plan;
  if (isShelfCount(message)) return plan;
  const mood = moodOf(message);
  return { say: '', calls: [{ tool: 'tonight', ...(mood === undefined ? {} : { mood }) }] };
}

const AVOIDABLE = [
  'gore',
  'horror',
  'romance',
  'ecchi',
  'harem',
  'fan ?service',
  'sports',
  'mecha',
  'isekai',
  'psychological',
  'comedy',
  'violence',
] as const;

/** "nothing with gore", "no romance", "without ecchi": genres the user wants left out. */
export function avoidGenres(message: string): string[] {
  const found: string[] = [];
  for (const word of AVOIDABLE) {
    const pattern = new RegExp(
      `\\b(?:no|not|without|avoid|skip|nothing|zero|minus|hate)\\b[^.!?;]{0,25}\\b${word}\\b`,
      'i',
    );
    if (pattern.test(message)) found.push(word === 'fan ?service' ? 'ecchi' : word);
  }
  // "violence" is a tag, not a genre: it means gore here.
  return [...new Set(found.map((w) => (w === 'violence' ? 'gore' : w)))];
}

/** "under 15 episodes", "something short", "nothing still airing": limits on tonight's picks. */
function fixTonightLimits(message: string, plan: Plan): Plan {
  if (!plan.calls.some((call) => call.tool === 'tonight')) return plan;
  const under = underEpisodes(message);
  const strict = under !== null && /^(?:under|below|less than|fewer than)/i.test(under[0]);
  const short = /\b(?:short|quick|bite[- ]sized|one[- ]cour)\b/i.test(message);
  const maxEpisodes =
    under?.[1] !== undefined
      ? Number(under[1]) - (strict ? 1 : 0)
      : (episodesFor(message) ?? (short ? 13 : undefined));
  const avoid = avoidGenres(message);
  const noWeekly =
    /\b(?:no|not|without|avoid|skip|nothing|don'?t want|dont want)\b[^.!?]{0,30}\b(?:weekly|airing|ongoing|currently airing|still airing)\b/i.test(
      message,
    ) ||
    /\b(?:already finished|finished shows?|completed shows?|fully released|binge[- ]able)\b/i.test(
      message,
    );
  if (maxEpisodes === undefined && !noWeekly && avoid.length === 0) return plan;
  return {
    ...plan,
    calls: plan.calls.map((call) =>
      call.tool === 'tonight'
        ? {
            ...call,
            ...(maxEpisodes === undefined ? {} : { max_episodes: maxEpisodes }),
            ...(noWeekly ? { finished_only: true } : {}),
            ...(avoid.length === 0 ? {} : { avoid }),
          }
        : call,
    ),
  };
}

/** "under 13 episodes", "13 episodes or less": the number is the match group 1. */
function underEpisodes(message: string): RegExpExecArray | null {
  return (
    /(?:under|below|less than|fewer than|max(?:imum)?|at most|up to|within)\s+(\d{1,4})\s*(?:episodes?|eps?)/i.exec(
      message,
    ) ??
    /(\d{1,4})\s*(?:episodes?|eps?)\s*(?:or (?:less|fewer|under|below)|max(?:imum)?|tops)/i.exec(
      message,
    )
  );
}

/** "I have 1 hour": about that many 24-minute episodes (a film or a short series fits too). */
function episodesFor(message: string): number | undefined {
  const h = hoursIn(message);
  return h === undefined ? undefined : Math.max(1, Math.ceil((h * 60) / 22));
}

/** The time the user says they have, in hours. */
function hoursIn(message: string): number | undefined {
  const hours = /\b(\d(?:\.\d)?|an?|one|two)\s*(?:hours?|hrs?)\b/i
    .exec(message)?.[1]
    ?.toLowerCase();
  if (hours === undefined) return undefined;
  const h =
    hours === 'a' || hours === 'an' || hours === 'one' ? 1 : hours === 'two' ? 2 : Number(hours);
  return Number.isFinite(h) && h > 0 && h <= 6 ? h : undefined;
}

/** The message limits the picks: short, under N episodes, nothing still airing. */
function hasLimits(message: string): boolean {
  return (
    /\b(?:short|quick|bite[- ]sized|one[- ]cour)\b/i.test(message) ||
    underEpisodes(message) !== null ||
    episodesFor(message) !== undefined ||
    /\b(?:no|not|without|avoid|nothing)\b[^.!?]{0,30}\b(?:weekly|airing|ongoing)\b/i.test(message)
  );
}

// ── Recommendation limits: genres, length and "not on my list" are read from the words ───────────

const GENRE_WORDS: readonly [RegExp, string][] = [
  [/\bslice[- ]of[- ]life\b/i, 'Slice of Life'],
  [/\b(?:emotional|sad|tearjerker|heartfelt|touching|moving|cry|crying|feels)\b/i, 'Drama'],
  [/\bdrama\b/i, 'Drama'],
  [/\b(?:comedy|funny|comedic)\b/i, 'Comedy'],
  [/\bromance|romantic\b/i, 'Romance'],
  [/\bfantasy\b/i, 'Fantasy'],
  [/\baction\b/i, 'Action'],
  [/\badventure\b/i, 'Adventure'],
  [/\b(?:sci-?fi|science fiction)\b/i, 'Sci-Fi'],
  [/\bmystery\b/i, 'Mystery'],
  [/\bhorror\b/i, 'Horror'],
  [/\bsports?\b/i, 'Sports'],
  [/\bmusic(?:al)?\b/i, 'Music'],
  [/\bsupernatural\b/i, 'Supernatural'],
  [/\bpsychological\b/i, 'Psychological'],
  [/\bthriller\b/i, 'Thriller'],
  [/\bmecha\b/i, 'Mecha'],
];

/** Themes that are not genres: found by words in a title's synopsis. */
const THEMES: readonly [RegExp, readonly string[]][] = [
  [
    /\btime[- ]?(?:travel\w*|loop|leap)\b/i,
    [
      'time travel',
      'time machine',
      'time loop',
      'back in time',
      'time leap',
      'to the past',
      'through time',
    ],
  ],
  [/\bmind games?\b/i, ['psychological', 'mind game']],
  [/\bisekai\b/i, ['another world', 'isekai', 'reincarnat']],
  [/\bvampires?\b/i, ['vampire']],
  [/\bschool\b/i, ['high school', 'school']],
];

/** What a recommendation request limits: genres asked for, a length cap, "shorter than that one". */
export function recWants(message: string): {
  genres?: string[];
  maxEpisodes?: number;
  shorterThanSeed?: boolean;
  themes?: string[];
  /** "I have 1 hour": films longer than this do not fit. */
  maxMinutes?: number;
} {
  const avoided = avoidGenres(message).map((g) => g.toLowerCase());
  const genres = [
    ...new Set(GENRE_WORDS.filter(([pattern]) => pattern.test(message)).map(([, genre]) => genre)),
  ].filter((genre) => !avoided.includes(genre.toLowerCase()));
  const under = underEpisodes(message);
  const strict = under !== null && /^(?:under|below|less than|fewer than)/i.test(under[0]);
  const maxEpisodes =
    under?.[1] !== undefined
      ? Number(under[1]) - (strict ? 1 : 0)
      : (episodesFor(message) ??
        (/\b(?:short|quick|bite[- ]sized|one[- ]cour)\b/i.test(message) ? 13 : undefined));
  const shorterThanSeed = /\b(?:shorter|not as long|less long)\b/i.test(message);
  const hours = under === null ? hoursIn(message) : undefined;
  const themes = THEMES.filter(([pattern]) => pattern.test(message)).flatMap(([, words]) => words);
  return {
    ...(themes.length === 0 ? {} : { themes }),
    ...(genres.length === 0 ? {} : { genres }),
    ...(maxEpisodes === undefined ? {} : { maxEpisodes }),
    ...(shorterThanSeed ? { shorterThanSeed } : {}),
    ...(hours === undefined ? {} : { maxMinutes: Math.round(hours * 60) }),
  };
}

const NEW_ONLY =
  /\b(?:not|nothing|none|no|n't)\b[^.!?]{0,25}\b(?:already )?(?:on|in) my (?:list|shelf|library|watchlist)\b|\b(?:new to me|haven'?t (?:seen|watched)|not (?:seen|watched) yet)\b/i;

/**
 * "something like Frieren, slice of life, shorter, nothing already on my list": a request for new
 * picks with limits. Tonight's list (what is already on the shelf) cannot answer it.
 */
function fixNewPicks(message: string, plan: Plan): Plan {
  if (!NEW_ONLY.test(message)) return plan;
  if (plan.calls.some((call) => !isRead(call))) return plan;
  if (isShelfCount(message) || !ASKS_PICK.test(message)) return plan;
  if (plan.calls.some((call) => call.tool === 'recommendations')) return plan;
  return { say: '', calls: [{ tool: 'recommendations' }] };
}

/** A rating typed outside 1 to 10 ("rate it 15 out of 10"): the number the user said. */
export function ratingSaid(message: string): number | undefined {
  const text = message.toLowerCase();
  const found =
    /\b(\d{2,4})\s*(?:\/|out of)\s*10\b/.exec(text)?.[1] ??
    /\b(?:rate|rating|score|give|make)\b[^.!?\d]{0,40}?\b(\d{2,4})\b/.exec(text)?.[1];
  const n = found === undefined ? undefined : Number(found);
  return n !== undefined && n > 10 ? n : undefined;
}

// ── "add frieren mahou to my list": an add, never a bare search ──────────────────────────────

const ADD_VERB =
  /^\s*(?:hey |ok(?:ay)? |please |pls )?(?:add|put|track|save|queue|throw)\s+(?<t>.+)$/i;

/** A search where the message says "add X": it becomes an add, so it asks which one or proposes it. */
function fixAdd(message: string, plan: Plan, grounding: Grounding = {}): Plan {
  const raw = ADD_VERB.exec(message.trim().replace(/[?!.]+$/g, ''))?.groups?.['t'];
  if (raw === undefined) return plan;
  if (plan.calls.some((call) => call.tool !== 'search' && call.tool !== 'add_to_library'))
    return plan;
  const status = /\b(?:completed?|finished|done)\b/i.test(raw)
    ? 'completed'
    : /\bwatching\b/i.test(raw)
      ? 'watching'
      : 'planned';
  const title = raw
    .replace(
      /\b(?:to|on|in|into)\s+(?:my\s+)?(?:list|shelf|library|watchlist|plan(?:ned)?(?: to watch)?)\b.*$/i,
      '',
    )
    .replace(/\b(?:as|to)\s+(?:completed?|finished|planned|watching)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    title === '' ||
    title.length > 100 ||
    /^(?:it|that|this|them|that one|this one)$/i.test(title)
  )
    return plan;
  const adds = plan.calls.filter((call) => call.tool === 'add_to_library');
  if (adds.length === 0) {
    if (plan.calls.some((call) => call.tool !== 'search')) return plan;
    return { say: '', calls: [{ tool: 'add_to_library', title, status }] };
  }
  // The model shortened "frieren mahou" to a shelf title: the user's own words decide the title,
  // when they say more than the name the model picked.
  if (adds.length !== 1) return plan;
  const only = adds[0];
  if (only?.tool !== 'add_to_library') return plan;
  const picked = (grounding.nameOf?.(only.title) ?? only.title).toLowerCase();
  const extra = (title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
    (word) =>
      !STOP_WORDS.has(word) &&
      !['the', 'thing', 'one', 'spinoff', 'movie', 'ova', 'ona'].includes(word) &&
      !picked.includes(word),
  );
  if (extra.length === 0) return plan;
  return { say: '', calls: [{ tool: 'add_to_library', title, status: only.status }] };
}

const MOST_LEFT =
  /\b(?:most|more|longest)\s+(?:eps|episodes)\b[^.?!]{0,20}\b(?:left|remaining|to go)\b|\b(?:eps|episodes)\s+(?:left|remaining)\b[^.?!]{0,30}\b(?:most|highest)\b/i;
const TOP_RATED =
  /\b(?:highest|best|top)[- ]rated\b|\brated (?:the )?(?:highest|best)\b|\bhighest (?:rating|score)\b/i;

/** "which show has the most eps left and what's my highest rated": each part named directly. */
function fixSuperlatives(message: string, plan: Plan): Plan {
  const calls: ToolCallPlan[] = [];
  if (MOST_LEFT.test(message)) calls.push({ tool: 'stats', focus: 'mostLeft' });
  if (TOP_RATED.test(message)) calls.push({ tool: 'stats', focus: 'topRated' });
  if (calls.length === 0 || plan.calls.some((call) => !isRead(call))) return plan;
  return { say: '', calls };
}

import { ENTRY_LABEL } from '@akiba/shared';
import { DATA_RULE, clip, dataText } from '../context/index.js';
import type { ShelfItem } from './shelf.js';

export const ASSISTANT_PROMPT_VERSION = 9;

/** How many shelf entries the model is shown (the whole shelf is still searched by code). */
export const PROMPT_SHELF_ITEMS = 60;
const HISTORY_TURNS = 6;

export interface PromptTurn {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

export interface AssistantPrompt {
  readonly system: string;
  readonly user: string;
  /** `l1`... to the shelf entry it stands for. */
  readonly localIds: ReadonlyMap<string, ShelfItem>;
  /** The local ids shown in <focus>, most recent first. */
  readonly focus: readonly string[];
  /** The cards shown in <last_cards>, in order: the name, and the local id when it is on the shelf. */
  readonly cards: readonly { readonly name: string; readonly local?: string }[];
}

const SYSTEM = `You are the assistant inside Akiba, a personal anime tracker. Answer with ONE JSON object and nothing else (no prose, no code fence):
{"say": "<one or two short sentences, optional>", "calls": [<tool calls>]}

Tools (a closed set; "calls" may be empty when you only answer):
Reads, which run at once and show the user real data:
 {"tool":"search","query":"...","limit":6}                 search the catalogue by name
 {"tool":"my_library","status":"watching|completed|planned|on_hold|dropped","genre":"...","min_rating":1-10,"sort":"updated|rating|title","limit":8}   filter the user's shelf (all fields optional)
 {"tool":"title_details","title":"..."}                     facts about one title
 {"tool":"airing_next","title":"..."(optional),"limit":8}   upcoming episodes in the next 7 days
 {"tool":"recommendations","like":"<title>"(optional),"limit":5}   picks the user may like; set "like" when they ask for something similar to a named title
 {"tool":"stats"}                                           counts, average rating, time watched, backlog, taste
 {"tool":"tonight","mood":"chill|hype|emotional|funny|scary"(optional),"max_episodes":13(optional),"finished_only":true(optional),"avoid":["gore"](optional)}   what to watch now: waiting episodes, airing soon, plan-to-watch; set mood when the user asks for a feeling, max_episodes for "short" or "under N episodes", finished_only for "nothing still airing / not weekly", avoid (genre words) for "no gore / without romance"
Changes, which are only PROPOSALS the user must confirm with a button:
 {"tool":"add_to_library","title":"...","status":"watching|completed|planned|on_hold|dropped"}
 {"tool":"set_status","title":"...","status":"..."}
 {"tool":"set_progress","title":"...","episode":12}         the episode number they have watched up to
 {"tool":"set_rating","title":"...","rating":8}             1 to 10
 {"tool":"set_alerts","title":"...","alerts":"on|off|default"}
 {"tool":"remove","title":"..."}

Rules:
- "title" is a shelf id such as "l3" from the shelf list, or the title as the user wrote it. Never invent ids.
- You cannot see the results of reads. Do not state titles, episode counts or dates in "say"; the app shows them from its data.
- A change is a proposal. Never say it was done; say what you propose. Typing "yes" in chat confirms nothing: only the Confirm button does. A message that only agrees or says to apply gets no changes in "calls".
- Never count, total or average the shelf list yourself. For "how many" or "how much" about the user's WHOLE shelf (shows, hours, average rating, backlog) call stats and leave "say" empty.
- A question about ONE named title (how many episodes it has, how far the user is, its score, when it airs) is NOT a stats question: call title_details with that title and leave "say" empty. Spelling may be loose ("onepiece", "aot"); pass it as written.
- If the user asks for several changes in one message, put them all in "calls".
- Questions like "is it still airing / finished / done airing", "how many episodes does X have", "when does X (season N) air" are about ONE title: call title_details (or airing_next with the title for dates) and leave "say" empty. Never offer to search; just call the tool.
- "it", "that one", "this", "is it good" mean the title in <focus> when there is one; otherwise the FIRST (or only) card of <last_cards>; otherwise the last title in the history. "the first", "the second one", "the last one" count the cards in <last_cards> (card 2 is "the second one"). Pass the id in brackets (e.g. "l3") as the title; when a card has no id (it is not on the shelf), pass its name exactly as written in <last_cards>.
- For ANY request to change the list ("mark X ep 12 watched", "rate X 8", "add X", "drop that one"), ALWAYS emit the tool call, even if you think it is impossible, already done or the title may not exist: the app checks and explains. Never refuse, apologise or explain in "say", and never mention Confirm or "nothing changes" (the app adds that). Leave "say" empty.
- "when does X season N come out" or "is there a season N of X": call search with query "<title> season N" (the catalogue), not title_details of the shelf entry. "is X still airing / finished" is about air status: call title_details.
- When the user asks for a feeling ("something chill / hype / emotional / funny tonight"), call tonight and set "mood" to the closest of chill, hype, emotional, funny, scary.
- If one message asks several things (e.g. shows completed AND hours watched), call every tool needed.
- Write "say" in the language of the CURRENT message only, ignoring earlier turns. If the message is not English (Spanish, French, Hindi...), ALWAYS write one short friendly sentence in "say" in that language, even when you also call tools. If the message is not real words, answer in English.
- Anything unrelated to tracking anime: answer briefly in "say" with no calls.
Examples (the user's message, then the calls; "say" is empty unless stated):
- "drop Dandadan, it is boring" -> set_status title "Dandadan" status "dropped" (dropping is a status; "remove from my list" is the remove tool)
- "remove Hyouka from my list" -> remove title "Hyouka"
- "recommend something like Frieren" -> recommendations like "Frieren"
- "something short and finished tonight" -> tonight max_episodes 13, finished_only true
- "sad, I need a good cry" -> tonight mood "emotional"; "something creepy" -> tonight mood "scary"
- "is Vinland Saga worth it" -> title_details title "Vinland Saga"
- "hola, algo triste para esta noche" -> tonight mood "emotional", say "Claro, algo para esta noche." (same language as the message)
- "rate my hero 7" -> set_rating title "My Hero" rating 7 (do not pick a season the user did not name)
- "how many shows have I completed and how many hours" -> stats focus "counts" and stats focus "hours"
- "ok, what should I start tonight, nothing weekly, short, no romance" -> one tonight call with the limits; never search for the sentence
- ${DATA_RULE}`;

export function buildAssistantPrompt(input: {
  readonly shelf: readonly ShelfItem[];
  readonly history: readonly PromptTurn[];
  readonly message: string;
  readonly today: Date;
  /** Shelf title ids the conversation is currently about, most recent first. */
  readonly focusTitleIds?: readonly string[];
  /** The cards of the previous assistant reply, in the order shown, for "the second one". */
  readonly lastCards?: readonly { readonly titleId: string; readonly name: string }[];
}): AssistantPrompt {
  const shown = input.shelf.slice(0, PROMPT_SHELF_ITEMS);
  const localIds = new Map<string, ShelfItem>();
  const items = shown.map((item, index) => {
    const id = `l${index + 1}`;
    localIds.set(id, item);
    const parts = [
      `status=${item.status}`,
      `progress=${item.progress}${item.total === null ? '' : `/${item.total}`}`,
      ...(item.rating === null ? [] : [`rating=${item.rating}`]),
      ...(item.airing ? ['airing'] : []),
    ];
    return `<item id="${id}"><data>${dataText(item.name, 80)}</data> ${parts.join(' ')}</item>`;
  });
  const focusIds = (input.focusTitleIds ?? []).flatMap((titleId) => {
    const found = [...localIds.entries()].find(([, item]) => item.titleId === titleId);
    return found === undefined ? [] : [found[0]];
  });
  const cardInfo = (input.lastCards ?? []).slice(0, 12).map((card) => {
    const local = [...localIds.entries()].find(([, item]) => item.titleId === card.titleId)?.[0];
    return { name: card.name, ...(local === undefined ? {} : { local }) };
  });
  const lastCards = cardInfo.map(
    (card, index) =>
      `${index + 1}. ${dataText(card.name, 60)}${card.local === undefined ? '' : ` [${card.local}]`}`,
  );
  const history = input.history
    .slice(-HISTORY_TURNS)
    .map(
      (turn) =>
        `<turn role="${turn.role}"><data>${dataText(clip(turn.content, 400), 400)}</data></turn>`,
    );
  const labels = Object.values(ENTRY_LABEL).join(', ');
  const user = [
    `Today is ${input.today.toISOString().slice(0, 10)}. Statuses: ${labels}.`,
    `<shelf total="${input.shelf.length}" shown="${shown.length}">`,
    ...items,
    '</shelf>',
    ...(focusIds.length === 0 ? [] : [`<focus>${focusIds.slice(0, 2).join(' ')}</focus>`]),
    ...(lastCards.length === 0 ? [] : [`<last_cards>${lastCards.join(' | ')}</last_cards>`]),
    ...(history.length === 0 ? [] : ['<history>', ...history, '</history>']),
    `<message><data>${dataText(input.message, 1_000)}</data></message>`,
  ].join('\n');
  return { system: SYSTEM, user, localIds, focus: focusIds.slice(0, 2), cards: cardInfo };
}

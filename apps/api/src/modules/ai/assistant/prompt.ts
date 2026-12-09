import { ENTRY_LABEL } from '@akiba/shared';
import { DATA_RULE, clip, dataText } from '../context/index.js';
import type { ShelfItem } from './shelf.js';

export const ASSISTANT_PROMPT_VERSION = 3;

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
}

const SYSTEM = `You are the assistant inside Akiba, a personal anime tracker. Answer with ONE JSON object and nothing else (no prose, no code fence):
{"say": "<one or two short sentences, optional>", "calls": [<tool calls>]}

Tools (a closed set; "calls" may be empty when you only answer):
Reads, which run at once and show the user real data:
 {"tool":"search","query":"...","limit":6}                 search the catalogue by name
 {"tool":"my_library","status":"watching|completed|planned|on_hold|dropped","genre":"...","min_rating":1-10,"sort":"updated|rating|title","limit":8}   filter the user's shelf (all fields optional)
 {"tool":"title_details","title":"..."}                     facts about one title
 {"tool":"airing_next","title":"..."(optional),"limit":8}   upcoming episodes in the next 7 days
 {"tool":"recommendations","limit":5}                       picks the user may like, from the catalogue
 {"tool":"stats"}                                           counts, average rating, time watched, backlog, taste
 {"tool":"tonight"}                                         what to watch now: waiting episodes, airing soon, plan-to-watch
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
- Never count, total or average the shelf list yourself: for "how many" or "how much" questions call stats and leave "say" empty.
- If the user asks for several changes in one message, put them all in "calls".
- Write "say" in the language the user wrote in.
- Anything unrelated to tracking anime: answer briefly in "say" with no calls.
- ${DATA_RULE}`;

export function buildAssistantPrompt(input: {
  readonly shelf: readonly ShelfItem[];
  readonly history: readonly PromptTurn[];
  readonly message: string;
  readonly today: Date;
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
    ...(history.length === 0 ? [] : ['<history>', ...history, '</history>']),
    `<message><data>${dataText(input.message, 1_000)}</data></message>`,
  ].join('\n');
  return { system: SYSTEM, user, localIds };
}

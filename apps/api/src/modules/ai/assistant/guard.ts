import type { Plan, StatsFocus } from './plan.js';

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

/** The one part of the summary a question asks about, when it names one (else all of it). */
export function statsFocus(message: string): StatsFocus | undefined {
  const text = message.toLowerCase();
  if (/\b(?:hours?|time)\b/.test(text)) return 'hours';
  if (/\b(?:average|rating|rated|score)\b/.test(text)) return 'rating';
  if (/\b(?:backlog|left|remaining|waiting)\b/.test(text)) return 'backlog';
  if (/\b(?:genres?|taste|favou?rite)\b/.test(text)) return 'taste';
  if (/\b(?:completed|finished|watching|planned|dropped|on hold|shows?|titles?|anime|series|entries)\b/.test(text)) return 'counts'; // prettier-ignore
  return undefined;
}

/** For "how many ... have I", the numbers come from the shelf and the model's sentence is dropped. */
export function groundPlan(message: string, plan: Plan): Plan {
  if (!isShelfCount(message)) return plan;
  const focus = statsFocus(message);
  const withFocus = plan.calls.map((call) =>
    call.tool === 'stats' && focus !== undefined ? { ...call, focus } : call,
  );
  const counted = plan.calls.some((call) => call.tool === 'stats');
  return {
    say: '',
    calls: counted
      ? withFocus
      : [{ tool: 'stats', ...(focus === undefined ? {} : { focus }) }, ...withFocus],
  };
}

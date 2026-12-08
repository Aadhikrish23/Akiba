import type { Plan } from './plan.js';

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

/** For "how many ... have I", the numbers come from the shelf and the model's sentence is dropped. */
export function groundPlan(message: string, plan: Plan): Plan {
  if (!isShelfCount(message)) return plan;
  const counted = plan.calls.some((call) => call.tool === 'stats');
  return { say: '', calls: counted ? plan.calls : [{ tool: 'stats' }, ...plan.calls] };
}

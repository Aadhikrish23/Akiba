import { HOME_MAX_PINS, HOME_RECENT, type LibraryEntry } from '@akiba/shared';

/**
 * Home's arrangeable tickets. The board is the list Home shows, featured ticket first: the pinned
 * shows in rank order, then the unpinned ones by recent activity (the order the server lists them
 * in for `sort=home`). These functions are the board's arithmetic, kept apart from React so they
 * can be tested without a browser.
 */

/** What Home displays from a `sort=home` list: every pin, then at most `HOME_RECENT` of the rest. */
export function boardFrom(listed: readonly LibraryEntry[]): LibraryEntry[] {
  const pinned = listed.filter((entry) => entry.homeRank !== null);
  const rest = listed.filter((entry) => entry.homeRank === null).slice(0, HOME_RECENT);
  return [...pinned, ...rest];
}

/** `arrayMove` without the dependency: the item at `from` goes to `to`, the others shift along. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

/** Make `entryId` the featured ticket; the old featured one takes the first small spot. */
export function makeFeatured(order: readonly LibraryEntry[], entryId: string): LibraryEntry[] {
  return moveItem(
    order,
    order.findIndex((entry) => entry.id === entryId),
    0,
  );
}

/**
 * The order to store for a rearranged board: a prefix of it. Shows after the last place that
 * changed keep following recent activity, as they did before, unless they were already pinned.
 * Never more than `HOME_MAX_PINS`. Empty when nothing moved. A show that is no longer Watching (just
 * completed from its ticket, say) can stay on screen but is never pinned: the server only accepts
 * Watching shows, and one stray entry would make it refuse the whole arrangement.
 */
export function pinsAfter(
  before: readonly LibraryEntry[],
  after: readonly LibraryEntry[],
): string[] {
  let changedTo = 0;
  after.forEach((entry, index) => {
    if (before[index]?.id !== entry.id) changedTo = index + 1;
  });
  if (changedTo === 0) return [];
  const pinned = before.filter((entry) => entry.homeRank !== null).length;
  return after
    .slice(0, Math.min(HOME_MAX_PINS, Math.max(changedTo, pinned)))
    .filter((entry) => entry.status === 'watching')
    .map((entry) => entry.id);
}

/** The board as it will stand once `pins` are saved: ranks follow the pin list, the rest are null. */
export function withRanks(order: readonly LibraryEntry[], pins: readonly string[]): LibraryEntry[] {
  return order.map((entry) => {
    const rank = pins.indexOf(entry.id);
    return { ...entry, homeRank: rank === -1 ? null : rank };
  });
}

/** "Frieren is now the featured ticket" / "Moved Frieren to position 3 of 8". */
export function placeMessage(name: string, index: number, total: number): string {
  return index === 0
    ? `${name} is now the featured ticket`
    : `Moved ${name} to position ${index + 1} of ${total}`;
}

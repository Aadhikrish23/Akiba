import { HOME_MAX_PINS, HOME_RECENT, type LibraryEntry } from '@akiba/shared';
import { describe, expect, it } from 'vitest';
import { boardFrom, makeFeatured, moveItem, pinsAfter, placeMessage, withRanks } from './homeBoard';

const e = (id: string, homeRank: number | null = null, status = 'watching') =>
  ({ id, homeRank, status }) as LibraryEntry;
const ids = (list: readonly LibraryEntry[]) => list.map((entry) => entry.id);

describe('Home board arithmetic', () => {
  it('shows every pin and at most HOME_RECENT of the others, in the server’s order', () => {
    const pins = Array.from({ length: HOME_MAX_PINS }, (_, i) => e(`p${i}`, i));
    const rest = Array.from({ length: 30 }, (_, i) => e(`r${i}`));
    const board = boardFrom([...pins, ...rest]);
    expect(board).toHaveLength(HOME_MAX_PINS + HOME_RECENT);
    expect(ids(board).slice(0, HOME_MAX_PINS)).toEqual(ids(pins));
    expect(ids(board).slice(-1)).toEqual([`r${HOME_RECENT - 1}`]);
  });

  it('moves one item and shifts the others', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(['a', 'b'], 1, 5)).toEqual(['a', 'b']);
  });

  it('makeFeatured puts the show first; the old featured takes the first small spot', () => {
    const board = [e('a'), e('b'), e('c')];
    expect(ids(makeFeatured(board, 'c'))).toEqual(['c', 'a', 'b']);
    expect(ids(makeFeatured(board, 'a'))).toEqual(['a', 'b', 'c']);
  });

  it('pins the places that changed and nothing after them', () => {
    const before = [e('a'), e('b'), e('c'), e('d'), e('e')];
    expect(pinsAfter(before, makeFeatured(before, 'c'))).toEqual(['c', 'a', 'b']);
    expect(pinsAfter(before, before)).toEqual([]);
  });

  it('keeps shows that were already pinned pinned, and never pins more than the limit', () => {
    const before = [e('a', 0), e('b', 1), e('c', 2), e('d')];
    expect(pinsAfter(before, moveItem(before, 1, 0))).toEqual(['b', 'a', 'c']);
    const many = Array.from({ length: HOME_MAX_PINS + 6 }, (_, i) => e(`s${i}`));
    expect(pinsAfter(many, makeFeatured(many, `s${many.length - 1}`))).toHaveLength(HOME_MAX_PINS);
  });

  it('never pins a show that is no longer Watching, though it stays on the board', () => {
    // "a" was completed from its ticket and is still the featured one on screen.
    const before = [e('a', 0, 'completed'), e('b', 1), e('c', 2), e('d')];
    const pins = pinsAfter(before, makeFeatured(before, 'b'));
    expect(pins).toEqual(['b', 'c']);
    expect(withRanks(makeFeatured(before, 'b'), pins).map((entry) => entry.homeRank)).toEqual([
      0,
      null,
      1,
      null,
    ]);
  });

  it('withRanks numbers the pins and clears the rest', () => {
    const next = withRanks([e('c', 2), e('a', 0), e('z')], ['c', 'a']);
    expect(next.map((entry) => entry.homeRank)).toEqual([0, 1, null]);
  });

  it('words the announcements', () => {
    expect(placeMessage('Frieren', 0, 8)).toBe('Frieren is now the featured ticket');
    expect(placeMessage('Frieren', 2, 8)).toBe('Moved Frieren to position 3 of 8');
  });
});

import type { TitleCard } from '@akiba/shared';

/**
 * A typed answer to "which one?": "the first one, the tv show", "the 2013 one", "not the spin-off,
 * the main one". Code reads it against the cards that were offered, so an answer in words works as
 * well as a click. It returns the one card the words point at, or undefined when they do not
 * single one out (then the list is shown again).
 */

const ORDINALS: readonly [RegExp, number][] = [
  [/\b(?:first|1st|top)\b/i, 0],
  [/\b(?:second|2nd)\b/i, 1],
  [/\b(?:third|3rd)\b/i, 2],
  [/\b(?:fourth|4th)\b/i, 3],
  [/\b(?:fifth|5th)\b/i, 4],
];

const KINDS: readonly [RegExp, TitleCard['kind'][]][] = [
  [/\b(?:tv|series|show|anime)\b/i, ['tv']],
  [/\b(?:movie|film)\b/i, ['movie']],
  [/\bova\b/i, ['ova']],
  [/\bona\b/i, ['ona']],
  [/\bspecial\b/i, ['special']],
];

const FILLER = new Set(['the', 'one', 'first', 'second', 'third', 'fourth', 'fifth', 'last', 'main', 'original', 'not', 'just', 'only', 'wait', 'no', 'yes', 'actually', 'i', 'mean', 'meant', 'please', 'tv', 'series', 'show', 'anime', 'movie', 'film', 'ova', 'ona', 'special', 'season', 'and', 'but', 'that', 'this', 'one', 'from', 'with', 'of', 'to', 'a', 'an', 'is', 'it']); // prettier-ignore

const namesOf = (card: TitleCard): string[] =>
  [card.titleRomaji, card.titleEnglish, card.titleNative].filter((n): n is string => n !== null);

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const PART = /\b(?:part|season|cour)\s*\d+|\d+(?:st|nd|rd|th) season/i;

/** Which part of a split show a card is ("Part 2"), read from its romaji name. */
export const partOf = (card: Pick<TitleCard, 'titleRomaji'>): string | undefined =>
  PART.exec(card.titleRomaji ?? '')?.[0];

/**
 * Entries that share a name are offered as "Name (Part 2, 2025)", and a click sends those words
 * back: the name, then the part and year that tell the entries apart.
 */
export function pickByLabel(message: string, cards: readonly TitleCard[]): TitleCard | undefined {
  const found = /^(.*\S)\s*\(([^()]+)\)\s*$/.exec(message.trim());
  if (found === null) return undefined;
  const base = (found[1] ?? '').toLowerCase();
  let pool = cards.filter((card) => namesOf(card).some((n) => n.toLowerCase() === base));
  for (const raw of (found[2] ?? '').split(',')) {
    const tag = raw.trim().toLowerCase();
    if (/^\d{4}$/.test(tag)) pool = pool.filter((card) => card.seasonYear === Number(tag));
    else if (PART.test(tag))
      pool = pool.filter((card) => (partOf(card) ?? 'part 1').toLowerCase() === tag);
  }
  return pool.length === 1 ? pool[0] : undefined;
}

export function pickFromCards(message: string, cards: readonly TitleCard[]): TitleCard | undefined {
  if (cards.length < 2) return undefined;
  let pool = [...cards];
  let narrowed = false;
  const narrow = (keep: (card: TitleCard) => boolean): void => {
    const next = pool.filter(keep);
    if (next.length > 0 && next.length < pool.length) {
      pool = next;
      narrowed = true;
    }
  };

  // "not the spin-off", "not the mahou ones": cards that carry that word are out.
  for (const match of message.matchAll(
    /\b(?:not|except|without)\s+(?:the\s+)?([\p{L}\p{N}]+)/giu,
  )) {
    const word = (match[1] ?? '').toLowerCase();
    if (word === '' || FILLER.has(word)) continue;
    narrow((card) => !namesOf(card).some((n) => n.toLowerCase().includes(word)));
  }
  // The message with "not X" parts removed, for the positive clues.
  const positive = message.replace(/\b(?:not|except|without)\s+(?:the\s+)?[\p{L}\p{N}]+/giu, ' ');

  const year = /\b(19\d{2}|20\d{2})\b/.exec(positive)?.[1];
  if (year !== undefined) narrow((card) => card.seasonYear === Number(year));
  for (const [pattern, kinds] of KINDS) {
    if (pattern.test(positive) && pool.some((card) => kinds.includes(card.kind))) {
      narrow((card) => kinds.includes(card.kind));
      break;
    }
  }
  // A leftover word that names one card ("mahou", "tokyo") picks it.
  for (const word of wordsIn(positive)) {
    if (word.length < 4 || FILLER.has(word) || /^\d+$/.test(word)) continue;
    narrow((card) => namesOf(card).some((n) => n.toLowerCase().includes(word)));
  }

  const ordinal = ORDINALS.find(([pattern]) => pattern.test(positive));
  if (/\blast\b/i.test(positive) && /\b(?:one|title|option)\b/i.test(positive)) {
    return pool[pool.length - 1];
  }
  if (ordinal !== undefined) return pool[ordinal[1]];
  if (/\b(?:main|original)\b/i.test(positive) && pool.length > 1) {
    // "the main one": the earliest TV entry.
    const tv = pool.filter((card) => card.kind === 'tv');
    const base = (tv.length > 0 ? tv : pool)
      .slice()
      .sort((a, b) => (a.seasonYear ?? 9999) - (b.seasonYear ?? 9999));
    return base[0];
  }
  return narrowed && pool.length === 1 ? pool[0] : undefined;
}

/** Matching what a user typed against title names. Pure. */

const normalise = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * How well `query` names a title with these `names`, 0 to 1. Exact (ignoring case, accents,
 * punctuation and spacing: "Dandadan" is "Dan Da Dan") scores highest, then a name that starts with
 * or contains the query as whole words, then one that has every query word.
 */
export function nameScore(query: string, names: readonly (string | null | undefined)[]): number {
  const q = normalise(query);
  if (q === '') return 0;
  const qTight = q.replace(/ /g, '');
  const qWords = q.split(' ');
  let best = 0;
  for (const raw of names) {
    if (raw === null || raw === undefined) continue;
    const name = normalise(raw);
    if (name === '') continue;
    let score = 0;
    if (name === q || name.replace(/ /g, '') === qTight) score = 1;
    else if (name.startsWith(`${q} `) || name.endsWith(` ${q}`) || name.includes(` ${q} `))
      score = 0.85;
    else if (qWords.every((word) => name.split(' ').includes(word))) score = 0.7;
    best = Math.max(best, score);
  }
  return best;
}

/** A title reference is a local id (`l1`, `c4`) when it has exactly that shape. */
export const isLocalId = (ref: string): boolean => /^[lc]\d{1,3}$/.test(ref.trim());

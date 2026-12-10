import { nameScore } from './names.js';
import type { ShelfItem } from './shelf.js';

/**
 * Which shelf titles a conversation is about, most recent first, so "that one" and "it" have a
 * referent the model can be shown. Looks at the latest turns for a shelf title's name or a loose
 * form of it ("frieren", "aot"-style short names are matched by whole words).
 */
export function recentFocus(
  shelf: readonly ShelfItem[],
  turns: readonly { readonly role: string; readonly content: string }[],
  cardTitleIds: readonly string[],
): string[] {
  const onShelf = new Set(shelf.map((item) => item.titleId));
  const found: string[] = [];
  const add = (id: string): void => {
    if (onShelf.has(id) && !found.includes(id)) found.push(id);
  };
  // Newest turn first; inside a turn the user's words come before the assistant's cards.
  for (const turn of [...turns].reverse()) {
    const words = turn.content.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
    const hits: { id: string; at: number }[] = [];
    for (let start = 0; start < words.length; start += 1) {
      for (let len = 1; len <= 3 && start + len <= words.length; len += 1) {
        const phrase = words.slice(start, start + len).join(' ');
        if (phrase.length < 4) continue;
        for (const item of shelf) {
          if (nameScore(phrase, item.names) >= 0.85) hits.push({ id: item.titleId, at: start });
        }
      }
    }
    hits.sort((a, b) => b.at - a.at).forEach((hit) => add(hit.id));
  }
  for (const id of cardTitleIds) add(id);
  return found.slice(0, 3);
}

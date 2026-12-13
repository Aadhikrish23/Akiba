import { titleNameIn, type TitleCard } from '@akiba/shared';
import { useState } from 'react';

/**
 * "Which one?": the tied titles as buttons; picking one sends its name as the next message. One
 * pick settles the card: every option is disabled and the chosen one is marked.
 */
export function ClarifyCard({
  cards,
  language,
  onPick,
  settled = false,
}: {
  cards: readonly TitleCard[];
  language: Parameters<typeof titleNameIn>[1];
  onPick: (name: string) => void;
  /** The chat moved on without a pick: the options stay visible but cannot be used. */
  settled?: boolean;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  // Entries that share a name (a show's parts) get their part from the romaji title, so the rows differ.
  const names = cards.map((card) => titleNameIn(card, language));
  const shares = (name: string): boolean => names.filter((n) => n === name).length > 1;
  const partOf = (card: TitleCard): string =>
    /\b(?:part|season|cour)\s*\d+|\d+(?:st|nd|rd|th) season/i.exec(card.titleRomaji ?? '')?.[0] ??
    'part 1';
  return (
    <section aria-label="Which one?" className="border-rule grid max-w-[65ch] gap-px border-t">
      {cards.map((card) => {
        const plain = titleNameIn(card, language);
        const name = shares(plain) ? `${plain} (${partOf(card)})` : plain;
        // A shared name cannot pick one entry: the part and year go with it (the romaji title is
        // not used, some are masked symbols).
        const sent =
          shares(plain) && card.seasonYear !== null
            ? `${plain} (${partOf(card)}, ${String(card.seasonYear)})`
            : name;
        const detail = [
          card.format,
          card.seasonYear,
          card.episodesTotal === null ? null : `${String(card.episodesTotal)} eps`,
        ]
          .filter((part) => part !== null && part !== undefined && part !== '')
          .join(' · ');
        const picked = chosen === card.id;
        return (
          <button
            key={card.id}
            type="button"
            disabled={chosen !== null || settled}
            aria-pressed={picked}
            onClick={() => {
              setChosen(card.id);
              onPick(sent);
            }}
            className={`border-rule hover:bg-raised focus-visible:outline-(--ring) flex items-center gap-3 border-b py-3 text-left text-base transition-colors duration-150 focus-visible:outline-2 disabled:cursor-not-allowed ${
              (chosen !== null && !picked) || (settled && chosen === null) ? 'opacity-50' : ''
            }`}
          >
            <span aria-hidden="true" className="text-accent font-extrabold">
              {picked ? '✓' : '›'}
            </span>
            <span className="flex-1 break-words">{name}</span>
            {detail !== '' && <span className="text-mute text-sm">{detail}</span>}
            {picked && <span className="text-mute text-sm">Chosen</span>}
          </button>
        );
      })}
    </section>
  );
}

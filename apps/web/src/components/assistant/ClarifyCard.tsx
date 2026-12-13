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
  return (
    <section aria-label="Which one?" className="border-rule grid max-w-[65ch] gap-px border-t">
      {cards.map((card) => {
        const name = titleNameIn(card, language);
        const detail = [card.format, card.seasonYear]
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
              onPick(name);
            }}
            className={`border-rule hover:bg-raised focus-visible:outline-accent flex items-center gap-3 border-b py-3 text-left text-base transition-colors duration-150 focus-visible:outline-2 disabled:cursor-not-allowed ${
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

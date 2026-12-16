/** Questions are safe to send in one click; anything that changes the list only fills the box. */
export const QUESTION_PROMPTS = [
  'What should I watch tonight?',
  'Show my backlog',
  'How many shows have I completed?',
  'What airs next?',
] as const;

export const CHANGE_PROMPTS = ['Add Frieren to my shelf', 'Rate Attack on Titan 9'] as const;

/** The empty log: one heading and a ruled list of prompt lines. It starts at the top of the log, never centred, so a short panel cannot clip it. */
export function EmptyState({
  onSend,
  onDraft,
}: {
  onSend: (text: string) => void;
  onDraft: (text: string) => void;
}) {
  const lines = [
    ...QUESTION_PROMPTS.map((text) => ({ text, send: true })),
    ...CHANGE_PROMPTS.map((text) => ({ text, send: false })),
  ];
  return (
    <section aria-labelledby="assistant-empty" className="grid content-start py-2">
      <h3 id="assistant-empty" className="h-section mb-4">
        What’s the move?
      </h3>
      <ul className="border-rule m-0 list-none border-t p-0">
        {lines.map(({ text, send }) => (
          <li key={text}>
            <button
              type="button"
              onClick={() => {
                if (send) onSend(text);
                else onDraft(text);
              }}
              className="group border-rule hover:bg-raised flex min-h-11 w-full cursor-pointer items-center gap-3 border-b py-3 text-left transition-colors duration-150"
            >
              <span
                aria-hidden="true"
                className="text-mute group-hover:text-accent font-extrabold transition-colors duration-150"
              >
                ›
              </span>
              <span className="flex-1">{text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

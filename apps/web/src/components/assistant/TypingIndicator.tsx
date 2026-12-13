/** A turning arc while the assistant works (still when the user prefers reduced motion). */
export function TypingIndicator() {
  return (
    <div
      role="status"
      aria-live="off"
      aria-label="The assistant is working"
      className="ai-rise flex items-center gap-3"
    >
      <span
        aria-hidden="true"
        className="border-rule border-t-accent size-[18px] animate-spin rounded-full border-2"
      />
      <span className="text-mute text-xs tracking-[0.12em] uppercase">Working on it</span>
    </div>
  );
}

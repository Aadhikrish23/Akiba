/**
 * A small check mark on a cover for a finished title. The word "Completed" stays in the page for
 * screen readers (and where the tile has a text line of its own, `quiet` hides it from them so it
 * is not read twice), so state is never colour or an icon alone (doc 08 §6).
 */
export function CoverTick({ quiet = false }: { quiet?: boolean }) {
  return (
    <i className="cover-tick" aria-hidden={quiet ? 'true' : undefined}>
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-4 fill-none stroke-current"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      </svg>
      {!quiet && <b className="sr-only">Completed</b>}
    </i>
  );
}

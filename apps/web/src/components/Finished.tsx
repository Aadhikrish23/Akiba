/** The ending of a show: a short celebration instead of the card just going quiet. */
export function Finished({ name }: { name: string }) {
  return (
    <p role="status" className="finished">
      <span lang="ja" aria-hidden="true" className="finished__seal">
        完
      </span>
      <span>
        <b>You finished {name}!</b> Nice one. Rate it on its page while it is fresh.
      </span>
    </p>
  );
}

/** A failed turn, said plainly. Retry is offered only when sending again could work. */
export function ErrorCard({
  text,
  onRetry,
  title = 'Couldn’t do that',
}: {
  text: string;
  onRetry?: () => void;
  title?: string;
}) {
  return (
    <div
      role="alert"
      aria-live="off"
      className="border-danger bg-raised ai-rise grid w-full max-w-[65ch] min-w-0 gap-2 rounded-sm border p-4"
    >
      <h3 className="h-item">{title}</h3>
      <p className="text-sm break-words">
        {text === '' ? 'Something went wrong. Please try again.' : text}
      </p>
      {onRetry !== undefined && (
        <div>
          <button
            type="button"
            onClick={onRetry}
            className="ui-btn border-rule hover:border-ink inline-flex min-h-11 cursor-pointer items-center rounded-full border-[1.5px] px-4 text-sm font-medium"
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';

type State = 'idle' | 'asking' | 'sending' | 'sent' | 'error';

/**
 * "Report a problem" under an answer. Pressing it asks once, then sends the question and the
 * answer for review: nothing leaves the app before that second step. A reply the model could not
 * produce shows the offer up front, in words.
 */
export function ReportButton({
  failed,
  onReport,
}: {
  failed: boolean;
  onReport: (note?: string) => Promise<void>;
}) {
  const [state, setState] = useState<State>('idle');
  const [note, setNote] = useState('');
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state === 'asking')
      form.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [state]);

  if (state === 'sent') {
    return (
      <p role="status" className="text-mute text-sm">
        Thanks, reported. We will look at it.
      </p>
    );
  }
  if (state === 'asking' || state === 'sending' || state === 'error') {
    return (
      <div ref={form} className="grid max-w-[65ch] gap-2 text-sm">
        <p className="text-mute">
          This sends your message and this answer to us so we can fix it. Add a note if you like.
        </p>
        <label className="sr-only" htmlFor="report-note">
          Note (optional)
        </label>
        <input
          id="report-note"
          value={note}
          maxLength={500}
          onChange={(event) => {
            setNote(event.target.value);
          }}
          placeholder="What was wrong? (optional)"
          className="border-rule bg-raised focus-visible:outline-(--ring) min-h-9 rounded border px-3 focus-visible:outline-2"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={state === 'sending'}
            onClick={() => {
              setState('sending');
              onReport(note.trim() === '' ? undefined : note.trim()).then(
                () => {
                  setState('sent');
                },
                () => {
                  setState('error');
                },
              );
            }}
            className="bg-accent text-on-accent focus-visible:outline-(--ring) min-h-11 rounded px-4 font-bold focus-visible:outline-2 disabled:opacity-60"
          >
            {state === 'sending' ? 'Sending…' : 'Send report'}
          </button>
          <button
            type="button"
            disabled={state === 'sending'}
            onClick={() => {
              setState('idle');
            }}
            className="text-mute hover:text-ink min-h-11 min-w-11 px-3 underline underline-offset-2"
          >
            Cancel
          </button>
          {state === 'error' && (
            <span role="alert" className="text-danger">
              Could not send. Try again.
            </span>
          )}
        </div>
      </div>
    );
  }
  return (
    <p className="text-sm">
      {failed && <span className="text-mute">That did not work. </span>}
      <button
        type="button"
        onClick={() => {
          setState('asking');
        }}
        className="text-mute hover:text-ink focus-visible:outline-(--ring) min-h-6 underline underline-offset-2 focus-visible:outline-2"
      >
        {failed ? 'Report this' : 'Report a problem'}
      </button>
    </p>
  );
}

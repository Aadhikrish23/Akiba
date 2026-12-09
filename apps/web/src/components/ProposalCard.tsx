import { ApiError } from '@akiba/api-client';
import type { AssistantAction } from '@akiba/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import { Button } from './ui';

const clock = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    day: 'numeric',
    month: 'short',
  });

const HEADING: Record<AssistantAction['status'], string> = {
  proposed: 'Proposed change',
  confirmed: 'Change applied',
  cancelled: 'Change cancelled',
  expired: 'Proposal expired',
  undone: 'Change undone',
  failed: 'Change could not be applied',
};

const STATE_TEXT: Record<AssistantAction['status'], string> = {
  proposed: 'Nothing has changed yet. Check it, then confirm or cancel.',
  confirmed: 'Applied to your list.',
  cancelled: 'Nothing was changed.',
  expired: 'It was not answered in time and nothing was changed. Ask again if you still want it.',
  undone: 'Your list is back as it was before this change.',
  failed: 'Nothing was changed.',
};

/**
 * A change the assistant proposes (FR-AI-020..024). Words say what pressing Confirm will do; only
 * the button applies it, never anything typed in the chat. Afterwards the card says what happened
 * and offers Undo for 24 hours. State is words, never colour alone (doc 08 §6).
 */
export function ProposalCard({
  action,
  onChange,
}: {
  action: AssistantAction;
  onChange: (action: AssistantAction) => void;
}) {
  const { client } = useAuth();
  const [busy, setBusy] = useState<'confirm' | 'cancel' | 'undo' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const answered = useRef(false);

  // After a button press the button is gone: put the keyboard on the card's heading, not nowhere.
  useEffect(() => {
    if (answered.current) {
      heading.current?.focus();
      answered.current = false;
    }
  }, [action.status]);

  const run = (verb: 'confirm' | 'cancel' | 'undo') => {
    setProblem(null);
    setBusy(verb);
    const call =
      verb === 'confirm'
        ? client.ai.confirmAction(action.id)
        : verb === 'cancel'
          ? client.ai.cancelAction(action.id)
          : client.ai.undoAction(action.id);
    call
      .then((updated) => {
        answered.current = true;
        onChange(updated);
      })
      .catch((error: unknown) => {
        // A 409 says why in plain words (expired, already answered, changed since): show it as is.
        setProblem(
          error instanceof ApiError && error.status === 409
            ? error.message
            : describeError(error).message,
        );
      })
      .finally(() => {
        setBusy(null);
      });
  };

  return (
    <section
      key={action.status}
      aria-labelledby={headingId}
      data-status={action.status}
      className="border-rule bg-raised ai-rise data-[status=confirmed]:border-accent/70 grid w-full max-w-[65ch] gap-3 rounded-sm border p-4 transition-colors duration-300"
    >
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="h-item focus-visible:outline-accent focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {HEADING[action.status]}
      </h3>
      <p className="text-mute text-sm">{STATE_TEXT[action.status]}</p>
      <ol className="grid list-decimal gap-2 pl-5 text-sm">
        {action.steps.map((step, index) => (
          <li key={`${step.tool}-${step.title.id}-${index}`}>
            {step.description}
            {step.outcome === 'done' && <span className="text-mute"> (done)</span>}
            {step.outcome === 'failed' && (
              <span className="text-mute">
                {' '}
                (not applied{step.note === null ? '' : `: ${step.note}`})
              </span>
            )}
            {step.outcome === 'skipped' && <span className="text-mute"> (skipped)</span>}
          </li>
        ))}
      </ol>

      {action.status === 'proposed' && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            busy={busy !== null}
            onClick={() => {
              run('confirm');
            }}
          >
            {busy === 'confirm' ? 'Applying…' : 'Confirm'}
          </Button>
          <Button
            busy={busy !== null}
            onClick={() => {
              run('cancel');
            }}
          >
            Cancel
          </Button>
          <span className="text-mute text-xs">Expires {clock(action.expiresAt)}</span>
        </div>
      )}

      {action.status === 'confirmed' && action.undoableUntil !== null && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            busy={busy !== null}
            onClick={() => {
              run('undo');
            }}
          >
            {busy === 'undo' ? 'Undoing…' : 'Undo'}
          </Button>
          <span className="text-mute text-xs">
            You can undo this until {clock(action.undoableUntil)}.
          </span>
        </div>
      )}

      {problem !== null && (
        <p role="alert" className="border-accent rounded-sm border px-3 py-2 text-sm">
          {problem}
        </p>
      )}
    </section>
  );
}

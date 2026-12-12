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
  confirmed: 'Applied to your shelf.',
  cancelled: 'Nothing was changed.',
  expired: 'It was not answered in time and nothing was changed. Ask again if you still want it.',
  undone: 'Your shelf is back as it was before this change.',
  failed: 'Nothing was changed.',
};

/**
 * A change the assistant proposes (FR-AI-020..024). Words say what pressing Confirm will do; only
 * the button applies it, never anything typed in the chat. Afterwards the card says what happened
 * and offers Undo for 24 hours. State is words, never colour alone (doc 08 §6).
 */
export function ProposalCard({
  action: stored,
  onChange,
  onAnswered,
}: {
  action: AssistantAction;
  onChange: (action: AssistantAction) => void;
  /** Called after Confirm or Cancel went through: the chat puts the keyboard back in its input. */
  onAnswered?: () => void;
}) {
  // A proposal that ran out of time says so by itself, without waiting for a click.
  const expiresAt = new Date(stored.expiresAt).getTime();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (stored.status !== 'proposed') return;
    const wait = expiresAt - Date.now();
    if (wait <= 0) {
      setNow(Date.now());
      return;
    }
    // setTimeout caps at about 24 days; a longer wait just re-checks then.
    const timer = window.setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.min(wait + 50, 2_000_000_000),
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [stored.status, expiresAt, now]);
  const action: AssistantAction =
    stored.status === 'proposed' && !Number.isNaN(expiresAt) && now >= expiresAt
      ? { ...stored, status: 'expired' }
      : stored;
  const removes = action.steps.some((step) => step.tool === 'remove');
  const { client } = useAuth();
  const [busy, setBusy] = useState<'confirm' | 'cancel' | 'undo' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const answered = useRef<'confirm' | 'cancel' | 'undo' | null>(null);
  const answeredRef = useRef(onAnswered);
  answeredRef.current = onAnswered;

  // After a button press the button is gone: Confirm and Cancel hand the keyboard to the chat
  // input (so the next message can be typed at once); Undo puts it on the card's heading.
  useEffect(() => {
    const verb = answered.current;
    if (verb === null) return;
    answered.current = null;
    if (verb !== 'undo' && answeredRef.current !== undefined) answeredRef.current();
    else heading.current?.focus();
  }, [action.status]);

  const run = (verb: 'confirm' | 'cancel' | 'undo') => {
    setProblem(null);
    // The button is about to be replaced: hand the keyboard to the chat input now, not after the
    // request, so text typed straight after the press is not lost.
    if (verb !== 'undo') answeredRef.current?.();
    setBusy(verb);
    const call =
      verb === 'confirm'
        ? client.ai.confirmAction(action.id)
        : verb === 'cancel'
          ? client.ai.cancelAction(action.id)
          : client.ai.undoAction(action.id);
    call
      .then((updated) => {
        answered.current = verb;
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
      className="border-rule bg-raised ai-rise data-[status=confirmed]:border-accent/70 grid w-full max-w-[65ch] min-w-0 gap-3 rounded-sm border p-4 transition-colors duration-300"
    >
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="h-item focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {HEADING[action.status]}
      </h3>
      <p className="text-mute text-sm">{STATE_TEXT[action.status]}</p>
      <ol className="grid list-decimal gap-2 pl-5 text-sm break-words">
        {action.steps.map((step, index) => (
          <li key={`${step.tool}-${step.title.id}-${index}`}>
            {step.description}
            {action.status === 'confirmed' && step.outcome === 'done' && (
              <span className="text-mute"> (done)</span>
            )}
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
            variant={removes ? 'outline' : 'primary'}
            busy={busy !== null}
            {...(removes ? { className: 'border-danger! text-danger! font-bold' } : {})}
            onClick={() => {
              run('confirm');
            }}
          >
            {busy === 'confirm'
              ? removes
                ? 'Removing…'
                : 'Applying…'
              : removes
                ? 'Remove'
                : 'Confirm'}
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
        <p
          role="alert"
          aria-live="off"
          className="border-accent rounded-sm border px-3 py-2 text-sm"
        >
          {problem}
        </p>
      )}
    </section>
  );
}

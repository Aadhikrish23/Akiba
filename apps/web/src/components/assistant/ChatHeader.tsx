import { useEffect, useRef, useState } from 'react';
import { describeError } from '../../lib/errors';
import { Button } from '../ui';

/**
 * The bar above the chat: what the assistant is doing (Ready or Working), Turn off, and Clear. Clearing
 * wipes the whole chat, so it takes a second click (the question resets after 8 seconds). Turning the
 * assistant off deletes every chat, so it asks in a row of its own that only a button or Esc closes.
 */
export function ChatHeader({
  busy,
  canClear,
  onClear,
  onTurnOff,
}: {
  busy: boolean;
  canClear: boolean;
  onClear: () => void;
  onTurnOff: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [asking, setAsking] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const offButton = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  // Backing out returns the keyboard to the button (the safe answer takes it on opening).
  useEffect(() => {
    if (!asking && wasAsking.current) offButton.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  const cancel = () => {
    if (turningOff) return;
    setAsking(false);
    setProblem(null);
  };

  const turnOff = () => {
    setTurningOff(true);
    setProblem(null);
    onTurnOff().catch((error: unknown) => {
      setTurningOff(false);
      setProblem(describeError(error).message);
    });
  };

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => {
      setConfirming(false);
    }, 8000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [confirming]);

  const disabled = !canClear || busy;
  useEffect(() => {
    if (disabled) setConfirming(false);
  }, [disabled]);

  return (
    <div className="border-t-accent border-b-rule border-t-[3px] border-b">
      <header className="flex items-center gap-3 px-4 py-3 sm:px-5">
        <p role="status" className="text-mute min-w-0 flex-1 text-sm">
          {busy ? 'Working on it…' : 'Ready'}
        </p>
        <button
          ref={offButton}
          type="button"
          aria-expanded={asking}
          disabled={busy}
          onClick={() => {
            setAsking((open) => !open);
          }}
          className="text-mute hover:text-ink inline-flex min-h-11 cursor-pointer items-center px-1 text-sm underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
        >
          Turn off assistant
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label={confirming ? 'Clear chat. Press again to confirm' : 'Clear'}
          onClick={() => {
            if (!confirming) {
              setConfirming(true);
              return;
            }
            setConfirming(false);
            onClear();
          }}
          className={`ui-btn inline-flex min-h-11 cursor-pointer items-center rounded-full px-4 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
            confirming
              ? 'bg-accent text-on-accent font-bold'
              : 'text-mute hover:text-ink border-rule border-[1.5px]'
          }`}
        >
          {confirming ? 'Clear chat?' : 'Clear'}
        </button>
      </header>
      {asking && (
        <div
          role="group"
          aria-label="Turn off the assistant?"
          onKeyDown={(event) => {
            if (event.key === 'Escape') cancel();
          }}
          className="border-rule flex flex-wrap items-center gap-3 border-t px-4 py-3 sm:px-5"
        >
          <p className="min-w-[200px] flex-1 text-sm">Turning it off deletes your chats.</p>
          <Button autoFocus onClick={cancel}>
            Keep it on
          </Button>
          <Button variant="primary" busy={turningOff} onClick={turnOff}>
            Turn off
          </Button>
          {problem !== null && (
            <p role="alert" className="w-full text-sm">
              {problem}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

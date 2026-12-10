import { useEffect, useState } from 'react';
import type { Ref } from 'react';

/**
 * The top of the command log: who is talking, what it is doing, and Clear. Clearing wipes the
 * whole chat, so it takes a second click (the question resets after 4 seconds).
 */
export function ChatHeader({
  busy,
  canClear,
  onClear,
  headingRef,
}: {
  busy: boolean;
  canClear: boolean;
  onClear: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const [confirming, setConfirming] = useState(false);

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
    <header className="border-t-accent border-b-rule flex items-center gap-3 border-t-[3px] border-b px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="h-sub focus-visible:outline-accent tracking-[0.18em] focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Assistant
        </h1>
        <p className="text-mute text-xs">{busy ? 'Working on it…' : 'Standing by'}</p>
      </div>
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
  );
}

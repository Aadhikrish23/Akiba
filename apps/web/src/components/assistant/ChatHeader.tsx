import { useEffect, useState } from 'react';

/**
 * The bar above the chat: just Clear. Clearing wipes the whole chat, so it takes a second click (the
 * question resets after 8 seconds).
 */
export function ChatHeader({
  busy,
  canClear,
  onClear,
}: {
  busy: boolean;
  canClear: boolean;
  onClear: () => void;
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
    <div className="border-t-accent border-b-rule border-t-[3px] border-b">
      <header className="flex items-center justify-end gap-3 px-4 py-2 sm:px-5">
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
    </div>
  );
}

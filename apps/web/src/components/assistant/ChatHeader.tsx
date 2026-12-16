import { useEffect, useState, type ReactNode } from 'react';

const ICON_PROPS = {
  viewBox: '0 0 24 24',
  'aria-hidden': true,
  className: 'size-5 fill-none stroke-current',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function IconButton({
  label,
  onClick,
  pressed,
  className = '',
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
      onClick={onClick}
      className={`ui-btn text-mute hover:text-ink hover:bg-raised-2 inline-grid size-11 shrink-0 cursor-pointer place-items-center rounded-full transition-colors duration-150 aria-pressed:bg-raised-2 aria-pressed:text-ink ${className}`}
    >
      <svg {...ICON_PROPS}>{children}</svg>
    </button>
  );
}

/**
 * The top of the assistant panel: its name, a line saying which page it sits over, Clear, the pin
 * button and Close. Clearing wipes the whole chat, so it takes a second click (the question resets
 * after 8 seconds). There is no on/off switch and no status word here.
 */
export function ChatHeader({
  context,
  busy,
  canClear,
  showClear = true,
  onClear,
  onClose,
  docked,
  onToggleDock,
}: {
  /** The page the panel sits over: "Home", "Shelf", a show's title or "this page". */
  context: string;
  busy: boolean;
  canClear: boolean;
  showClear?: boolean;
  onClear: () => void;
  onClose: () => void;
  docked: boolean;
  onToggleDock: () => void;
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
    <header className="border-t-accent border-rule bg-raised border-t-[3px] border-b">
      <div className="flex items-center gap-1 py-1.5 pr-2 pl-4 sm:pl-5">
        <h2 className="font-display min-w-0 flex-1 truncate text-2xl leading-none font-black tracking-[0.02em] uppercase">
          Assistant
        </h2>
        {showClear && (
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
            className={`ui-btn mr-1 inline-flex min-h-11 cursor-pointer items-center rounded-full px-4 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
              confirming
                ? 'bg-accent text-on-accent font-bold'
                : 'text-mute hover:text-ink border-rule border-[1.5px]'
            }`}
          >
            {confirming ? 'Clear chat?' : 'Clear'}
          </button>
        )}
        {/* Pinning only makes sense where there is room beside the page (see index.css). */}
        <IconButton
          label="Pin beside the page"
          pressed={docked}
          onClick={onToggleDock}
          className="assistant-dock"
        >
          <rect x="3.5" y="5" width="17" height="14" rx="2" />
          <path d="M14.5 5v14" />
        </IconButton>
        <IconButton label="Close assistant" onClick={onClose}>
          <path d="M6 6l12 12M18 6 6 18" />
        </IconButton>
      </div>
      <p className="text-mute px-4 pb-2 text-[0.8125rem] sm:px-5">
        Looking at <b className="text-ink font-bold">{context}</b>
      </p>
    </header>
  );
}

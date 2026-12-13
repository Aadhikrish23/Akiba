import { useEffect, useRef, useState } from 'react';
import { readChoice, saveChoice, watchServices, type WatchService } from '../lib/services';

const PLAY = (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
    <path d="M8 5v14l11-7z" />
  </svg>
);
const CARET = (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="size-4 fill-none stroke-current"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);

const BUTTON =
  'inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-base font-bold whitespace-nowrap cursor-pointer';

/**
 * One Watch button per title. Where one service lists the title it opens that service; where
 * several do, it opens a short menu to pick from, and "Remember my choice" keeps the pick on this
 * device so the button goes straight there next time. Links open the service's page for the show
 * in a new tab; nothing is claimed about episodes.
 */
export function WatchButton({
  links,
  crunchyrollUrl,
  className = '',
  onTicket = false,
  again = false,
}: {
  links: readonly { readonly site: string; readonly url: string }[];
  crunchyrollUrl: string | null;
  className?: string;
  /** On a ticket: ink-coloured like its +1, not the accent colour. */
  onTicket?: boolean;
  /** The title is Completed: the button offers to watch it again. */
  again?: boolean;
}) {
  const verb = again ? 'Watch again' : 'Watch';
  const services = watchServices(links, crunchyrollUrl);
  const fill = onTicket
    ? 'bg-[var(--stub-ink)] text-[oklch(90%_0.15_165)]'
    : 'bg-accent text-on-accent';
  const [remembered, setRemembered] = useState(readChoice);
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => {
      document.removeEventListener('mousedown', away);
    };
  }, [open]);

  if (services.length === 0) {
    return <p className="text-mute text-sm">No streaming service lists this title.</p>;
  }

  const open_ = (service: WatchService) => {
    if (keep) {
      saveChoice(service.name);
      setRemembered(service.name);
    }
    setOpen(false);
  };
  const link = (service: WatchService, text: string, extra: string) => (
    <a
      href={service.href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => {
        open_(service);
      }}
      className={extra}
    >
      {text}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );

  const only = services.length === 1 ? services[0] : undefined;
  if (only !== undefined) {
    return link(only, `${verb} on ${only.name}`, `${BUTTON} ${fill} ${className}`);
  }

  const preferred = services.find((service) => service.name === remembered);
  return (
    <div
      ref={root}
      className={`relative inline-flex ${className}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          setOpen(false);
          root.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
        }
      }}
    >
      {preferred !== undefined && (
        <a
          href={preferred.href}
          target="_blank"
          rel="noopener noreferrer"
          className={`${BUTTON} ${fill} rounded-r-none pr-4`}
        >
          {PLAY}
          {verb} on {preferred.name}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={preferred === undefined ? undefined : 'Choose another service'}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className={
          preferred === undefined
            ? `${BUTTON} ${fill}`
            : `${BUTTON} ${fill} rounded-l-none border-l-[1.5px] border-[color-mix(in_oklab,currentColor_35%,transparent)] px-3`
        }
      >
        {preferred === undefined && (
          <>
            {PLAY}
            {verb}
          </>
        )}
        {CARET}
      </button>
      {open && (
        <div
          role="group"
          aria-label="Where to watch"
          className="bg-raised text-ink border-rule absolute top-full right-0 z-30 min-[560px]:right-auto min-[560px]:left-0 mt-2 grid min-w-64 gap-1 rounded-xl border p-2 shadow-xl"
        >
          {remembered !== null && preferred === undefined && (
            <p className="text-mute px-3 py-1 text-sm">{remembered} does not list this title.</p>
          )}
          <ul className="grid list-none gap-0.5 p-0">
            {services.map((service) => (
              <li key={service.name}>
                {link(
                  service,
                  service.name,
                  `hover:bg-raised-2 block min-h-11 rounded-lg px-3 py-2.5 font-medium ${
                    service.name === remembered ? 'font-bold' : ''
                  }`,
                )}
              </li>
            ))}
          </ul>
          <label className="border-rule flex min-h-11 items-center gap-2 border-t px-3 pt-1 text-sm">
            <input
              type="checkbox"
              checked={keep}
              onChange={(event) => {
                setKeep(event.target.checked);
              }}
            />
            Remember my choice
          </label>
          {remembered !== null && (
            <button
              type="button"
              onClick={() => {
                saveChoice(null);
                setRemembered(null);
                setOpen(false);
              }}
              className="hover:bg-raised-2 min-h-11 cursor-pointer rounded-lg px-3 text-left text-sm underline underline-offset-4"
            >
              Forget {remembered}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';

const CARET = (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="size-4 shrink-0 fill-none stroke-current"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What the closed box says: "Any genre", "Action", "Action, Comedy" or "Action +2". */
export function checkListLabel(selected: readonly string[], anyLabel: string): string {
  if (selected.length === 0) return anyLabel;
  if (selected.length <= 2) return selected.join(', ');
  return `${selected[0] ?? ''} +${selected.length - 1}`;
}

/**
 * A themed multi-select for a long list (the genres): a button that opens a menu with a "Find"
 * box, a tick box per name, and a footer that says how many are ticked. It stays open while you
 * tick. Same look as {@link ListboxSelect}, which is the single-choice sibling.
 *
 * ARIA: the button (`aria-expanded`, `aria-controls`) opens a panel whose search box is a combobox
 * for a multi-selectable listbox; the highlighted option is announced through
 * `aria-activedescendant`, so focus stays in the box while the arrows move. Each option is
 * `aria-selected` when ticked.
 *
 * Keys (in the box): Down / Up move; Space or Enter tick (Space types a space while there is
 * text, so "slice of life" can be searched); typing filters; Escape closes and returns to the
 * button; Tab closes. On the button: Down / Up / Enter / Space open it, and typing opens it
 * already filtered.
 *
 * At most `max` names can be ticked; the next one is refused with a short message.
 */
export function CheckListSelect({
  label,
  options,
  value,
  onChange,
  anyLabel,
  findLabel = 'Find a genre',
  noun = 'genres',
  max = 5,
  disabled = false,
}: {
  label: string;
  options: readonly string[];
  /** The ticked names, in the order they were ticked. */
  value: readonly string[];
  onChange: (value: string[]) => void;
  anyLabel: string;
  findLabel?: string;
  /** Plural, for the messages ("You can pick up to 5 genres"). */
  noun?: string;
  max?: number;
  disabled?: boolean;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const valueId = `${id}-value`;
  const panelId = `${id}-panel`;
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const finder = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  // Names that are ticked but not in the list (it may still be loading) are offered too, so they
  // can be un-ticked.
  const all = useMemo(
    () => [
      ...value.filter((name) => !options.some((option) => sameName(option, name))),
      ...options,
    ],
    [options, value],
  );
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle === '' ? all : all.filter((name) => name.toLowerCase().includes(needle));
  }, [all, query]);
  const isOn = (name: string) => value.some((picked) => sameName(picked, name));
  const last = shown.length - 1;

  const close = (returnFocus: boolean) => {
    setOpen(false);
    setQuery('');
    setNotice(null);
    if (returnFocus) button.current?.focus();
  };

  const openMenu = (text = '') => {
    const first = all.findIndex((name) => isOn(name));
    setQuery(text);
    setNotice(null);
    setActive(text === '' ? Math.max(0, first) : 0);
    setOpen(true);
  };

  // Opening moves the keyboard into the find box.
  useEffect(() => {
    if (open) finder.current?.focus();
  }, [open]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
      setQuery('');
      setNotice(null);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
        setNotice(null);
      }
    };
    document.addEventListener('mousedown', away);
    return () => {
      document.removeEventListener('mousedown', away);
    };
  }, [open]);

  // Keep the highlighted name in view when the list scrolls.
  useEffect(() => {
    if (!open) return;
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  const toggle = (name: string) => {
    if (isOn(name)) {
      setNotice(null);
      onChange(value.filter((picked) => !sameName(picked, name)));
    } else if (value.length >= max) {
      setNotice(`You can pick up to ${max} ${noun}. Untick one to add another.`);
    } else {
      setNotice(null);
      onChange([...value, name]);
    }
  };

  const onFinderKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive(Math.min(active + 1, Math.max(last, 0)));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActive(Math.max(active - 1, 0));
        break;
      case 'Enter':
        // Never submits the search form this menu sits in.
        event.preventDefault();
        if (shown[active] !== undefined) toggle(shown[active]);
        break;
      case ' ':
        if (query === '') {
          event.preventDefault();
          if (shown[active] !== undefined) toggle(shown[active]);
        }
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case 'Tab':
        // Back to the button first, so Tab carries on from there and the menu does not stay open
        // behind the next field.
        close(true);
        break;
      default:
    }
  };

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu();
    } else if (event.key.length === 1 && event.key !== ' ') {
      event.preventDefault();
      openMenu(event.key);
    }
  };

  const text = checkListLabel(value, anyLabel);

  return (
    <div
      ref={root}
      className="relative grid content-start gap-1.5 max-[879px]:static"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (open && next instanceof Node && !event.currentTarget.contains(next)) close(false);
      }}
    >
      <span id={labelId} className="text-sm font-medium">
        {label}
      </span>
      <button
        ref={button}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-labelledby={`${labelId} ${valueId}`}
        disabled={disabled}
        onClick={() => {
          if (open) close(false);
          else openMenu();
        }}
        onKeyDown={onButtonKeyDown}
        className={`bg-raised text-ink hover:border-ink ui-field flex h-11 w-full min-w-32 cursor-pointer items-center justify-between gap-3 rounded-md border px-3 text-left text-base disabled:opacity-60 min-[560px]:min-w-40 ${
          value.length > 0 ? 'border-ink' : 'border-rule'
        }`}
      >
        <span id={valueId} className="truncate">
          {text}
        </span>
        {CARET}
      </button>
      {open && (
        <div
          id={panelId}
          // The mouse must not pull the keyboard out of the find box (the box itself is exempt, so
          // its caret still works).
          onMouseDown={(event) => {
            if (event.target !== finder.current) event.preventDefault();
          }}
          className="ui-pop bg-raised text-ink border-rule absolute top-full z-30 max-[879px]:z-[60] mt-2 grid gap-2 rounded-xl border p-2 shadow-xl max-[879px]:inset-x-0 min-[880px]:left-0 min-[880px]:w-72"
        >
          <input
            ref={finder}
            type="text"
            role="combobox"
            aria-label={findLabel}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={shown[active] === undefined ? undefined : optionId(active)}
            placeholder={findLabel}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onFinderKeyDown}
            className="border-rule bg-paper text-ink placeholder:text-mute h-10 w-full rounded-md border px-3 text-base"
          />
          {/* Always there, so the find box always controls a list; with no match it holds one
              line that cannot be ticked. */}
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-multiselectable="true"
            aria-labelledby={labelId}
            className="grid max-h-[min(18rem,34dvh)] max-[879px]:max-h-[min(15rem,28dvh)] list-none gap-0.5 overflow-y-auto p-0"
          >
            {shown.length === 0 && (
              <li
                role="option"
                aria-disabled="true"
                aria-selected="false"
                className="text-mute px-3 py-2 text-sm"
              >
                No {noun.replace(/s$/, '')} matches “{query.trim()}”.
              </li>
            )}
            {shown.map((name, index) => {
              const on = isOn(name);
              return (
                <li
                  key={name}
                  id={optionId(index)}
                  role="option"
                  aria-selected={on}
                  onClick={() => {
                    setActive(index);
                    toggle(name);
                  }}
                  onMouseMove={() => {
                    if (index !== active) setActive(index);
                  }}
                  className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ${
                    index === active ? 'bg-raised-2' : ''
                  } ${on ? 'font-bold' : 'font-medium'}`}
                >
                  <span
                    aria-hidden="true"
                    className={`grid size-5 shrink-0 place-items-center rounded-[5px] border-2 ${
                      on ? 'bg-accent border-accent text-on-accent' : 'border-mute'
                    }`}
                  >
                    {on && (
                      <svg
                        viewBox="0 0 24 24"
                        className="size-3.5 fill-none stroke-current"
                        strokeWidth="3.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m5 12.5 4.5 4.5L19 7.5" />
                      </svg>
                    )}
                  </span>
                  {name}
                </li>
              );
            })}
          </ul>
          <div className="border-rule text-mute flex items-center justify-between gap-3 border-t-[1.5px] px-1 pt-2 text-sm">
            <span aria-live="polite">
              <b className="text-ink font-bold">{value.length}</b> selected · all must match
            </span>
            <span className="flex items-center gap-3">
              <button
                type="button"
                disabled={value.length === 0}
                onClick={() => {
                  setNotice(null);
                  onChange([]);
                  finder.current?.focus();
                }}
                className="text-ink min-h-11 px-1 underline underline-offset-4 disabled:no-underline disabled:opacity-50"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => {
                  close(true);
                }}
                className="bg-accent text-on-accent min-h-11 rounded-md px-4 font-bold min-[880px]:hidden"
              >
                Done
              </button>
            </span>
          </div>
          {notice !== null && (
            <p role="status" className="text-ink bg-raised-2 rounded-md px-3 py-2 text-sm">
              {notice}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

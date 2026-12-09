import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

interface Option {
  readonly value: string;
  readonly label: string;
}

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
const CHECK = (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="size-4 shrink-0 fill-none stroke-current"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

/** How long typing a letter or a number keeps building the same search ("1" then "0" = "10"). */
const TYPE_AHEAD_MS = 600;

/**
 * A themed replacement for a native select, for the places where the browser's own white list
 * clashes with the dark theme. Same contract as a select (a label, a value, a change), built to
 * the ARIA "select-only combobox" pattern: the button is the combobox, the list pops open below it
 * in the same look as the Watch menu, and focus never leaves the button (the highlighted option is
 * announced through aria-activedescendant).
 *
 * Keys: Down / Up / Enter / Space open it; Down / Up / Home / End move; Enter or Space picks;
 * Escape closes and keeps the value; Tab closes; typing jumps to the option that starts with it.
 */
export function ListboxSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef<{ text: string; timer: ReturnType<typeof setTimeout> | undefined }>({
    text: '',
    timer: undefined,
  });
  const selected = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(selected);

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

  // Keep the highlighted option in view when the list scrolls (a phone shows part of it).
  useEffect(() => {
    if (!open) return;
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  useEffect(
    () => () => {
      clearTimeout(typed.current.timer);
    },
    [],
  );

  const show = (index: number) => {
    setActive(index);
    setOpen(true);
  };
  const pick = (index: number) => {
    typed.current.text = '';
    const option = options[index];
    setOpen(false);
    if (option !== undefined && option.value !== value) onChange(option.value);
  };
  const last = options.length - 1;

  const typeAhead = (character: string) => {
    clearTimeout(typed.current.timer);
    typed.current.text += character.toLowerCase();
    typed.current.timer = setTimeout(() => {
      typed.current.text = '';
    }, TYPE_AHEAD_MS);
    const found = options.findIndex((option) =>
      option.label.toLowerCase().startsWith(typed.current.text),
    );
    if (found >= 0) show(found);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault();
        show(selected);
      } else if (key === 'Home' || key === 'End') {
        event.preventDefault();
        show(key === 'Home' ? 0 : last);
      } else if (key.length === 1) {
        event.preventDefault();
        typeAhead(key);
      }
      return;
    }
    switch (key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive(Math.min(active + 1, last));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActive(Math.max(active - 1, 0));
        break;
      case 'Home':
        event.preventDefault();
        setActive(0);
        break;
      case 'End':
        event.preventDefault();
        setActive(last);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        pick(active);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        if (key.length === 1) {
          event.preventDefault();
          typeAhead(key);
        }
    }
  };

  return (
    <div ref={root} className="relative grid content-start gap-1.5">
      <span id={labelId} className="text-sm font-medium">
        {label}
      </span>
      <button
        ref={button}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={labelId}
        aria-activedescendant={open ? optionId(active) : undefined}
        disabled={disabled}
        onClick={() => {
          if (open) setOpen(false);
          else show(selected);
        }}
        onKeyDown={onKeyDown}
        className="border-rule bg-raised text-ink hover:border-ink ui-field flex h-11 w-full min-w-32 min-[560px]:min-w-40 cursor-pointer items-center justify-between gap-3 rounded-md border px-3 text-left text-base disabled:opacity-60"
      >
        <span>{options[selected]?.label ?? ''}</span>
        {CARET}
      </button>
      {open && (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-labelledby={labelId}
          // The mouse must not pull focus off the button, or its keys would stop working.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          className="ui-pop bg-raised text-ink border-rule absolute top-full left-0 z-30 mt-2 grid max-h-[min(22rem,60dvh)] min-w-full list-none gap-0.5 overflow-y-auto rounded-xl border p-2 shadow-xl"
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={optionId(index)}
              role="option"
              aria-selected={index === selected}
              onClick={() => {
                pick(index);
                button.current?.focus();
              }}
              onMouseMove={() => {
                if (index !== active) setActive(index);
              }}
              className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2.5 whitespace-nowrap ${
                index === active ? 'bg-raised-2' : ''
              } ${index === selected ? 'font-bold' : 'font-medium'}`}
            >
              {option.label}
              {index === selected && CHECK}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

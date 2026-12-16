import { useId, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';

/** Form controls (doc 08 §3): hairline borders, soft corners, the mint accent for the primary action. */

interface FieldProps extends Omit<ComponentPropsWithoutRef<'input'>, 'id'> {
  readonly label: string;
  /** Plain-language problem with this field; also read out by assistive technology. */
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
}

export function Field({ label, error, hint, ...input }: FieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const isPassword = input.type === 'password';
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint === undefined ? null : hintId, error === undefined ? null : errorId]
    .filter((value): value is string => value !== null)
    .join(' ');
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          {...input}
          type={isPassword && shown ? 'text' : input.type}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          className={`ui-field border-rule bg-raised text-ink h-11 w-full rounded-md border px-3 text-base aria-[invalid=true]:border-danger ${isPassword ? 'pr-16' : ''}`}
        />
        {isPassword && (
          <button
            type="button"
            className="text-mute hover:text-ink absolute inset-y-0 right-0 min-w-14 cursor-pointer rounded-r-md px-3 text-sm font-medium"
            aria-pressed={shown}
            aria-label={shown ? 'Hide password' : 'Show password'}
            onClick={() => {
              setShown((value) => !value);
            }}
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {hint !== undefined && (
        <p id={hintId} className="text-mute text-sm">
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p id={errorId} className="text-danger text-sm font-medium">
          {error}
        </p>
      )}
    </div>
  );
}

interface SearchFieldProps extends Omit<ComponentPropsWithoutRef<'input'>, 'id' | 'type'> {
  readonly label: string;
  /** Called by the one clear button (shown while the box has text); the box is refocused after. */
  readonly onClear: () => void;
}

/**
 * A search box with exactly one way to clear it: our own "Clear search" button inside the field.
 * The browser's own cancel icon is hidden in index.css (it is not keyboard reachable and looks
 * different in every browser), so light, dark and phone all show the same single control.
 */
export function SearchField({ label, onClear, value, ...input }: SearchFieldProps) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  const filled = typeof value === 'string' ? value !== '' : false;
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          ref={box}
          {...input}
          type="search"
          value={value}
          className="ui-field border-rule bg-raised text-ink h-11 w-full rounded-md border pr-12 pl-3 text-base"
        />
        {filled && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              onClear();
              box.current?.focus();
            }}
            className="text-mute hover:text-ink hover:bg-raised-2 absolute top-0 right-0 grid size-11 cursor-pointer place-items-center rounded-md"
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="size-4 fill-none stroke-current"
              strokeWidth="2.4"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * One button language, three tiers and one radius: `primary` is a filled accent pill, `outline`
 * (the default) is the secondary pill, and `link` is the tertiary text link (`danger` is the same
 * link for destructive actions). Pills are 44px tall; a text link keeps its line height, so it can
 * sit in a sentence, and reaches 44px with an invisible hit area.
 */
const PILL =
  'inline-flex h-11 items-center justify-center gap-2 rounded-full border-[1.5px] px-5 text-base';
const TEXT_LINK =
  "relative inline-flex min-h-6 items-center text-base font-medium underline underline-offset-4 after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-['']";
const BUTTON_STYLES = {
  primary: `${PILL} border-transparent bg-accent text-on-accent font-bold`,
  outline: `${PILL} border-rule text-ink font-medium hover:border-ink`,
  link: TEXT_LINK,
  danger: `${TEXT_LINK} text-danger`,
};

interface ButtonProps extends ComponentPropsWithoutRef<'button'> {
  readonly variant?: keyof typeof BUTTON_STYLES;
  readonly busy?: boolean;
}

export function Button({
  variant = 'outline',
  busy = false,
  children,
  disabled,
  onClick,
  className,
  ...rest
}: ButtonProps) {
  const style = BUTTON_STYLES[variant];
  const base = 'ui-btn disabled:opacity-60 cursor-pointer';
  return (
    <button
      {...rest}
      // A busy button stays focusable (a `disabled` one drops keyboard focus mid-action); it just
      // ignores clicks until the work is done.
      disabled={disabled === true}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? undefined : onClick}
      className={`${base} ${style} ${className ?? ''}`}
    >
      {children}
    </button>
  );
}

/** A status message that is announced when it appears (`polite`) or interrupts (`alert`). */
export function Notice({
  tone = 'info',
  children,
  focusRef,
}: {
  tone?: 'info' | 'error' | 'success';
  children: ReactNode;
  focusRef?: React.Ref<HTMLDivElement>;
}) {
  const role = tone === 'error' ? 'alert' : 'status';
  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      role={role}
      className={`rounded-md border px-4 py-3 text-sm ${
        tone === 'error' ? 'border-danger text-ink' : 'border-rule text-ink'
      }`}
    >
      {children}
    </div>
  );
}

interface SelectProps extends Omit<ComponentPropsWithoutRef<'select'>, 'id'> {
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  /** The option meaning "no filter", shown first with an empty value. */
  readonly anyLabel: string;
}

/**
 * A native select with a visible label (keyboard, screen-reader and phone pickers for free),
 * drawn like {@link ListboxSelect}: same border, radius, caret and hover.
 */
export function Select({ label, options, anyLabel, ...select }: SelectProps) {
  const id = useId();
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          {...select}
          className="ui-field border-rule bg-raised text-ink hover:border-ink h-11 w-full min-w-32 cursor-pointer appearance-none rounded-md border pr-9 pl-3 text-base disabled:opacity-60 min-[560px]:min-w-40"
        >
          {anyLabel !== '' && <option value="">{anyLabel}</option>}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {/* The same caret as the themed ListboxSelect, so the two kinds of list look alike. */}
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 fill-none stroke-current"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </div>
    </div>
  );
}

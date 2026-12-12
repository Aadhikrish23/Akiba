import { useEffect, useState } from 'react';
import type { ClipboardEvent, FormEvent, KeyboardEvent, RefObject } from 'react';

export const MAX_LENGTH = 1000;

/** One prompt line: a chevron, the text, Enter to send. */
export function PromptInput({
  value,
  onChange,
  onSend,
  busy,
  inputRef,
  inputId,
  suggestion,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  inputId: string;
  /** A question to show in the empty box as a hint (the Ask button from Home or Shelf). */
  suggestion?: string;
}) {
  const [shortened, setShortened] = useState(false);

  // Grow with the text, up to a cap, then scroll. One measurement per frame at most, so a burst of
  // keystrokes or a long paste does not force a layout each time.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el === null) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [value, inputRef]);

  useEffect(() => {
    if (value.length < MAX_LENGTH) setShortened(false);
  }, [value]);

  // The box cuts text at the limit without a word: a paste that is cut says so.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const pasted = event.clipboardData.getData('text');
    const kept = el.value.length - (el.selectionEnd - el.selectionStart);
    setShortened(kept + pasted.length > MAX_LENGTH);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSend();
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends, Shift+Enter is a new line. Composition (Japanese input) must not send.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onSend();
    }
  };

  return (
    <form
      onSubmit={submit}
      className="border-rule bg-raised/40 scroll-mb-28 border-t px-4 pt-3 pb-4 sm:px-5"
    >
      <label htmlFor={inputId} className="sr-only">
        Message
      </label>
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="text-accent text-xl leading-[38px] font-extrabold">
          ›
        </span>
        <textarea
          ref={inputRef}
          id={inputId}
          value={value}
          rows={1}
          maxLength={MAX_LENGTH}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onPaste={onPaste}
          onKeyDown={onKey}
          aria-busy={busy}
          aria-describedby={`${inputId}-hint`}
          placeholder={busy ? 'Working on it…' : (suggestion ?? 'Type a message…')}
          className="text-ink placeholder:text-mute max-h-[150px] min-h-[38px] min-w-0 flex-1 resize-none bg-transparent py-[7px] text-base"
        />
        <button
          type="submit"
          aria-label="Send"
          disabled={busy || value.trim() === ''}
          className="ui-btn bg-accent text-on-accent mt-0.5 inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full font-bold disabled:bg-raised-2 disabled:text-mute disabled:border-rule disabled:cursor-not-allowed border border-transparent"
        >
          <span aria-hidden="true">↵</span>
        </button>
      </div>
      <p role="status" className="text-mute pl-7 text-xs">
        {shortened ? 'Message shortened to 1000 characters' : ''}
      </p>
      <p id={`${inputId}-hint`} className="text-mute mt-1 pl-7 text-xs">
        <span className="sr-only">Enter sends, Shift+Enter starts a new line. </span>
        {value.length >= MAX_LENGTH * 0.8 && (
          <span aria-live="polite">
            {value.length}/{MAX_LENGTH}
          </span>
        )}
      </p>
    </form>
  );
}

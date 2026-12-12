import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/** Pixels of vertical drag per step. */
const STEP_PX = 14;
/** How long after the last change a dragged, scrolled or arrowed value is saved. */
const SETTLE_MS = 450;

/**
 * A number you change where it stands: drag it up or down, scroll over it, use the arrow keys, or
 * tap it (Enter, or start typing) to type a new value in place. One save per gesture, sent after a
 * short pause. `null` shows as `empty` and, where allowed, is what clearing the typed box means.
 */
export function NumberDial({
  value,
  label,
  min = 0,
  max,
  empty = '?',
  allowEmpty = false,
  disabled = false,
  onCommit,
}: {
  value: number | null;
  label: string;
  min?: number;
  max?: number | undefined;
  empty?: string;
  allowEmpty?: boolean;
  disabled?: boolean;
  onCommit: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState<number | null>(value);
  const [typing, setTyping] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [flash, setFlash] = useState(0);
  const node = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const press = useRef<{ x: number; y: number; base: number; moved: boolean } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** Set once Enter, Escape or leaving the box has handled it, so a late blur cannot save twice. */
  const closing = useRef(false);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  // A new value from outside (the +1, a save that came back) wins unless a change is pending.
  useEffect(() => {
    if (timer.current === undefined && press.current === null) setDraft(value);
  }, [value]);

  useEffect(
    () => () => {
      if (timer.current !== undefined) {
        clearTimeout(timer.current);
        commitRef.current(draftRef.current);
      }
    },
    [],
  );

  const clamp = (n: number) => Math.max(min, max === undefined ? n : Math.min(max, n));

  const settle = (next: number | null, now = false) => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    const send = () => {
      timer.current = undefined;
      if (next !== value) commitRef.current(next);
    };
    if (now) send();
    else timer.current = setTimeout(send, SETTLE_MS);
  };

  const change = (next: number, now = false) => {
    const clamped = clamp(Math.round(next));
    if (clamped === draftRef.current && !now) return;
    setDraft(clamped);
    setFlash((n) => n + 1);
    settle(clamped, now);
  };

  // Wheel needs a non-passive listener to keep the page from scrolling while the number turns.
  useEffect(() => {
    const el = node.current;
    if (el === null || disabled) return;
    const onWheel = (event: WheelEvent) => {
      if (typing !== null || event.deltaY === 0) return;
      event.preventDefault();
      change((draftRef.current ?? min) + (event.deltaY < 0 ? 1 : -1));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  });

  useEffect(() => {
    if (typing === null) return;
    const el = input.current;
    if (el === null) return;
    el.focus();
    if (el.value.length === 1 && typing.length === 1 && /\d/.test(typing)) {
      el.setSelectionRange(1, 1);
    } else el.select();
    // Only when the box opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typing === null]);

  const startTyping = (first?: string) => {
    if (disabled) return;
    closing.current = false;
    setTyping(first ?? (draftRef.current === null ? '' : String(draftRef.current)));
  };

  const finishTyping = (save: boolean) => {
    if (typing === null || closing.current) return;
    closing.current = true;
    const text = typing.trim();
    setTyping(null);
    if (save) {
      if (text === '' || text === empty) {
        if (allowEmpty) {
          setDraft(null);
          settle(null, true);
        }
      } else {
        const n = Number(text.replace(/\D/g, ''));
        // Past the top it is not clamped: the owner says why it cannot be that number.
        if (max !== undefined && n > max) commitRef.current(n);
        else if (Number.isFinite(n)) change(n, true);
      }
    }
    requestAnimationFrame(() => node.current?.focus());
  };

  const onPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    if (disabled || typing !== null || event.button !== 0) return;
    press.current = {
      x: event.clientX,
      y: event.clientY,
      base: draftRef.current ?? min,
      moved: false,
    };
    // Keep the drag going when the pointer leaves the number (absent where there is no layout).
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setLive(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    const p = press.current;
    if (p === null) return;
    // Up or right raises it, down or left lowers it: whichever way the pointer travels furthest.
    const dx = event.clientX - p.x;
    const dy = p.y - event.clientY;
    const steps = Math.round((Math.abs(dx) > Math.abs(dy) ? dx : dy) / STEP_PX);
    if (steps !== 0) p.moved = true;
    if (p.moved) change(p.base + steps);
  };
  const onPointerUp = () => {
    const p = press.current;
    press.current = null;
    setLive(false);
    if (p === null) return;
    if (!p.moved) startTyping();
    else if (timer.current !== undefined) settle(draftRef.current, true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (disabled || typing !== null) return;
    const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      change((draftRef.current ?? min) + step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      change(min);
    } else if (event.key === 'End' && max !== undefined) {
      event.preventDefault();
      change(max);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      startTyping();
    } else if (/^\d$/.test(event.key)) {
      event.preventDefault();
      startTyping(event.key);
    }
  };

  const shown = draft === null ? empty : String(draft);
  return (
    <span
      ref={node}
      role="spinbutton"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuenow={draft ?? undefined}
      aria-valuetext={draft === null ? 'unknown' : String(draft)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-disabled={disabled || undefined}
      data-no-drag=""
      data-live={live || undefined}
      data-typing={typing !== null || undefined}
      className="dial"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    >
      {typing === null ? (
        <span key={flash} className={flash > 0 ? 'dial__value dial__value--flash' : 'dial__value'}>
          {shown}
        </span>
      ) : (
        <input
          ref={input}
          className="dial__input"
          inputMode="numeric"
          aria-label={label}
          placeholder={allowEmpty ? empty : undefined}
          value={typing}
          size={Math.max(2, typing.length + 1)}
          onChange={(event) => {
            setTyping(event.target.value.replace(/[^\d?]/g, '').slice(0, 5));
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              finishTyping(true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              finishTyping(false);
            }
          }}
          onBlur={() => {
            finishTyping(true);
          }}
        />
      )}
    </span>
  );
}

import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';

/**
 * "Your rating" as one slider from 0 to 10, where 0 is "Not rated". The number follows the thumb;
 * it is saved when the thumb is let go (each step on the keyboard), not on every pixel of a drag.
 */
export function RatingControl({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  const slider = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value ?? 0;

  useEffect(() => {
    setDraft(null);
  }, [value]);

  // React's onChange fires while dragging; the browser's own "change" fires on release.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  useEffect(() => {
    const node = slider.current;
    const commit = () => {
      const next = Number(node?.value) || null;
      if (next !== latest.current.value) latest.current.onChange(next);
    };
    node?.addEventListener('change', commit);
    return () => {
      node?.removeEventListener('change', commit);
    };
  }, []);

  return (
    <div className="rating">
      <div className="rating__head">
        <label htmlFor={id} className="rating__label">
          Your rating
        </label>
        <span className="rating__value" data-empty={shown === 0 ? 'true' : undefined}>
          {shown === 0 ? 'Not rated' : `${shown} / 10`}
        </span>
      </div>
      <input
        ref={slider}
        id={id}
        type="range"
        min={0}
        max={10}
        step={1}
        value={shown}
        aria-valuetext={shown === 0 ? 'Not rated' : `${shown} out of 10`}
        className="rating__slider"
        style={{ '--fill': `${shown * 10}%` } as CSSProperties}
        onChange={(event) => {
          setDraft(Number(event.target.value));
        }}
      />
    </div>
  );
}

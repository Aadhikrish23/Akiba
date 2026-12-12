import { useEffect, useRef, useState } from 'react';

/** How long to wait before asking for a cover again after it failed to load. */
const RETRY_MS = 1500;

/**
 * A cover that may fail to load (rate limit, flaky network): it asks once more after a short
 * pause, then gives up so the caller can show its stand-in. `attempt` goes on the image as its
 * `key`, so the second ask is a fresh request rather than the failed one.
 */
export function useCover(url: string | null): {
  readonly failed: boolean;
  readonly attempt: number;
  readonly onError: () => void;
} {
  const [state, setState] = useState({ url, attempt: 0, failed: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A different cover starts over.
  if (state.url !== url) setState({ url, attempt: 0, failed: false });
  useEffect(() => () => clearTimeout(timer.current), []);
  const onError = () => {
    if (state.attempt >= 1) {
      setState((current) => ({ ...current, failed: true }));
      return;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setState((current) => ({ ...current, attempt: current.attempt + 1 }));
    }, RETRY_MS);
  };
  return { failed: url === null || state.failed, attempt: state.attempt, onError };
}

/** Marks a cover as shown, so CSS can fade it in over its stand-in tile (`data-loaded`). */
export function revealCover(event: { currentTarget: HTMLImageElement }): void {
  event.currentTarget.dataset['loaded'] = '';
}
/** A cover that was already cached has loaded before React could listen: show it at once. */
export function settleCover(img: HTMLImageElement | null): void {
  if (img?.complete === true && img.naturalWidth > 0) img.dataset['loaded'] = '';
}

/** Up to two capital letters from a name, for the smallest stand-in tiles. */
export function initialsOf(name: string): string {
  const words = name.split(/[\s:·-]+/).filter((word) => word !== '');
  return words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toUpperCase();
}

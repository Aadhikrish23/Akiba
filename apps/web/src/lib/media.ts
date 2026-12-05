import { useSyncExternalStore } from 'react';

/**
 * Whether a CSS media query matches right now, and re-renders when that changes. False where the
 * browser has no `matchMedia` (the test environment), so desktop behaviour is the default there.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => {
        list.removeEventListener('change', notify);
      };
    },
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    () => false,
  );
}

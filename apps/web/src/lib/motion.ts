import { useEffect, useRef } from 'react';

/** Small motion helpers. Everything here does nothing when motion is reduced or unsupported. */

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

export const reducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Rolls a number into place when it changes (up when it grew, down when it shrank). */
export function useRoll<T extends HTMLElement>(value: number | null) {
  const ref = useRef<T>(null);
  const before = useRef(value);
  useEffect(() => {
    const was = before.current;
    before.current = value;
    const el = ref.current;
    if (el === null || was === null || value === null || was === value) return;
    if (reducedMotion() || typeof el.animate !== 'function') return;
    const from = value > was ? '60%' : '-60%';
    el.animate(
      [
        { transform: `translateY(${from})`, opacity: 0 },
        { transform: 'translateY(0)', opacity: 1 },
      ],
      { duration: 260, easing: EASE },
    );
  }, [value]);
  return ref;
}

/**
 * Something was added to the library: a dot flies from the button to the Library tab, which then
 * pulses, so the change is not a silent one in a corner the user is not looking at.
 */
export function flyToLibrary(source: Element | null): void {
  const target = document.querySelector<HTMLElement>('nav a[href="/library"]');
  if (target === null || typeof target.animate !== 'function' || reducedMotion()) return;
  const pulse = () => {
    target.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.22)' }, { transform: 'scale(1)' }],
      { duration: 420, easing: EASE },
    );
  };
  if (source === null || !source.isConnected) {
    pulse();
    return;
  }
  const from = source.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const dot = document.createElement('span');
  dot.className = 'fly-dot';
  dot.setAttribute('aria-hidden', 'true');
  dot.style.left = `${from.left + from.width / 2 - 9}px`;
  dot.style.top = `${from.top + from.height / 2 - 9}px`;
  document.body.append(dot);
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const flight = dot.animate(
    [
      { transform: 'translate(0, 0) scale(1)' },
      { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 60}px) scale(1.2)`, offset: 0.5 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.4)` },
    ],
    { duration: 560, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
  );
  const land = () => {
    dot.remove();
    pulse();
  };
  flight.onfinish = land;
  flight.oncancel = land;
}

/**
 * The stub comes off along the perforation: a copy falls away while the real one, already holding
 * the next number, slides out from under the ticket. Decoration only, so it is skipped under
 * reduced motion and where the browser has no Web Animations.
 */
export function tearStub(stub: HTMLElement): void {
  // Inside the ticket, so the copy keeps every style the real stub has at this size.
  const home = stub.closest<HTMLElement>('.ticket, .hticket');
  if (home === null || reducedMotion() || typeof stub.animate !== 'function') return;
  const box = stub.getBoundingClientRect();
  const base = home.getBoundingClientRect();
  const copy = stub.cloneNode(true) as HTMLElement;
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  copy.querySelectorAll('[data-testid]').forEach((node) => node.removeAttribute('data-testid'));
  copy.classList.add('ticket__torn');
  Object.assign(copy.style, {
    gridArea: 'auto',
    left: `${box.left - base.left}px`,
    top: `${box.top - base.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  home.append(copy);
  // It peels from the perforation and drops a short way straight down, fading out before it can
  // reach anything beside or below the ticket.
  const fall = copy.animate(
    [
      { transform: 'none', opacity: 1 },
      { transform: 'rotate(5deg)', opacity: 1, offset: 0.2 },
      { transform: 'translate(4px, 26px) rotate(9deg)', opacity: 0.85, offset: 0.5 },
      { transform: 'translate(8px, 64px) rotate(13deg)', opacity: 0 },
    ],
    { duration: 620, easing: 'cubic-bezier(0.4, 0, 0.7, 0.4)', fill: 'forwards' },
  );
  fall.onfinish = () => copy.remove();
  fall.oncancel = () => copy.remove();
  // The next stub settles into place where the old one was.
  stub.animate(
    [
      { transform: 'translateY(-10px)', opacity: 0 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: 380, delay: 300, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)', fill: 'backwards' },
  );
}

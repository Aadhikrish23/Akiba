import type { LibraryEntry, LibraryEntryDetail } from '@akiba/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useAuth } from '../auth/AuthContext';
import { makeFeatured, pinsAfter, placeMessage, withRanks } from '../lib/homeBoard';
import { useMediaQuery } from '../lib/media';
import { displayTitle } from '../lib/titles';
import { CinemaBackdrop } from './CinemaBackdrop';
import { HeroTicket } from './HeroTicket';
import { Notice } from './ui';

/** How long after the last change the arrangement is sent: a flurry of taps is one request. */
const SAVE_DELAY_MS = 400;

function MiniTicket({
  entry,
  featured,
  onFeature,
}: {
  entry: LibraryEntry;
  featured: boolean;
  onFeature: () => void;
}) {
  const name = displayTitle(entry.title);
  const total = entry.effectiveTotal ?? entry.episodesAired;
  const fraction = total === null || total === 0 ? 0.35 : Math.min(1, entry.progress / total);
  return (
    <li
      data-board-id={entry.id}
      data-featured={featured ? 'true' : undefined}
      className="mini-wrap"
    >
      <button
        type="button"
        data-mini=""
        className="mini"
        aria-pressed={featured}
        onClick={() => {
          if (!featured) onFeature();
        }}
      >
        <span className="mini__cover" aria-hidden="true">
          {entry.title.coverUrl !== null && (
            <img src={entry.title.coverUrl} alt="" loading="lazy" decoding="async" />
          )}
        </span>
        <span className="mini__body">
          <span className="mini__title">
            {!featured && <span className="sr-only">Make featured: </span>}
            <span className="mini__name">{name}</span>
            {featured && <span className="sr-only">, now showing</span>}
          </span>
          <span className="mini__bar" aria-hidden="true">
            <span style={{ width: `${fraction * 100}%` }} />
          </span>
        </span>
        <span className="mini__count" id={`mini-count-${entry.id}`}>
          <span className="sr-only">, </span>
          {entry.progress}
          <span className="sr-only"> watched</span>
        </span>
      </button>
    </li>
  );
}

/**
 * The mouse wheel scrolls the Now showing rail sideways while the pointer is over it, gliding to
 * where the wheel points rather than jumping. At either end the wheel goes back to scrolling the
 * page, so the rail never traps it. Trackpads that already scroll sideways are left alone.
 */
function useWheelSideways(rail: RefObject<HTMLElement | null>, reduced: boolean): void {
  useEffect(() => {
    const el = rail.current;
    if (el === null) return undefined;
    let target = el.scrollLeft;
    let frame = 0;
    const glide = () => {
      const gap = target - el.scrollLeft;
      if (Math.abs(gap) < 1) {
        el.scrollLeft = target;
        frame = 0;
        return;
      }
      el.scrollLeft += gap * 0.22;
      frame = requestAnimationFrame(glide);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const room = el.scrollWidth - el.clientWidth;
      if (room <= 0) return;
      const step = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY;
      const from = frame === 0 ? el.scrollLeft : target;
      if ((from <= 0 && step < 0) || (from >= room - 1 && step > 0)) return;
      event.preventDefault();
      target = Math.min(room, Math.max(0, from + step * 1.4));
      if (reduced || typeof requestAnimationFrame !== 'function') {
        el.scrollLeft = target;
        return;
      }
      if (frame === 0) frame = requestAnimationFrame(glide);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('wheel', onWheel);
    };
  }, [rail, reduced]);
}

/**
 * Home's "Continue watching": the featured ticket and the small ones on a rail that scrolls
 * sideways. Pressing a small ticket makes it the big one; the new order is shown at once and saved
 * to the account shortly after; if the save fails the tickets go back to where the server had them.
 *
 * Every ticket stays in one flat grid under its entry's key, so a show moving between the big and
 * the small spot keeps its React state (an unsaved +1, an open episode picker).
 */
export function HomeBoard({
  entries,
  greeting,
}: {
  entries: readonly LibraryEntry[];
  /** "Welcome back, Aya": the line above the ticket. */
  greeting: string;
}) {
  const { client } = useAuth();
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [order, setOrder] = useState<LibraryEntry[]>(() => [...entries]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);

  const orderRef = useRef(order);
  orderRef.current = order;
  /** What the server holds, as far as we know: where a failed save puts the tickets back. */
  const confirmed = useRef<LibraryEntry[]>([...entries]);
  const wanted = useRef<{ pins: string[]; board: LibraryEntry[] } | null>(null);
  const saving = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const focusFeatured = useRef(false);
  const grid = useRef<HTMLUListElement>(null);

  const flush = useCallback(async () => {
    if (saving.current) return; // the running save picks the newest request up when it is done
    saving.current = true;
    try {
      while (wanted.current !== null) {
        const { pins, board } = wanted.current;
        wanted.current = null;
        try {
          await client.library.setHomeOrder(pins);
          confirmed.current = board;
        } catch {
          wanted.current = null;
          if (alive.current) {
            setOrder(confirmed.current);
            setError(
              'We could not save that arrangement, so your tickets are back where they were. Try again in a moment.',
            );
          }
        }
      }
    } finally {
      saving.current = false;
    }
  }, [client]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Leaving Home within the delay must not lose the change.
      if (timer.current !== undefined) {
        clearTimeout(timer.current);
        timer.current = undefined;
        void flush();
      }
    };
  }, [flush]);

  // Hiding the page (switching tabs or apps, closing it) must not strand a change that is waiting
  // out its delay: send it now. Best effort, like any request as a page unloads.
  useEffect(() => {
    const sendNow = () => {
      if (timer.current === undefined) return;
      clearTimeout(timer.current);
      timer.current = undefined;
      void flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') sendNow();
    };
    window.addEventListener('pagehide', sendNow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', sendNow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flush]);

  const commit = useCallback(
    (next: LibraryEntry[], announce: string) => {
      const before = orderRef.current;
      const pins = pinsAfter(before, next);
      if (pins.length === 0) return;
      const board = withRanks(next, pins);
      setOrder(board);
      setError(null);
      setMessage(announce);
      wanted.current = { pins, board };
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        void flush();
      }, SAVE_DELAY_MS);
    },
    [flush],
  );

  // After "Make featured" keep the keyboard user's place on that ticket, now first on the rail.
  useEffect(() => {
    if (!focusFeatured.current) return;
    focusFeatured.current = false;
    grid.current?.querySelector<HTMLElement>('[data-featured="true"] [data-mini]')?.focus();
  }, [order]);

  // Where every ticket was on screen just before a rearrangement, so each can glide to its new
  // place instead of jumping (after Make featured).
  const before = useRef<Map<string, DOMRect> | null>(null);
  const snapshot = () => {
    const rects = new Map<string, DOMRect>();
    grid.current?.querySelectorAll<HTMLElement>('[data-board-id]').forEach((node) => {
      rects.set(node.dataset.boardId ?? '', node.getBoundingClientRect());
    });
    before.current = rects;
  };
  useLayoutEffect(() => {
    const rects = before.current;
    before.current = null;
    if (rects === null || reduced) return;
    grid.current?.querySelectorAll<HTMLElement>('[data-board-id]').forEach((node) => {
      const was = rects.get(node.dataset.boardId ?? '');
      if (was === undefined || typeof node.animate !== 'function') return;
      const now = node.getBoundingClientRect();
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      // A ticket that changed size (small <-> featured) just snaps; the rest glide.
      if (Math.abs(was.width - now.width) > 2 || Math.abs(dx) + Math.abs(dy) < 2) return;
      node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      );
    });
  }, [order, reduced]);

  const nameOf = (id: string): string => {
    const found = order.find((entry) => entry.id === id);
    return found === undefined ? 'the ticket' : displayTitle(found.title);
  };

  const featureNow = (id: string) => {
    focusFeatured.current = true;
    snapshot();
    commit(makeFeatured(order, id), `${placeMessage(nameOf(id), 0, order.length)}.`);
  };

  /** A change saved from the big ticket (+1, a typed count, a new episode total) shows on the rail too. */
  const onSaved = useCallback((updated: LibraryEntryDetail) => {
    const merge = (list: LibraryEntry[]) =>
      list.map((entry) =>
        entry.id === updated.id
          ? {
              ...entry,
              progress: updated.progress,
              status: updated.status,
              effectiveTotal: updated.effectiveTotal,
              totalOverridden: updated.totalOverridden,
            }
          : entry,
      );
    confirmed.current = merge(confirmed.current);
    setOrder(merge);
  }, []);

  useWheelSideways(grid, reduced);

  const featured = order[0];
  if (featured === undefined) return null;

  return (
    <div className="cine">
      <section className="cine-hero" aria-labelledby="continue-heading">
        <CinemaBackdrop key={featured.id} title={featured.title} reduced={reduced} />
        <div className="cine-hero__stack">
          <h2 id="continue-heading" className="cine-kicker">
            {greeting} <span aria-hidden="true">·</span> Continue watching
          </h2>
          {/* Keyed by the show: switching shows starts its ticket fresh. */}
          <HeroTicket key={featured.id} entry={featured} onSaved={onSaved} />
          {error !== null && <Notice tone="error">{error}</Notice>}
        </div>
      </section>
      <h3 id="now-showing" className="sr-only">
        Now showing
      </h3>
      <ul ref={grid} className="cine-rail" aria-labelledby="now-showing">
        {order.map((entry, index) => (
          <MiniTicket
            key={entry.id}
            entry={entry}
            featured={index === 0}
            onFeature={() => {
              featureNow(entry.id);
            }}
          />
        ))}
      </ul>
      <p role="status" className="sr-only">
        {message}
      </p>
    </div>
  );
}

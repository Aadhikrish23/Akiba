import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type MouseSensorOptions,
  type TouchSensorOptions,
} from '@dnd-kit/core';
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  type SortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { LibraryEntry } from '@akiba/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { makeFeatured, moveItem, pinsAfter, placeMessage, withRanks } from '../lib/homeBoard';
import { useMediaQuery } from '../lib/media';
import { displayTitle } from '../lib/titles';
import { Ticket } from './Ticket';
import { Notice } from './ui';

/** How long after the last change the arrangement is sent: a flurry of taps is one request. */
const SAVE_DELAY_MS = 400;

const INSTRUCTIONS =
  'To rearrange with the keyboard, press Space or Enter on a ticket’s grip, move it with the arrow keys, then press Space or Enter to drop it, or Escape to cancel. With a mouse, drag the ticket; on a touch screen, hold it for a moment and then drag. Every small ticket also has a Make featured button.';

const GRIP = (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5 fill-current">
    <circle cx="9" cy="6" r="1.8" />
    <circle cx="15" cy="6" r="1.8" />
    <circle cx="9" cy="12" r="1.8" />
    <circle cx="15" cy="12" r="1.8" />
    <circle cx="9" cy="18" r="1.8" />
    <circle cx="15" cy="18" r="1.8" />
  </svg>
);

const STAR = (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="feature-btn__star size-[18px] fill-none stroke-current"
    strokeWidth="2"
    strokeLinejoin="round"
  >
    <path d="m12 2.8 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.6l6.5-.9z" />
  </svg>
);

/** Things inside a ticket that keep their own click: pressing one never starts a drag. */
const OWN_CLICK = 'a, button, input, select, textarea, [role="progressbar"], [data-no-drag]';

/** A press that may start a drag: anywhere on the ticket except its own controls (the grip excepted). */
function startsDrag(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-grip]') !== null) return true;
  return target.closest(OWN_CLICK) === null;
}

/** Drag a ticket by its body with the mouse; links, buttons and the +1 stay clickable. */
class BodyMouseSensor extends MouseSensor {
  static override activators = [
    {
      eventName: 'onMouseDown' as const,
      handler: (
        { nativeEvent: event }: { nativeEvent: globalThis.MouseEvent },
        options: MouseSensorOptions,
      ) => {
        if (event.button !== 0 || !startsDrag(event.target)) return false;
        options.onActivation?.({ event });
        return true;
      },
    },
  ];
}

/** The grip is a drag handle at once (it has touch-action: none); the rest of the ticket needs a hold. */
class GripTouchSensor extends TouchSensor {
  static override activators = [
    {
      eventName: 'onTouchStart' as const,
      handler: (
        { nativeEvent: event }: { nativeEvent: globalThis.TouchEvent },
        options: TouchSensorOptions,
      ) => {
        const { touches } = event;
        if (touches.length > 1) return false;
        if (!(event.target instanceof Element) || event.target.closest('[data-grip]') === null) {
          return false;
        }
        options.onActivation?.({ event });
        return true;
      },
    },
  ];
}

/** A finger held on the ticket for a moment picks it up; a swipe is still a scroll. */
class HoldTouchSensor extends TouchSensor {
  static override activators = [
    {
      eventName: 'onTouchStart' as const,
      handler: (
        { nativeEvent: event }: { nativeEvent: globalThis.TouchEvent },
        options: TouchSensorOptions,
      ) => {
        const { touches } = event;
        if (touches.length > 1) return false;
        if (!(event.target instanceof Element)) return false;
        if (
          event.target.closest('[data-grip]') !== null ||
          event.target.closest(OWN_CLICK) !== null
        ) {
          return false;
        }
        options.onActivation?.({ event });
        return true;
      },
    },
  ];
}

/**
 * The big ticket is a different size from the small ones, so only the small ones shuffle while one
 * is dragged (and only among themselves): the featured spot is a drop target, not a slot that
 * slides. Without scale, so a cell never stretches to the size of the one it replaces.
 */
const sortSmall: SortingStrategy = (args) => {
  if (args.index === 0 || args.activeIndex <= 0 || args.overIndex <= 0) return null;
  const moved = rectSortingStrategy(args);
  return moved === null ? null : { ...moved, scaleX: 1, scaleY: 1 };
};

type DropHint = 'off' | 'ready' | 'over';

function BoardItem({
  entry,
  featured,
  hint,
  targeted,
  reduced,
  onFeature,
}: {
  entry: LibraryEntry;
  featured: boolean;
  hint: DropHint;
  /** A small ticket the featured one is being dragged onto. */
  targeted: boolean;
  reduced: boolean;
  onFeature: () => void;
}) {
  const name = displayTitle(entry.title);
  const sortable = useSortable({
    id: entry.id,
    // Dropping can change a ticket's size (small <-> featured): let it snap rather than animate
    // from the old box.
    animateLayoutChanges: () => false,
    transition: reduced ? null : { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  });
  const { isDragging } = sortable;
  const art = entry.title.bannerUrl ?? entry.title.coverUrl;

  const grip = (
    <button
      type="button"
      ref={sortable.setActivatorNodeRef}
      {...sortable.attributes}
      data-grip=""
      aria-label={`Drag ${name} to rearrange`}
      className="text-mute hover:text-ink inline-grid size-11 shrink-0 cursor-grab touch-none place-items-center rounded-md transition-colors duration-150 select-none active:cursor-grabbing"
    >
      {GRIP}
    </button>
  );
  const controls = (
    <div className="-mt-1 flex items-center gap-2">
      {grip}
      {featured ? (
        <span className="text-mute text-sm font-medium">Featured ticket</span>
      ) : (
        <button
          type="button"
          className="feature-btn ml-auto"
          onClick={onFeature}
          aria-label={`Make featured: ${name}`}
          title="Show this as the big ticket at the top"
        >
          {STAR}
          Make featured
        </button>
      )}
    </div>
  );

  return (
    <div
      ref={sortable.setNodeRef}
      data-board-id={entry.id}
      {...sortable.listeners}
      data-featured={featured ? 'true' : undefined}
      data-dragging={isDragging ? 'true' : undefined}
      className="board-card relative min-w-0"
      style={{
        transform: CSS.Translate.toString(sortable.transform),
        transition: sortable.transition,
        gridColumn: featured ? '1 / -1' : undefined,
        zIndex: isDragging ? 30 : undefined,
      }}
    >
      <div
        className={`board-card__face rounded-md ${
          isDragging ? (reduced ? 'opacity-90' : 'scale-[1.02] -rotate-1 opacity-95') : ''
        } ${targeted ? 'outline-accent outline-2 outline-offset-4' : ''}`}
      >
        <div className={featured ? 'screen' : undefined}>
          {featured && art !== null && <img className="screen__art" src={art} alt="" />}
          <Ticket entry={entry} size={featured ? 'hero' : 'sm'} controls={controls} />
        </div>
      </div>
      {featured && hint !== 'off' && (
        <div
          aria-hidden="true"
          data-testid="feature-drop"
          className={`border-accent text-accent pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-md border-2 border-dashed p-5 text-center text-lg font-bold transition-colors duration-150 ${
            hint === 'over' ? 'bg-raised' : 'bg-paper/95'
          }`}
        >
          Drop here to make it the featured ticket
        </div>
      )}
    </div>
  );
}

/**
 * Home's "Continue watching": the featured ticket and the small ones, in the order the user
 * arranged them. Drag a ticket by its grip (mouse, touch or keyboard), or press Make featured. The
 * new order is shown at once and saved to the account in one request shortly after the last
 * change; if the save fails the tickets go back to where the server last had them.
 *
 * Every ticket stays in one flat grid under its entry's key, so a show moving between the big and
 * the small spot keeps its React state (an unsaved +1, an open episode picker).
 */
export function HomeBoard({ entries }: { entries: readonly LibraryEntry[] }) {
  const { client } = useAuth();
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [order, setOrder] = useState<LibraryEntry[]>(() => [...entries]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ active: string; over: string | null } | null>(null);

  const orderRef = useRef(order);
  orderRef.current = order;
  /** What the server holds, as far as we know: where a failed save puts the tickets back. */
  const confirmed = useRef<LibraryEntry[]>([...entries]);
  const wanted = useRef<{ pins: string[]; board: LibraryEntry[] } | null>(null);
  const saving = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const focusFeatured = useRef(false);
  const grid = useRef<HTMLDivElement>(null);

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

  // After "Make featured" the button is gone (the ticket became the big one): keep the keyboard
  // user's place by moving focus to that ticket's grip.
  useEffect(() => {
    if (!focusFeatured.current) return;
    focusFeatured.current = false;
    grid.current?.querySelector<HTMLElement>('[data-featured="true"] [data-grip]')?.focus();
  }, [order]);

  // Where every ticket was on screen just before a rearrangement, so each can glide to its new
  // place instead of jumping (a drop, or Make featured).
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

  const featuredId = order[0]?.id;
  // Left and right step between the small tickets; the full-width big ticket is reached with up
  // (it would otherwise be the "nearest ticket to the left" of everything).
  const stepKeyboard: KeyboardCoordinateGetter = (event, args) => {
    if (event.code !== 'ArrowLeft' && event.code !== 'ArrowRight') {
      return sortableKeyboardCoordinates(event, args);
    }
    const all = args.context.droppableContainers;
    const small = {
      get: (id: string | number) => all.get(id),
      getEnabled: () => all.getEnabled().filter((container) => container.id !== featuredId),
    } as typeof all;
    return sortableKeyboardCoordinates(event, {
      ...args,
      context: { ...args.context, droppableContainers: small },
    });
  };

  const sensors = useSensors(
    // The whole ticket drags, once the pointer has moved a few pixels (so a click is a click).
    useSensor(BodyMouseSensor, { activationConstraint: { distance: 6 } }),
    // The grip has `touch-action: none`, so a finger that starts on it is a drag, not a scroll.
    useSensor(GripTouchSensor, { activationConstraint: { distance: 6 } }),
    // Anywhere else a finger has to rest for a moment first, so scrolling past the tickets works.
    useSensor(HoldTouchSensor, { activationConstraint: { delay: 280, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: stepKeyboard }),
  );
  const collide: CollisionDetection = useCallback(
    (args) => {
      const small = args.droppableContainers.filter((container) => container.id !== featuredId);
      if (args.pointerCoordinates !== null) {
        const inside = pointerWithin(args);
        // The big ticket is hit only when the pointer is on it; between tickets, the nearest wins.
        if (args.active.id === featuredId) return inside.filter((hit) => hit.id !== featuredId);
        const onFeatured = inside.find((hit) => hit.id === featuredId);
        if (onFeatured !== undefined) return [onFeatured];
        return closestCenter({ ...args, droppableContainers: small });
      }
      // Keyboard: the dragged ticket's box has to reach another one.
      return args.active.id === featuredId
        ? rectIntersection({ ...args, droppableContainers: small })
        : closestCenter(args);
    },
    [featuredId],
  );

  const nameOf = (id: string | number): string => {
    const found = order.find((entry) => entry.id === id);
    return found === undefined ? 'the ticket' : displayTitle(found.title);
  };
  const indexOf = (id: string | number): number => order.findIndex((entry) => entry.id === id);

  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up ${nameOf(active.id)}, position ${indexOf(active.id) + 1} of ${order.length}.`,
    onDragOver: ({ active, over }) => {
      if (over === null || over.id === active.id) return undefined;
      return over.id === featuredId
        ? `${nameOf(active.id)} is over the featured ticket.`
        : `${nameOf(active.id)} is over position ${indexOf(over.id) + 1} of ${order.length}.`;
    },
    // The result is announced by the board's own status line, which the buttons share.
    onDragEnd: () => undefined,
    onDragCancel: ({ active }) => `Cancelled. ${nameOf(active.id)} stays where it was.`,
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    setDrag({ active: String(active.id), over: null });
  };
  const onDragOver = ({ active, over }: DragOverEvent) => {
    setDrag({ active: String(active.id), over: over === null ? null : String(over.id) });
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDrag(null);
    if (over === null || over.id === active.id) return;
    const from = indexOf(active.id);
    const to = indexOf(over.id);
    if (from === -1 || to === -1) return;
    const next = moveItem(order, from, to);
    snapshot();
    const placed = next.findIndex((entry) => entry.id === active.id);
    let text = placeMessage(nameOf(active.id), placed, next.length);
    const newFeatured = next[0];
    if (placed !== 0 && newFeatured !== undefined && newFeatured.id !== featuredId) {
      text += `. ${displayTitle(newFeatured.title)} is now the featured ticket`;
    }
    commit(next, `${text}.`);
  };

  const featureNow = (id: string) => {
    focusFeatured.current = true;
    snapshot();
    commit(makeFeatured(order, id), `${placeMessage(nameOf(id), 0, order.length)}.`);
  };

  const dragging = drag !== null;
  const draggingSmall = drag !== null && drag.active !== featuredId;
  const hint = (id: string): DropHint =>
    id !== featuredId || !draggingSmall ? 'off' : drag.over === featuredId ? 'over' : 'ready';

  return (
    <div className="grid gap-4">
      {error !== null && <Notice tone="error">{error}</Notice>}
      <DndContext
        id="home-board"
        sensors={sensors}
        collisionDetection={collide}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setDrag(null);
        }}
        accessibility={{ announcements, screenReaderInstructions: { draggable: INSTRUCTIONS } }}
      >
        <SortableContext items={order.map((entry) => entry.id)} strategy={sortSmall}>
          <div
            ref={grid}
            className="grid gap-x-6 gap-y-8"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))' }}
            data-arranging={dragging ? 'true' : undefined}
          >
            {/* One flat list of keyed children: a ticket changing spot is moved, not remounted. */}
            {order.flatMap((entry, index) => {
              const item = (
                <BoardItem
                  key={entry.id}
                  entry={entry}
                  featured={index === 0}
                  hint={hint(entry.id)}
                  targeted={
                    drag !== null &&
                    drag.active === featuredId &&
                    drag.over === entry.id &&
                    index > 0
                  }
                  reduced={reduced}
                  onFeature={() => {
                    featureNow(entry.id);
                  }}
                />
              );
              return index === 1
                ? [
                    <h3 key="now-showing" className="h-sub col-span-full">
                      Now showing
                    </h3>,
                    item,
                  ]
                : [item];
            })}
          </div>
        </SortableContext>
      </DndContext>
      <p role="status" className="sr-only">
        {message}
      </p>
    </div>
  );
}

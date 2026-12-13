import type { Recommendation, TitleKind, TitleStatus } from '@akiba/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import { displayTitle } from '../lib/titles';
import { PosterCard } from './PosterCard';
import { Button } from './ui';

type RailState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error' }
  | {
      readonly phase: 'ready';
      readonly items: readonly Recommendation[];
      readonly state: 'ok' | 'not_enough_data';
    };

interface Hidden {
  readonly item: Recommendation;
  /** Where it was in the picks, and where it was on screen, so it can go back and focus can follow. */
  readonly index: number;
  readonly shownIndex: number;
}

/** The Find more filters the picks are narrowed by (every genre must match). */
export interface ForYouFilters {
  readonly format?: TitleKind | undefined;
  readonly status?: TitleStatus | undefined;
  readonly genre?: readonly string[] | undefined;
}

/** How the picks are ordered on screen: the engine's own order (best match), or by a title fact. */
export type ForYouSort = 'best_match' | 'score' | 'start_date';

const SEASON_ORDER: Record<string, number> = { winter: 0, spring: 1, summer: 2, fall: 3 };
const recency = (item: Recommendation): number =>
  (item.title.seasonYear ?? 0) * 4 + (SEASON_ORDER[item.title.season ?? ''] ?? 0);

/** The picks in the order asked for; "best match" keeps the order the server ranked them in. */
export function sortPicks(
  items: readonly Recommendation[],
  sort: ForYouSort,
): readonly Recommendation[] {
  if (sort === 'best_match') return items;
  const rank = (item: Recommendation): number =>
    sort === 'score' ? (item.title.averageScore ?? -1) : recency(item);
  // Array.prototype.sort is stable: ties keep the best-match order.
  return [...items].sort((a, b) => rank(b) - rank(a));
}

/**
 * A reason in short: what it is like (`lead`, shown once per run of cards that share it) and the
 * genres it shares (`tags`, different on most cards). Reasons that do not fit these shapes are
 * shown as written. The full sentence stays for screen readers.
 */
export function shortReason(reason: string): { lead: string; tags: string[] } {
  const sequel = /^Sequel to (.+?), which you (?:rated (\d+)|favourited|finished)\.$/.exec(reason);
  if (sequel) return { lead: `Sequel to ${sequel[1]}`, tags: [] };
  const genres =
    /^Because you (?:rated|favourited|finished) (.+?)(?: \d+)?, same genres: (.+?)\.$/.exec(reason);
  if (genres) return { lead: `Like ${genres[1]}`, tags: (genres[2] ?? '').split(', ') };
  return { lead: reason, tags: [] };
}

/** Wait this long after the last filter change before asking again (each tick is a new request). */
const FILTER_DELAY_MS = 250;

/**
 * "Picked for you" on the Shelf's Find more: picks from the user's own shelf, each with the reason it was picked
 * (FR-AI-001..005). Titles come from the catalog and the reasons from fixed rules; no AI model is
 * involved. "Not interested" removes a pick for good and can be undone.
 */
export function ForYouRail({
  filters = {},
  sort = 'best_match',
  summary,
  onClearFilters,
}: {
  filters?: ForYouFilters;
  sort?: ForYouSort;
  /** The filters in words ("TV · Releasing"), shown under the heading. */
  summary?: string;
  /** Offered when the filters leave nothing. */
  onClearFilters?: () => void;
}) {
  const { client } = useAuth();
  const [state, setState] = useState<RailState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [hidden, setHidden] = useState<Hidden | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const loadedOnce = useRef(false);
  const filtered =
    filters.format !== undefined ||
    filters.status !== undefined ||
    (filters.genre?.length ?? 0) > 0;
  // The filters as one value, so a new array with the same contents does not ask again.
  const filterKey = JSON.stringify([filters.format, filters.status, filters.genre ?? []]);

  useEffect(() => {
    let live = true;
    setState({ phase: 'loading' });
    setHidden(null);
    setProblem(null);
    const { format, status, genre } = filters;
    // The first load is immediate; after that, wait for a burst of ticks to settle.
    const timer = setTimeout(
      () => {
        client.ai
          .recommendations({
            limit: 12,
            ...(format === undefined ? {} : { format }),
            ...(status === undefined ? {} : { status }),
            ...(genre === undefined || genre.length === 0 ? {} : { genre }),
          })
          .then((response) => {
            loadedOnce.current = true;
            if (live)
              setState({ phase: 'ready', items: response.data, state: response.meta.state });
          })
          .catch(() => {
            if (live) setState({ phase: 'error' });
          });
      },
      loadedOnce.current ? FILTER_DELAY_MS : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `filters` is read through `filterKey`, which changes exactly when its contents do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, attempt, filterKey]);

  const shown = useMemo(
    () => (state.phase === 'ready' ? sortPicks(state.items, sort) : []),
    [state, sort],
  );

  // After a card goes away (or comes back) put the keyboard where the card was, so focus is never lost.
  useEffect(() => {
    if (focusIndex === null) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('[data-dismiss]');
    const target = buttons?.[Math.min(focusIndex, (buttons.length || 1) - 1)];
    (target ?? heading.current)?.focus();
    setFocusIndex(null);
  }, [focusIndex, state]);

  const insertAt = useCallback((item: Recommendation, index: number) => {
    setState((current) =>
      current.phase !== 'ready' || current.items.some((i) => i.title.id === item.title.id)
        ? current
        : {
            ...current,
            items: [...current.items.slice(0, index), item, ...current.items.slice(index)],
          },
    );
  }, []);

  const dismiss = (item: Recommendation, shownIndex: number) => {
    setProblem(null);
    const index =
      state.phase === 'ready' ? state.items.findIndex((i) => i.title.id === item.title.id) : 0;
    setHidden({ item, index: Math.max(0, index), shownIndex });
    setState((current) =>
      current.phase === 'ready'
        ? { ...current, items: current.items.filter((i) => i.title.id !== item.title.id) }
        : current,
    );
    setFocusIndex(shownIndex);
    client.ai.dismiss(item.title.id).catch((error: unknown) => {
      // Nothing was saved: put the card back and say so.
      insertAt(item, index);
      setHidden(null);
      setProblem(`Could not save that. ${describeError(error).message}`);
    });
  };

  const undo = () => {
    if (hidden === null) return;
    const { item, index, shownIndex } = hidden;
    setHidden(null);
    insertAt(item, index);
    setFocusIndex(shownIndex);
    client.ai.undismiss(item.title.id).catch((error: unknown) => {
      setState((current) =>
        current.phase === 'ready'
          ? { ...current, items: current.items.filter((i) => i.title.id !== item.title.id) }
          : current,
      );
      setProblem(`Could not undo that. ${describeError(error).message}`);
    });
  };

  return (
    <section aria-labelledby="for-you-heading" className="grid gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2
          id="for-you-heading"
          ref={heading}
          tabIndex={-1}
          className="h-section focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          For you
        </h2>
      </div>
      {summary !== undefined && summary !== '' && <p className="text-mute text-sm">{summary}</p>}

      {state.phase === 'loading' && (
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading picks for you"
          className="grid gap-x-5"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="grid gap-2 motion-safe:animate-pulse" aria-hidden="true">
              <div className="bg-rule/50 aspect-[2/3] rounded-sm" />
              <div className="bg-rule/50 h-4 w-4/5 rounded-sm" />
              <div className="bg-rule/50 h-3 w-full rounded-sm" />
              {/* The reason rows and "Not interested" of a real card, so nothing below jumps. */}
              <div className="h-[132px]" />
            </div>
          ))}
        </div>
      )}

      {state.phase === 'error' && (
        <p role="status" className="text-mute max-w-prose">
          Your picks could not be loaded just now.{' '}
          <Button
            variant="link"
            onClick={() => {
              setAttempt((n) => n + 1);
            }}
          >
            Reload picks
          </Button>
        </p>
      )}

      {state.phase === 'ready' && state.items.length === 0 && (
        <div className="text-mute grid max-w-prose justify-items-start gap-3">
          <p>
            {state.state === 'not_enough_data'
              ? 'Add or rate a few shows, and picks that fit your taste will show up here.'
              : filtered
                ? 'None of your picks match these filters. Loosen one to see more.'
                : 'Nothing new to suggest right now. Picks come back as your shelf grows.'}
          </p>
          {state.state === 'ok' && filtered && onClearFilters !== undefined && (
            <Button onClick={onClearFilters}>Clear filters</Button>
          )}
        </div>
      )}

      {state.phase === 'ready' && state.items.length > 0 && (
        <ul
          ref={list}
          aria-label="Picks for you"
          className="grid list-none gap-x-5 gap-y-8 p-0"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}
        >
          {shown.map((item, index) => {
            const { lead, tags } = shortReason(item.reason);
            const sameLead = index > 0 && shortReason(shown[index - 1]!.reason).lead === lead;
            return (
              <li key={item.title.id} className="foryou__item">
                <PosterCard title={item.title} />
                <p className="sr-only">Why: {item.reason}</p>
                <div className="foryou__why" aria-hidden="true">
                  {tags.length > 0 && (
                    <p className="foryou__tags">
                      {tags.map((tag) => (
                        <span key={tag}>{tag}</span>
                      ))}
                    </p>
                  )}
                  {!sameLead && <p className="foryou__lead">{lead}</p>}
                </div>
                <button
                  type="button"
                  data-dismiss=""
                  aria-label={`Not interested in ${displayTitle(item.title)}`}
                  onClick={() => {
                    dismiss(item, index);
                  }}
                  className="foryou__dismiss"
                >
                  <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className="size-3.5 fill-none stroke-current"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                  >
                    <path d="m7 7 10 10M17 7 7 17" />
                  </svg>
                  Not interested
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {hidden !== null && (
        <p role="status" className="text-sm">
          Hidden “{displayTitle(hidden.item.title)}” from your picks.{' '}
          <Button variant="link" onClick={undo}>
            Undo
          </Button>
        </p>
      )}
      {problem !== null && (
        <p role="alert" className="border-accent rounded-sm border px-4 py-3 text-sm">
          {problem}
        </p>
      )}
    </section>
  );
}

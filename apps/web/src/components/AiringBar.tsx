import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from '../lib/router';
import {
  DAY_NAMES,
  clock,
  startOfDay,
  stateOf,
  todayIn,
  useWeekSchedule,
  type PlacedSlot,
} from '../lib/schedule';
import { reducedMotion } from '../lib/motion';
import { displayTitle } from '../lib/titles';
import { useWheelSideways } from '../lib/wheel';
import { useLogEpisode } from './ScheduleParts';
import { Button, Notice } from './ui';

const DAY = (index: number) => {
  const name = DAY_NAMES[((index % 7) + 7) % 7] ?? '';
  return name.charAt(0) + name.slice(1).toLowerCase();
};

/** The shows side by side in one row that scrolls (the mouse wheel moves it sideways too). */
function AiringRail({ children }: { children: ReactNode }) {
  const rail = useRef<HTMLOListElement>(null);
  useWheelSideways(rail, reducedMotion());
  return (
    <ol ref={rail} className="airbar__list">
      {children}
    </ol>
  );
}

/** A show's count as just saved elsewhere on the page; each save is a new object. */
export interface SavedProgress {
  readonly entryId: string;
  readonly progress: number;
}

/**
 * Home's one line of "what airs for me this week": every episode of your shows this week that you
 * have not watched yet, in airing order. One that has aired and is your next episode has a +1; the
 * full week is the Schedule screen and aired notices live in the Inbox.
 */
export function AiringBar({ saved = null }: { saved?: SavedProgress | null }) {
  const { load, monday, zone, progressOf, setEntryProgress, retry } = useWeekSchedule(0);
  // A count changed elsewhere on Home (the big ticket) is the count here too.
  useEffect(() => {
    if (saved !== null) setEntryProgress(saved.entryId, saved.progress);
  }, [saved, setEntryProgress]);
  const { log, error, announce } = useLogEpisode((slot) => progressOf(slot), setEntryProgress);
  // While it loads its room is kept, so the sections under it do not jump when it arrives.
  if (load.phase === 'loading') return <div className="airbar airbar--wait" aria-hidden="true" />;
  if (load.phase === 'error') {
    return (
      <section className="airbar" aria-labelledby="airbar-heading">
        <h2 id="airbar-heading" className="airbar__h">
          Airing for you this week
        </h2>
        <p role="status" className="airbar__fail">
          {load.message}
        </p>
        <Button onClick={retry}>Try again</Button>
      </section>
    );
  }
  if (load.phase !== 'ready') return null;

  const now = new Date();
  const today = Math.round(
    (startOfDay(todayIn(now, zone), zone).getTime() - startOfDay(monday, zone).getTime()) /
      86_400_000,
  );
  const open = load.slots
    .filter((slot) => slot.episode > progressOf(slot))
    .sort((a, b) => new Date(a.airsAt).getTime() - new Date(b.airsAt).getTime())
    .slice(0, 10);
  if (open.length === 0) return null;

  const when = (slot: PlacedSlot): readonly string[] => {
    if (stateOf(slot, progressOf(slot), now) === 'aired') return ['Aired'];
    return [slot.dayIndex === today ? 'Today' : DAY(slot.dayIndex), clock(slot)];
  };

  return (
    <section className="airbar" aria-labelledby="airbar-heading">
      <div className="airbar__head">
        <h2 id="airbar-heading" className="airbar__h">
          Airing for you this week
        </h2>
        <Link to="/on-air" className="airbar__all">
          On air →
        </Link>
      </div>
      <p role="status" className="sr-only">
        {announce}
      </p>
      <AiringRail>
        {open.map((slot) => {
          const progress = progressOf(slot);
          const state = stateOf(slot, progress, now);
          const next = state === 'aired' && slot.episode === progress + 1;
          const name = displayTitle(slot.title);
          const [day, time] = when(slot);
          return (
            <li
              key={`${slot.entryId}-${slot.episode}`}
              className="airbar__ep"
              data-today={slot.dayIndex === today && state === 'soon' ? 'true' : undefined}
              data-aired={state === 'aired' ? 'true' : undefined}
            >
              {slot.title.coverUrl !== null ? (
                <img src={slot.title.coverUrl} alt="" loading="lazy" />
              ) : (
                <span className="airbar__dot" aria-hidden="true" />
              )}
              <span className="airbar__text">
                <Link to={`/title/${slot.title.id}`} className="airbar__name" title={name}>
                  {name}
                </Link>
              </span>
              {/* The stub reads "Ep 12 · Fri 19:30"; on screen the parts are stacked. */}
              <span className="airbar__stub">
                <small className="airbar__when">
                  <b>Ep {slot.episode}</b>
                  <span className="sr-only"> · </span>
                  <span>{day}</span>
                  {time !== undefined && (
                    <>
                      {' '}
                      <span>{time}</span>
                    </>
                  )}
                </small>
                {next && (
                  <button
                    type="button"
                    className="airbar__plus"
                    aria-label={`+1 episode of ${name}`}
                    title={`Logs episode ${slot.episode}`}
                    onClick={() => void log(slot)}
                  >
                    +1
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </AiringRail>
      {error !== null && (
        <div className="airbar__error">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
    </section>
  );
}

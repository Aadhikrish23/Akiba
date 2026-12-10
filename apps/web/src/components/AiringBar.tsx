import { Link } from 'react-router';
import {
  DAY_NAMES,
  clock,
  startOfDay,
  stateOf,
  todayIn,
  useWeekSchedule,
  type PlacedSlot,
} from '../lib/schedule';
import { displayTitle } from '../lib/titles';
import { useLogEpisode } from './ScheduleParts';
import { Notice } from './ui';

const DAY = (index: number) => {
  const name = DAY_NAMES[((index % 7) + 7) % 7] ?? '';
  return name.charAt(0) + name.slice(1).toLowerCase();
};

/**
 * Home's one line of "what airs for me this week": every episode of your shows this week that you
 * have not watched yet, in airing order. One that has aired and is your next episode has a +1; the
 * full week is the Schedule screen and aired notices live in the Inbox.
 */
export function AiringBar() {
  const { load, monday, zone, progressOf, setEntryProgress } = useWeekSchedule(0);
  const { log, error, announce } = useLogEpisode((slot) => progressOf(slot), setEntryProgress);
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

  const when = (slot: PlacedSlot) => {
    if (stateOf(slot, progressOf(slot), now) === 'aired') return 'Aired';
    return `${slot.dayIndex === today ? 'Today' : DAY(slot.dayIndex)} ${clock(slot)}`;
  };

  return (
    <section className="airbar" aria-labelledby="airbar-heading">
      <h2 id="airbar-heading" className="airbar__h">
        Airing for you this week
      </h2>
      <p role="status" className="sr-only">
        {announce}
      </p>
      <ol className="airbar__list">
        {open.map((slot) => {
          const progress = progressOf(slot);
          const state = stateOf(slot, progress, now);
          const next = state === 'aired' && slot.episode === progress + 1;
          const name = displayTitle(slot.title);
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
              <Link to={`/title/${slot.title.id}`} className="airbar__name">
                {name}
              </Link>
              <small>
                Ep {slot.episode} · {when(slot)}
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
            </li>
          );
        })}
      </ol>
      <span className="airbar__links">
        <Link to="/schedule">Schedule</Link>
        <Link to="/inbox">Inbox →</Link>
      </span>
      {error !== null && (
        <div className="airbar__error">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
    </section>
  );
}

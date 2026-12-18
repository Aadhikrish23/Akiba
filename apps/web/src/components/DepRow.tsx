import { Link } from '../lib/router';
import { clock, stateOf, untilText, type PlacedSlot } from '../lib/schedule';
import { displayTitle } from '../lib/titles';

export const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * One episode as a row of the departures board: broadcast time, cover and title, episode, status
 * (Watched, Aired, the time left, or Upcoming) and a +1 on an aired one. The week board and the
 * month view's day panel both draw their rows with it.
 */
export function DepRow({
  slot,
  progress,
  now,
  onLog,
}: {
  slot: PlacedSlot;
  progress: number;
  now: Date;
  onLog: (slot: PlacedSlot) => void;
}) {
  const state = stateOf(slot, progress, now);
  const name = displayTitle(slot.title);
  const soon = Date.parse(slot.airsAt) - now.getTime() < 86_400_000;
  return (
    <tr className={`dep__row dep__row--${state}`}>
      <td className="dep__time">{clock(slot)}</td>
      <td>
        <div className="dep__show">
          <span className="dep__cover" aria-hidden="true">
            {slot.title.coverUrl !== null && (
              <img src={slot.title.coverUrl} alt="" loading="lazy" />
            )}
          </span>
          <span className="grid">
            <Link to={`/title/${slot.title.id}`} className="dep__name">
              {name}
            </Link>
            <small className="dep__sub">
              <span className="dep__ep-inline">EP {pad(slot.episode)} · </span>
              {slot.entryStatus === 'planned' ? 'Not started' : `You are on ${progress}`}
            </small>
          </span>
        </div>
      </td>
      <td className="dep__ep">EP {pad(slot.episode)}</td>
      <td>
        <span className={`st st--${state}`}>
          {state === 'seen'
            ? 'Watched'
            : state === 'aired'
              ? 'Aired'
              : soon
                ? untilText(slot.airsAt, now)
                : 'Upcoming'}
        </span>
      </td>
      <td className="dep__act">
        {state === 'aired' && (
          <button
            type="button"
            className="dep__plus"
            aria-label={`+1 episode of ${name}`}
            title={`Logs episode ${progress + 1}`}
            onClick={() => {
              onLog(slot);
            }}
          >
            +1
          </button>
        )}
      </td>
    </tr>
  );
}

/** The column heads of the departures table (read aloud when the table has rows, else hidden). */
export function DepHead({ hidden }: { hidden: boolean }) {
  return (
    <thead className={hidden ? 'sr-only' : undefined}>
      <tr>
        <th scope="col">Time</th>
        <th scope="col">Show</th>
        <th scope="col" className="dep__ep">
          Episode
        </th>
        <th scope="col">Status</th>
        <th scope="col">
          <span className="sr-only">Log</span>
        </th>
      </tr>
    </thead>
  );
}

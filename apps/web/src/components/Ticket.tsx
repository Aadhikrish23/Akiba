import type { LibraryEntry } from '@akiba/shared';
import { useRoll } from '../lib/motion';
import { Finished } from './Finished';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useEntryProgress } from '../lib/progress';
import { stockFor } from '../lib/stock';
import { ENTRY_LABEL, displayTitle, metaLine } from '../lib/titles';
import { EpisodeBrief } from './EpisodeBrief';
import { useCountPicker } from './EpisodePicker';
import { countCeiling } from './EntryParts';
import { CoverTick } from './CoverTick';
import { Button, Notice } from './ui';

type TicketStyle = CSSProperties & { '--stock': string; '--p': number };

/**
 * A show you follow, as a ticket (doc 08 §3): cover, title and numeral on the stub, and a +1 that
 * stamps it. The numeral gets heavier as you get further in. Behaviour (optimistic count, the
 * "Mark completed?" prompt at the last episode) is the shared `useEntryProgress`.
 */
export function Ticket({
  entry,
  size,
  controls,
}: {
  entry: LibraryEntry;
  size: 'hero' | 'sm';
  /** A row under the ticket (Home's grip and "Make featured"). */
  controls?: ReactNode;
}) {
  const name = displayTitle(entry.title);
  const track = useEntryProgress(entry);
  const edit = useCountPicker(track, name);
  const total = entry.effectiveTotal ?? entry.episodesAired;
  const fraction = total === null || total === 0 ? 0.5 : Math.min(1, track.progress / total);
  const roll = useRoll<HTMLSpanElement>(track.progress);
  const [stamp, setStamp] = useState({ count: 0, at: '' });

  const onPlus = () => {
    setStamp((current) => ({
      count: current.count + 1,
      at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }));
    void track.plusOne();
  };

  const native = entry.title.titleNative;
  const next = track.progress + 1;
  const badge = track.canAdvance
    ? `Next: episode ${next}`
    : track.status === 'completed'
      ? null
      : entry.effectiveTotal === null || track.caughtUp
        ? 'Caught up'
        : 'Last episode watched';
  const style: TicketStyle = { '--stock': stockFor(entry.title), '--p': fraction };

  return (
    <article className="ticket-wrap grid gap-3">
      <div
        className={`ticket ticket--${size}`}
        style={style}
        data-jolt={stamp.count === 0 ? undefined : stamp.count % 2 === 0 ? 'a' : 'b'}
      >
        <div className="ticket__cover">
          {entry.title.coverUrl === null ? (
            <span aria-hidden="true">{name}</span>
          ) : (
            <img src={entry.title.coverUrl} alt="" loading="lazy" decoding="async" />
          )}
          {track.status === 'completed' && <CoverTick />}
        </div>
        <div className="ticket__body">
          <div>
            {badge !== null && (
              <p className={`ticket__badge ${track.canAdvance ? '' : 'ticket__badge--quiet'}`}>
                {badge}
              </p>
            )}
            <h3 className="ticket__title">
              <Link to={`/title/${entry.title.id}`} className="tap-text">
                {name}
              </Link>
            </h3>
            {native !== null && native !== name && (
              <p className="ticket__jp" lang="ja">
                {native}
              </p>
            )}
          </div>
          {size === 'hero' && (
            <EpisodeBrief entry={entry} progress={track.progress} canAdvance={track.canAdvance} />
          )}
          <div className="grid gap-2">
            <p className="ticket__meta">{metaLine(entry.title)}</p>
            <div
              role="progressbar"
              aria-label={`Progress in ${name}`}
              aria-valuemin={0}
              aria-valuemax={total ?? undefined}
              aria-valuenow={track.progress}
              className="ticket__track"
            >
              <div style={{ width: `${fraction * 100}%` }} />
            </div>
            <p className="ticket__serial" aria-hidden="true">
              NO. {entry.id.slice(0, 6).toUpperCase()}
              {track.status !== 'completed' && ` · ${ENTRY_LABEL[track.status].toUpperCase()}`}
            </p>
          </div>
        </div>
        <div className="ticket__stub">
          <p
            className="ticket__num"
            data-testid="episode-count"
            data-pad={track.progress < 10 ? 'true' : undefined}
            data-long={Math.max(track.progress, track.limit ?? 0) >= 100 ? 'true' : undefined}
          >
            <span className="ticket__count" ref={roll}>
              {edit.input}
            </span>
            <span className="ticket__of"> / {countCeiling(track)}</span>
          </p>
          {track.canAdvance ? (
            <button
              type="button"
              className="ticket__plus"
              onClick={onPlus}
              aria-label={`+1 episode of ${name}`}
            >
              +1
            </button>
          ) : (
            <span className="ticket__done" aria-hidden="true" />
          )}
          <div className="ticket__bars" aria-hidden="true" />
        </div>
        <div className="ticket__perf" aria-hidden="true" />
        {stamp.count > 0 && (
          <div className="ticket__stamp" key={stamp.count} aria-hidden="true">
            <div>
              <b>観了</b>
              <span>{stamp.at}</span>
            </div>
          </div>
        )}
      </div>
      {controls}
      {track.error !== null && <Notice tone="error">{track.error}</Notice>}
      {track.finished && <Finished name={name} />}
      {track.suggest && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-sm">
          <span>That was the last episode. Mark completed?</span>
          <Button variant="link" onClick={() => void track.complete()}>
            Yes, mark completed
          </Button>
          <Button variant="link" onClick={track.dismissSuggestion}>
            Not yet
          </Button>
        </div>
      )}
    </article>
  );
}

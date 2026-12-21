import type { LibraryEntry, LibraryEntryDetail } from '@akiba/shared';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Link } from '../lib/router';
import { useCover } from '../lib/cover';
import { tearStub, useRoll } from '../lib/motion';
import { useEntryProgress } from '../lib/progress';
import { stockFor } from '../lib/stock';
import { displayTitle } from '../lib/titles';
import { NumberDial } from './NumberDial';
import { Notice } from './ui';

type Style = CSSProperties & { '--stock': string };

/**
 * Home's featured show as an admission ticket: cover, title, Watched / Episodes / Next up and the
 * tear-off stub with +1. Watched is changed where it stands (drag, scroll, arrows, or tap and
 * type). The episode count is the catalogue's, not something to edit here. Logging the last
 * episode marks the show completed straight away; the stub says so with 完.
 */
export function HeroTicket({
  entry,
  onSaved,
}: {
  entry: LibraryEntry;
  /** The server's copy after a change made here, so the rail and the backdrop agree with it. */
  onSaved?: (updated: LibraryEntryDetail) => void;
}) {
  const name = displayTitle(entry.title);
  const track = useEntryProgress(entry, onSaved);
  const [said, setSaid] = useState('');
  const [stamp, setStamp] = useState({ count: 0, at: '' });
  const stub = useRef<HTMLDivElement>(null);
  const roll = useRoll<HTMLSpanElement>(track.progress);
  const press = useRef<{ x: number; y: number; torn: boolean } | null>(null);
  const cover = useCover(entry.title.coverUrl);
  /** The count shown while the progress track is being dragged; saved once on release. */
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubbing = useRef(false);

  const total = entry.effectiveTotal;
  // Shown by the same rule as the shelf: the catalogue's count, else what has aired so far.
  const shownTotal = total ?? entry.episodesAired;
  const ceiling = track.limit;
  const shown = scrub ?? track.progress;
  const fraction =
    ceiling === null || ceiling === 0 ? 0.4 : Math.min(1, shown / (total ?? ceiling));
  const done = track.status === 'completed' || (total !== null && track.progress >= total);
  const next = track.progress + 1;

  // A failed change must not leave "Episode 7 stamped." for a screen reader to trust.
  const { error: failure } = track;
  useEffect(() => {
    if (failure !== null) setSaid(failure);
  }, [failure]);

  const scrubTo = (event: PointerEvent<HTMLDivElement>) => {
    if (ceiling === null || ceiling === 0) return null;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return null;
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    return Math.round(share * ceiling);
  };

  const onPlus = () => {
    if (!track.canAdvance) return;
    if (stub.current !== null) tearStub(stub.current);
    setStamp((current) => ({
      count: current.count + 1,
      at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }));
    setSaid(`Episode ${next} of ${name} stamped.`);
    void track.plusOne();
  };

  // The last episode logged: the show is finished, so mark it completed without asking.
  const { suggest, complete } = track;
  useEffect(() => {
    if (!suggest) return;
    void complete().then(() => {
      setSaid(`${name} finished and marked completed.`);
    });
  }, [suggest, complete, name]);

  const nextUp = done
    ? 'Done'
    : track.canAdvance
      ? `EP ${next}`
      : track.caughtUp
        ? 'Caught up'
        : '—';

  return (
    <article className="hticket-wrap" aria-label={`Now showing: ${name}`}>
      <div
        className="hticket"
        style={{ '--stock': stockFor(entry.title) } as Style}
        data-complete={done ? 'true' : undefined}
        data-jolt={stamp.count === 0 ? undefined : stamp.count % 2 === 0 ? 'a' : 'b'}
      >
        <div className="hticket__main">
          <div className="hticket__cover">
            {cover.failed ? (
              <div className="poster__plain" aria-hidden="true">
                <span className="poster__plain-name">{name}</span>
                <span className="poster__plain-note">No cover</span>
              </div>
            ) : (
              <img
                key={cover.attempt}
                src={entry.title.coverUrl ?? undefined}
                alt=""
                decoding="async"
                onError={cover.onError}
              />
            )}
          </div>
          <div className="hticket__info">
            <div>
              <p className="hticket__admit">
                <span>ADMIT ONE · NOW SHOWING</span>
                <span className="hticket__serial" aria-hidden="true">
                  NO. {entry.id.slice(0, 6).toUpperCase()}
                </span>
              </p>
              <h3 className="hticket__title">
                <Link to={`/title/${entry.title.id}`} className="tap-text">
                  {name}
                </Link>
              </h3>
              {entry.title.titleNative !== null && entry.title.titleNative !== name && (
                <p className="hticket__jp" lang="ja">
                  {entry.title.titleNative}
                </p>
              )}
            </div>
            <div className="hticket__facts">
              <div>
                <small>Watched</small>
                <b>
                  <NumberDial
                    value={shown}
                    label={`Episodes watched of ${name}`}
                    max={ceiling ?? undefined}
                    onCommit={(value) => {
                      if (value !== null) void track.setTo(value);
                    }}
                  />
                </b>
              </div>
              <div>
                <small>Episodes</small>
                <b data-testid="episodes-total">{shownTotal ?? '?'}</b>
              </div>
              <div>
                <small>Next up</small>
                <b>{nextUp}</b>
              </div>
            </div>
            <p className="hticket__tip">
              {done
                ? 'Finished. Lower Watched to reopen it'
                : 'Drag, scroll or tap Watched to change it'}
            </p>
            <div
              role="progressbar"
              aria-label={`Progress in ${name}`}
              aria-valuemin={0}
              aria-valuemax={total ?? undefined}
              aria-valuenow={track.progress}
              className="hticket__track"
              data-no-drag=""
              data-scrub={scrub !== null || undefined}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const value = scrubTo(event);
                if (value === null) return;
                scrubbing.current = true;
                event.currentTarget.setPointerCapture?.(event.pointerId);
                setScrub(Math.min(value, track.limit ?? value));
              }}
              onPointerMove={(event) => {
                if (!scrubbing.current) return;
                const value = scrubTo(event);
                if (value !== null) setScrub(Math.min(value, track.limit ?? value));
              }}
              onPointerUp={(event) => {
                if (!scrubbing.current) return;
                scrubbing.current = false;
                const value = scrubTo(event) ?? scrub;
                setScrub(null);
                if (value !== null) void track.setTo(Math.min(value, track.limit ?? value));
              }}
              onPointerCancel={() => {
                scrubbing.current = false;
                setScrub(null);
              }}
            >
              <div style={{ width: `${fraction * 100}%` }} />
            </div>
          </div>
        </div>
        {/* A tap or a short flick anywhere on the stub is +1; the +1 button is the keyboard way. */}
        <div
          className="hticket__stub"
          ref={stub}
          data-no-drag=""
          data-tearable={track.canAdvance ? 'true' : undefined}
          onPointerDown={(event) => {
            press.current = { x: event.clientX, y: event.clientY, torn: false };
          }}
          onPointerMove={(event) => {
            const from = press.current;
            if (from === null || from.torn || event.buttons === 0 || !track.canAdvance) return;
            const x = Math.max(0, event.clientX - from.x);
            if (Math.hypot(x, event.clientY - from.y) > 34) {
              from.torn = true;
              onPlus();
            }
          }}
          onClick={(event) => {
            if (press.current?.torn === true || !track.canAdvance) return;
            if ((event.target as Element).closest('button') !== null) return;
            onPlus();
          }}
        >
          <p className="hticket__label">{done ? 'COMPLETE' : 'EPISODE'}</p>
          <p className="hticket__num" data-testid="episode-count">
            <span ref={roll}>{done ? '完' : track.canAdvance ? next : track.progress}</span>
          </p>
          {track.canAdvance ? (
            <button
              type="button"
              className="hticket__plus"
              onClick={onPlus}
              aria-label={`+1 episode of ${name}`}
            >
              +1
            </button>
          ) : (
            <span className="hticket__wait">{done ? 'Finished' : 'Waiting for the next one'}</span>
          )}
          <div className="hticket__bars" aria-hidden="true" />
        </div>
        {stamp.count > 0 && (
          <div className="hticket__stamp" key={stamp.count} aria-hidden="true">
            <div>
              <b>{done ? '完' : '観了'}</b>
              <span>{stamp.at}</span>
            </div>
          </div>
        )}
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
      {track.error !== null && <Notice tone="error">{track.error}</Notice>}
    </article>
  );
}

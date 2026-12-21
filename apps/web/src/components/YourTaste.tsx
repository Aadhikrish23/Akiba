import type { Taste } from '@akiba/shared';
import { useEffect, useRef, useState } from 'react';
import { Link } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { displayTitle } from '../lib/titles';

const CENTRE_X = 280;
const CENTRE_Y = 250;
const RADIUS = 190;
/** How long after the last change the numbers are asked for again: a burst of taps is one request. */
const REFRESH_DELAY_MS = 600;

/** A point on the radar: spoke `index` of `count`, `r` from the centre; the first spoke points up. */
function point(index: number, count: number, r: number): [number, number] {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
  return [CENTRE_X + Math.cos(angle) * r, CENTRE_Y + Math.sin(angle) * r];
}

/** "drama, action and romance": names in lower case, joined the way a sentence would. */
function listed(names: readonly string[]): string {
  const lower = names.map((name) => name.toLowerCase());
  if (lower.length <= 1) return lower.join('');
  return `${lower.slice(0, -1).join(', ')} and ${lower[lower.length - 1] ?? ''}`;
}

function Radar({ genres }: { genres: Taste['genres'] }) {
  const count = genres.length;
  const ring = (k: number) => genres.map((_, i) => point(i, count, RADIUS * k).join(',')).join(' ');
  const shape = genres.map((g, i) => point(i, count, RADIUS * Math.max(0.12, g.score / 100)));
  return (
    <svg
      className="taste__radar"
      viewBox="-60 0 680 500"
      role="img"
      aria-label={`Genre chart: ${genres.map((g) => `${g.name} ${g.score}%`).join(', ')}`}
    >
      {[0.25, 0.5, 0.75, 1].map((k) => (
        <polygon key={k} points={ring(k)} className="taste__ring" />
      ))}
      {genres.map((g, i) => {
        const [x, y] = point(i, count, RADIUS);
        return (
          <line key={g.name} x1={CENTRE_X} y1={CENTRE_Y} x2={x} y2={y} className="taste__spoke" />
        );
      })}
      <g className="taste__shape">
        <polygon points={shape.map((p) => p.join(',')).join(' ')} />
        {shape.map(([x, y], i) => (
          <circle key={genres[i]?.name} cx={x} cy={y} r="6" />
        ))}
      </g>
      {genres.map((g, i) => {
        const [x, y] = point(i, count, RADIUS + 30);
        const anchor = Math.abs(x - CENTRE_X) < 20 ? 'middle' : x > CENTRE_X ? 'start' : 'end';
        return (
          <text key={g.name} x={x} y={y + 6} textAnchor={anchor} className="taste__label">
            {g.name}
          </text>
        );
      })}
    </svg>
  );
}

/**
 * Home's "Your taste": a radar of the genres the library leans to, the totals, one sentence and the
 * best rated covers. Until a few shows are watched it says so instead of guessing. Hidden if the
 * summary cannot be loaded: it is a nice-to-have, not something to retry on Home.
 *
 * `refreshKey` goes up whenever something the numbers come from was saved on Home; after a quiet
 * moment the summary is asked for again. The numbers on screen stay until the new ones arrive, and
 * if that fails they stay for good: only a first load that fails says so.
 */
export function YourTaste({ refreshKey = 0 }: { refreshKey?: number }) {
  const { client } = useAuth();
  const [taste, setTaste] = useState<Taste | null>(null);
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loaded = useRef(false);

  useEffect(() => {
    let live = true;
    const load = () => {
      setFailed(false);
      client.library
        .taste()
        .then((result) => {
          loaded.current = true;
          if (live) setTaste(result);
        })
        .catch(() => {
          if (live && !loaded.current) setFailed(true);
        });
    };
    // The first load (and "Try again") goes at once; a refresh of numbers already shown waits for
    // the taps to stop.
    if (!loaded.current) {
      load();
      return () => {
        live = false;
      };
    }
    const timer = setTimeout(load, REFRESH_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, attempt, refreshKey]);

  // The shape grows in when the section first comes into view.
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (node === null) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (items) => {
        if (items.some((item) => item.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [node]);

  if (failed) {
    return (
      <section aria-labelledby="taste-heading" className="taste">
        <h2 id="taste-heading" className="h-section">
          Your taste
        </h2>
        <p role="status" className="text-mute">
          Your taste could not be loaded just now.{' '}
          <button
            type="button"
            className="underline underline-offset-4"
            onClick={() => {
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
        </p>
      </section>
    );
  }
  // Its room is kept while it loads, so nothing under it jumps when it arrives.
  if (taste === null) return <section className="taste taste--wait" aria-hidden="true" />;
  const top = taste.genres[0];
  const ready = taste.enough && taste.genres.length >= 3 && top !== undefined;

  return (
    <section
      ref={setNode}
      aria-labelledby="taste-heading"
      className="taste"
      data-shown={shown ? 'true' : undefined}
    >
      <h2 id="taste-heading" className="h-section">
        Your taste
        {ready && (
          <>
            , <span className="taste__type">the {top.name.toLowerCase()} fan</span>
          </>
        )}
      </h2>
      {!ready ? (
        <div className="taste-empty">
          <svg viewBox="0 0 120 120" aria-hidden="true" className="taste-empty__art">
            <polygon points="60,10 103,35 103,85 60,110 17,85 17,35" />
            <polygon points="60,35 81,47 81,73 60,85 39,73 39,47" />
            <path d="M60 60V10M60 60l43-25M60 60l43 25M60 60v50M60 60 17 85M60 60 17 35" />
          </svg>
          <p className="taste-empty__text">
            Watch or finish a few shows and this fills in with the genres you lean to, your most
            watched studio and your top rated.
          </p>
          <Link to="/shelf?lens=find" className="shelf-cta">
            Find more
          </Link>
        </div>
      ) : (
        <div className="taste__grid">
          <Radar genres={taste.genres} />
          <div>
            <dl className="taste__nums">
              <div>
                <dt>hours watched</dt>
                <dd>{taste.hours.toLocaleString()}</dd>
              </div>
              <div>
                <dt>episodes</dt>
                <dd>{taste.episodes.toLocaleString()}</dd>
              </div>
              <div>
                <dt>shows finished</dt>
                <dd>{taste.finished.toLocaleString()}</dd>
              </div>
              <div>
                <dt>average rating you give</dt>
                <dd>{taste.meanRating === null ? '—' : taste.meanRating.toFixed(1)}</dd>
              </div>
            </dl>
            <p className="taste__line">
              You lean {listed(taste.genres.slice(0, 3).map((g) => g.name))}.
              {taste.topStudio !== null && <> Your most watched studio is {taste.topStudio}.</>}
              {taste.favorites.length > 0 && <> Your top rated shows:</>}
            </p>
            {taste.favorites.length > 0 && (
              <ul className="taste__fav">
                {taste.favorites.map(({ title, rating }) => (
                  <li key={title.id}>
                    <Link to={`/title/${title.id}`} title={displayTitle(title)}>
                      {title.coverUrl !== null ? (
                        <img
                          src={title.coverUrl}
                          alt={`${displayTitle(title)}, rated ${rating}`}
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <span>{`${displayTitle(title)}, rated ${rating}`}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

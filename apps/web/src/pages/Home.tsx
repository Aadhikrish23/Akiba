import { HOME_MAX_PINS, HOME_RECENT, type LibraryEntry, type Notification } from '@akiba/shared';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { AskAssistant } from '../components/AskAssistant';
import { HomeBoard } from '../components/HomeBoard';
import { WeekStrip } from '../components/WeekStrip';
import { Button, Notice } from '../components/ui';
import { describeError } from '../lib/errors';
import { boardFrom } from '../lib/homeBoard';
import { usePageTitle } from '../lib/page';
import { stockFor } from '../lib/stock';
import { displayTitle } from '../lib/titles';

/** "2h ago", "yesterday", or a short date: enough for a list that is read at a glance. */
function timeAgo(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** Home: what to watch next. "Continue watching" as tickets with +1 (doc 08 key flow 1). */
export function HomePage() {
  usePageTitle('Home');
  const { state, client } = useAuth();
  const name = state.status === 'signed-in' ? (state.user.displayName ?? 'there') : 'there';
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [aired, setAired] = useState<Notification[]>([]);

  useEffect(() => {
    let live = true;
    setError(null);
    client.library
      // The pins (at most HOME_MAX_PINS) come first, so this page of the list always holds all of
      // them, then the most recent of the rest.
      .list({ status: 'watching', sort: 'home', limit: HOME_MAX_PINS + HOME_RECENT })
      .then((response) => {
        if (live) setEntries(boardFrom(response.data));
      })
      .catch((caught: unknown) => {
        if (live) setError(describeError(caught).message);
      });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  // The side list is a convenience: if it cannot load, Home simply does without it.
  useEffect(() => {
    let live = true;
    client.inbox
      .list({ unread: true, limit: 4 })
      .then((response) => {
        if (live) setAired(response.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client]);

  return (
    <div
      className={`grid gap-8 ${
        aired.length > 0
          ? 'min-[1180px]:grid-cols-[minmax(0,1fr)_340px] min-[1180px]:gap-12'
          : 'max-w-[1040px]'
      }`}
    >
      <div className="grid min-w-0 content-start gap-8">
        <div className="grid gap-3">
          <h1 className="h-page">
            Welcome, <em>{name}</em>
          </h1>
          {entries !== null && entries.length > 0 && (
            <p className="text-mute max-w-[54ch] text-lg">
              {entries.length === 1
                ? 'One show is waiting for its next stamp.'
                : `${entries.length} shows are waiting for their next stamp.`}
            </p>
          )}
          <div>
            <AskAssistant prompt="What should I watch tonight?" />
          </div>
        </div>
        <section aria-labelledby="continue-heading" className="grid gap-4">
          <h2 id="continue-heading" className="h-section">
            Continue watching
          </h2>
          {error !== null && (
            <div className="grid gap-3">
              <Notice tone="error">{error}</Notice>
              <div>
                <Button
                  onClick={() => {
                    setAttempt((value) => value + 1);
                  }}
                >
                  Try again
                </Button>
              </div>
            </div>
          )}
          {entries === null && error === null && (
            <p role="status" aria-busy="true" className="text-mute">
              Loading…
            </p>
          )}
          {entries !== null && entries.length === 0 && (
            <p className="text-mute">
              Nothing in progress.{' '}
              <Link to="/discover" className="underline underline-offset-4">
                Find something to watch
              </Link>
              , or look at your{' '}
              <Link to="/library" className="underline underline-offset-4">
                library
              </Link>
              .
            </p>
          )}
          {entries !== null && entries.length > 0 && <HomeBoard entries={entries} />}
        </section>
        <WeekStrip />
      </div>

      {aired.length > 0 && (
        <aside aria-labelledby="aired-heading" className="grid content-start gap-4">
          <h2 id="aired-heading" className="h-section flex items-baseline gap-3">
            Aired for you
            <Link
              to="/inbox"
              className="text-mute ml-auto font-sans text-sm font-medium tracking-normal normal-case underline underline-offset-4"
            >
              Inbox
            </Link>
          </h2>
          <ul className="grid list-none gap-2.5 p-0">
            {aired.map((note) => (
              <li
                key={note.id}
                className="border-rule bg-raised relative grid grid-cols-[44px_1fr_auto] items-center gap-3 rounded-md border p-2 pr-3"
              >
                {note.title.coverUrl === null ? (
                  <span
                    aria-hidden="true"
                    className="h-[62px] w-11 rounded-sm"
                    style={{ background: stockFor(note.title) }}
                  />
                ) : (
                  <img
                    src={note.title.coverUrl}
                    alt=""
                    loading="lazy"
                    className="h-[62px] w-11 rounded-sm object-cover"
                  />
                )}
                <div className="min-w-0">
                  <Link
                    to={`/title/${note.title.id}`}
                    className="block text-[0.9375rem] leading-tight font-bold after:absolute after:inset-0"
                  >
                    {displayTitle(note.title)}
                  </Link>
                  <span className="text-mute text-sm">
                    Episode {note.episode.number} · {timeAgo(note.episode.airsAt)}
                  </span>
                </div>
                <span className="bg-accent size-2.5 rounded-full" aria-hidden="true" />
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}

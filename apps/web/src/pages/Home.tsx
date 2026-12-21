import {
  HOME_MAX_PINS,
  HOME_RECENT,
  type LibraryEntry,
  type LibraryEntryDetail,
} from '@akiba/shared';
import { useCallback, useEffect, useState } from 'react';
import { Link } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { AiringBar, type SavedProgress } from '../components/AiringBar';
import { HomeBoard } from '../components/HomeBoard';
import { SurpriseMe } from '../components/SurpriseMe';
import { YourTaste } from '../components/YourTaste';
import { Button, Notice } from '../components/ui';
import { describeError } from '../lib/errors';
import { boardFrom } from '../lib/homeBoard';
import { usePageTitle } from '../lib/page';

/**
 * Home, the cinema (mock e-home): the featured show's ticket on its own screen, the rest of what you
 * are watching as small tickets under it, one line of what airs this week, then Surprise me.
 */
export function HomePage() {
  usePageTitle('Home');
  const { state, client } = useAuth();
  const name = state.status === 'signed-in' ? (state.user.displayName ?? 'there') : 'there';
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /**
   * The last change saved from the big ticket. What it touches elsewhere on the page (the airing
   * line, the taste numbers) follows it: it is a new object for every save, so each one is noticed.
   */
  const [saved, setSaved] = useState<(SavedProgress & { count: number }) | null>(null);
  const onEntrySaved = useCallback((updated: LibraryEntryDetail) => {
    setSaved((last) => ({
      entryId: updated.id,
      progress: updated.progress,
      count: (last?.count ?? 0) + 1,
    }));
  }, []);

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

  const greeting = `Welcome back, ${name}`;
  const ready = entries !== null && entries.length > 0;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-12 overflow-x-clip pb-6">
      {ready ? (
        <>
          <h1 className="sr-only">Home</h1>
          <HomeBoard entries={entries} greeting={greeting} onEntrySaved={onEntrySaved} />
        </>
      ) : entries === null && error === null ? (
        // The cinema's room is kept while the list loads, so nothing below it jumps when it arrives.
        <div className="cine" aria-busy="true">
          <h1 className="sr-only">Home</h1>
          <div className="cine-hero" data-loading="true" />
          <div className="cine-rail cine-rail--wait" aria-hidden="true" />
          <p role="status" className="sr-only">
            Loading…
          </p>
        </div>
      ) : (
        <div className="home-pad grid grid-cols-[minmax(0,1fr)] gap-4 pt-7">
          <h1 className="h-page h-page--home">
            Welcome, <em>{name}</em>
          </h1>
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
            {entries !== null && entries.length === 0 && (
              <p className="text-mute">
                Nothing in progress.{' '}
                <Link to="/shelf?lens=find" className="underline underline-offset-4">
                  Find something to watch
                </Link>
                , or look at your{' '}
                <Link to="/shelf" className="underline underline-offset-4">
                  shelf
                </Link>
                .
              </p>
            )}
          </section>
        </div>
      )}
      <div className="home-pad grid grid-cols-[minmax(0,1fr)] gap-14">
        <AiringBar saved={saved} />
        <SurpriseMe unavailable={error !== null} />
        <YourTaste refreshKey={saved?.count ?? 0} />
      </div>
    </div>
  );
}

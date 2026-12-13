import type { LibraryEntry } from '@akiba/shared';
import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useRemote } from '../lib/remote';

type Tab = 'prev' | 'next' | 'note';

/** What one tab shows, loaded when it is opened. */
type Loaded =
  | { readonly kind: 'episode'; readonly name: string | null; readonly synopsis: string | null }
  | { readonly kind: 'note'; readonly text: string | null };

/**
 * The text on the big ticket: "Previously" (the synopsis of the episode you just watched),
 * "Up next" (the name of the one you are about to watch, with its synopsis held back until you ask,
 * so nothing is spoiled) and "My note". Episodes up to the one you are on are shown; later ones
 * never are.
 */
export function EpisodeBrief({
  entry,
  progress,
  canAdvance,
}: {
  entry: LibraryEntry;
  progress: number;
  canAdvance: boolean;
}) {
  const { client } = useAuth();
  const hasPrev = progress >= 1;
  const [chosen, setChosen] = useState<Tab | null>(null);
  const tab: Tab =
    chosen === 'next' && !canAdvance
      ? 'prev'
      : (chosen ?? (hasPrev ? 'prev' : canAdvance ? 'next' : 'note'));
  const number = tab === 'prev' ? progress : progress + 1;

  const { state, retry } = useRemote<Loaded>(`brief:${entry.id}:${tab}:${number}`, async () => {
    if (tab === 'note') {
      const detail = await client.library.get(entry.id);
      return { kind: 'note', text: detail.notes };
    }
    const info = await client.titles.episode(entry.title.id, number);
    return { kind: 'episode', name: info.data.name, synopsis: info.data.synopsis };
  });

  // Holding the teaser back again whenever the episode changes (+1 moves on to the next one).
  const [shown, setShown] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setShown(null);
    setOpen(false);
  }, [entry.id, number]);

  const tabs: { id: Tab; label: string }[] = [
    ...(hasPrev ? [{ id: 'prev' as const, label: `Previously · Ep ${progress}` }] : []),
    ...(canAdvance ? [{ id: 'next' as const, label: `Up next · Ep ${progress + 1}` }] : []),
    { id: 'note', label: 'My note' },
  ];

  const aired = entry.episodesAired;
  const notAired = aired !== null && number > aired;
  const teaserKey = `${entry.id}:${number}`;
  return (
    <div className="ticket__brief">
      <div className="brief__tabs" role="group" aria-label="About this show">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={tab === item.id}
            onClick={() => {
              setChosen(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="brief__body" aria-live="polite" aria-busy={state.phase === 'loading'}>
        {state.phase === 'loading' && (
          <div className="brief__skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        )}
        {state.phase === 'loading' && <p className="sr-only">Loading…</p>}
        {(state.phase === 'error' || state.phase === 'missing') && (
          <p>
            This could not be loaded just now.{' '}
            <button type="button" className="brief__retry" onClick={retry}>
              Try again
            </button>
          </p>
        )}
        {state.phase === 'ready' && state.value.kind === 'note' && (
          <p className="brief__synopsis" data-open="true">
            {state.value.text === null || state.value.text === ''
              ? 'No note yet.'
              : state.value.text}
          </p>
        )}
        {state.phase === 'ready' && state.value.kind === 'episode' && (
          <>
            {state.value.name !== null && <p className="brief__name">{state.value.name}</p>}
            {state.value.synopsis === null ? (
              <>
                <p>No synopsis for episode {number} yet.</p>
                <p className="brief__hint">
                  {notAired
                    ? `Episode ${number} has not aired yet.`
                    : 'The sources have not published one for this episode yet.'}
                </p>
              </>
            ) : tab === 'next' && shown !== teaserKey ? (
              <button
                type="button"
                className="brief__reveal"
                onClick={() => {
                  setShown(teaserKey);
                }}
              >
                Show the teaser
              </button>
            ) : (
              <>
                <p className="brief__synopsis" data-open={open ? 'true' : undefined}>
                  {state.value.synopsis}
                </p>
                {state.value.synopsis.length > 190 && (
                  <button
                    type="button"
                    className="brief__more"
                    aria-expanded={open}
                    onClick={() => {
                      setOpen((value) => !value);
                    }}
                  >
                    {open ? 'Show less' : 'Read more'}
                  </button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

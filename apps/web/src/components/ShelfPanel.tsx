import {
  ENTRY_STATUSES,
  type EntryStatus,
  type LibraryEntryDetail,
  type TitleDetail,
} from '@akiba/shared';
import { flyToLibrary } from '../lib/motion';
import { useCallback, useEffect, useId, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import { ENTRY_LABEL, displayTitle } from '../lib/titles';
import { PlusOne } from './EntryParts';
import { ListboxSelect } from './ListboxSelect';
import { Button, Field, Notice, Select } from './ui';

/** "Not rated", then 1 / 10 to 10 / 10. */
const RATING_OPTIONS = [
  { value: '', label: 'Not rated' },
  ...Array.from({ length: 10 }, (_, index) => ({
    value: String(index + 1),
    label: `${index + 1} / 10`,
  })),
];

const PENCIL = (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="size-4 fill-none stroke-current"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
    <path d="m13.5 6.5 4 4" />
  </svg>
);

const heart = (filled: boolean) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className={`size-5 shrink-0 stroke-current ${filled ? 'fill-current' : 'fill-none'}`}
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 20s-7.5-4.6-9-9.3C1.900 7.600 3.700 4.800 6.800 4.800c2 0 3.600 1 5.200 3 1.600-2 3.200-3 5.200-3 3.100 0 4.900 2.800 3.800 5.900C19.500 15.400 12 20 12 20Z" />
  </svg>
);

const CHEVRON = (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="size-4 shrink-0 fill-none stroke-current transition-transform group-aria-expanded:rotate-180"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);

/** "1 Dec 2026" in the reader's time zone (UTC if the browser does not know the zone). */
function finishedOn(iso: string, zone: string): string {
  const options = { day: 'numeric', month: 'short', year: 'numeric' } as const;
  try {
    return new Date(iso).toLocaleDateString('en-GB', { ...options, timeZone: zone });
  } catch {
    return new Date(iso).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
  }
}

/**
 * "On your shelf" on the title page: add it, then everything a user does with an entry (status,
 * +1, rating, favourite, review, episode count, rewatch, remove). One panel, one place.
 */
export function ShelfPanel({ title }: { title: TitleDetail }) {
  const { client, profile } = useAuth();
  const moreId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const [entry, setEntry] = useState<LibraryEntryDetail | null>(null);
  const [loading, setLoading] = useState(title.libraryEntryId !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addStatus, setAddStatus] = useState<EntryStatus>(
    title.status === 'releasing' ? 'watching' : 'planned',
  );
  const [review, setReview] = useState('');
  const [totalDraft, setTotalDraft] = useState('');
  const [editingTotal, setEditingTotal] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const entryId = entry?.id ?? title.libraryEntryId;
  const name = displayTitle(title);

  const load = useCallback(
    (id: string) => {
      setLoading(true);
      client.library
        .get(id)
        .then((value) => {
          setEntry(value);
          setReview(value.review ?? '');
        })
        .catch((caught: unknown) => {
          setError(describeError(caught).message);
        })
        .finally(() => {
          setLoading(false);
        });
    },
    [client],
  );
  useEffect(() => {
    if (title.libraryEntryId !== null) load(title.libraryEntryId);
  }, [title.libraryEntryId, load]);

  const run = async (action: () => Promise<LibraryEntryDetail | null>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      setEntry(next);
      if (next !== null) setReview(next.review ?? '');
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  if (loading)
    return (
      <p role="status" aria-busy="true" className="text-mute">
        Loading your shelf…
      </p>
    );

  if (entryId === null || entry === null) {
    return (
      <section
        aria-labelledby="shelf-heading"
        className="border-rule bg-raised grid gap-3 rounded-lg border p-5"
      >
        <h2 id="shelf-heading" className="h-sub">
          Add to your library
        </h2>
        {error !== null && <Notice tone="error">{error}</Notice>}
        <div className="flex flex-wrap items-end gap-3">
          <Select
            label="Status"
            anyLabel=""
            value={addStatus}
            options={ENTRY_STATUSES.map((value) => ({ value, label: ENTRY_LABEL[value] }))}
            onChange={(event) => {
              setAddStatus(event.target.value as EntryStatus);
            }}
          />
          <Button
            variant="primary"
            busy={busy}
            onClick={(event) => {
              const button = event.currentTarget;
              void run(async () => {
                const added = await client.library.add(title.id, addStatus);
                flyToLibrary(button);
                return added;
              });
            }}
          >
            Add to library
          </Button>
        </div>
      </section>
    );
  }

  const change = (changes: Parameters<typeof client.library.update>[1]) =>
    run(() => client.library.update(entry.id, changes));

  return (
    <section
      aria-labelledby="shelf-heading"
      className="border-rule bg-raised grid gap-4 rounded-lg border p-4 min-[960px]:gap-5 min-[960px]:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="shelf-heading" className="h-sub">
          On your shelf
        </h2>
        {/* Below 960px everything but status, rating, favourite and progress folds away. */}
        <button
          type="button"
          aria-expanded={moreOpen}
          aria-controls={moreId}
          onClick={() => {
            setMoreOpen((open) => !open);
          }}
          className="group border-rule text-ink hover:bg-raised-2 focus-visible:outline-accent inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 min-[960px]:hidden"
        >
          More<span className="sr-only"> shelf options: review, alerts, episode count</span>
          {CHEVRON}
        </button>
      </div>
      {error !== null && <Notice tone="error">{error}</Notice>}

      <div className="flex flex-wrap items-end gap-x-2.5 gap-y-3 min-[560px]:gap-x-4 min-[960px]:gap-y-4">
        <Select
          label="Status"
          anyLabel=""
          value={entry.status}
          options={ENTRY_STATUSES.map((value) => ({ value, label: ENTRY_LABEL[value] }))}
          onChange={(event) => void change({ status: event.target.value as EntryStatus })}
        />
        <ListboxSelect
          label="Your rating"
          value={entry.rating === null ? '' : String(entry.rating)}
          options={RATING_OPTIONS}
          onChange={(value) => void change({ rating: value === '' ? null : Number(value) })}
        />
        <label className="border-rule hover:border-ink has-[:checked]:border-ink has-[:focus-visible]:outline-accent relative inline-flex h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-md border px-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 min-[560px]:px-3">
          <input
            type="checkbox"
            checked={entry.isFavorite}
            onChange={(event) => void change({ isFavorite: event.target.checked })}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
          {heart(entry.isFavorite)}
          <span className="max-[559px]:sr-only">Favorite</span>
        </label>
      </div>

      {entry.status !== 'completed' ? (
        <PlusOne entry={entry} name={name} />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span>
            {entry.completedAt !== null &&
              `Finished ${finishedOn(entry.completedAt, profile?.timeZone ?? 'UTC')} · `}
            {entry.progress} of {entry.effectiveTotal ?? '?'} episodes
          </span>
          <Button busy={busy} onClick={() => void run(() => client.library.startRun(entry.id))}>
            Rewatch
          </Button>
        </div>
      )}

      <div id={moreId} className={`${moreOpen ? 'grid' : 'hidden'} gap-5 min-[960px]:grid`}>
        {entry.status === 'watching' && (
          <Select
            label="Episode alerts for this title"
            anyLabel="Follow my account setting"
            value={entry.alertsEnabled === null ? '' : entry.alertsEnabled ? 'on' : 'off'}
            options={[
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ]}
            onChange={(event) =>
              void change({
                alertsEnabled: event.target.value === '' ? null : event.target.value === 'on',
              })
            }
          />
        )}

        <div className="grid gap-2 text-sm">
          {entry.totalOverridden && (
            <p>
              <span className="border-ink rounded-full border px-2.5 py-0.5 font-medium">
                Edited
              </span>{' '}
              The episode count is your own: {entry.effectiveTotal}.{' '}
              <Button
                variant="link"
                onClick={() => void run(() => client.library.clearEpisodesTotal(entry.id))}
              >
                Reset to {title.episodesTotal ?? 'unknown'}
              </Button>
            </p>
          )}
          {!editingTotal ? (
            <div>
              <Button
                variant="subtle"
                onClick={() => {
                  setTotalDraft(String(entry.effectiveTotal ?? ''));
                  setEditingTotal(true);
                }}
              >
                {PENCIL}
                Edit episode count
              </Button>
            </div>
          ) : (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => client.library.setEpisodesTotal(entry.id, Number(totalDraft))).then(
                  () => {
                    setEditingTotal(false);
                  },
                );
              }}
            >
              <Field
                label="Number of episodes"
                type="number"
                min={1}
                value={totalDraft}
                onChange={(event) => {
                  setTotalDraft(event.target.value);
                }}
              />
              <Button type="submit" busy={busy}>
                Save
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setEditingTotal(false);
                }}
              >
                Cancel
              </Button>
            </form>
          )}
        </div>

        <form
          className="grid max-w-prose gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void change({ review: review.trim() === '' ? null : review });
          }}
        >
          <label htmlFor="review" className="text-sm font-medium">
            Your review (private)
          </label>
          <textarea
            id="review"
            rows={4}
            value={review}
            onChange={(event) => {
              setReview(event.target.value);
            }}
            className="border-rule bg-raised text-ink w-full rounded-sm border p-3 text-base"
          />
          <div>
            <Button type="submit" busy={busy}>
              Save review
            </Button>
          </div>
        </form>

        {entry.runs.length > 0 && (
          <div>
            <h3 className="text-mute mb-2 text-sm font-medium tracking-wide uppercase">Viewings</h3>
            <ol className="grid list-none gap-1 p-0 text-sm" aria-label="Viewings">
              {entry.runs.map((viewing) => (
                <li key={viewing.id}>
                  Run {viewing.runNumber}: started {viewing.startedAt.slice(0, 10)}
                  {viewing.finishedAt === null
                    ? ', in progress'
                    : `, finished ${viewing.finishedAt.slice(0, 10)}`}
                  {viewing.rating !== null && `, rated ${viewing.rating} / 10`}
                </li>
              ))}
            </ol>
          </div>
        )}

        <div>
          {!confirmRemove ? (
            <Button
              variant="link"
              onClick={() => {
                setConfirmRemove(true);
              }}
            >
              Remove from library
            </Button>
          ) : (
            <p role="alert" className="flex flex-wrap items-center gap-3 text-sm">
              Remove this title? Your viewings are kept.
              <Button
                variant="link"
                onClick={() =>
                  void run(async () => {
                    await client.library.remove(entry.id);
                    setConfirmRemove(false);
                    return null;
                  })
                }
              >
                Yes, remove it
              </Button>
              <Button
                variant="link"
                onClick={() => {
                  setConfirmRemove(false);
                }}
              >
                Keep it
              </Button>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

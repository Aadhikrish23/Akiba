import {
  ENTRY_STATUSES,
  type EntryStatus,
  type LibraryEntryDetail,
  type TitleDetail,
} from '@akiba/shared';
import { flyToLibrary } from '../lib/motion';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import { ENTRY_LABEL, displayTitle } from '../lib/titles';
import { accountZone, formatAirShort } from '../lib/schedule';
import { PlusOne } from './EntryParts';
import { RatingControl } from './RatingControl';
import { Button, Field, Notice, Select } from './ui';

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
export function ShelfPanel({
  title,
  onStatus,
}: {
  title: TitleDetail;
  /** The entry's status whenever it is known or changes (null: not on the shelf). */
  onStatus?: (status: EntryStatus | null) => void;
}) {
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
  // The review the server last gave us. A draft that differs from it is the user's, and is kept.
  const savedReview = useRef('');
  const adoptReview = useCallback((value: LibraryEntryDetail | null) => {
    const before = savedReview.current;
    const next = value?.review ?? '';
    savedReview.current = next;
    setReview((draft) => (value === null || draft === before ? next : draft));
  }, []);
  const [totalDraft, setTotalDraft] = useState('');
  const [editingTotal, setEditingTotal] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [reviewSaved, setReviewSaved] = useState(false);
  // The favourite and the rating are saved one request at a time, in click order, so fast clicks or
  // arrow presses end on the last one. `favorite` and `rated` are what is shown meanwhile; a refused
  // save drops back to what the server holds.
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [rated, setRated] = useState<{ value: number | null } | null>(null);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const favoritePending = useRef(0);
  const ratingPending = useRef(0);
  const [totalProblem, setTotalProblem] = useState<string | null>(null);
  const editRow = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  const removeRow = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);
  const entryId = entry?.id ?? title.libraryEntryId;
  const name = displayTitle(title);
  const status = entry?.status ?? null;

  useEffect(() => {
    onStatus?.(status);
  }, [status, onStatus]);

  // Focus goes back to "Edit episode count" when the editor closes, and into the box when it opens.
  useEffect(() => {
    if (wasEditing.current && !editingTotal)
      editRow.current?.querySelector<HTMLButtonElement>('button')?.focus();
    wasEditing.current = editingTotal;
  }, [editingTotal]);

  // The remove question starts on "Keep it" (the safe answer); closing it goes back to "Remove".
  useEffect(() => {
    if (wasConfirming.current !== confirmRemove)
      removeRow.current?.querySelector<HTMLButtonElement>('[data-safe]')?.focus();
    wasConfirming.current = confirmRemove;
  }, [confirmRemove]);

  const load = useCallback(
    (id: string) => {
      setLoading(true);
      client.library
        .get(id)
        .then((value) => {
          setEntry(value);
          adoptReview(value);
        })
        .catch((caught: unknown) => {
          setError(describeError(caught).message);
        })
        .finally(() => {
          setLoading(false);
        });
    },
    [client, adoptReview],
  );
  useEffect(() => {
    if (title.libraryEntryId !== null) load(title.libraryEntryId);
  }, [title.libraryEntryId, load]);

  const run = async (action: () => Promise<LibraryEntryDetail | null>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setReviewSaved(false);
    try {
      const next = await action();
      setEntry(next);
      adoptReview(next);
      return true;
    } catch (caught) {
      setError(describeError(caught).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (loading)
    return (
      <div
        role="status"
        aria-busy="true"
        className="border-rule bg-raised text-mute min-h-[250px] rounded-lg border p-5"
      >
        Loading your shelf…
      </div>
    );

  if (entryId === null || entry === null) {
    return (
      <section
        aria-labelledby="shelf-heading"
        className="border-rule bg-raised grid gap-3 rounded-lg border p-5"
      >
        <h2 id="shelf-heading" className="h-sub">
          Add to your shelf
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
            Add to shelf
          </Button>
        </div>
      </section>
    );
  }

  const change = (changes: Parameters<typeof client.library.update>[1]) =>
    run(() => client.library.update(entry.id, changes));

  const saveInOrder = (
    changes: Parameters<typeof client.library.update>[1],
    pending: { current: number },
    settled: () => void,
  ) => {
    setError(null);
    pending.current += 1;
    saveQueue.current = saveQueue.current
      .then(() => client.library.update(entry.id, changes))
      .then((next) => {
        setEntry(next);
      })
      .catch((caught: unknown) => {
        setError(describeError(caught).message);
      })
      .finally(() => {
        pending.current -= 1;
        if (pending.current <= 0) settled();
      });
  };

  return (
    <section
      aria-labelledby="shelf-heading"
      className="border-rule bg-raised grid gap-4 rounded-lg border p-4 min-[960px]:gap-5 min-[960px]:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="shelf-heading" className="h-sub">
          On your shelf
        </h2>
        {/* Everything but status, favourite, rating and progress folds away. */}
        <Button
          type="button"
          className="group"
          aria-expanded={moreOpen}
          aria-controls={moreId}
          onClick={() => {
            setMoreOpen((open) => !open);
          }}
        >
          <span>
            More
            <span className="sr-only">
              {' '}
              shelf options: alerts, episode count, review, viewings, remove
            </span>
          </span>
          {CHEVRON}
        </Button>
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
        <label className="border-rule hover:border-ink has-[:checked]:border-ink has-[:focus-visible]:outline-(--ring) relative inline-flex h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-full border-[1.5px] px-2.5 font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 min-[560px]:px-4">
          <input
            type="checkbox"
            checked={favorite ?? entry.isFavorite}
            onChange={(event) => {
              const want = event.target.checked;
              setFavorite(want);
              saveInOrder({ isFavorite: want }, favoritePending, () => {
                setFavorite(null);
              });
            }}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
          {heart(favorite ?? entry.isFavorite)}
          <span className="max-[559px]:sr-only">Favorite</span>
        </label>
      </div>

      <RatingControl
        value={rated === null ? entry.rating : rated.value}
        onChange={(value) => {
          setRated({ value });
          saveInOrder({ rating: value }, ratingPending, () => {
            setRated(null);
          });
        }}
      />

      {entry.status !== 'completed' ? (
        <PlusOne
          entry={entry}
          name={name}
          nextNote={
            title.nextAiring === null
              ? undefined
              : `ep ${title.nextAiring.episode} airs ${formatAirShort(
                  title.nextAiring.airsAt,
                  accountZone(profile?.timeZone).zone,
                )}`
          }
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span>
            {entry.completedAt !== null &&
              `Finished ${finishedOn(entry.completedAt, profile?.timeZone ?? 'UTC')} · `}
            {entry.progress} of {entry.effectiveTotal ?? '?'} episodes
            {entry.effectiveTotal !== null &&
              entry.episodesAired !== null &&
              entry.episodesAired < entry.effectiveTotal &&
              `. Only ${entry.episodesAired} have aired so far.`}
          </span>
          <Button busy={busy} onClick={() => void run(() => client.library.startRun(entry.id))}>
            Rewatch
          </Button>
        </div>
      )}

      {/* Stays mounted while folded, so a half-written review or episode count is still there. */}
      <div id={moreId} hidden={!moreOpen} className="grid gap-5">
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
            <div ref={editRow}>
              <Button
                onClick={() => {
                  setTotalDraft(String(entry.effectiveTotal ?? ''));
                  setTotalProblem(null);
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
              noValidate
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setTotalProblem(null);
                  setEditingTotal(false);
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                const draft = totalDraft.trim();
                if (!/^\d+$/.test(draft) || Number(draft) < 1) {
                  setTotalProblem('Enter a whole number of episodes, 1 or more.');
                  return;
                }
                if (Number(draft) < entry.progress) {
                  setTotalProblem(
                    `You have watched ${entry.progress} episodes, so the count cannot be lower than that.`,
                  );
                  return;
                }
                setTotalProblem(null);
                void run(() => client.library.setEpisodesTotal(entry.id, Number(draft))).then(
                  (saved) => {
                    if (saved) setEditingTotal(false);
                  },
                );
              }}
            >
              <Field
                label="Number of episodes"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                value={totalDraft}
                error={totalProblem ?? undefined}
                onChange={(event) => {
                  setTotalDraft(event.target.value);
                  setTotalProblem(null);
                }}
              />
              <Button type="submit" busy={busy}>
                Save
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setTotalProblem(null);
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
            void change({ review: review.trim() === '' ? null : review }).then((saved) => {
              setReviewSaved(saved);
            });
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
              setReviewSaved(false);
            }}
            className="border-rule bg-raised text-ink w-full rounded-sm border p-3 text-base"
          />
          <div>
            <Button type="submit" busy={busy}>
              Save review
            </Button>
            <span role="status" className="text-mute ml-3 text-sm">
              {reviewSaved ? 'Review saved.' : ''}
            </span>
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

        <div ref={removeRow}>
          {!confirmRemove ? (
            <Button
              data-safe
              variant="danger"
              onClick={() => {
                setConfirmRemove(true);
              }}
            >
              Remove from shelf
            </Button>
          ) : (
            <p
              role="alert"
              className="flex flex-wrap items-center gap-3 text-sm"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setConfirmRemove(false);
                }
              }}
            >
              Remove this title? Your viewings are kept.
              <Button
                variant="danger"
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
                data-safe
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

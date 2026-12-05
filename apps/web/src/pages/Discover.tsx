import {
  seasonOf,
  TITLE_KINDS,
  TITLE_SORTS,
  TITLE_STATUSES,
  type TitleKind,
  type TitleSort,
  type TitleStatus,
} from '@akiba/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ForYouRail } from '../components/ForYouRail';
import { TitleResults } from '../components/TitleResults';
import { SearchField, Select } from '../components/ui';
import { AskAssistant } from '../components/AskAssistant';
import { usePageTitle } from '../lib/page';
import { KIND_LABEL, SEASON_LABEL, STATUS_LABEL, useTitleList } from '../lib/titles';

const SORT_LABEL: Record<TitleSort, string> = {
  popularity: 'Most popular',
  score: 'Highest rated',
  start_date: 'Newest',
};

const asKind = (value: string | null): TitleKind | undefined =>
  (TITLE_KINDS as readonly string[]).includes(value ?? '') ? (value as TitleKind) : undefined;
const asStatus = (value: string | null): TitleStatus | undefined =>
  (TITLE_STATUSES as readonly string[]).includes(value ?? '') ? (value as TitleStatus) : undefined;
const asSort = (value: string | null): TitleSort | undefined =>
  (TITLE_SORTS as readonly string[]).includes(value ?? '') ? (value as TitleSort) : undefined;

/** How long typing must pause before the search runs (Enter searches at once). */
const SEARCH_DELAY_MS = 300;

/**
 * Discover (FR-DISC-001, -002, -006): search by name, or browse with filters. The whole state is in
 * the URL, so the back button, a reload and a copied link all show the same list.
 */
export function DiscoverPage() {
  usePageTitle('Discover');
  const { client } = useAuth();
  const now = seasonOf(new Date());
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const format = asKind(params.get('format'));
  const status = asStatus(params.get('status'));
  const sort = asSort(params.get('sort'));
  const genre = params.get('genre') ?? '';

  const [draft, setDraft] = useState(q);
  // A change to the address (back, a link, Clear search) shows in the box. What you are typing is
  // left alone: the search trims it, so a trailing space must not be taken away mid-word.
  useEffect(() => {
    setDraft((current) => (current.trim() === q ? current : q));
  }, [q]);
  const [genres, setGenres] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    client.titles
      .genres()
      .then((names) => {
        if (live) setGenres(names);
      })
      .catch(() => {
        // The filter simply offers no genres; the list below reports real problems.
      });
    return () => {
      live = false;
    };
  }, [client]);

  const searching = q !== '';
  const key = JSON.stringify({ q, format, status, sort, genre });
  const { state, loadMore, retry } = useTitleList(key, (cursor) =>
    searching
      ? client.titles.search({ q, format, limit: 24, cursor })
      : client.titles.browse({
          format,
          status,
          sort,
          genre: genre === '' ? undefined : genre,
          limit: 24,
          cursor,
        }),
  );

  const update = useCallback(
    (changes: Record<string, string | undefined>) => {
      const next = new URLSearchParams(params);
      for (const [name, value] of Object.entries(changes)) {
        if (value === undefined || value === '') next.delete(name);
        else next.set(name, value);
      }
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  // Search as you type: once typing pauses, the box is the search.
  useEffect(() => {
    const wanted = draft.trim();
    if (wanted === q) return;
    const timer = setTimeout(() => {
      update({ q: wanted });
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [draft, q, update]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    update({ q: draft.trim() });
  };

  return (
    <div className="grid gap-8">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="h-title">Discover</h1>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <AskAssistant prompt="What should I watch tonight?" />
          {/* Quiet but findable: a bordered pill with an icon and the season it opens on, not a
            small underlined link lost at the edge of the page. */}
          <Link
            to="/discover/season"
            className="border-rule bg-raised text-ink hover:border-ink hover:bg-raised-2 inline-flex min-h-11 items-center gap-2 rounded-full border-[1.5px] pr-4 pl-3.5 text-sm font-medium"
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="size-4 fill-none stroke-current"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
              <path d="M3.5 10h17M8 3v4M16 3v4" />
            </svg>
            Seasonal chart
            <span className="text-mute font-normal">
              {SEASON_LABEL[now.season]} {now.year}
            </span>
          </Link>
        </div>
      </div>

      <form
        role="search"
        aria-label="Find titles"
        onSubmit={submit}
        className="grid max-w-5xl gap-4"
      >
        <SearchField
          label="Search by name"
          name="q"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onClear={() => {
            setDraft('');
            update({ q: undefined });
          }}
          autoComplete="off"
        />
        <div className="grid grid-cols-2 gap-3 min-[880px]:grid-cols-4">
          <Select
            label="Format"
            anyLabel="Any format"
            value={format ?? ''}
            options={TITLE_KINDS.map((value) => ({ value, label: KIND_LABEL[value] }))}
            onChange={(event) => {
              update({ format: event.target.value });
            }}
          />
          <Select
            label="Status"
            anyLabel="Any status"
            value={status ?? ''}
            disabled={searching}
            options={TITLE_STATUSES.map((value) => ({ value, label: STATUS_LABEL[value] }))}
            onChange={(event) => {
              update({ status: event.target.value });
            }}
          />
          <Select
            label="Genre"
            anyLabel="Any genre"
            value={genre}
            disabled={searching}
            options={genres.map((name) => ({ value: name, label: name }))}
            onChange={(event) => {
              update({ genre: event.target.value });
            }}
          />
          <Select
            label="Sort by"
            anyLabel="Most popular"
            value={sort ?? ''}
            disabled={searching}
            options={TITLE_SORTS.filter((value) => value !== 'popularity').map((value) => ({
              value,
              label: SORT_LABEL[value],
            }))}
            onChange={(event) => {
              update({ sort: event.target.value });
            }}
          />
        </div>
        {searching && (
          <p className="text-mute text-sm">
            Status, genre and sort apply when browsing. Clear the search to use them.
          </p>
        )}
      </form>

      {!searching && <ForYouRail />}

      <section aria-labelledby="results-heading" className="grid gap-4">
        <h2 id="results-heading" className="h-section">
          {searching ? `Results for “${q}”` : 'Browse'}
        </h2>
        <TitleResults
          state={state}
          groupSeasons
          label={searching ? 'Search results' : 'Titles'}
          onRetry={retry}
          onLoadMore={loadMore}
          empty={
            <p>
              {searching
                ? `Nothing matches “${q}”. Try a different spelling, or the original title.`
                : 'No titles match these filters. Remove one to see more.'}
            </p>
          }
        />
      </section>
    </div>
  );
}

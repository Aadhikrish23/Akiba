import {
  MAX_GENRE_FILTERS,
  seasonOf,
  TITLE_KINDS,
  TITLE_SORTS,
  TITLE_STATUSES,
  type TitleKind,
  type TitleSort,
  type TitleStatus,
} from '@akiba/shared';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { CheckListSelect } from '../components/CheckListSelect';
import { ForYouRail, type ForYouSort } from '../components/ForYouRail';
import { ListboxSelect } from '../components/ListboxSelect';
import { TitleResults } from '../components/TitleResults';
import { Button, SearchField } from '../components/ui';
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
/** The sorts the browse list can ask the server for (most popular is "no sort"). */
const asSort = (value: string | null): Exclude<TitleSort, 'popularity'> | undefined =>
  value === 'score' || value === 'start_date' ? value : undefined;

/** How long typing must pause before the search runs (Enter searches at once). */
const SEARCH_DELAY_MS = 300;

type View = 'browse' | 'for-you';
/** Where the last tab you chose is kept, for the visit whose address does not say. */
const VIEW_STORAGE_KEY = 'akiba.discover.view';

const asView = (value: string | null | undefined): View | undefined =>
  value === 'browse' || value === 'for-you' ? value : undefined;

function rememberedView(): View | undefined {
  try {
    return asView(window.localStorage.getItem(VIEW_STORAGE_KEY));
  } catch {
    return undefined; // storage can be blocked; the tab then simply starts on Browse
  }
}
function rememberView(view: View): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // Not remembered; the address still says which tab this is.
  }
}

/** The genres in the address: trimmed, each once, at most five. */
function genresOf(params: URLSearchParams): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const raw of params.getAll('genre')) {
    const name = raw.trim();
    if (name === '' || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names.slice(0, MAX_GENRE_FILTERS);
}

type Change = string | readonly string[] | undefined;

/**
 * Discover (FR-DISC-001, -002, -006, -011): search by name, or browse with filters, or see picks
 * for you with the same filters. Results come first: the filters, the chips that say which are
 * on, then a Browse / For you switch and the list. The whole state is in the URL, so the back
 * button, a reload and a copied link all show the same list.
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
  const genres = genresOf(params);
  const searching = q !== '';
  // The address wins; without it, the tab you used last; without that, Browse. A search is always
  // the search results.
  const view: View = asView(params.get('view')) ?? rememberedView() ?? 'browse';

  const [draft, setDraft] = useState(q);
  // A change to the address (back, a link, Clear search) shows in the box. What you are typing is
  // left alone: the search trims it, so a trailing space must not be taken away mid-word.
  useEffect(() => {
    setDraft((current) => (current.trim() === q ? current : q));
  }, [q]);
  const [genreNames, setGenreNames] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    client.titles
      .genres()
      .then((names) => {
        if (live) setGenreNames(names);
      })
      .catch(() => {
        // The filter simply offers no genres; the list below reports real problems.
      });
    return () => {
      live = false;
    };
  }, [client]);

  // The address a change was last sent to: two changes in quick succession (two ticks in the genre
  // list) build on each other, not on the address the page had before the first one arrived.
  const latest = useRef(params);
  latest.current = params;
  const update = useCallback(
    (changes: Record<string, Change>) => {
      const next = new URLSearchParams(latest.current);
      for (const [name, value] of Object.entries(changes)) {
        next.delete(name);
        const values = value === undefined ? [] : typeof value === 'string' ? [value] : value;
        for (const item of values) if (item !== '') next.append(name, item);
      }
      latest.current = next;
      setParams(next, { replace: true });
    },
    [setParams],
  );

  // The ticks show at once; the address follows (and wins when it changes by itself, e.g. Back).
  const genresKey = genres.join('|');
  const [genreTicks, setGenreTicks] = useState(genres);
  useEffect(() => {
    setGenreTicks(genres);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the list
  }, [genresKey]);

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

  const chooseView = (next: View) => {
    rememberView(next);
    update({ view: next });
  };
  const clearFilters = () => {
    update({ format: undefined, status: undefined, genre: undefined });
  };

  const forYou = view === 'for-you' && !searching;
  const anyFilter = format !== undefined || status !== undefined || genres.length > 0;
  const chips = [
    ...(format === undefined
      ? []
      : [{ key: 'format', text: KIND_LABEL[format], remove: () => update({ format: undefined }) }]),
    ...(status === undefined
      ? []
      : [
          {
            key: 'status',
            text: STATUS_LABEL[status],
            remove: () => update({ status: undefined }),
          },
        ]),
    ...genres.map((name) => ({
      key: `genre:${name}`,
      text: name,
      remove: () => update({ genre: genres.filter((g) => g !== name) }),
    })),
  ];
  const summary = [
    format === undefined ? null : KIND_LABEL[format],
    status === undefined ? null : STATUS_LABEL[status],
    genres.length === 0 ? null : genres.join(', '),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const forYouSort: ForYouSort = sort ?? 'best_match';

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="h-title">Discover</h1>
        {/* Quiet but findable: a bordered pill with an icon and the season it opens on, not a
            small underlined link lost at the edge of the page. */}
        <Link
          to="/discover/season"
          className="ui-btn border-rule bg-raised text-ink hover:border-ink hover:bg-raised-2 inline-flex min-h-11 items-center gap-2 rounded-full border-[1.5px] pr-4 pl-3.5 text-sm font-medium"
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

      <form
        role="search"
        aria-label="Find titles"
        onSubmit={submit}
        className="grid gap-4"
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
        {/* `relative`: on a phone the genre menu opens the full width of this row, under its box. */}
        <div className="relative grid grid-cols-2 gap-3 min-[880px]:grid-cols-4">
          <ListboxSelect
            label="Format"
            value={format ?? ''}
            options={[
              { value: '', label: 'Any format' },
              ...TITLE_KINDS.map((value) => ({ value, label: KIND_LABEL[value] })),
            ]}
            onChange={(value) => {
              update({ format: value });
            }}
          />
          <ListboxSelect
            label="Status"
            value={status ?? ''}
            disabled={searching}
            options={[
              { value: '', label: 'Any status' },
              ...TITLE_STATUSES.map((value) => ({ value, label: STATUS_LABEL[value] })),
            ]}
            onChange={(value) => {
              update({ status: value });
            }}
          />
          <CheckListSelect
            label="Genre"
            anyLabel="Any genre"
            options={genreNames}
            value={genreTicks}
            max={MAX_GENRE_FILTERS}
            disabled={searching}
            onChange={(next) => {
              setGenreTicks(next);
              update({ genre: next });
            }}
          />
          <ListboxSelect
            label="Sort by"
            value={sort ?? ''}
            disabled={searching}
            options={[
              // "Best match" is the order of the picks: it is offered on the For you tab only.
              { value: '', label: forYou ? 'Best match' : SORT_LABEL.popularity },
              ...TITLE_SORTS.filter((value) => value !== 'popularity').map((value) => ({
                value,
                label: SORT_LABEL[value],
              })),
            ]}
            onChange={(value) => {
              update({ sort: value });
            }}
          />
        </div>
        {searching && (
          <p className="text-mute text-sm">
            Status, genre and sort apply when browsing. Clear the search to use them.
          </p>
        )}
      </form>

      {!searching && chips.length > 0 && (
        <ul
          aria-label="Active filters"
          className="m-0 flex list-none flex-wrap items-center gap-2 p-0"
        >
          {chips.map((chip) => (
            <li key={chip.key}>
              <button
                type="button"
                onClick={chip.remove}
                aria-label={`Remove filter ${chip.text}`}
                className="bg-raised-2 text-ink hover:border-ink inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] border-transparent py-0.5 pr-2 pl-3 text-sm font-bold"
              >
                {chip.text}
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="text-mute size-3.5 fill-none stroke-current"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                >
                  <path d="m7 7 10 10M17 7 7 17" />
                </svg>
              </button>
            </li>
          ))}
          <li>
            <Button variant="link" onClick={clearFilters} className="text-mute min-h-8 text-sm">
              Clear all
            </Button>
          </li>
        </ul>
      )}

      {!searching && <ViewTabs view={view} onChoose={chooseView} />}

      <div
        key={forYou ? 'for-you' : 'browse'}
        id="discover-panel"
        role={searching ? undefined : 'tabpanel'}
        aria-labelledby={searching ? undefined : `discover-tab-${view}`}
        className="route-in grid gap-4"
      >
        {forYou ? (
          <ForYouRail
            filters={{ format, status, genre: genres }}
            sort={forYouSort}
            summary={summary}
            onClearFilters={clearFilters}
          />
        ) : (
          <BrowseResults
            q={q}
            format={format}
            status={status}
            sort={sort}
            genres={genres}
            filtered={anyFilter}
            onClearFilters={clearFilters}
          />
        )}
      </div>
    </div>
  );
}

const TABS: readonly { readonly view: View; readonly label: string }[] = [
  { view: 'browse', label: 'Browse' },
  { view: 'for-you', label: 'For you' },
];

/** The Browse / For you switch: two tabs, Left / Right move between them. */
function ViewTabs({ view, onChoose }: { view: View; onChoose: (view: View) => void }) {
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = view === 'browse' ? 'for-you' : 'browse';
    onChoose(next);
    // The tab that becomes current takes the keyboard with it.
    document.getElementById(`discover-tab-${next}`)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="What to show"
      className="border-rule bg-raised inline-flex w-fit rounded-full border-[1.5px] p-[3px]"
    >
      {TABS.map((tab) => {
        const on = tab.view === view;
        return (
          <button
            key={tab.view}
            id={`discover-tab-${tab.view}`}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls="discover-panel"
            tabIndex={on ? 0 : -1}
            onClick={() => {
              onChoose(tab.view);
            }}
            onKeyDown={onKeyDown}
            className={`ui-field min-h-10 cursor-pointer rounded-full px-5 text-sm font-bold ${
              on ? 'bg-accent text-on-accent' : 'text-mute hover:text-ink'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** The titles for a search or the browse filters: fetched only while this is what is shown. */
function BrowseResults({
  q,
  format,
  status,
  sort,
  genres,
  filtered,
  onClearFilters,
}: {
  q: string;
  format: TitleKind | undefined;
  status: TitleStatus | undefined;
  sort: Exclude<TitleSort, 'popularity'> | undefined;
  genres: readonly string[];
  filtered: boolean;
  onClearFilters: () => void;
}) {
  const { client } = useAuth();
  const searching = q !== '';
  const key = JSON.stringify({ q, format, status, sort, genres });
  const { state, loadMore, retry } = useTitleList(key, (cursor) =>
    searching
      ? client.titles.search({ q, format, limit: 24, cursor })
      : client.titles.browse({
          format,
          status,
          sort,
          genre: genres.length === 0 ? undefined : genres,
          limit: 24,
          cursor,
        }),
  );
  const shown = state.phase === 'ready' ? state.items.length : 0;

  return (
    <section aria-labelledby="results-heading" className="grid gap-4">
      <h2 id="results-heading" className={searching ? 'h-section' : 'sr-only'}>
        {searching ? `Results for “${q}”` : 'Browse'}
      </h2>
      {state.phase === 'ready' && shown > 0 && (
        <p className="text-mute text-sm">
          {shown} {shown === 1 ? 'title' : 'titles'}
          {state.hasMore ? ' so far' : ''}
        </p>
      )}
      <TitleResults
        state={state}
        groupSeasons
        label={searching ? 'Search results' : 'Titles'}
        onRetry={retry}
        onLoadMore={loadMore}
        empty={
          <div className="grid justify-items-start gap-3">
            <p>
              {searching
                ? `Nothing matches “${q}”. Try a different spelling, or the original title.`
                : 'No titles match these filters. Remove one to see more.'}
            </p>
            {!searching && filtered && <Button onClick={onClearFilters}>Clear filters</Button>}
          </div>
        }
      />
    </section>
  );
}

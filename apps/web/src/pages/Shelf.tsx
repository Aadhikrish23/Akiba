import {
  LIBRARY_SORTS,
  MAX_GENRE_FILTERS,
  TITLE_KINDS,
  TITLE_SORTS,
  TITLE_STATUSES,
  seasonOf,
  type EntryStatus,
  type LibraryCounts,
  type LibraryEntry,
  type LibrarySort,
  type TitleCard,
  type TitleKind,
  type TitleSort,
  type TitleStatus,
} from '@akiba/shared';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Link, useSearchParams } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { AutoLoad } from '../components/AutoLoad';
import { CheckListSelect } from '../components/CheckListSelect';
import { ForYouRail, type ForYouSort } from '../components/ForYouRail';
import { ListboxSelect } from '../components/ListboxSelect';
import { TitleResults } from '../components/TitleResults';
import { Button, Notice } from '../components/ui';
import { useLibraryChanged } from '../lib/api';
import { useEntryList } from '../lib/library';
import { CoverImage } from '../components/CoverImage';
import { useMediaQuery } from '../lib/media';
import { reducedMotion } from '../lib/motion';
import { usePageTitle } from '../lib/page';
import { useEntryProgress } from '../lib/progress';
import {
  ENTRY_LABEL,
  KIND_LABEL,
  SEASON_LABEL,
  STATUS_LABEL,
  displayTitle,
  metaLine,
  useTitleList,
} from '../lib/titles';
import { useWheelSideways } from '../lib/wheel';

type Lens = 'mine' | 'find';
type Change = string | readonly string[] | undefined;

const pick = <T extends string>(options: readonly T[], value: string | null): T | undefined =>
  (options as readonly string[]).includes(value ?? '') ? (value as T) : undefined;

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

/** Keeps the address in step with the filters; two quick changes build on each other. */
function useParams() {
  const [params, setParams] = useSearchParams();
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
  return { params, update };
}

function useGenres(): string[] {
  const { client } = useAuth();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    client.titles
      .genres()
      .then((value) => {
        if (live) setNames(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client]);
  return names;
}

const LENSES: readonly { readonly lens: Lens; readonly label: string; readonly hint: string }[] = [
  { lens: 'mine', label: 'My shelf', hint: "What you're tracking, by status." },
  {
    lens: 'find',
    label: 'Find more',
    hint: 'Look through everything on AniList and add it to your shelf.',
  },
];

/** Phones: the filters fold behind one button (the selects stay as they are on wider screens). */
const PHONE = '(max-width: 639px)';

/**
 * A set of filter fields. On a wide screen they sit in the page as they always did; on a phone one
 * "Filters" button (with how many are on) opens them in a panel below it.
 */
function FilterFields({
  label,
  active,
  className,
  extra,
  children,
}: {
  label: string;
  /** How many filters are on, shown on the phone button. */
  active: number;
  className: string;
  /** Beside the button on a phone, always in view (for example "Clear filters"). */
  extra?: ReactNode;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE);
  const [open, setOpen] = useState(false);
  const panel = useId();
  if (!phone)
    return (
      <div className={className} role="group" aria-label={label}>
        {children}
      </div>
    );
  return (
    <div className="filterbar">
      <div className="filterbar__bar">
        <button
          type="button"
          className="filterbar__toggle"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => {
            setOpen((value) => !value);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 6h16M7 12h10M10 18h4" />
          </svg>
          Filters{active > 0 ? ` · ${active}` : ''}
        </button>
        {extra}
      </div>
      {open && (
        <div id={panel} className={`${className} filterbar__panel`} role="group" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * The Shelf: your shelf and the catalogue in one place. "My shelf" has a row per
 * status (and your favourites); "Find more" turns the filters on the whole catalogue, with picks
 * for you and this season first. Everything you have shows its status wherever it appears.
 * The lens and the filters live in the address.
 */
export function ShelfPage() {
  usePageTitle('Shelf');
  const { client } = useAuth();
  const { params, update } = useParams();
  const lens: Lens = params.get('lens') === 'find' ? 'find' : 'mine';
  const [counts, setCounts] = useState<LibraryCounts | null>(null);
  const [countsAt, setCountsAt] = useState(0);
  useLibraryChanged(() => {
    setCountsAt((value) => value + 1);
  });
  useEffect(() => {
    let live = true;
    client.library
      .counts()
      .then((value) => {
        if (live) setCounts(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client, countsAt]);
  const choose = (next: Lens) => {
    // Each lens keeps only the filters it understands.
    update({
      lens: next === 'find' ? 'find' : undefined,
      genre: undefined,
      format: undefined,
      sort: undefined,
      status: undefined,
      q: undefined,
    });
  };
  // Arrow keys move between the two tabs (and wrap); Home and End go to the first and the last.
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = LENSES.findIndex((item) => item.lens === lens);
    const target =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? (index + 1) % LENSES.length
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? (index + LENSES.length - 1) % LENSES.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? LENSES.length - 1
              : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = LENSES[target]!.lens;
    if (next !== lens) choose(next);
    document.getElementById(`shelf-tab-${next}`)?.focus();
  };
  const hint = LENSES.find((item) => item.lens === lens)?.hint ?? '';

  return (
    <div className="shelfpage grid gap-6">
      <header className="shelf-head">
        <div className="grid gap-3">
          <h1 className="shelf-head__title">Shelf</h1>
        </div>
        <div role="tablist" aria-label="Shelf mode" className="lens">
          {LENSES.map((item) => {
            const on = item.lens === lens;
            return (
              <button
                key={item.lens}
                id={`shelf-tab-${item.lens}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls="shelf-panel"
                tabIndex={on ? 0 : -1}
                onClick={() => {
                  choose(item.lens);
                }}
                onKeyDown={onTabKey}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>
      <p id="shelf-hint" className="shelf-hint">
        {hint}
      </p>
      <div
        key={lens}
        id="shelf-panel"
        role="tabpanel"
        aria-labelledby={`shelf-tab-${lens}`}
        aria-describedby="shelf-hint"
        className="route-in grid gap-6"
      >
        {lens === 'mine' ? (
          <MyShelf counts={counts} params={params} update={update} />
        ) : (
          <FindMore params={params} update={update} />
        )}
      </div>
    </div>
  );
}

// ── My shelf ────────────────────────────────────────────────────────────────

type AisleKey = EntryStatus | 'favorites';
const AISLES: readonly {
  readonly key: AisleKey;
  readonly a: string;
  readonly b: string;
  readonly jp: string;
  readonly hue: string;
  /** What an empty row says (and what it is for). */
  readonly none: string;
}[] = [
  {
    key: 'watching',
    a: 'Now',
    b: 'watching',
    jp: '視聴中',
    hue: '165',
    none: 'Nothing in progress right now.',
  },
  { key: 'planned', a: 'Up', b: 'next', jp: '予定', hue: '270', none: 'Nothing planned yet.' },
  { key: 'on_hold', a: 'On', b: 'hold', jp: '保留', hue: '310', none: 'Nothing on hold.' },
  {
    key: 'completed',
    a: 'Seen it',
    b: 'all',
    jp: '完走',
    hue: '80',
    none: 'Nothing finished yet. Shows you complete land here, with your rating.',
  },
  { key: 'favorites', a: 'Most', b: 'loved', jp: '大好き', hue: '350', none: 'No favourites yet.' },
  { key: 'dropped', a: 'Left', b: 'behind', jp: '中断', hue: '25', none: 'Nothing left behind.' },
];

/** The colour each status wears on the shelf (the same hues as the rows). */
const STATUS_HUE: Record<EntryStatus, string> = {
  watching: '165',
  planned: '270',
  on_hold: '310',
  completed: '80',
  dropped: '25',
};
const tint = (hue: string | undefined): React.CSSProperties | undefined =>
  hue === undefined ? undefined : ({ '--sign': `oklch(80% 0.13 ${hue})` } as React.CSSProperties);

const SORT_LABEL: Record<LibrarySort, string> = {
  updated: 'Recently updated',
  title: 'Title',
  rating: 'Your rating',
  progress: 'Progress',
  start_date: 'Date started',
};

function MyShelf({
  counts,
  params,
  update,
}: {
  counts: LibraryCounts | null;
  params: URLSearchParams;
  update: (changes: Record<string, Change>) => void;
}) {
  const genreNames = useGenres();
  const genre = (params.get('genre') ?? '').trim() || undefined;
  const format = pick(TITLE_KINDS as readonly TitleKind[], params.get('format'));
  const sort = pick(LIBRARY_SORTS, params.get('sort')) ?? 'updated';
  const filtered = genre !== undefined || format !== undefined;
  const phone = useMediaQuery(PHONE);
  const clearFilters = (
    <div className="shelf-filters__clear">
      <Button
        variant="link"
        onClick={() => {
          update({ genre: undefined, format: undefined });
        }}
      >
        Clear filters
      </Button>
    </div>
  );
  const empty =
    counts !== null &&
    counts.watching + counts.completed + counts.planned + counts.on_hold + counts.dropped === 0;

  if (empty) {
    return (
      <div className="shelf-empty">
        <p className="shelf-empty__big">Your shelf is empty.</p>
        <p className="text-mute max-w-prose">
          Every show you start, plan or finish lands here, with your progress and rating. Adding the
          first one takes a tap.
        </p>
        <div>
          <Link to="/shelf?lens=find" className="shelf-cta">
            Find something to watch
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <FilterFields
        label="Filter your shelf"
        className="shelf-filters"
        active={
          [genre, format].filter((value) => value !== undefined).length +
          (sort === 'updated' ? 0 : 1)
        }
        extra={filtered ? clearFilters : undefined}
      >
        <ListboxSelect
          label="Genre"
          value={genre ?? ''}
          options={[
            { value: '', label: 'Any genre' },
            ...genreNames.map((name) => ({ value: name, label: name })),
          ]}
          onChange={(value) => {
            update({ genre: value });
          }}
        />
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
          label="Sort by"
          value={sort === 'updated' ? '' : sort}
          options={[
            { value: '', label: SORT_LABEL.updated },
            ...LIBRARY_SORTS.filter((value) => value !== 'updated').map((value) => ({
              value,
              label: SORT_LABEL[value],
            })),
          ]}
          onChange={(value) => {
            update({ sort: value });
          }}
        />
        {filtered && !phone && clearFilters}
      </FilterFields>
      {AISLES.map((aisle) => {
        const count = counts === null ? null : counts[aisle.key];
        // Quiet shelves you have never used stay out of the way.
        // Until the counts are in they wait, rather than ask for what may be nothing.
        if (
          (count === null || count === 0) &&
          (aisle.key === 'on_hold' || aisle.key === 'dropped' || aisle.key === 'favorites')
        )
          return null;
        return (
          <Aisle
            key={aisle.key}
            aisle={aisle}
            genre={genre}
            format={format}
            sort={sort}
            filtered={filtered}
            count={count}
          />
        );
      })}
    </>
  );
}

function Aisle({
  aisle,
  genre,
  format,
  sort,
  filtered,
  count,
}: {
  aisle: (typeof AISLES)[number];
  genre: string | undefined;
  format: TitleKind | undefined;
  sort: LibrarySort;
  filtered: boolean;
  /** How many titles the shelf holds in all (null until known). */
  count: number | null;
}) {
  const { client } = useAuth();
  const rail = useRef<HTMLUListElement>(null);
  useWheelSideways(rail, reducedMotion());
  const key = JSON.stringify({ aisle: aisle.key, genre, format, sort });
  const { state, loadMore, retry } = useEntryList(key, (cursor) => {
    const query = { genre, format, sort, limit: 24, cursor };
    return aisle.key === 'favorites'
      ? client.library.favorites(query)
      : client.library.list({ ...query, status: aisle.key });
  });
  const headingId = `aisle-${aisle.key}`;
  const name = aisle.key === 'favorites' ? 'Favourites' : `${aisle.a} ${aisle.b}`;

  return (
    <section
      aria-labelledby={headingId}
      className="aisle"
      style={{ '--sign': `oklch(80% 0.13 ${aisle.hue})` } as React.CSSProperties}
    >
      <div className="aisle__sign">
        <h2 id={headingId}>
          {aisle.key === 'favorites' && <span className="sr-only">{name}</span>}
          <span aria-hidden={aisle.key === 'favorites' ? true : undefined}>
            {aisle.a} <em>{aisle.b}</em>
          </span>
        </h2>
        <span className="aisle__eyebrow">
          <span lang="ja" aria-hidden="true">
            {aisle.jp}
          </span>
          {/* The count is the whole shelf's; with filters on, the row shows fewer, so it is left out. */}
          {count !== null && !filtered && (
            <>
              <span aria-hidden="true"> · </span>
              <span>
                {count}
                <span className="sr-only"> {count === 1 ? 'title' : 'titles'}</span>
              </span>
            </>
          )}
        </span>
      </div>
      {state.phase === 'loading' && (
        <div className="board" aria-busy="true" role="status" aria-label={`Loading ${name}`}>
          <ul className="shelf-rail">
            {[0, 1, 2, 3, 4].map((index) => (
              <li key={index} className="tape tape--ghost" aria-hidden="true" />
            ))}
          </ul>
        </div>
      )}
      {state.phase === 'error' && (
        <div className="grid max-w-prose gap-3">
          <Notice tone="error">{state.message}</Notice>
          <div>
            <Button onClick={retry}>Try again</Button>
          </div>
        </div>
      )}
      {state.phase === 'ready' && state.items.length === 0 && (
        <div className="empty-note">
          {/* With filters on, the one "Clear filters" is with the filters above, not on every row. */}
          <p>{filtered ? 'Nothing here with these filters.' : aisle.none}</p>
          {!filtered && aisle.key !== 'favorites' && (
            <div className="empty-note__actions">
              <Link to="/shelf?lens=find" className="aisle__link !ml-0">
                Find something to watch →
              </Link>
            </div>
          )}
        </div>
      )}
      {state.phase === 'ready' && state.items.length > 0 && (
        <div className="board">
          <ul ref={rail} className="shelf-rail" aria-label={name}>
            {state.items.map((entry) => (
              <Tape key={entry.id} entry={entry} />
            ))}
            {state.hasMore && (
              <li className="tape tape--more">
                <AutoLoad
                  onLoad={loadMore}
                  busy={state.loadingMore}
                  failed={state.moreError !== null}
                  className="text-mute text-sm"
                >
                  <button type="button" onClick={loadMore} disabled={state.loadingMore}>
                    {state.loadingMore ? 'Loading…' : 'More'}
                  </button>
                </AutoLoad>
              </li>
            )}
          </ul>
          {state.moreError !== null && <Notice tone="error">{state.moreError}</Notice>}
        </div>
      )}
    </section>
  );
}

/**
 * One show on the shelf: its cover like a rental case, a progress strip while you watch it, your
 * rating as a sticker. Hover or focus lifts it out and shows its name and a +1.
 */
function Tape({ entry }: { entry: LibraryEntry }) {
  const name = displayTitle(entry.title);
  const track = useEntryProgress(entry);
  const { suggest, complete } = track;
  const [said, setSaid] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!suggest) return;
    void complete();
    setSaid(`${name} finished and marked completed.`);
  }, [suggest, complete, name]);
  const total = entry.effectiveTotal ?? entry.episodesAired;
  // Each +1 is said aloud and flashes the new count on the tape (the hover card is hidden on touch).
  const seen = useRef(track.progress);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  useEffect(() => {
    if (seen.current === track.progress) return;
    seen.current = track.progress;
    const text = `${track.progress} of ${total ?? '?'}`;
    setSaid(`${name}, ${track.progress} of ${total ?? 'unknown'} watched`);
    setNote(text);
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => {
      setNote('');
    }, 1800);
  }, [track.progress, total, name]);
  const watching = track.status === 'watching';
  return (
    <li className="tape" style={tint(STATUS_HUE[track.status])}>
      <Link to={`/title/${entry.title.id}`} className="tape__case">
        <Cover title={entry.title} />
        <span className="sr-only">
          {name}, {ENTRY_LABEL[track.status]}
          {watching ? `, ${track.progress} of ${total ?? 'unknown'} watched` : ''}
          {entry.rating !== null ? `, rated ${entry.rating}` : ''}
        </span>
      </Link>
      {watching && total !== null && total > 0 && (
        <span className="tape__prog" aria-hidden="true">
          <i style={{ width: `${Math.min(100, (track.progress / total) * 100)}%` }} />
        </span>
      )}
      {note !== '' && (
        <span className="tape__bump" aria-hidden="true" key={note}>
          {note}
        </span>
      )}
      {entry.rating !== null && (
        <span className="tape__sticker" aria-hidden="true">
          {entry.rating}★
        </span>
      )}
      <div className="tape__peek">
        <b>{name}</b>
        <p>
          {metaLine(entry.title)}
          {watching ? ` · ${track.progress} of ${total ?? '?'}` : ''}
        </p>
        {watching && track.canAdvance && (
          <button
            type="button"
            className="tape__plus"
            disabled={track.busy}
            aria-label={`+1 episode of ${name}`}
            onClick={() => void track.plusOne()}
          >
            +1
          </button>
        )}
      </div>
      {track.error !== null && (
        <p role="alert" className="tape__error">
          {track.error}
        </p>
      )}
      <span role="status" className="sr-only">
        {said}
      </span>
    </li>
  );
}

/**
 * A cover for a tile. The link around it names the show, so the image itself is decorative. The
 * status-tinted ticket with the title is there while the cover loads (and stays, with a "No cover"
 * note, when there is none), so a tile is never blank and nothing jumps when the image arrives.
 */
function Cover({ title }: { title: TitleCard }) {
  return (
    <CoverImage url={title.coverUrl} name={displayTitle(title)} plain="tape__plain" decorative />
  );
}

// ── Find more ───────────────────────────────────────────────────────────────

const TITLE_SORT_LABEL: Record<TitleSort, string> = {
  popularity: 'Most popular',
  score: 'Highest rated',
  start_date: 'Newest',
};
const asSort = (value: string | null): Exclude<TitleSort, 'popularity'> | undefined =>
  value === 'score' || value === 'start_date' ? value : undefined;

/**
 * The catalogue (FR-DISC-001, -002, -006, -011): picks for you, this season, and everything,
 * all under one set of filters. A search from the top bar lands here as `q`.
 */
function FindMore({
  params,
  update,
}: {
  params: URLSearchParams;
  update: (changes: Record<string, Change>) => void;
}) {
  const genreNames = useGenres();
  const q = (params.get('q') ?? '').trim();
  const format = pick(TITLE_KINDS as readonly TitleKind[], params.get('format'));
  const status = pick(TITLE_STATUSES as readonly TitleStatus[], params.get('status'));
  const sort = asSort(params.get('sort'));
  const genres = genresOf(params);
  const searching = q !== '';

  // The ticks show at once; the address follows (and wins when it changes by itself, e.g. Back).
  const genresKey = genres.join('|');
  const [genreTicks, setGenreTicks] = useState(genres);
  useEffect(() => {
    setGenreTicks(genres);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the list
  }, [genresKey]);

  const clearFilters = () => {
    update({ format: undefined, status: undefined, genre: undefined });
  };
  const anyFilter = format !== undefined || status !== undefined || genres.length > 0;
  const chips = [
    ...(searching ? [{ key: 'q', text: `“${q}”`, remove: () => update({ q: undefined }) }] : []),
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
    <>
      <FilterFields
        label="Filter the catalogue"
        className="relative grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 min-[880px]:grid-cols-4"
        active={
          genres.length + [format, status, sort].filter((value) => value !== undefined).length
        }
      >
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
          label="Airing status"
          value={status ?? ''}
          disabled={searching}
          options={[
            { value: '', label: 'Any airing status' },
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
            { value: '', label: TITLE_SORT_LABEL.popularity },
            ...TITLE_SORTS.filter((value) => value !== 'popularity').map((value) => ({
              value,
              label: TITLE_SORT_LABEL[value],
            })),
          ]}
          onChange={(value) => {
            update({ sort: value });
          }}
        />
      </FilterFields>
      {searching && (
        <p className="text-mute text-sm">
          Airing status, genre and sort apply when browsing. Clear the search to use them.
        </p>
      )}
      {chips.length > 0 && (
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
                className="bg-raised-2 text-ink hover:border-ink inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] border-transparent py-0.5 pr-2 pl-3 text-sm font-bold"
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
          {anyFilter && (
            <li>
              <Button variant="link" onClick={clearFilters} className="text-mute min-h-11 text-sm">
                Clear all
              </Button>
            </li>
          )}
        </ul>
      )}

      {!searching && (
        <section aria-label="Picked for you" className="grid gap-2">
          <ForYouRail
            filters={{ format, status, genre: genres }}
            sort={forYouSort}
            summary={summary}
            onClearFilters={clearFilters}
          />
        </section>
      )}
      {!searching && !anyFilter && <ThisSeason />}
      <BrowseResults
        q={q}
        format={format}
        status={status}
        sort={sort}
        genres={genres}
        filtered={anyFilter}
        onClearFilters={clearFilters}
        onClearSearch={() => {
          update({ q: undefined });
        }}
      />
    </>
  );
}

/** What is airing this season, on a shelf of its own, with the way into the seasonal chart. */
function ThisSeason() {
  const { client } = useAuth();
  const now = seasonOf(new Date());
  const rail = useRef<HTMLUListElement>(null);
  useWheelSideways(rail, reducedMotion());
  const { state } = useTitleList('this-season', (cursor) =>
    client.titles.currentSeason({ limit: 20, cursor }),
  );
  // Nothing listed for the season (or it could not load): the way into the chart stays.
  if (state.phase === 'error' || (state.phase === 'ready' && state.items.length === 0))
    return (
      <p>
        <Link to="/discover/season" className="aisle__link !ml-0">
          Seasonal chart →
        </Link>
      </p>
    );
  return (
    <section
      aria-labelledby="season-heading"
      className="aisle"
      style={{ '--sign': 'var(--accent)' } as React.CSSProperties}
    >
      <div className="aisle__sign">
        <h2 id="season-heading">
          This <em>season</em>
        </h2>
        <span className="aisle__n">
          {SEASON_LABEL[now.season]} {now.year}
        </span>
        <Link to="/discover/season" className="aisle__link">
          Seasonal chart →
        </Link>
      </div>
      <div className="board">
        <ul ref={rail} className="shelf-rail" aria-label="This season">
          {state.phase === 'loading'
            ? [0, 1, 2, 3, 4].map((index) => (
                <li key={index} className="tape tape--ghost" aria-hidden="true" />
              ))
            : state.items.map((title) => (
                <li
                  key={title.id}
                  className="tape"
                  style={tint(
                    title.libraryStatus === null ? undefined : STATUS_HUE[title.libraryStatus],
                  )}
                >
                  <Link to={`/title/${title.id}`} className="tape__case">
                    <Cover title={title} />
                    <span className="sr-only">
                      {displayTitle(title)}
                      {title.libraryStatus !== null ? `, ${ENTRY_LABEL[title.libraryStatus]}` : ''}
                    </span>
                  </Link>
                  {title.libraryStatus !== null && (
                    <span
                      className={`tape__tag chip chip--${title.libraryStatus}`}
                      aria-hidden="true"
                    >
                      {ENTRY_LABEL[title.libraryStatus]}
                    </span>
                  )}
                  <div className="tape__peek">
                    <b>{displayTitle(title)}</b>
                    <p>{metaLine(title)}</p>
                  </div>
                </li>
              ))}
        </ul>
      </div>
    </section>
  );
}

/** The titles for a search or the browse filters. */
function BrowseResults({
  q,
  format,
  status,
  sort,
  genres,
  filtered,
  onClearFilters,
  onClearSearch,
}: {
  q: string;
  format: TitleKind | undefined;
  status: TitleStatus | undefined;
  sort: Exclude<TitleSort, 'popularity'> | undefined;
  genres: readonly string[];
  filtered: boolean;
  onClearFilters: () => void;
  onClearSearch: () => void;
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
      <h2 id="results-heading" className="shelf-h2">
        {searching ? `Results for “${q}”` : 'The whole catalogue'}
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
          <div className="empty-note">
            <p>
              {searching
                ? `Nothing matches “${q}”. Try a different spelling, or the original title.`
                : filtered
                  ? 'No titles match these filters. Remove one to see more.'
                  : 'The catalogue has nothing to show right now. Try again in a little while.'}
            </p>
            <div className="empty-note__actions">
              {searching ? (
                <Button onClick={onClearSearch}>Clear search</Button>
              ) : (
                filtered && <Button onClick={onClearFilters}>Clear filters</Button>
              )}
              <Link to="/shelf" className="aisle__link !ml-0">
                Back to my shelf
              </Link>
            </div>
          </div>
        }
      />
    </section>
  );
}

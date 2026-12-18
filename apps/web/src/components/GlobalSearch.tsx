import type { EntryStatus, LibraryEntry, TitleCard } from '@akiba/shared';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { CoverImage } from './CoverImage';
import { describeError } from '../lib/errors';
import { portalRoot } from '../lib/portal';
import { useEntryProgress } from '../lib/progress';
import { ENTRY_LABEL, displayTitle, metaLine } from '../lib/titles';

/** How long typing must pause before the search runs. */
const DELAY_MS = 100;
/** Once results have shown, typing on is answered faster. */
const QUICK_DELAY_MS = 70;
const RECENT_KEY = 'akiba.recentSearches';
const RECENT_MAX = 5;
/** Longer than this is a paste, not a search worth offering again. */
const RECENT_MAX_LENGTH = 60;
/** Worth listing under Recent: short enough, with a letter or a number in it. */
const worthKeeping = (q: string): boolean =>
  q.length <= RECENT_MAX_LENGTH && /[\p{L}\p{N}]/u.test(q);
/** The API takes at most this many characters of a search. */
const MAX_QUERY = 100;
/** The "Searching..." hint appears only when an answer takes longer than this. */
const HINT_MS = 150;

type Scope = 'all' | 'mine' | 'new';
const SCOPES: readonly { readonly value: Scope; readonly label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'mine', label: 'My shelf' },
  { value: 'new', label: 'Not on my shelf' },
];

type Results =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | {
      readonly phase: 'ready';
      /** The words these results are for; they are stale once the box holds something else. */
      readonly term: string;
      readonly mine: readonly LibraryEntry[];
      /** Null while the catalogue is still being asked; your own shows show first. */
      readonly titles: readonly TitleCard[] | null;
    };

function readRecent(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter((x): x is string => typeof x === 'string' && worthKeeping(x))
      : [];
  } catch {
    return [];
  }
}
function remember(q: string): void {
  if (!worthKeeping(q)) return;
  try {
    const next = [q, ...readRecent().filter((x) => x.toLowerCase() !== q.toLowerCase())];
    localStorage.setItem(RECENT_KEY, JSON.stringify(next.slice(0, RECENT_MAX)));
  } catch {
    // Not remembered, that is all.
  }
}

/** Some titles are mostly masked symbols ("●● no Mahou"); another name reads better then. */
function searchName(title: TitleCard): string {
  const name = displayTitle(title);
  if (!/[●○◯■□▲△◆◇]/.test(name)) return name;
  return (
    [title.titleEnglish, title.titleNative, title.titleRomaji].find(
      (other): other is string => other !== null && other !== '' && !/[●○◯■□▲△◆◇]/.test(other),
    ) ?? name
  );
}

/** The line under a name: format, episodes and when it aired. */
function hitMeta(title: TitleCard): string {
  const line = metaLine(title);
  // The source's own label ("TV_SHORT") is only worth showing when the kind does not already say it.
  const format = title.format?.replace(/_/g, ' ') ?? '';
  const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  return format !== '' && !squash(line).includes(squash(format)) ? `${format} · ${line}` : line;
}

/** Typing in a field: the `/` shortcut must not steal the key there. */
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);
const typing = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('textarea, select') !== null) return true;
  // A checkbox, radio or button has focus but nothing to type into.
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type);
};

/**
 * One search for everything, from the top bar (or `/`, or Ctrl+K): your own shows first with their
 * status and a +1, then the rest of the catalogue with Plan and Watch, then matching genres, which
 * open the Shelf filtered. Arrow keys walk the results, Enter opens one, Escape closes.
 */
export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const location = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const k = event.key;
      if ((k === 'k' || k === 'K') && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setOpen(true);
      } else if (k === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (typing(event.target)) return;
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="seek-open"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
        <span className="seek-open__text">Search shows and genres</span>
        <span className="sr-only min-[880px]:hidden">Search</span>
        <kbd aria-hidden="true">/</kbd>
      </button>
      {open && createPortal(<SearchDialog onClose={close} />, portalRoot())}
    </>
  );
}

function SearchDialog({ onClose: closeSearch }: { onClose: () => void }) {
  const { client } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [results, setResults] = useState<Results>({ phase: 'idle' });
  const [genres, setGenres] = useState<string[]>([]);
  const [recent, setRecent] = useState(readRecent);
  const [added, setAdded] = useState<readonly LibraryEntry[]>([]);
  const [focusTitle, setFocusTitle] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const term = q.trim().slice(0, MAX_QUERY);
  /** The words now in the box, and whether they found anything. */
  const latest = useRef({ term, found: false });
  /** Whether any results have shown yet. */
  const shown = useRef(false);
  // Closing keeps what was searched for, so it shows under "Recent" next time (the box itself opens empty).
  const onClose = useCallback(() => {
    if (latest.current.found) remember(latest.current.term);
    closeSearch();
  }, [closeSearch]);

  useEffect(() => {
    input.current?.focus();
    const scrollY = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = scrollY;
    };
  }, []);

  // Escape closes the dialog wherever the focus is, even if it has fallen back to the page.
  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onEscape);
    };
  }, [onClose]);

  // A show was just added: its row moved, so put the focus on the row's new control.
  useEffect(() => {
    if (focusTitle === null) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-title="${focusTitle}"]`);
    const target =
      row?.querySelector<HTMLElement>('.hit__plus:not(:disabled)') ??
      row?.querySelector<HTMLElement>('[data-hit]');
    if (target !== null && target !== undefined) {
      target.focus();
      setFocusTitle(null);
    }
  }, [focusTitle, added]);

  useEffect(() => {
    let live = true;
    client.titles
      .genres()
      .then((names) => {
        if (live) setGenres(names);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client]);

  useEffect(() => {
    // Shows added under the old words belong to those words only.
    setAdded([]);
    if (term === '') {
      setResults({ phase: 'idle' });
      return undefined;
    }
    let live = true;
    setResults((current) => (current.phase === 'ready' ? current : { phase: 'loading' }));
    const searched = term;
    const timer = setTimeout(
      () => {
        // Your own shows are quick; show them as soon as they are here, and the catalogue after.
        const fail = (error: unknown) => {
          if (live) setResults({ phase: 'error', message: describeError(error).message });
        };
        const own = client.library.list({ q: term, limit: 6 });
        const catalogue = client.titles.search({ q: term, limit: 10 });
        own
          .then((mine) => {
            if (live) {
              setResults((current) =>
                current.phase === 'ready' && current.term === searched
                  ? current
                  : { phase: 'ready', term: searched, mine: mine.data, titles: null },
              );
            }
          })
          .catch(() => undefined);
        Promise.all([own, catalogue])
          .then(([mine, titles]) => {
            if (live)
              setResults({ phase: 'ready', term: searched, mine: mine.data, titles: titles.data });
          })
          .catch(fail);
      },
      shown.current ? QUICK_DELAY_MS : DELAY_MS,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, term]);

  const go = (to: string) => {
    if (latest.current.found) remember(term);
    void navigate(to);
  };

  // Arrow keys: from the box into the results and back; Enter on a result follows its link.
  const hits = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[data-hit]') ?? []);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const all = hits();
    if (all.length === 0) return;
    event.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') (all[at + 1] ?? all[at] ?? all[0])?.focus();
    else if (at <= 0) input.current?.focus();
    else all[at - 1]?.focus();
  };

  const fresh = results.phase === 'ready' && results.term === term;
  const stale = results.phase === 'ready' && !fresh;
  if (fresh) shown.current = true;
  const catalogueLoading = fresh && results.titles === null;
  const waiting = term !== '' && (!fresh || catalogueLoading) && results.phase !== 'error';
  useEffect(() => {
    if (!waiting) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      setSlow(true);
    }, HINT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting]);

  const addedIds = new Set(added.map((e) => e.title.id));
  const found = results.phase === 'ready' ? results.mine : [];
  const everyMine = [
    ...added.filter((e) => !found.some((f) => f.title.id === e.title.id)),
    ...found,
  ];
  const mineIds = new Set(everyMine.map((e) => e.title.id));
  // Under "Not on my shelf" a show you just added stays where you pressed the button.
  const mine = results.phase === 'ready' && scope !== 'new' ? everyMine : [];
  const others =
    results.phase === 'ready' && scope !== 'mine'
      ? (results.titles ?? []).filter((title) =>
          scope === 'new'
            ? title.libraryStatus === null && (!mineIds.has(title.id) || addedIds.has(title.id))
            : !mineIds.has(title.id),
        )
      : [];
  const genreHits =
    term.length < 2 || scope === 'mine'
      ? []
      : genres.filter((name) => name.toLowerCase().includes(term.toLowerCase())).slice(0, 6);
  // A genre the words name (or begin) comes before the long list of shows.
  const genresFirst = genreHits.some((name) => name.toLowerCase().startsWith(term.toLowerCase()));
  const nothing =
    fresh &&
    !catalogueLoading &&
    mine.length === 0 &&
    others.length === 0 &&
    genreHits.length === 0;
  latest.current = {
    term,
    found: fresh && everyMine.length + (results.titles?.length ?? 0) + genreHits.length > 0,
  };
  const onAdded = (entry: LibraryEntry) => {
    setAdded((current) => [entry, ...current.filter((e) => e.title.id !== entry.title.id)]);
    setFocusTitle(entry.title.id);
  };

  const genreSection = genreHits.length > 0 && (
    <section aria-label="Genre matches">
      <h3 className="seek__group">Genres</h3>
      <ul className="seek__pills">
        {genreHits.map((name) => (
          <li key={name}>
            <Link
              data-hit=""
              aria-label={name}
              to={`/shelf?lens=find&genre=${encodeURIComponent(name)}`}
              onClick={() => {
                if (term !== '') remember(term);
              }}
            >
              <Marked text={name} term={term} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <div className="seek" onKeyDown={onKeyDown}>
      <button
        type="button"
        className="seek__scrim"
        tabIndex={-1}
        aria-label="Close search"
        onClick={onClose}
      />
      <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="seek__panel">
        <h2 id={headingId} className="sr-only">
          Search
        </h2>
        <form
          role="search"
          aria-label="Search Akiba"
          className="seek__field"
          onSubmit={(event) => {
            event.preventDefault();
            const first = hits()[0];
            if (fresh && first instanceof HTMLAnchorElement) first.click();
            else if (term !== '') go(`/shelf?lens=find&q=${encodeURIComponent(term)}`);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <input
            ref={input}
            type="search"
            aria-label="Search shows and genres"
            placeholder="Search shows, genres…"
            autoComplete="off"
            spellCheck={false}
            value={q}
            maxLength={MAX_QUERY}
            onChange={(event) => {
              setQ(event.target.value);
            }}
          />
          {q.length >= MAX_QUERY - 20 && (
            <span className="seek__count" aria-live="polite">
              {q.length}/{MAX_QUERY}
            </span>
          )}
          <button type="button" className="seek__esc" onClick={onClose}>
            Esc
          </button>
        </form>

        <div role="radiogroup" aria-label="Search in" className="seek__scopes">
          {SCOPES.map((item) => (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={scope === item.value}
              tabIndex={scope === item.value ? 0 : -1}
              onClick={() => {
                setScope(item.value);
              }}
              onKeyDown={(event) => {
                const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                if (step === 0) return;
                event.preventDefault();
                event.stopPropagation();
                const at = SCOPES.findIndex((x) => x.value === item.value);
                const next = SCOPES[(at + step + SCOPES.length) % SCOPES.length];
                if (next === undefined) return;
                setScope(next.value);
                const group = event.currentTarget.parentElement;
                requestAnimationFrame(() => {
                  group
                    ?.querySelectorAll<HTMLElement>('[role="radio"]')
                    [(at + step + SCOPES.length) % SCOPES.length]?.focus();
                });
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div ref={list} className="seek__results">
          {term === '' && (
            <div className="seek__idle">
              {recent.length > 0 ? (
                <>
                  <h3 className="seek__group">Recent</h3>
                  <ul className="seek__pills">
                    {recent.map((item) => (
                      <li key={item}>
                        <button
                          type="button"
                          data-hit=""
                          onClick={() => {
                            setQ(item);
                            input.current?.focus();
                          }}
                        >
                          {item}
                        </button>
                      </li>
                    ))}
                    <li>
                      <button
                        type="button"
                        className="seek__forget"
                        onClick={() => {
                          try {
                            localStorage.removeItem(RECENT_KEY);
                          } catch {
                            // Nothing to forget.
                          }
                          setRecent([]);
                        }}
                      >
                        Clear
                      </button>
                    </li>
                  </ul>
                </>
              ) : (
                <p className="text-mute">
                  Type a title in English, romaji or Japanese, or a genre such as “Romance”.
                </p>
              )}
            </div>
          )}
          {term !== '' && results.phase !== 'error' && (
            <p role="status" className="seek__hint">
              {slow && waiting ? 'Searching…' : ''}
            </p>
          )}
          {results.phase === 'error' && (
            <p role="alert" className="seek__note">
              {results.message}
            </p>
          )}
          {fresh && term !== '' && (
            <p role="status" className="sr-only">
              {nothing
                ? 'No results'
                : `${mine.length} on your shelf, ${others.length} in the catalogue, ${genreHits.length} ${genreHits.length === 1 ? 'genre' : 'genres'}`}
            </p>
          )}
          {nothing && (
            <p className="seek__note">
              Nothing matches “{term}”. Try another spelling, or the Japanese title.
            </p>
          )}
          {genresFirst && genreSection}
          {mine.length > 0 && (
            <section
              aria-label="Results on your shelf"
              aria-busy={stale}
              className={stale ? 'is-stale' : undefined}
              inert={stale}
            >
              <h3 className="seek__group">
                On your shelf <b>{mine.length}</b>
              </h3>
              <ul className="seek__list">
                {mine.map((entry) => (
                  <MineHit key={entry.id} entry={entry} term={term} stale={stale} onGo={go} />
                ))}
              </ul>
            </section>
          )}
          {others.length > 0 && (
            <section
              aria-label="In the catalogue"
              aria-busy={stale}
              className={stale ? 'is-stale' : undefined}
              inert={stale}
            >
              <h3 className="seek__group">
                In the catalogue <b>{others.length}</b>
              </h3>
              <ul className="seek__list">
                {others.map((title) => {
                  const entry = added.find((e) => e.title.id === title.id);
                  return entry !== undefined ? (
                    <MineHit key={title.id} entry={entry} term={term} stale={stale} onGo={go} />
                  ) : (
                    <TitleHit
                      key={title.id}
                      title={title}
                      term={term}
                      stale={stale}
                      onGo={go}
                      onAdded={onAdded}
                    />
                  );
                })}
              </ul>
            </section>
          )}
          {!genresFirst && genreSection}
          {fresh && !nothing && scope !== 'mine' && (
            <Link
              data-hit=""
              className="seek__all"
              to={`/shelf?lens=find&q=${encodeURIComponent(term)}`}
              onClick={() => {
                remember(term);
              }}
            >
              See every result for “{term}” →
            </Link>
          )}
        </div>
        <p className="seek__keys" aria-hidden="true">
          <kbd>↑</kbd>
          <kbd>↓</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close
        </p>
      </div>
    </div>
  );
}

/** The part of a name that matches, in the accent colour. */
function Marked({ text, term }: { text: string; term: string }) {
  const at = term === '' ? -1 : text.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + term.length)}</mark>
      {text.slice(at + term.length)}
    </>
  );
}

function Cover({ title }: { title: TitleCard }) {
  return (
    <span className="seek__cover" aria-hidden="true">
      <CoverImage url={title.coverUrl} name={searchName(title)} plain="cover-ph" note={false} />
    </span>
  );
}

/** One of your own shows: its status, how far you are, and a +1 while you are watching it. */
function MineHit({
  entry,
  term,
  stale,
  onGo,
}: {
  entry: LibraryEntry;
  term: string;
  stale: boolean;
  onGo: (to: string) => void;
}) {
  const name = searchName(entry.title);
  const track = useEntryProgress(entry);
  const { suggest, complete } = track;
  useEffect(() => {
    if (suggest) void complete();
  }, [suggest, complete]);
  const status: EntryStatus = track.status;
  const total = entry.effectiveTotal ?? entry.episodesAired;
  return (
    <li className="hit" data-title={entry.title.id}>
      <Cover title={entry.title} />
      <span className="hit__text">
        <Link
          data-hit=""
          to={`/title/${entry.title.id}`}
          className="hit__name"
          onClick={(event) => {
            event.preventDefault();
            onGo(`/title/${entry.title.id}`);
          }}
        >
          <Marked text={name} term={term} />
        </Link>
        <span className="hit__meta">
          {hitMeta(entry.title)}
          {status === 'watching' && ` · ${track.progress} of ${total ?? '?'} watched`}
        </span>
      </span>
      <span className={`chip chip--${status}`}>{ENTRY_LABEL[status]}</span>
      {status === 'watching' && track.canAdvance && (
        <button
          type="button"
          className="hit__plus"
          aria-label={`+1 episode of ${name}`}
          disabled={track.busy || stale}
          onClick={() => void track.plusOne()}
        >
          +1
        </button>
      )}
      {track.error !== null && (
        <span role="alert" className="hit__error">
          {track.error}
        </span>
      )}
    </li>
  );
}

/** A show that is not on your shelf: Plan or Watch puts it there. */
function TitleHit({
  title,
  term,
  stale,
  onGo,
  onAdded,
}: {
  title: TitleCard;
  term: string;
  stale: boolean;
  onGo: (to: string) => void;
  onAdded: (entry: LibraryEntry) => void;
}) {
  const { client } = useAuth();
  const name = searchName(title);
  const [added, setAdded] = useState<EntryStatus | null>(title.libraryStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = (status: EntryStatus) => {
    setBusy(true);
    setError(null);
    client.library
      .add(title.id, status)
      .then((entry) => {
        setAdded(status);
        onAdded(entry);
      })
      .catch((caught: unknown) => {
        setError(describeError(caught).message);
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <li className="hit" data-title={title.id}>
      <Cover title={title} />
      <span className="hit__text">
        <Link
          data-hit=""
          to={`/title/${title.id}`}
          className="hit__name"
          onClick={(event) => {
            event.preventDefault();
            onGo(`/title/${title.id}`);
          }}
        >
          <Marked text={name} term={term} />
        </Link>
        <span className="hit__meta">{hitMeta(title)}</span>
      </span>
      {added !== null ? (
        <span className={`chip chip--${added}`}>{ENTRY_LABEL[added]}</span>
      ) : (
        <span className="hit__adds">
          <button
            type="button"
            disabled={busy || stale}
            aria-label={`Plan ${name}`}
            onClick={() => {
              add('planned');
            }}
          >
            Plan
          </button>
          <button
            type="button"
            className="is-main"
            disabled={busy || stale}
            aria-label={`Watch ${name}`}
            onClick={() => {
              add('watching');
            }}
          >
            Watch
          </button>
        </span>
      )}
      {error !== null && (
        <span role="alert" className="hit__error">
          {error}
        </span>
      )}
    </li>
  );
}

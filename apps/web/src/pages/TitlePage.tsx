import { ApiError } from '@akiba/api-client';
import {
  ROLE_LABEL,
  type EntryStatus,
  type RelationsResponse,
  type TitleCharactersResponse,
  type TitleDetailResponse,
} from '@akiba/shared';
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useParams } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { CoverImage } from '../components/CoverImage';
import { PosterCard, PosterGrid } from '../components/PosterCard';
import { ShelfPanel } from '../components/ShelfPanel';
import { WatchButton } from '../components/WatchButton';
import { Button, Notice } from '../components/ui';
import { describeError } from '../lib/errors';
import { useMediaQuery } from '../lib/media';
import { usePageTitle } from '../lib/page';
import {
  KIND_LABEL,
  RELATION_LABEL,
  SEASON_LABEL,
  STATUS_LABEL,
  displayTitle,
  otherTitles,
} from '../lib/titles';
import { accountZone, formatAirTime } from '../lib/schedule';

type Load =
  | { phase: 'loading' }
  | { phase: 'missing' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; response: TitleDetailResponse };

type Tab = 'cast' | 'related';

/**
 * How many characters show before "Show all" (fewer on a phone, where they stack in one column),
 * and how long a synopsis is before it folds.
 */
const CAST_FIRST = 8;
const CAST_FIRST_PHONE = 4;
const SYNOPSIS_FOLD = 380;

/** "20 Oct 1999" for `1999-10-20`. */
const readableDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/**
 * A title page (FR-DISC-004, -005, -007): a compact header, the user's own shelf beside it, the
 * synopsis and facts, then characters and related titles as two tabs so the page stays short.
 * Characters and relations load separately so a slow or failed lookup never hides the page.
 */
export function TitlePage() {
  const { titleId = '' } = useParams();
  const { client, profile } = useAuth();
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [relations, setRelations] = useState<RelationsResponse | 'failed' | null>(null);
  const [cast, setCast] = useState<TitleCharactersResponse | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>('cast');
  const [relationFilter, setRelationFilter] = useState('all');
  const [castAll, setCastAll] = useState(false);
  const [synopsisOpen, setSynopsisOpen] = useState(false);
  const [shelfStatus, setShelfStatus] = useState<EntryStatus | null>(null);
  const phone = useMediaQuery('(max-width: 639px)');
  const castFirst = phone ? CAST_FIRST_PHONE : CAST_FIRST;

  useEffect(() => {
    let live = true;
    setLoad({ phase: 'loading' });
    setRelations(null);
    setCast(null);
    setTab('cast');
    setRelationFilter('all');
    setCastAll(false);
    setSynopsisOpen(false);
    client.titles
      .detail(titleId)
      .then((response) => {
        if (live) setLoad({ phase: 'ready', response });
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (error instanceof ApiError && error.status === 404) setLoad({ phase: 'missing' });
        else
          setLoad({
            phase: 'error',
            message:
              error instanceof ApiError && error.code === 'SOURCES_UNAVAILABLE'
                ? 'The anime catalog is temporarily unavailable and this title has not been saved yet. Try again in a moment.'
                : describeError(error).message,
          });
      });
    client.titles
      .relations(titleId)
      .then((response) => {
        if (live) setRelations(response);
      })
      .catch(() => {
        if (live) setRelations('failed');
      });
    client.titles
      .characters(titleId)
      .then((response) => {
        if (live) setCast(response);
      })
      .catch(() => {
        if (live) setCast('failed');
      });
    return () => {
      live = false;
    };
  }, [client, titleId, attempt]);

  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  const name = load.phase === 'ready' ? displayTitle(load.response.data) : 'Title';
  usePageTitle(name);

  if (load.phase === 'loading') {
    return (
      <div
        aria-busy="true"
        role="status"
        aria-label="Loading title"
        className="grid max-w-4xl gap-6 min-[560px]:grid-cols-[200px_1fr]"
      >
        <div className="bg-rule/50 aspect-[2/3] rounded-sm" />
        <div className="grid content-start gap-3" aria-hidden="true">
          <div className="bg-rule/50 h-8 w-3/4 rounded-sm" />
          <div className="bg-rule/50 h-4 w-1/2 rounded-sm" />
          <div className="bg-rule/50 h-24 rounded-sm" />
        </div>
      </div>
    );
  }
  if (load.phase === 'missing') {
    return (
      <div className="grid max-w-prose gap-3">
        <h1 className="h-title">Title not found</h1>
        <p className="text-mute">This title does not exist, or it is not available.</p>
        <p>
          <Link to="/shelf?lens=find" className="underline underline-offset-4">
            Back to Find more
          </Link>
        </p>
      </div>
    );
  }
  if (load.phase === 'error') {
    return (
      <div className="grid max-w-prose gap-4">
        <h1 className="h-title">Title</h1>
        <Notice tone="error">{load.message}</Notice>
        <div>
          <Button onClick={retry}>Try again</Button>
        </div>
      </div>
    );
  }

  const { data: title, meta } = load.response;
  const facts: [string, ReactNode][] = [
    ['Format', title.format ?? KIND_LABEL[title.kind]],
    ['Status', STATUS_LABEL[title.status]],
  ];
  // Count and length share one fact: "12 × 23 min" rather than two cells.
  if (title.episodesTotal !== null || title.durationMin !== null) {
    facts.push([
      'Episodes',
      [
        title.episodesTotal === null ? null : String(title.episodesTotal),
        title.durationMin === null ? null : `${title.durationMin} min`,
      ]
        .filter((part) => part !== null)
        .join(' × '),
    ]);
  }
  if (title.seasonYear !== null) {
    facts.push([
      'Season',
      title.season === null
        ? String(title.seasonYear)
        : `${SEASON_LABEL[title.season]} ${title.seasonYear}`,
    ]);
  }
  if (title.startDate !== null) facts.push(['Started', readableDate(title.startDate)]);
  if (title.endDate !== null) facts.push(['Ended', readableDate(title.endDate)]);
  if (title.averageScore !== null) facts.push(['Community score', `${title.averageScore} / 100`]);
  if (title.studios.length > 0) {
    facts.push([
      'Studios',
      title.studios.map((studio, index) => (
        <span key={studio.id}>
          {index > 0 && ', '}
          <Link
            to={`/studio/${studio.id}`}
            className="inline-block py-0.5 underline underline-offset-4"
          >
            {studio.name}
          </Link>
        </span>
      )),
    ]);
  }

  const castCount = cast !== null && cast !== 'failed' ? cast.data.length : null;
  const relatedCount =
    relations !== null && relations !== 'failed'
      ? relations.data.reduce((sum, group) => sum + group.titles.length, 0)
      : null;
  const synopsis = title.synopsis;
  const foldSynopsis = synopsis !== null && synopsis.length > SYNOPSIS_FOLD;

  const tabs: { id: Tab; label: string; count: number | null }[] = [
    { id: 'cast', label: 'Characters', count: castCount },
    { id: 'related', label: 'Related titles', count: relatedCount },
  ];
  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next: Tab = tab === 'cast' ? 'related' : 'cast';
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  return (
    <article className="grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-8 min-[960px]:grid-cols-[minmax(0,1fr)_340px]">
      <header className="grid grid-cols-[104px_minmax(0,1fr)] items-end gap-4 min-[560px]:grid-cols-[148px_minmax(0,1fr)] min-[560px]:gap-6 min-[960px]:col-span-2">
        <div className="bg-raised-2 aspect-[2/3] overflow-hidden rounded-md shadow-xl">
          {title.coverUrl === null ? (
            <div className="text-mute font-display grid h-full place-items-center p-3 text-center text-lg font-extrabold uppercase">
              {name}
            </div>
          ) : (
            <img
              src={title.coverUrl}
              alt={`Cover of ${name}`}
              className="size-full object-cover"
              style={{ viewTransitionName: 'poster' }}
            />
          )}
        </div>
        <div className="grid content-end gap-3">
          <div>
            <h1 className="h-title">{name}</h1>
            {otherTitles(title).map((other) => (
              <p key={other.text} lang={other.lang} className="text-mute">
                {other.text}
              </p>
            ))}
          </div>
          {meta.stale && (
            <Notice>
              This is the copy saved earlier: the anime catalog could not be reached just now, so
              some details may be out of date.
            </Notice>
          )}
          {title.nextAiring !== null && (
            <p>
              Episode {title.nextAiring.episode} airs{' '}
              <time dateTime={title.nextAiring.airsAt}>
                {formatAirTime(title.nextAiring.airsAt, accountZone(profile?.timeZone).zone)}
              </time>
              .
            </p>
          )}
          {title.nextAiring === null && title.status === 'releasing' && (
            <p className="text-mute">On a break · next episode date not announced</p>
          )}
          <div>
            <WatchButton
              links={title.streamingLinks}
              crunchyrollUrl={title.crunchyrollUrl}
              again={shelfStatus === 'completed'}
            />
          </div>
          {title.genres.length > 0 && (
            <ul aria-label="Genres" className="flex list-none flex-wrap gap-2 p-0 text-sm">
              {title.genres.map((genre) => (
                <li key={genre} className="border-rule rounded-full border px-3 py-0.5">
                  {genre}
                </li>
              ))}
            </ul>
          )}
        </div>
      </header>

      <div className="min-[960px]:col-start-2 min-[960px]:row-start-2">
        <ShelfPanel key={title.id} title={title} onStatus={setShelfStatus} />
      </div>

      <div className="grid min-w-0 content-start gap-10 min-[960px]:col-start-1 min-[960px]:row-start-2">
        <section aria-labelledby="synopsis-heading" className="grid gap-4">
          <h2 id="synopsis-heading" className="h-section">
            Synopsis
          </h2>
          {synopsis !== null && (
            <div className="grid max-w-prose gap-2">
              <div
                id="synopsis-text"
                className={`grid gap-3 ${
                  foldSynopsis && !synopsisOpen
                    ? 'relative max-h-40 overflow-hidden after:from-paper/0 after:to-paper after:absolute after:inset-x-0 after:bottom-0 after:h-16 after:bg-gradient-to-b after:content-[""]'
                    : ''
                }`}
              >
                {synopsis.split(/\n{2,}/).map((paragraph, index) => (
                  <p key={index} className="whitespace-pre-line">
                    {paragraph}
                  </p>
                ))}
              </div>
              {foldSynopsis && (
                <div>
                  <Button
                    variant="link"
                    className="tap"
                    aria-expanded={synopsisOpen}
                    aria-controls="synopsis-text"
                    onClick={() => {
                      setSynopsisOpen((open) => !open);
                    }}
                  >
                    {synopsisOpen ? 'Show less' : 'Read the rest'}
                  </Button>
                </div>
              )}
            </div>
          )}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm min-[560px]:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] min-[560px]:gap-x-8 min-[560px]:gap-y-4">
            {facts.map(([term, value]) => (
              <div key={term} className={term === 'Studios' ? 'col-span-full' : undefined}>
                <dt className="text-mute">{term}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-label="Characters and related titles" className="grid gap-6">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div
              role="tablist"
              aria-label="Characters and related titles"
              className="border-rule bg-raised inline-flex max-w-full gap-1 overflow-x-auto rounded-full border p-1"
            >
              {tabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  id={`tab-${item.id}`}
                  aria-selected={tab === item.id}
                  aria-controls={`panel-${item.id}`}
                  tabIndex={tab === item.id ? 0 : -1}
                  onClick={() => {
                    setTab(item.id);
                  }}
                  onKeyDown={onTabKey}
                  className="aria-selected:bg-ink aria-selected:text-paper hover:bg-raised-2 focus-visible:outline-(--ring) min-h-11 rounded-full px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 aria-selected:font-bold"
                >
                  {item.label}
                  {item.count !== null && <span className="opacity-70"> {item.count}</span>}
                </button>
              ))}
            </div>
            {title.franchiseId !== null && (
              <Link
                to={`/franchise/${title.franchiseId}`}
                className="tap underline underline-offset-4"
              >
                See the whole franchise
              </Link>
            )}
          </div>

          {tab === 'cast' && (
            <div role="tabpanel" id="panel-cast" aria-labelledby="tab-cast" className="grid gap-4">
              {cast === null && (
                <p role="status" aria-busy="true" className="text-mute">
                  Loading characters…
                </p>
              )}
              {cast === 'failed' && <Notice>The characters could not be loaded just now.</Notice>}
              {castCount === 0 && (
                <p className="text-mute">No characters are listed for this title yet.</p>
              )}
              {cast !== null && cast !== 'failed' && cast.data.length > 0 && (
                <ul
                  aria-label="Characters"
                  className="grid list-none grid-cols-1 gap-x-8 gap-y-3 p-0 min-[640px]:grid-cols-2"
                >
                  {(castAll ? cast.data : cast.data.slice(0, castFirst)).map((character) => (
                    <li
                      key={character.id}
                      className="has-[:focus-visible]:outline-(--ring) border-rule relative grid grid-cols-[48px_1fr] gap-3 border-b pb-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-4"
                    >
                      <div className="bg-raised border-rule relative aspect-square overflow-hidden rounded-sm border">
                        <CoverImage
                          url={character.imageUrl}
                          name={character.name}
                          plain="cover-ph"
                          initials
                          note={false}
                        />
                      </div>
                      <div className="grid content-center">
                        <Link
                          to={`/character/${character.id}`}
                          className="-my-3 py-3 font-medium focus-visible:shadow-none focus-visible:outline-none after:absolute after:inset-0"
                        >
                          {character.name}
                        </Link>
                        <p className="text-mute text-sm">
                          {ROLE_LABEL[character.role]}
                          {character.voiceActors[0] !== undefined &&
                            ` · voiced by ${character.voiceActors[0].name}`}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {castCount !== null && castCount > castFirst && !castAll && (
                <div>
                  <Button
                    onClick={() => {
                      setCastAll(true);
                    }}
                  >
                    Show all {castCount} characters
                  </Button>
                </div>
              )}
            </div>
          )}

          {tab === 'related' && (
            <div
              role="tabpanel"
              id="panel-related"
              aria-labelledby="tab-related"
              className="grid gap-6"
            >
              {relations === null && (
                <p role="status" aria-busy="true" className="text-mute">
                  Loading related titles…
                </p>
              )}
              {relations === 'failed' && (
                <Notice>Related titles could not be loaded just now.</Notice>
              )}
              {relations !== null && relations !== 'failed' && relations.data.length === 0 && (
                <p className="text-mute">Nothing is related to this title yet.</p>
              )}
              {relations !== null && relations !== 'failed' && relations.data.length > 1 && (
                <div role="group" aria-label="Kind of relation" className="flex flex-wrap gap-2">
                  {[
                    { key: 'all', label: 'All', count: relatedCount ?? 0 },
                    ...relations.data.map((group) => ({
                      key: group.relationType,
                      label: RELATION_LABEL[group.relationType] ?? group.relationType,
                      count: group.titles.length,
                    })),
                  ].map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      aria-pressed={relationFilter === chip.key}
                      onClick={() => {
                        setRelationFilter(chip.key);
                      }}
                      className="border-rule hover:border-ink aria-pressed:bg-ink aria-pressed:text-paper aria-pressed:border-ink min-h-9 rounded-full border-[1.5px] px-3.5 text-sm whitespace-nowrap aria-pressed:font-bold"
                    >
                      {chip.label} · {chip.count}
                    </button>
                  ))}
                </div>
              )}
              {relations !== null &&
                relations !== 'failed' &&
                relations.data
                  .filter(
                    (group) => relationFilter === 'all' || group.relationType === relationFilter,
                  )
                  .map((group) => {
                    const label = RELATION_LABEL[group.relationType] ?? group.relationType;
                    return (
                      <div key={group.relationType} className="grid gap-3">
                        <h3 className="text-mute text-sm font-medium tracking-wide uppercase">
                          {label}
                        </h3>
                        {relationFilter === 'all' ? (
                          <ul
                            aria-label={label}
                            className="-mx-1 flex list-none snap-x gap-4 overflow-x-auto px-1 pt-1 pb-5"
                          >
                            {group.titles.map((related) => (
                              <li key={related.id} className="w-40 flex-none snap-start">
                                <PosterCard title={related} />
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <PosterGrid label={label}>
                            {group.titles.map((related) => (
                              <li key={related.id}>
                                <PosterCard title={related} />
                              </li>
                            ))}
                          </PosterGrid>
                        )}
                      </div>
                    );
                  })}
            </div>
          )}
        </section>
      </div>
    </article>
  );
}

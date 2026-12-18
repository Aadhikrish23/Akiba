import {
  DISPLAY_NAME_MAX_LENGTH,
  ENTRY_STATUSES,
  displayNameSchema,
  titleNameIn,
  TITLE_LANGUAGES,
  type EntryStatus,
  type ShareCreated,
  type ShareStatus,
  type TitleCard,
  type TitleLanguage,
} from '@akiba/shared';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Link, useEmbedded, useLocation, useNavigate, useOutletContext } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { CoverImage } from '../components/CoverImage';
import { ImportSection } from '../components/ImportSection';
import { Button, Field, Notice } from '../components/ui';
import type { ShellContext } from '../layout/AppShell';
import { ApiError, NotSignedInError } from '@akiba/api-client';
import { describeError } from '../lib/errors';
import { usePageTitle } from '../lib/page';
import { accountZone } from '../lib/schedule';
import { applyTheme, readTheme, watchTheme, type ThemeChoice } from '../lib/theme';
import { ENTRY_LABEL } from '../lib/titles';

const LANGUAGES: Record<TitleLanguage, { name: string; example: string; lang?: string }> = {
  romaji: { name: 'Romaji', example: 'Shingeki no Kyojin' },
  english: { name: 'English', example: 'Attack on Titan' },
  native: { name: 'Japanese', example: '進撃の巨人', lang: 'ja' },
};

const THEMES: readonly { value: ThemeChoice; name: string }[] = [
  { value: 'system', name: 'Match device' },
  { value: 'light', name: 'Light' },
  { value: 'dark', name: 'Dark' },
];

const TABS = [
  { id: 'you', name: 'You' },
  { id: 'look', name: 'Look' },
  { id: 'data', name: 'Your data' },
] as const;

type TabId = (typeof TABS)[number]['id'];

type FeedbackMessage = { tone: 'success' | 'error'; text: string; sessionEnded: boolean };
const feedbackClears = new Set<() => void>();

/**
 * One saved-or-failed message that is announced politely and goes away on the next change. Only
 * one section shows a message at a time: a new one anywhere clears the others, so an old "Saved."
 * is never read out next to a later failure.
 */
function useFeedback() {
  const [message, setMessage] = useState<FeedbackMessage | null>(null);
  useEffect(() => {
    const clear = () => {
      setMessage(null);
    };
    feedbackClears.add(clear);
    return () => {
      feedbackClears.delete(clear);
    };
  }, []);
  const show = (next: FeedbackMessage) => {
    for (const clear of feedbackClears) clear();
    setMessage(next);
  };
  return {
    message,
    ok: (text: string) => {
      show({ tone: 'success', text, sessionEnded: false });
    },
    fail: (error: unknown) => {
      show({
        tone: 'error',
        text: describeError(error).message,
        sessionEnded:
          error instanceof NotSignedInError || (error instanceof ApiError && error.status === 401),
      });
    },
    clear: () => {
      setMessage(null);
    },
  };
}

function Feedback({ feedback }: { feedback: ReturnType<typeof useFeedback> }) {
  const location = useLocation();
  if (feedback.message === null) return null;
  return (
    <Notice tone={feedback.message.tone}>
      {feedback.message.text}
      {feedback.message.sessionEnded && (
        <>
          {' '}
          <Link
            to="/login"
            state={{ from: location.pathname }}
            className="underline underline-offset-4"
          >
            Log in again
          </Link>
        </>
      )}
    </Notice>
  );
}

/** "GMT+9" for a zone, so the list says what each name means. */
function offsetOf(zone: string): string {
  try {
    return (
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
        .formatToParts(new Date())
        .find((part) => part.type === 'timeZoneName')?.value ?? ''
    );
  } catch {
    return '';
  }
}

/** Every zone the browser knows, plus the one saved on the account (an old free-text value stays selectable). */
function zoneOptions(saved: string): { value: string; label: string }[] {
  let names: string[];
  try {
    names = Intl.supportedValuesOf('timeZone');
  } catch {
    names = [];
  }
  const all = new Set(['UTC', ...names, saved]);
  return [...all]
    .sort()
    .map((value) => ({ value, label: `${value} (${offsetOf(value) || 'UTC'})` }));
}

/**
 * Settings (FR-ACCT-001, FR-EXPT-001, FR-SHARE-001/002, FR-ACCT-002): a pass that shows the
 * settings as they are, and three tabs: You, Look, Your data.
 */
export function SettingsPage() {
  usePageTitle('Settings');
  const { profile } = useAuth();
  if (profile === null) {
    return (
      <div className="set">
        <h1 className="sr-only">Settings</h1>
        <p role="status" aria-busy="true" className="text-mute">
          Loading your settings…
        </p>
      </div>
    );
  }
  return <SettingsView />;
}

/** The share link's state, read once here: the pass and the Share drawer both show it. */
function useShare() {
  const { client } = useAuth();
  const [status, setStatus] = useState<ShareStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    client.account
      .getShare()
      .then((value) => {
        if (live) setStatus(value);
      })
      .catch((failure: unknown) => {
        if (live) setError(failure);
      });
    return () => {
      live = false;
    };
  }, [client]);
  return { status, setStatus, error };
}

type Save = (
  feedback: ReturnType<typeof useFeedback>,
  changes: Parameters<ReturnType<typeof useAuth>['updateProfile']>[0],
  revert?: () => void,
  onFields?: (fields: Readonly<Record<string, string>>) => void,
) => void;

function SettingsView() {
  const { profile, updateProfile } = useAuth();
  // These answer at once, on the form and on the pass; the save happens behind them.
  const [name, setName] = useState(profile?.displayName ?? '');
  const [alerts, setAlerts] = useState(profile?.alertsEnabled ?? true);
  const [adult, setAdult] = useState(profile?.showAdult ?? false);
  const [language, setLanguage] = useState<TitleLanguage>(profile?.titleLanguage ?? 'romaji');
  const share = useShare();
  const location = useLocation();
  const navigate = useNavigate();
  const tab: TabId = TABS.find(({ id }) => `#${id}` === location.hash)?.id ?? 'you';
  if (profile === null) return null;

  const select = (id: TabId) => {
    void navigate({ hash: id }, { replace: true, state: location.state as unknown });
  };
  // `revert` puts a control back to what it was when its save fails (the error is still shown).
  const save: Save = (feedback, changes, revert, onFields) => {
    feedback.clear();
    updateProfile(changes)
      .then(() => {
        feedback.ok('Saved.');
      })
      .catch((error: unknown) => {
        revert?.();
        const { fields } = describeError(error);
        if (Object.keys(fields).length > 0) onFields?.(fields);
        feedback.fail(error);
      });
  };

  return (
    <div className="set">
      <h1 className="sr-only">Settings</h1>
      <Pass
        name={name}
        language={language}
        zone={profile.timeZone}
        alerts={alerts}
        shared={share.status?.active === true}
      />
      <div className="set-col">
        <Tabs current={tab} onSelect={select} />
        <Panel id="you" current={tab}>
          <YouPanel
            name={name}
            setName={setName}
            alerts={alerts}
            setAlerts={setAlerts}
            adult={adult}
            setAdult={setAdult}
            save={save}
          />
        </Panel>
        <Panel id="look" current={tab}>
          <LookPanel language={language} setLanguage={setLanguage} save={save} />
        </Panel>
        <Panel id="data" current={tab}>
          <DataPanel share={share} />
        </Panel>
      </div>
    </div>
  );
}

/** The time now in `zone`; empty when the browser does not know the zone. */
function useLocalTime(zone: string): string {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 15_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(now);
  } catch {
    return '';
  }
}

/** One show from your own shelf, to show what the title language does. */
function usePassShow(): TitleCard | null {
  const { client } = useAuth();
  const [show, setShow] = useState<TitleCard | null>(null);
  useEffect(() => {
    let live = true;
    client.library
      .list({ status: 'watching', limit: 1 })
      .then((page) => (page.data.length > 0 ? page : client.library.list({ limit: 1 })))
      .then((page) => {
        if (live) setShow(page.data[0]?.title ?? null);
      })
      .catch(() => {
        // The pass does without a show.
      });
    return () => {
      live = false;
    };
  }, [client]);
  return show;
}

function Pass({
  name,
  language,
  zone,
  alerts,
  shared,
}: {
  name: string;
  language: TitleLanguage;
  zone: string;
  alerts: boolean;
  shared: boolean;
}) {
  const show = usePassShow();
  // The zone times are really shown in: the browser's while the account is still on the default.
  const inUse = accountZone(zone).zone;
  const time = useLocalTime(inUse);
  const title = show === null ? null : titleNameIn(show, language);
  const facts = [
    ['Titles in', LANGUAGES[language].name],
    ['Time zone', inUse],
    ['Episode alerts', alerts ? 'On' : 'Off'],
    ['Shared shelf', shared ? 'Link on' : 'Private'],
  ] as const;
  return (
    <aside className="set-pass" aria-label="Your pass">
      <div className="set-pass__top">
        <p className="set-pass__kind">Akiba pass</p>
        <p className="set-pass__name">{name === '' ? 'Your name' : name}</p>
        <div className="set-pass__show">
          {show !== null && title !== null && (
            <span className="set-pass__cover">
              <CoverImage
                url={show.coverUrl}
                name={title}
                plain="set-pass__plain"
                initials
                note={false}
                decorative
              />
            </span>
          )}
          <div className="min-w-0">
            {title !== null && <b>{title}</b>}
            {time !== '' && <span>Local time {time}</span>}
          </div>
        </div>
      </div>
      <div className="set-pass__tear" />
      <dl>
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            {/* Keyed by its value, so a change flips in. */}
            <dd key={value}>{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}

function Tabs({ current, onSelect }: { current: TabId; onSelect: (id: TabId) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const at = TABS.findIndex(({ id }) => id === current);
    const moves: Partial<Record<string, number>> = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      Home: 0,
      End: TABS.length - 1,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = TABS[(next + TABS.length) % TABS.length];
    if (target === undefined) return;
    onSelect(target.id);
    list.current?.querySelector<HTMLElement>(`#tab-${target.id}`)?.focus();
  };
  return (
    <div ref={list} role="tablist" aria-label="Settings" className="set-tabs">
      {TABS.map(({ id, name }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`tab-${id}`}
          aria-selected={current === id}
          aria-controls={`panel-${id}`}
          tabIndex={current === id ? 0 : -1}
          onClick={() => {
            onSelect(id);
          }}
          onKeyDown={onKeyDown}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/** Every panel stays mounted, so what you typed (and a running import) survives a tab change. */
function Panel({ id, current, children }: { id: TabId; current: TabId; children: ReactNode }) {
  return (
    <div
      role="tabpanel"
      id={`panel-${id}`}
      aria-labelledby={`tab-${id}`}
      hidden={current !== id}
      className="set-panel"
    >
      {children}
    </div>
  );
}

function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="set-row set-row--switch">
      <span className="set-row__name">{label}</span>
      <input
        type="checkbox"
        role="switch"
        className="set-switch"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
    </label>
  );
}

function YouPanel({
  name,
  setName,
  alerts,
  setAlerts,
  adult,
  setAdult,
  save,
}: {
  name: string;
  setName: (name: string) => void;
  alerts: boolean;
  setAlerts: (on: boolean) => void;
  adult: boolean;
  setAdult: (on: boolean) => void;
  save: Save;
}) {
  const { profile } = useAuth();
  const { signOut } = useOutletContext<ShellContext>();
  // Inside Hina the session is Hina's: its own menu signs out.
  const embedded = useEmbedded();
  const feedback = useFeedback();
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  // The value last sent: leaving the field again must not repeat a save (and drop its message).
  const sent = useRef<string | null>(null);
  if (profile === null) return null;
  const inUse = accountZone(profile.timeZone);

  const saveName = (again: boolean) => {
    if (name === (profile.displayName ?? '')) return;
    if (!again && name === sent.current) return;
    sent.current = name;
    const checked = displayNameSchema.safeParse(name);
    if (!checked.success) {
      setNameError(`Name ${checked.error.issues[0]?.message ?? 'is not valid'}`);
      return;
    }
    setNameError(undefined);
    save(feedback, { displayName: name }, undefined, (fields) => {
      setNameError(fields['displayName']);
    });
  };

  return (
    <>
      <Feedback feedback={feedback} />
      <form
        className="set-row set-row--field"
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          saveName(true);
        }}
      >
        <label htmlFor="settings-name">Name</label>
        <input
          id="settings-name"
          className="set-box ui-field"
          value={name}
          onChange={(event) => {
            sent.current = null;
            setName(event.target.value);
            setNameError(undefined);
          }}
          onBlur={() => {
            saveName(false);
          }}
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          aria-invalid={nameError === undefined ? undefined : true}
          aria-describedby={nameError === undefined ? undefined : 'settings-name-error'}
          autoComplete="nickname"
          enterKeyHint="done"
        />
        {nameError !== undefined && (
          <p id="settings-name-error" className="text-danger w-full text-right text-sm font-medium">
            {nameError}
          </p>
        )}
      </form>
      <div className="set-row set-row--field">
        <label htmlFor="settings-zone">Time zone</label>
        <select
          id="settings-zone"
          className="set-box set-select ui-field"
          aria-describedby="settings-zone-note"
          value={profile.timeZone}
          onChange={(event) => {
            save(feedback, { timeZone: event.target.value });
          }}
        >
          {zoneOptions(profile.timeZone).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <p id="settings-zone-note" className="set-row__note">
          {inUse.fromBrowser
            ? `Using your browser’s zone, ${inUse.zone}. On air times follow it.`
            : `Using ${inUse.zone}. On air times follow it.`}
        </p>
      </div>
      <Switch
        label="New episode alerts"
        checked={alerts}
        onChange={(next) => {
          setAlerts(next);
          save(feedback, { alertsEnabled: next }, () => {
            setAlerts(!next);
          });
        }}
      />
      <Switch
        label="Show adult titles"
        checked={adult}
        onChange={(next) => {
          setAdult(next);
          save(feedback, { showAdult: next }, () => {
            setAdult(!next);
          });
        }}
      />
      {!embedded && (
        <div className="set-row set-row--last">
          <span className="set-row__name">Session</span>
          <Button type="button" onClick={signOut}>
            Log out
          </Button>
        </div>
      )}
    </>
  );
}

function LookPanel({
  language,
  setLanguage,
  save,
}: {
  language: TitleLanguage;
  setLanguage: (language: TitleLanguage) => void;
  save: Save;
}) {
  const feedback = useFeedback();
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);
  useEffect(() => watchTheme(setTheme), []);
  return (
    <>
      <Feedback feedback={feedback} />
      <p id="theme-label" className="set-label">
        Theme
      </p>
      <div role="group" aria-labelledby="theme-label" className="set-choices">
        {THEMES.map(({ value, name }) => (
          <button
            key={value}
            type="button"
            className="set-choice"
            aria-pressed={theme === value}
            onClick={() => {
              setTheme(value);
              applyTheme(value);
            }}
          >
            <span className={`set-screen set-screen--${value}`} aria-hidden="true">
              <i />
              <i />
            </span>
            <b>{name}</b>
          </button>
        ))}
      </div>
      <p id="language-label" className="set-label">
        Show titles in
      </p>
      <div role="group" aria-labelledby="language-label" className="set-choices">
        {TITLE_LANGUAGES.map((value) => (
          <button
            key={value}
            type="button"
            className="set-choice set-choice--lang"
            aria-pressed={language === value}
            onClick={() => {
              if (value === language) return;
              const previous = language;
              setLanguage(value);
              save(feedback, { titleLanguage: value }, () => {
                setLanguage(previous);
              });
            }}
          >
            <b lang={LANGUAGES[value].lang}>{LANGUAGES[value].example}</b>
            <span>{LANGUAGES[value].name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

type Drawer = 'import' | 'export' | 'share';

const TILES: readonly { id: Drawer; name: string; note: string }[] = [
  { id: 'import', name: 'Import', note: 'AniList, MyAnimeList, Akiba' },
  { id: 'export', name: 'Export', note: 'JSON or CSV' },
  { id: 'share', name: 'Share', note: 'A read-only link to your shelf' },
];

function DataPanel({ share }: { share: ReturnType<typeof useShare> }) {
  const [open, setOpen] = useState<Drawer | null>(null);
  // Inside Hina the account itself (sign-in, deletion) is Hina's.
  const embedded = useEmbedded();
  const showImport = useCallback(() => {
    setOpen((current) => current ?? 'import');
  }, []);
  return (
    <>
      <div className="set-tiles">
        {TILES.map(({ id, name, note }) => (
          <button
            key={id}
            type="button"
            className="set-tile"
            aria-expanded={open === id}
            aria-controls={`drawer-${id}`}
            onClick={() => {
              setOpen(open === id ? null : id);
            }}
          >
            <b>{name}</b>
            <span>{note}</span>
          </button>
        ))}
      </div>
      <div id="drawer-import" className="set-drawer" hidden={open !== 'import'}>
        <ImportSection onRunning={showImport} />
      </div>
      <div id="drawer-export" className="set-drawer" hidden={open !== 'export'}>
        <ExportSection />
      </div>
      <div id="drawer-share" className="set-drawer" hidden={open !== 'share'}>
        <ShareSection share={share} />
      </div>
      {!embedded && <DeleteSection />}
    </>
  );
}

function ExportSection() {
  const { client } = useAuth();
  const feedback = useFeedback();
  const [busy, setBusy] = useState<'json' | 'csv' | null>(null);
  const download = (format: 'json' | 'csv') => {
    feedback.clear();
    setBusy(format);
    client.account
      .exportFile(format)
      .then((file) => {
        const url = URL.createObjectURL(new Blob([file.text], { type: file.contentType }));
        const link = document.createElement('a');
        link.href = url;
        link.download = file.filename;
        document.body.append(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        feedback.ok(`Downloaded ${file.filename}.`);
      })
      .catch(feedback.fail)
      .finally(() => {
        setBusy(null);
      });
  };
  return (
    <section aria-labelledby="export-heading" className="grid gap-3">
      <h2 id="export-heading" className="sr-only">
        Export your data
      </h2>
      <Feedback feedback={feedback} />
      <div className="flex flex-wrap gap-3">
        <Button
          variant="primary"
          onClick={() => {
            download('json');
          }}
          busy={busy === 'json'}
        >
          Download JSON
        </Button>
        <Button
          onClick={() => {
            download('csv');
          }}
          busy={busy === 'csv'}
        >
          Download CSV
        </Button>
      </div>
    </section>
  );
}

function ShareSection({ share }: { share: ReturnType<typeof useShare> }) {
  const { client, state } = useAuth();
  const feedback = useFeedback();
  const { status, setStatus, error } = share;
  const [created, setCreated] = useState<ShareCreated | null>(null);
  const [statuses, setStatuses] = useState<EntryStatus[]>(['completed']);
  const [showRatings, setShowRatings] = useState(false);
  const [showReviews, setShowReviews] = useState(false);
  const [busy, setBusy] = useState(false);
  const verified = state.status === 'signed-in' && state.user.emailVerified;

  useEffect(() => {
    if (error !== null) feedback.fail(error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  const act = (work: () => Promise<void>) => {
    feedback.clear();
    setBusy(true);
    work()
      .catch(feedback.fail)
      .finally(() => {
        setBusy(false);
      });
  };
  const create = () =>
    act(async () => {
      const link = await client.account.putShare({ statuses, showRatings, showReviews });
      setCreated(link);
      setStatus({ active: true, scope: link.scope, createdAt: link.createdAt });
    });
  const revoke = () =>
    act(async () => {
      await client.account.revokeShare();
      setCreated(null);
      setStatus({ active: false, scope: null, createdAt: null });
      feedback.ok('The link is revoked. It stopped working at once.');
    });
  const toggle = (value: EntryStatus) => {
    setStatuses((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  };

  const pill = (label: string, checked: boolean, onChange: () => void) => (
    <label key={label} className="set-pill">
      <input type="checkbox" className="sr-only" checked={checked} onChange={onChange} />
      {label}
    </label>
  );

  return (
    <section aria-labelledby="share-heading" className="grid gap-4">
      <h2 id="share-heading" className="sr-only">
        Share your shelf
      </h2>
      <Feedback feedback={feedback} />
      {!verified && <p className="text-sm">Verify your email address to create a share link.</p>}
      {/* Until the address is verified the whole form is off, not just its button. */}
      <fieldset
        disabled={!verified}
        className="m-0 grid min-w-0 gap-4 border-0 p-0 disabled:opacity-60"
      >
        <legend className="sr-only">Share link options</legend>
        <fieldset className="set-pills">
          <legend className="sr-only">Include</legend>
          {ENTRY_STATUSES.map((value) =>
            pill(ENTRY_LABEL[value], statuses.includes(value), () => {
              toggle(value);
            }),
          )}
        </fieldset>
        <fieldset className="set-pills">
          <legend className="sr-only">Also show</legend>
          {pill('Ratings', showRatings, () => {
            setShowRatings(!showRatings);
          })}
          {pill('Reviews', showReviews, () => {
            setShowReviews(!showReviews);
          })}
        </fieldset>
        <div>
          <Button
            variant="primary"
            onClick={create}
            busy={busy}
            disabled={!verified || statuses.length === 0}
          >
            {status?.active === true ? 'Make a new link' : 'Create link'}
          </Button>
        </div>
      </fieldset>
      {status?.active === true && created === null && (
        <p className="text-mute text-sm">A link is on. It was only shown when it was made.</p>
      )}
      {created !== null && (
        <div role="status">
          <Field
            label="Your link (shown once)"
            readOnly
            value={created.url}
            onFocus={(event) => {
              event.currentTarget.select();
            }}
          />
        </div>
      )}
      {status?.active === true && (
        <div className="flex flex-wrap gap-3">
          {created !== null && (
            <Button
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(created.url)
                  .then(() => {
                    feedback.ok('Link copied.');
                  })
                  .catch(() => {
                    feedback.ok('Select the link and copy it.');
                  });
              }}
            >
              Copy link
            </Button>
          )}
          <Button onClick={revoke} busy={busy}>
            Turn sharing off
          </Button>
        </div>
      )}
    </section>
  );
}

function DeleteSection() {
  const { client, setDeleting } = useAuth();
  const navigate = useNavigate();
  const feedback = useFeedback();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  // Focus follows to the field when the password step opens, and back to the button when it closes.
  useEffect(() => {
    if (open) form.current?.querySelector('input')?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    feedback.clear();
    setBusy(true);
    // The session ends on purpose; this flag keeps the frame from bouncing to log-in first.
    setDeleting(true);
    client.account
      .deleteAccount(password)
      .then((result) => {
        void navigate('/account-deleted', {
          replace: true,
          state: { purgeAfter: result.purgeAfter },
        });
      })
      .catch((error: unknown) => {
        setDeleting(false);
        feedback.fail(error);
        setBusy(false);
      });
  };
  return (
    <section aria-labelledby="delete-heading">
      <h2 id="delete-heading" className="sr-only">
        Delete your account
      </h2>
      <div className="set-quiet set-quiet--danger">
        <button
          ref={opener}
          type="button"
          aria-expanded={open}
          aria-controls="drawer-delete"
          onClick={() => {
            setOpen(true);
          }}
        >
          Delete my account
        </button>
      </div>
      <div id="drawer-delete" className="set-drawer" hidden={!open}>
        {open && (
          <form ref={form} onSubmit={submit} className="grid max-w-sm gap-4">
            <p>Your data is erased after 14 days. You can restore it until then.</p>
            <Feedback feedback={feedback} />
            <Field
              label="Your password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
            />
            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                className="set-danger ui-btn"
                disabled={password === ''}
                aria-disabled={busy || undefined}
                aria-busy={busy || undefined}
                onClick={(event) => {
                  if (busy) event.preventDefault();
                }}
              >
                Delete account
              </button>
              <Button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setPassword('');
                }}
              >
                Keep it
              </Button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

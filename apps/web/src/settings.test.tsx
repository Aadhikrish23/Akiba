import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  USER,
  json,
  problem,
  renderApp,
  signedInHandler,
  violations,
  type Call,
} from './test/render';

const patches = (app: ReturnType<typeof renderApp>) =>
  app.to('/me').filter((call) => call.method === 'PATCH');

const echoProfile = (call: Call) =>
  call.method === 'PATCH' && call.path.endsWith('/me')
    ? json(200, { ...USER, ...(call.body as object) })
    : json(404, {});

const tab = (name: string) => screen.findByRole('tab', { name });

afterEach(() => {
  vi.restoreAllMocks();
});

/** Pretends the browser runs in `zone`, so the tests do not depend on the machine's own. */
const browserIn = (zone: string) => {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...real.call(this), timeZone: zone };
  });
};
const pass = () => screen.getByRole('complementary', { name: 'Your pass' });

describe('Settings: tabs', () => {
  // An axe audit of a page with 400 time zones: close to the 5 s default on a slow CI runner.
  it('has You, Look and Your data, and no Assistant tab or AI switches', async () => {
    const app = renderApp({ route: '/settings', handler: signedInHandler() });
    expect((await tab('You')).getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'You',
      'Look',
      'Your data',
    ]);
    const panel = screen.getByRole('tabpanel', { name: 'You' });
    expect((await tab('You')).getAttribute('aria-controls')).toBe(panel.id);
    expect(screen.queryByLabelText(/assistant|AI-written|AI model/i)).toBeNull();
    expect(app.to('/me/ai-consent')).toHaveLength(0);
    expect(await violations(app.container)).toEqual([]);
  }, 15_000);

  it('moves with the arrow keys, Home and End, wrapping round', async () => {
    const app = renderApp({ route: '/settings', handler: signedInHandler() });
    (await tab('You')).focus();
    // Scoped to the row of tabs: a role query over the whole page (400 time zones) is slow.
    const tabs = within(screen.getByRole('tablist'));
    for (const [key, name] of [
      ['{ArrowRight}', 'Look'],
      ['{ArrowRight}', 'Your data'],
      ['{ArrowRight}', 'You'],
      ['{ArrowLeft}', 'Your data'],
      ['{Home}', 'You'],
      ['{End}', 'Your data'],
    ] as const) {
      await app.user.keyboard(key);
      const current = tabs.getByRole('tab', { name });
      expect(document.activeElement).toBe(current);
      expect(current.getAttribute('aria-selected')).toBe('true');
      expect(current.tabIndex).toBe(0);
      const panel = document.getElementById(current.getAttribute('aria-controls') ?? '');
      expect(panel?.hidden).toBe(false);
    }
  });

  it('opens the tab named in the address', async () => {
    renderApp({ route: '/settings#look', handler: signedInHandler() });
    expect((await tab('Look')).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('group', { name: 'Theme' })).toBeTruthy();
  });
});

describe('Settings: pass', () => {
  it('shows the settings as they are, and follows them as they change', async () => {
    browserIn('UTC');
    const app = renderApp({ route: '/settings', handler: signedInHandler({}, echoProfile) });
    const name = await screen.findByLabelText('Name');
    const card = pass();
    expect(card.textContent).toContain('Reader');
    expect(card.textContent).toContain('Romaji');
    expect(card.textContent).toContain('UTC');
    expect(card.textContent).toContain('Private');
    expect(card.textContent).not.toContain('Assistant');
    await app.user.clear(name);
    expect(card.textContent).toContain('Your name');
    await app.user.type(name, 'Kai');
    expect(card.textContent).toContain('Kai');
    await app.user.click(screen.getByRole('switch', { name: 'New episode alerts' }));
    expect(within(card).getByText('Off')).toBeTruthy();
  });

  it('shows a show from your shelf in the title language you pick', async () => {
    const entry = {
      id: '4f2b8c1e-5a47-4d0e-9d57-0c5d9a3b7e13',
      status: 'watching',
      progress: 1,
      effectiveTotal: 25,
      totalOverridden: false,
      rating: null,
      isFavorite: false,
      alertsEnabled: null,
      startedAt: null,
      completedAt: null,
      addedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      title: {
        id: '4f2b8c1e-5a47-4d0e-9d57-0c5d9a3b7e14',
        kind: 'tv',
        titleRomaji: 'Sousou no Frieren',
        titleEnglish: 'Frieren: Beyond Journey’s End',
        titleNative: null,
        coverUrl: null,
        format: 'TV',
        status: 'finished',
        episodesTotal: 25,
        season: 'fall',
        seasonYear: 2023,
        averageScore: 90,
        libraryStatus: 'watching',
        libraryEntryId: '4f2b8c1e-5a47-4d0e-9d57-0c5d9a3b7e13',
      },
    };
    const app = renderApp({
      route: '/settings#look',
      handler: signedInHandler({}, (call) =>
        call.method === 'GET' && call.path.endsWith('/library')
          ? json(200, { data: [entry], nextCursor: null })
          : echoProfile(call),
      ),
    });
    await tab('Look');
    expect(await within(pass()).findByText('Sousou no Frieren')).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: /Attack on Titan/ }));
    expect(within(pass()).getByText('Frieren: Beyond Journey’s End')).toBeTruthy();
    expect(within(pass()).getByText(/^Local time \d\d:\d\d$/)).toBeTruthy();
  });

  it('says a link is on when the shelf is shared', async () => {
    renderApp({
      route: '/settings',
      handler: signedInHandler({}, (call) =>
        call.path.endsWith('/me/share')
          ? json(200, {
              active: true,
              scope: { statuses: ['completed'], showRatings: false, showReviews: false },
              createdAt: '2026-12-05T10:00:00.000Z',
            })
          : json(404, {}),
      ),
    });
    await tab('You');
    expect(await within(pass()).findByText('Link on')).toBeTruthy();
  });
});

describe('Settings: log out', () => {
  it('has Log out as a secondary button in a Session row', async () => {
    renderApp({ route: '/settings', handler: signedInHandler() });
    const panel = await screen.findByRole('tabpanel', { name: 'You' });
    const button = within(panel).getByRole('button', { name: 'Log out' });
    expect(button.closest('.set-row')?.textContent).toContain('Session');
    expect(button.className).toContain('rounded-full');
    expect(button.className).toContain('border-rule');
  });

  it('logs out from the You tab', async () => {
    const app = renderApp({
      route: '/settings',
      handler: signedInHandler({}, (call) =>
        call.path.endsWith('/auth/logout') ? new Response(null, { status: 204 }) : json(404, {}),
      ),
    });
    const panel = await screen.findByRole('tabpanel', { name: 'You' });
    await app.user.click(within(panel).getByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy();
    expect(app.to('/auth/logout')).toHaveLength(1);
  });
});

describe('Settings: look', () => {
  it('picks the title language and the theme', async () => {
    const app = renderApp({ route: '/settings#look', handler: signedInHandler({}, echoProfile) });
    const english = await screen.findByRole('button', { name: /English/ });
    await app.user.click(english);
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(patches(app)[0]?.body).toEqual({ titleLanguage: 'english' });
    expect(english.getAttribute('aria-pressed')).toBe('true');

    const dark = screen.getByRole('button', { name: 'Dark' });
    await app.user.click(dark);
    expect(dark.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await app.user.click(screen.getByRole('button', { name: 'Match device' }));
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
  });
});

describe('Settings: your data', () => {
  it('opens one drawer at a time and closes it again', async () => {
    const app = renderApp({ route: '/settings#data', handler: signedInHandler() });
    const share = await screen.findByRole('button', { name: /^Share/ });
    const exportTile = screen.getByRole('button', { name: /^Export/ });
    expect(screen.queryByRole('button', { name: 'Download JSON' })).toBeNull();
    await app.user.click(exportTile);
    expect(exportTile.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Download JSON' })).toBeTruthy();
    await app.user.click(share);
    expect(exportTile.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Download JSON' })).toBeNull();
    await app.user.click(share);
    expect(share.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  });

  it('moves focus to the password and back when the delete step opens and closes', async () => {
    const app = renderApp({ route: '/settings#data', handler: signedInHandler() });
    const opener = await screen.findByRole('button', { name: 'Delete my account' });
    await app.user.click(opener);
    const password = screen.getByLabelText('Your password');
    expect(document.activeElement).toBe(password);
    const confirm = screen.getByRole('button', { name: 'Delete account' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await app.user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByLabelText('Your password')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

/** Settings → Profile: the time zone is a list to pick from, and picking one saves it. */
describe('Settings: time zone', () => {
  it('is a dropdown of zones with their offsets, and saves the one you pick', async () => {
    const app = renderApp({
      route: '/settings',
      handler: signedInHandler({ timeZone: 'UTC' }, (call) =>
        call.method === 'PATCH' && call.path.endsWith('/me')
          ? json(200, { ...USER, ...(call.body as object) })
          : json(404, {}),
      ),
    });
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Time zone' });
    expect(select.value).toBe('UTC');
    const tokyo = [...select.options].find((option) => option.value === 'Asia/Tokyo');
    expect(tokyo?.textContent).toBe('Asia/Tokyo (GMT+9)');

    await app.user.selectOptions(select, 'Asia/Tokyo');
    await waitFor(() => {
      expect(app.to('/me').filter((call) => call.method === 'PATCH')).toHaveLength(1);
    });
    expect(app.to('/me').find((call) => call.method === 'PATCH')?.body).toEqual({
      timeZone: 'Asia/Tokyo',
    });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('keeps a zone saved before the list existed selectable instead of dropping it', async () => {
    renderApp({ route: '/settings', handler: signedInHandler({ timeZone: 'Mars/Olympus' }) });
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Time zone' });
    expect(select.value).toBe('Mars/Olympus');
  });
});

describe('Settings: the zone in use', () => {
  it('names the browser’s zone while the account is on the default', async () => {
    browserIn('Asia/Calcutta');
    renderApp({ route: '/settings', handler: signedInHandler({ timeZone: 'UTC' }) });
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Time zone' });
    const note = document.getElementById(select.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe(
      'Using your browser’s zone, Asia/Calcutta. On air times follow it.',
    );
    expect(within(pass()).getByText('Asia/Calcutta')).toBeTruthy();
    expect(within(pass()).queryByText('UTC')).toBeNull();
    expect(select.value).toBe('UTC');
  });

  it('names the account’s zone once one is picked', async () => {
    browserIn('Asia/Calcutta');
    renderApp({ route: '/settings', handler: signedInHandler({ timeZone: 'Asia/Tokyo' }) });
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Time zone' });
    const note = document.getElementById(select.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('Using Asia/Tokyo. On air times follow it.');
    expect(within(pass()).getByText('Asia/Tokyo')).toBeTruthy();
  });
});

describe('Settings: share', () => {
  it('switches the whole form off, with the reason once, until the email is verified', async () => {
    const app = renderApp({
      route: '/settings#data',
      handler: signedInHandler({ emailVerified: false }),
    });
    await app.user.click(await screen.findByRole('button', { name: /^Share/ }));
    const group = await screen.findByRole('group', { name: 'Share link options' });
    expect((group as HTMLFieldSetElement).disabled).toBe(true);
    expect(screen.getAllByText('Verify your email address to create a share link.')).toHaveLength(
      1,
    );
    expect(screen.getByRole('checkbox', { name: 'Ratings' }).matches(':disabled')).toBe(true);
  });
});

describe('Settings: name', () => {
  it('limits the name and says so next to the field, without asking the server', async () => {
    const app = renderApp({ route: '/settings', handler: signedInHandler() });
    const name = await screen.findByLabelText('Name');
    expect(name.getAttribute('maxlength')).toBe('50');
    // A paste can still get past maxlength in some browsers: the rule is checked on save too.
    (name as HTMLInputElement).removeAttribute('maxlength');
    fireEvent.change(name, { target: { value: 'y'.repeat(55) } });
    fireEvent.submit(name.closest('form') as HTMLFormElement);
    expect(await screen.findByText('Name must be at most 50 characters')).toBeTruthy();
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(app.to('/me').filter((call) => call.method === 'PATCH')).toHaveLength(0);
  });

  it('offers to log in again when the session cannot be renewed on save', async () => {
    const app = renderApp({
      route: '/settings',
      handler: signedInHandler({}, (call) =>
        call.method === 'PATCH' ? problem(401, 'UNAUTHENTICATED') : json(404, {}),
      ),
    });
    const name = await screen.findByLabelText('Name');
    await app.user.clear(name);
    await app.user.type(name, 'Kai{Enter}');
    const again = await screen.findByRole('link', { name: 'Log in again' });
    // Leaving the field for the link must not save again (that would take the link away).
    const sent = patches(app).length;
    await app.user.tab();
    expect(again.isConnected).toBe(true);
    expect(patches(app)).toHaveLength(sent);
    expect(screen.getByDisplayValue('Kai')).toBeTruthy();
  });
});

describe('Settings: name saves on its own', () => {
  it('saves when you leave the field, and only if it changed', async () => {
    const app = renderApp({ route: '/settings', handler: signedInHandler({}, echoProfile) });
    const name = await screen.findByLabelText('Name');
    await app.user.click(name);
    await app.user.tab();
    expect(patches(app)).toHaveLength(0);
    await app.user.clear(name);
    await app.user.type(name, 'Kai');
    await app.user.tab();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(patches(app)).toHaveLength(1);
    expect(patches(app)[0]?.body).toEqual({ displayName: 'Kai' });
  });
});

/** Settings → Profile: the two switches answer at once, and go back when the save fails. */
describe('Settings: switches', () => {
  const SWITCHES = [
    { label: 'New episode alerts', field: 'alertsEnabled', start: true },
    { label: 'Show adult titles', field: 'showAdult', start: false },
  ] as const;

  for (const { label, field, start } of SWITCHES) {
    it(`${field}: a failed save puts the checkbox back and shows the error`, async () => {
      const app = renderApp({
        route: '/settings',
        handler: signedInHandler({ [field]: start }, (call) =>
          call.method === 'PATCH' && call.path.endsWith('/me')
            ? problem(500, 'INTERNAL_ERROR')
            : json(404, {}),
        ),
      });
      const box = await screen.findByRole<HTMLInputElement>('switch', { name: label });
      expect(box.checked).toBe(start);

      await app.user.click(box);
      const profile = screen.getByRole('tabpanel', { name: 'You' });
      expect(await within(profile).findByRole('alert')).toBeTruthy();
      expect(app.to('/me').find((call) => call.method === 'PATCH')?.body).toEqual({
        [field]: !start,
      });
      await waitFor(() => {
        expect(box.checked).toBe(start);
      });
      expect(screen.queryByText('Saved.')).toBeNull();
    });

    it(`${field}: a successful save keeps the new value`, async () => {
      const app = renderApp({
        route: '/settings',
        handler: signedInHandler({ [field]: start }, (call) =>
          call.method === 'PATCH' && call.path.endsWith('/me')
            ? json(200, { ...USER, [field]: start, ...(call.body as object) })
            : json(404, {}),
        ),
      });
      const box = await screen.findByRole<HTMLInputElement>('switch', { name: label });
      await app.user.click(box);
      expect(await screen.findByText('Saved.')).toBeTruthy();
      expect(box.checked).toBe(!start);
      expect(within(screen.getByRole('tabpanel', { name: 'You' })).queryByRole('alert')).toBeNull();
    });
  }
});

/** Settings → Import: choose a file, see what would happen, import, watch it finish. */
describe('Settings: import a list', () => {
  const JOB = {
    id: '4f2b8c1e-5a47-4d0e-9d57-0c5d9a3b7e12',
    source: 'myanimelist',
    policy: 'keep_mine',
    status: 'running',
    createdAt: '2026-12-05T10:00:00.000Z',
    finishedAt: null,
    total: 10,
    added: 2,
    updated: 0,
    skipped: 1,
    notFound: 1,
    failed: 0,
    pending: 6,
    warnings: [],
  };
  const PREVIEW = {
    source: 'myanimelist',
    format: 'myanimelist_xml',
    counts: { total: 10, willAdd: 7, toLookUp: 4, alreadyHave: 2, notFound: 1 },
    wouldChange: { keep_mine: 0, newer_wins: 1, overwrite: 2 },
    warnings: ['Scores follow your AniList scoring system.'],
    problems: [{ position: 9, name: 'Mystery', reason: 'No ID' }],
  };
  const FILE = () => new File(['<myanimelist/>'], 'animelist.xml', { type: 'text/xml' });

  /** Your data → Import, opened by its tile. */
  const openImport = async (app: ReturnType<typeof renderApp>) => {
    await app.user.click(await screen.findByRole('button', { name: /^Import\s*AniList/ }));
  };
  const importTile = () => screen.getByRole('button', { name: /^Import\s*AniList/ });

  const handlerFor = (extra: (call: Call) => Response | undefined = () => undefined) =>
    signedInHandler({}, (call) => {
      const own = extra(call);
      if (own !== undefined) return own;
      if (call.method === 'GET' && call.path.endsWith('/me/import')) return json(200, { data: [] });
      if (call.path.endsWith('/me/import/preview')) return json(200, { data: PREVIEW });
      return json(404, {});
    });

  it('walks through the three steps and shows the report when the import is done', async () => {
    let polls = 0;
    const app = renderApp({
      route: '/settings#data',
      handler: handlerFor((call) => {
        if (call.method === 'POST' && call.path.endsWith('/me/import')) {
          return json(202, { data: JOB });
        }
        if (call.method === 'GET' && call.path.endsWith(`/me/import/${JOB.id}`)) {
          polls += 1;
          return json(200, {
            data: {
              ...JOB,
              status: 'done',
              finishedAt: '2026-12-05T10:01:00.000Z',
              pending: 0,
              added: 8,
            },
          });
        }
        return undefined;
      }),
    });
    await openImport(app);
    await app.user.click(screen.getByRole('radio', { name: /MyAnimeList/ }));
    await app.user.upload(screen.getByLabelText(/File to import/), FILE());
    await app.user.click(screen.getByRole('button', { name: 'See what would happen' }));

    // Step 2: the three counts, the warning, the conflict choice, a button that says how many.
    expect(await screen.findByText('Will add')).toBeTruthy();
    expect(screen.getByText('Scores follow your AniList scoring system.')).toBeTruthy();
    const preview = app.to('/me/import/preview')[0];
    expect(new URLSearchParams(preview?.search).get('source')).toBe('myanimelist');
    expect(screen.getByRole('button', { name: 'Import 7 titles' })).toBeTruthy();
    await app.user.click(screen.getByRole('radio', { name: /Overwrite from file/ }));
    await app.user.click(screen.getByRole('button', { name: 'Import 9 titles' }));

    const start = app.calls.find(
      (call) => call.method === 'POST' && call.path.endsWith('/me/import'),
    );
    expect(Object.fromEntries(new URLSearchParams(start?.search))).toEqual({
      source: 'myanimelist',
      policy: 'overwrite',
    });

    // Step 3: the progress bar, then done.
    const bar = await screen.findByRole('progressbar', { name: 'Import progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByText(/Adding titles, 40% done/)).toBeTruthy();
    expect(await screen.findByText('Done.', {}, { timeout: 6000 })).toBeTruthy();
    expect(polls).toBeGreaterThan(0);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100');
    expect(screen.getByRole('button', { name: 'Download unmatched titles' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import another file' })).toBeTruthy();
  });

  it('downloads the not-found list as a file once the import is done', async () => {
    const created: Blob[] = [];
    const saved = {
      create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
      revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
    };
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        created.push(blob);
        return 'blob:report';
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined });
    try {
      const app = renderApp({
        route: '/settings#data',
        handler: handlerFor((call) => {
          if (call.method === 'GET' && call.path.endsWith('/me/import')) {
            return json(200, { data: [JOB] });
          }
          if (call.path.endsWith(`/me/import/${JOB.id}`)) {
            return json(200, { data: { ...JOB, status: 'done', pending: 0, notFound: 3 } });
          }
          if (call.path.endsWith('/report.csv')) {
            return new Response('position,title\n9,Mystery\n', {
              status: 200,
              headers: {
                'content-type': 'text/csv',
                'content-disposition': 'attachment; filename="akiba-import-not-found.csv"',
              },
            });
          }
          return undefined;
        }),
      });
      await app.user.click(
        await screen.findByRole('button', { name: 'Download unmatched titles' }, { timeout: 6000 }),
      );
      await waitFor(() => {
        expect(app.to('/report.csv')).toHaveLength(1);
      });
      await waitFor(() => {
        expect(created).toHaveLength(1);
      });
      expect(await created[0]?.text()).toContain('9,Mystery');
    } finally {
      if (saved.create === undefined) Reflect.deleteProperty(URL, 'createObjectURL');
      else Object.defineProperty(URL, 'createObjectURL', saved.create);
      if (saved.revoke === undefined) Reflect.deleteProperty(URL, 'revokeObjectURL');
      else Object.defineProperty(URL, 'revokeObjectURL', saved.revoke);
    }
  });

  it('resumes an import that was still running when the page was closed', async () => {
    renderApp({
      route: '/settings#data',
      handler: handlerFor((call) =>
        call.method === 'GET' && call.path.endsWith('/me/import')
          ? json(200, { data: [JOB] })
          : undefined,
      ),
    });
    // The drawer opens by itself.
    expect(await screen.findByRole('progressbar', { name: 'Import progress' })).toBeTruthy();
    expect(importTile().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/You can leave this page/)).toBeTruthy();
  });

  it('says what is wrong with a refused file and offers nothing to import', async () => {
    const app = renderApp({
      route: '/settings#data',
      handler: handlerFor((call) =>
        call.path.endsWith('/me/import/preview')
          ? problem(422, 'IMPORT_FILE_INVALID', { detail: 'That is not a MyAnimeList export.' })
          : undefined,
      ),
    });
    await openImport(app);
    await app.user.click(screen.getByRole('radio', { name: /MyAnimeList/ }));
    await app.user.upload(screen.getByLabelText(/File to import/), FILE());
    await app.user.click(screen.getByRole('button', { name: 'See what would happen' }));
    expect(await screen.findByText('That is not a MyAnimeList export.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Import \d/ })).toBeNull();
  });

  it('refuses a file over the size limit without sending it, and has no accessibility violations', async () => {
    const app = renderApp({ route: '/settings#data', handler: handlerFor() });
    await openImport(app);
    screen.getByRole('radio', { name: 'Akiba file' });
    const big = new File(['x'], 'huge.json');
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    await app.user.upload(screen.getByLabelText(/File to import/), big);
    expect(await screen.findByText(/larger than 5 MB/)).toBeTruthy();
    expect(app.to('/me/import/preview')).toHaveLength(0);
    expect(await violations(app.container)).toEqual([]);
  });

  it('shows the AniList caution before anything is uploaded', async () => {
    const app = renderApp({ route: '/settings#data', handler: handlerFor() });
    await openImport(app);
    await app.user.click(screen.getByRole('radio', { name: /AniList/ }));
    expect(screen.getByText(/does not convert them/)).toBeTruthy();
  });
});

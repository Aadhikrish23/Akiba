import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  USER,
  json,
  problem,
  renderApp,
  signedInHandler,
  violations,
  type Call,
} from './test/render';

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

/** Settings → Profile: the two switches answer at once, and go back when the save fails. */
describe('Settings: switches', () => {
  const SWITCHES = [
    { label: /Tell me when a new episode/, field: 'alertsEnabled', start: true },
    { label: /Show adult-rated titles/, field: 'showAdult', start: false },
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
      const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: label });
      expect(box.checked).toBe(start);

      await app.user.click(box);
      const profile = screen.getByRole('region', { name: 'Profile' });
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
      const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: label });
      await app.user.click(box);
      expect(await screen.findByText('Saved.')).toBeTruthy();
      expect(box.checked).toBe(!start);
      expect(
        within(screen.getByRole('region', { name: 'Profile' })).queryByRole('alert'),
      ).toBeNull();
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
      route: '/settings',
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
    await app.user.click(await screen.findByRole('radio', { name: /MyAnimeList/ }));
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
    expect(screen.getByRole('button', { name: 'Download list' })).toBeTruthy();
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
        route: '/settings',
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
        await screen.findByRole('button', { name: 'Download list' }, { timeout: 6000 }),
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
      route: '/settings',
      handler: handlerFor((call) =>
        call.method === 'GET' && call.path.endsWith('/me/import')
          ? json(200, { data: [JOB] })
          : undefined,
      ),
    });
    expect(await screen.findByRole('progressbar', { name: 'Import progress' })).toBeTruthy();
    expect(screen.getByText(/You can leave this page/)).toBeTruthy();
  });

  it('says what is wrong with a refused file and offers nothing to import', async () => {
    const app = renderApp({
      route: '/settings',
      handler: handlerFor((call) =>
        call.path.endsWith('/me/import/preview')
          ? problem(422, 'IMPORT_FILE_INVALID', { detail: 'That is not a MyAnimeList export.' })
          : undefined,
      ),
    });
    await app.user.click(await screen.findByRole('radio', { name: /MyAnimeList/ }));
    await app.user.upload(screen.getByLabelText(/File to import/), FILE());
    await app.user.click(screen.getByRole('button', { name: 'See what would happen' }));
    expect(await screen.findByText('That is not a MyAnimeList export.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Import \d/ })).toBeNull();
  });

  it('refuses a file over the size limit without sending it, and has no accessibility violations', async () => {
    const app = renderApp({ route: '/settings', handler: handlerFor() });
    await screen.findByRole('radio', { name: /Akiba export/ });
    const big = new File(['x'], 'huge.json');
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    await app.user.upload(screen.getByLabelText(/File to import/), big);
    expect(await screen.findByText(/larger than 5 MB/)).toBeTruthy();
    expect(app.to('/me/import/preview')).toHaveLength(0);
    expect(await violations(app.container)).toEqual([]);
  });

  it('shows the AniList caution before anything is uploaded', async () => {
    const app = renderApp({ route: '/settings', handler: handlerFor() });
    await app.user.click(await screen.findByRole('radio', { name: /AniList/ }));
    expect(screen.getByText(/does not convert them/)).toBeTruthy();
  });
});

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderApp, signedInHandler, violations, type Call } from './test/render';

/** On air (/on-air): the week as a departures board in broadcast time, and +1 from a slot. */

const ENTRY = '11111111-1111-4111-8111-111111111111';
const TITLE = '00000000-0000-4000-8000-000000000001';

const card = {
  id: TITLE,
  kind: 'tv',
  titleRomaji: 'Show 1',
  titleEnglish: null,
  titleNative: null,
  coverUrl: null,
  coverColor: '#e4a128',
  format: 'TV',
  status: 'releasing',
  episodesTotal: 12,
  season: 'fall',
  seasonYear: 2026,
  averageScore: null,
  libraryStatus: 'watching',
  libraryEntryId: ENTRY,
};

const detail = (progress: number) => ({
  id: ENTRY,
  title: card,
  status: 'watching',
  progress,
  effectiveTotal: 12,
  totalOverridden: false,
  rating: null,
  isFavorite: false,
  alertsEnabled: null,
  startedAt: '2026-11-01T00:00:00.000Z',
  completedAt: null,
  addedAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
  review: null,
  notes: null,
  runs: [],
});

/**
 * The clock is pinned to the middle of a week (Wednesday noon, UTC), so what is "this week" and
 * what has aired never depends on the day the suite runs. Only Date is faked: timers stay real.
 */
const NOW = '2026-11-25T12:00:00.000Z';
const AIRED = '2026-11-25T11:00:00.000Z';

const slot = (extra: Record<string, unknown> = {}) => ({
  entryId: ENTRY,
  title: card,
  entryStatus: 'watching',
  episode: 8,
  airsAt: AIRED,
  progress: 7,
  watched: false,
  ...extra,
});

const serving = (
  slots: unknown[],
  onProgress?: (call: Call) => Response,
  onBreak: unknown[] = [],
) =>
  signedInHandler({ timeZone: 'UTC' }, (call) => {
    if (call.path.endsWith('/library/schedule')) return json(200, { data: slots, onBreak });
    if (call.path.endsWith('/progress') && onProgress !== undefined) return onProgress(call);
    // The page also lists what is waiting: nothing, here.
    if (call.path.endsWith('/inbox/unread-count')) return json(200, { data: { count: 0 } });
    if (call.path.endsWith('/inbox')) return json(200, { data: [], nextCursor: null });
    return json(404, {});
  });

const fromOf = (call: Call | undefined) =>
  new URLSearchParams(call?.search).get('from')?.slice(0, 10);
const lastFrom = (app: { to: (suffix: string) => Call[] }) =>
  fromOf(app.to('/library/schedule').at(-1));
const logged = (app: ReturnType<typeof renderApp>) =>
  app.to('/progress').filter((call) => call.method === 'POST');
const dayButton = (name: RegExp) => screen.findByRole('button', { name });
const plusOne = () => screen.queryAllByRole('button', { name: '+1 episode of Show 1' });

const clickDay = async (name: RegExp) => {
  await userEvent.click(await dayButton(name));
};

describe('On air: the week board', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the clock, today first, and asks for this week and the one before in the account zone', async () => {
    const app = renderApp({ route: '/on-air', handler: serving([slot()]) });
    expect(await screen.findByRole('heading', { level: 1, name: 'On air' })).toBeTruthy();
    expect(screen.getByLabelText('Time now 12:00')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Today' })).toBeTruthy();
    expect(await screen.findByRole('table', { name: /Episodes airing on Wednesday/ })).toBeTruthy();
    await waitFor(() => {
      expect(app.to('/library/schedule').length).toBeGreaterThan(1);
    });
    const spans = new Map(
      app.to('/library/schedule').map((call) => {
        const query = new URLSearchParams(call.search);
        return [
          fromOf(call),
          (Date.parse(query.get('to') ?? '') - Date.parse(query.get('from') ?? '')) / 3_600_000,
        ] as const;
      }),
    );
    expect(spans.get('2026-11-23')).toBe(7 * 24 + 6); // the week on the board
    expect(spans.get('2026-11-16')).toBe(14 * 24 + 6); // last week and this one, for "Waiting for you"
    expect(screen.getByText(/Broadcast times in UTC: 25:00 is 1 am the next morning/)).toBeTruthy();
  });

  it('the clock reads in the profile time zone', async () => {
    renderApp({
      route: '/on-air',
      handler: signedInHandler({ timeZone: 'Asia/Tokyo' }, (call) =>
        call.path.endsWith('/library/schedule')
          ? json(200, { data: [], onBreak: [] })
          : call.path.endsWith('/inbox')
            ? json(200, { data: [], nextCursor: null })
            : json(404, {}),
      ),
    });
    expect(await screen.findByLabelText('Time now 21:00')).toBeTruthy();
  });

  it('an account still on UTC reads the browser time zone, and the page says so', async () => {
    const original = process.env['TZ'];
    process.env['TZ'] = 'Asia/Tokyo';
    try {
      renderApp({ route: '/on-air', handler: serving([slot()]) });
      expect(await screen.findByLabelText('Time now 21:00')).toBeTruthy();
      expect(screen.getByText(/Broadcast times in Asia\/Tokyo \(your browser/)).toBeTruthy();
    } finally {
      process.env['TZ'] = original ?? 'UTC';
    }
  });

  it('tags today in the day buttons and counts what airs', async () => {
    renderApp({ route: '/on-air', handler: serving([slot()]) });
    const wed = await dayButton(/^WED.*today, 1 airing/);
    expect(wed.getAttribute('aria-pressed')).toBe('true');
    const mon = screen.getByRole('button', { name: /^MON.*none airing/ });
    expect(mon.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
  });

  it('lists a row with broadcast time, show link, EP and status; 25:00 style after midnight', async () => {
    renderApp({
      route: '/on-air',
      handler: serving([
        slot(),
        // 01:30 UTC on Thursday is the late night of Wednesday: 25:30, and 13 h 30 m away.
        slot({ episode: 9, airsAt: '2026-11-26T01:30:00.000Z' }),
      ]),
    });
    const table = await screen.findByRole('table', { name: /Episodes airing on Wednesday/ });
    const rows = within(table).getAllByRole('row');
    const first = rows.find((row) => within(row).queryByText('11:00') !== null)!;
    expect(within(first).getByRole('link', { name: 'Show 1' }).getAttribute('href')).toBe(
      `/title/${TITLE}`,
    );
    expect(within(first).getByText('EP 08', { selector: 'td' })).toBeTruthy();
    expect(within(first).getByText('Aired')).toBeTruthy();
    const late = rows.find((row) => within(row).queryByText('25:30') !== null)!;
    expect(within(late).getByText('in 13 h 30 m')).toBeTruthy();
    expect(within(late).queryByRole('button', { name: /\+1/ })).toBeNull();
  });

  it('says Watched, Aired, in X h Y m or Upcoming for each episode', async () => {
    renderApp({
      route: '/on-air',
      handler: serving([
        slot({ episode: 7, airsAt: '2026-11-25T08:00:00.000Z', progress: 7, watched: true }),
        slot(),
        slot({ episode: 9, airsAt: '2026-11-25T20:00:00.000Z', progress: 7 }),
        slot({ episode: 10, airsAt: '2026-11-26T04:00:00.000Z', progress: 7 }),
      ]),
    });
    const table = await screen.findByRole('table', { name: /Episodes airing on Wednesday/ });
    const text = within(table)
      .getAllByRole('row')
      .map((row) => row.textContent ?? '');
    expect(text.some((row) => /08:00|8:00/.test(row) && row.includes('Watched'))).toBe(true);
    expect(text.some((row) => row.includes('11:00') && row.includes('Aired'))).toBe(true);
    expect(text.some((row) => row.includes('20:00') && row.includes('in 8 h 0 m'))).toBe(true);
    // 04:00 on Thursday is the late night of Wednesday (28:00), 16 h away: still a countdown.
    expect(text.some((row) => row.includes('28:00') && row.includes('in 16 h 0 m'))).toBe(true);
  });

  it('says Upcoming for an episode more than a day away, and "Not started" for a planned show', async () => {
    renderApp({
      route: '/on-air',
      handler: serving([
        slot({
          entryStatus: 'planned',
          episode: 1,
          progress: 0,
          airsAt: '2026-11-27T10:00:00.000Z',
        }),
      ]),
    });
    await clickDay(/^FRI/);
    const table = await screen.findByRole('table', { name: /Episodes airing on Friday/ });
    expect(within(table).getByText('Upcoming')).toBeTruthy();
    expect(within(table).getByText('Not started')).toBeTruthy();
    expect(within(table).queryByRole('button', { name: /\+1/ })).toBeNull();
  });

  it('+1 on an aired episode logs it and the row turns Watched', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: serving([slot()], () => json(200, { data: detail(8), suggestComplete: false })),
    });
    const [button] = await screen.findAllByRole('button', { name: '+1 episode of Show 1' });
    await app.user.click(button!);
    await waitFor(() => {
      expect(plusOne()).toHaveLength(0);
    });
    expect(logged(app)).toHaveLength(1);
    expect(logged(app)[0]?.body).toEqual({ delta: 1 });
    expect(screen.getByText('Watched')).toBeTruthy();
    expect(screen.getByText('Show 1: episode 8 logged.')).toBeTruthy();
  });

  it('puts a failed +1 back and says why', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: serving([slot()], () => json(500, { code: 'INTERNAL', detail: 'no' })),
    });
    const [button] = await screen.findAllByRole('button', { name: '+1 episode of Show 1' });
    await app.user.click(button!);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(plusOne().length).toBeGreaterThan(0);
    expect(screen.queryByText('Watched')).toBeNull();
  });

  it('picking a day shows it; an empty day and an empty week say so', async () => {
    const app = renderApp({ route: '/on-air', handler: serving([slot()]) });
    await clickDay(/^FRI/);
    expect(await screen.findByRole('heading', { level: 2, name: 'Friday 27 Nov' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^FRI/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Nothing you follow airs on Friday.')).toBeTruthy();
    expect(app.container.textContent).not.toMatch(/~|\(expected\)|carried forward/);
  });

  it('says so when nothing airs this week', async () => {
    renderApp({ route: '/on-air', handler: serving([]) });
    expect(await screen.findByText(/Nothing you follow airs this week/)).toBeTruthy();
  });

  it('names Tomorrow and Yesterday', async () => {
    renderApp({ route: '/on-air', handler: serving([]) });
    await clickDay(/^THU/);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Tomorrow · Thu 26 Nov' }),
    ).toBeTruthy();
    await clickDay(/^TUE/);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Yesterday · Tue 24 Nov' }),
    ).toBeTruthy();
  });

  it('steps through weeks without a limit, and Today brings you back', async () => {
    const app = renderApp({ route: '/on-air', handler: serving([]) });
    await screen.findByRole('button', { name: 'Next week' });
    await waitFor(() => {
      expect(lastFrom(app)).toBe('2026-11-23');
    });
    expect(screen.getByText('Nov 23 – 29')).toBeTruthy();
    for (let i = 0; i < 10; i += 1) {
      await app.user.click(screen.getByRole('button', { name: 'Next week' }));
    }
    await waitFor(() => {
      expect(lastFrom(app)).toBe('2027-02-01');
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next week' }).disabled).toBe(
      false,
    );
    expect(screen.getByText('Feb 1 – 7')).toBeTruthy();
    for (let i = 0; i < 3; i += 1) {
      await app.user.click(screen.getByRole('button', { name: 'Previous week' }));
    }
    await waitFor(() => {
      expect(lastFrom(app)).toBe('2027-01-11');
    });
    await app.user.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => {
      expect(lastFrom(app)).toBe('2026-11-23');
    });
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
  });

  it('← and → move a day, crossing into the next and the previous week; T returns to today', async () => {
    const app = renderApp({ route: '/on-air', handler: serving([]) });
    await screen.findByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' });
    await app.user.keyboard('{ArrowRight}');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Tomorrow · Thu 26 Nov' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^THU/ }).getAttribute('aria-pressed')).toBe('true');
    // Thursday to Sunday is three more, one more reaches Monday of the next week.
    await app.user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('button', { name: /^SUN/ }).getAttribute('aria-pressed')).toBe('true');
    await app.user.keyboard('{ArrowRight}');
    await waitFor(() => {
      expect(lastFrom(app)).toBe('2026-11-30');
    });
    expect(screen.getByRole('button', { name: /^MON/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('heading', { level: 2, name: 'Monday 30 Nov' })).toBeTruthy();
    await app.user.keyboard('{ArrowLeft}');
    await waitFor(() => {
      expect(lastFrom(app)).toBe('2026-11-23');
    });
    expect(screen.getByRole('button', { name: /^SUN/ }).getAttribute('aria-pressed')).toBe('true');
    await app.user.keyboard('t');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^WED/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('keys are ignored while a field has focus', async () => {
    const app = renderApp({ route: '/on-air', handler: serving([]) });
    await screen.findByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' });
    await app.user.click(await screen.findByRole('checkbox', { name: 'Show read' }));
    await app.user.keyboard('{ArrowRight}t');
    expect(screen.getByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' })).toBeTruthy();
  });

  describe('a show on a break', () => {
    const quiet = { entryId: ENTRY, title: card, entryStatus: 'watching' };

    it('is listed with "On a break · next episode date not announced"', async () => {
      renderApp({ route: '/on-air', handler: serving([], undefined, [quiet]) });
      const heading = await screen.findByRole('heading', { name: 'Waiting on a date' });
      const list = heading.closest('section')!;
      expect(within(list).getByRole('link', { name: 'Show 1' }).getAttribute('href')).toBe(
        `/title/${TITLE}`,
      );
      expect(within(list).getByText('On a break · next episode date not announced')).toBeTruthy();
    });

    it('is absent when every followed show has a date', async () => {
      renderApp({ route: '/on-air', handler: serving([slot()]) });
      await screen.findByRole('table', { name: /Episodes airing on/ });
      expect(screen.queryByRole('heading', { name: 'Waiting on a date' })).toBeNull();
    });
  });

  it('shows the error and a retry when the week cannot load', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: signedInHandler({}, (call) =>
        call.path.endsWith('/inbox')
          ? json(200, { data: [], nextCursor: null })
          : json(500, { code: 'INTERNAL', detail: 'down' }),
      ),
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
    const before = app.to('/library/schedule').length;
    await app.user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(app.to('/library/schedule').length).toBeGreaterThan(before);
    });
  });

  it('has no axe violations (WCAG 2.2 AA)', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: serving(
        [slot(), slot({ episode: 9, airsAt: '2026-11-25T20:00:00.000Z' })],
        undefined,
        [{ entryId: ENTRY, title: card, entryStatus: 'watching' }],
      ),
    });
    await screen.findByRole('heading', { name: 'Waiting on a date' });
    await screen.findByRole('table', { name: /Episodes airing on Wednesday/ });
    expect(await violations(app.container)).toEqual([]);
  });

  it('/schedule goes to /on-air', async () => {
    renderApp({ route: '/schedule', handler: serving([]) });
    expect(await screen.findByRole('heading', { level: 1, name: 'On air' })).toBeTruthy();
  });

  it('Home shows one line of what airs this week, with a +1 on the next aired episode', async () => {
    const app = renderApp({
      route: '/',
      handler: signedInHandler({ timeZone: 'UTC' }, (call) => {
        if (call.path.endsWith('/library/schedule')) return json(200, { data: [slot()] });
        if (call.path.endsWith('/library')) return json(200, { data: [], nextCursor: null });
        if (call.path.endsWith('/progress'))
          return json(200, { data: { progress: 8 }, suggestComplete: false });
        return json(404, {});
      }),
    });
    const bar = await screen.findByRole('region', { name: 'Airing for you this week' });
    // The way to the whole week sits in the heading's row, not after the shows.
    const head = within(bar).getByRole('heading').parentElement!;
    expect(within(head).getByRole('link', { name: 'On air →' })).toBeTruthy();
    expect(within(head).queryByRole('listitem')).toBeNull();
    const item = within(bar).getByRole('listitem');
    expect(item.textContent).toMatch(/Show 1/);
    expect(item.textContent).toMatch(/Ep 8 · Aired/);
    expect(within(bar).getByRole('link', { name: 'On air →' }).getAttribute('href')).toBe(
      '/on-air',
    );
    await app.user.click(within(item).getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(app.to('/progress')).toHaveLength(1);
    });
    expect(app.to('/progress')[0]?.body).toEqual({ delta: 1 });
  });
});

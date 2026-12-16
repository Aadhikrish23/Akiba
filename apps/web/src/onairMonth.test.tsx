import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderApp, signedInHandler, violations, type Call } from './test/render';

/** On air: the week / month switch, the month calendar with its day panel, and the quiet-day board. */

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
  episodesTotal: 24,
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
  effectiveTotal: 24,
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

// Wednesday 25 November 2026, noon UTC: the clock is pinned so the suite never depends on its day.
const NOW = '2026-11-25T12:00:00.000Z';

const slot = (airsAt: string, episode: number, extra: Record<string, unknown> = {}) => ({
  entryId: ENTRY,
  title: card,
  entryStatus: 'watching',
  episode,
  airsAt,
  progress: 7,
  watched: false,
  ...extra,
});

/** A watched one on the 18th, one aired today (waiting), one later today, and one on Friday the 27th. */
const NOVEMBER = [
  slot('2026-11-18T20:00:00.000Z', 7),
  slot('2026-11-25T11:00:00.000Z', 8),
  slot('2026-11-25T20:00:00.000Z', 9),
  slot('2026-11-27T10:00:00.000Z', 10),
];

const serving = (slots: unknown[], onProgress?: (call: Call) => Response, timeZone = 'UTC') =>
  signedInHandler({ timeZone }, (call) => {
    if (call.path.endsWith('/library/schedule')) return json(200, { data: slots, onBreak: [] });
    if (call.path.endsWith('/progress') && onProgress !== undefined) return onProgress(call);
    if (call.path.endsWith('/inbox/unread-count')) return json(200, { data: { count: 0 } });
    if (call.path.endsWith('/inbox')) return json(200, { data: [], nextCursor: null });
    return json(404, {});
  });

const query = (call: Call | undefined) => new URLSearchParams(call?.search);
const lastWindow = (app: { to: (suffix: string) => Call[] }) => {
  const q = query(app.to('/library/schedule').at(-1));
  const from = q.get('from') ?? '';
  const to = q.get('to') ?? '';
  return { from: from.slice(0, 10), hours: (Date.parse(to) - Date.parse(from)) / 3_600_000 };
};
const day = (name: string | RegExp) => screen.findByRole('button', { name });
const MONTH_ROUTE = '/on-air?view=month&m=2026-11';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('On air: the Week / Month switch', () => {
  it('starts on the week board, and Month opens this month with one request for the whole grid', async () => {
    const app = renderApp({ route: '/on-air', handler: serving(NOVEMBER) });
    const week = await screen.findByRole('button', { name: 'Week' });
    const month = screen.getByRole('button', { name: 'Month' });
    expect(week.getAttribute('aria-pressed')).toBe('true');
    expect(month.getAttribute('aria-pressed')).toBe('false');
    await screen.findByRole('table', { name: /Episodes airing on Wednesday/ });

    await app.user.click(month);
    expect(await screen.findByRole('heading', { level: 2, name: 'November 2026' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('false');
    // Focus stays on the control that was pressed, though the old board is gone.
    expect(document.activeElement?.id).toBe('view-month');
    await waitFor(() => {
      // November 2026 is six weeks from Monday 26 October, plus the small hours after the last night.
      expect(lastWindow(app)).toEqual({ from: '2026-10-26', hours: 42 * 24 + 6 });
    });
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next month' })).toBeTruthy();
  });

  it('reads the view and month from the address, so a reload or Back lands on the same month', async () => {
    const app = renderApp({ route: '/on-air?view=month&m=2026-12', handler: serving([]) });
    expect(await screen.findByRole('heading', { level: 2, name: 'December 2026' })).toBeTruthy();
    // December 2026 is five weeks from Monday 30 November.
    await waitFor(() => {
      expect(lastWindow(app)).toEqual({ from: '2026-11-30', hours: 35 * 24 + 6 });
    });
    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('falls back to this month for a month it cannot read, and to the week for an unknown view', async () => {
    renderApp({ route: '/on-air?view=month&m=2026-13', handler: serving([]) });
    expect(await screen.findByRole('heading', { level: 2, name: 'November 2026' })).toBeTruthy();
  });

  it('an unknown view is the week board', async () => {
    renderApp({ route: '/on-air?view=year', handler: serving([]) });
    expect(await screen.findByRole('table', { name: /Episodes airing on Wednesday/ })).toBeTruthy();
  });

  it('the arrows move a month, across the year, and Today brings you back', async () => {
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await screen.findByRole('heading', { level: 2, name: 'November 2026' });
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
    await app.user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'December 2026' })).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'January 2027' })).toBeTruthy();
    await waitFor(() => {
      // January 2027 starts on a Friday: the grid begins on Monday 28 December.
      expect(lastWindow(app)).toEqual({ from: '2026-12-28', hours: 35 * 24 + 6 });
    });
    await app.user.click(screen.getByRole('button', { name: 'Previous month' }));
    await screen.findByRole('heading', { level: 2, name: 'December 2026' });
    await app.user.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'November 2026' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
    // The keyboard shortcut does the same.
    await app.user.click(screen.getByRole('button', { name: 'Previous month' }));
    await screen.findByRole('heading', { level: 2, name: 'October 2026' });
    await app.user.keyboard('t');
    expect(await screen.findByRole('heading', { level: 2, name: 'November 2026' })).toBeTruthy();
  });

  it('Week opens the week of the day you were looking at', async () => {
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await app.user.click(await day(/^Wednesday 18 November/));
    await app.user.click(screen.getByRole('button', { name: 'Week' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Wednesday 18 Nov' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^WED/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Nov 16 – 22')).toBeTruthy();
    expect(document.activeElement?.id).toBe('view-week');
  });

  it('Week from a month without a chosen day opens today', async () => {
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await screen.findByRole('heading', { level: 2, name: 'November 2026' });
    await app.user.click(screen.getByRole('button', { name: 'Week' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Today' })).toBeTruthy();
  });
});

describe('On air: the month calendar', () => {
  it('has Monday-first column heads, a button per day of the month, and muted days around it', async () => {
    renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await day(/^Sunday 1 November/);
    const grid = screen.getByRole('table', { name: /November 2026/ });
    const heads = within(grid)
      .getAllByRole('columnheader')
      .map((head) => head.textContent);
    expect(heads).toEqual(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
    // 30 days of November are buttons; the October and December days in the grid are not.
    expect(within(grid).getAllByRole('button')).toHaveLength(30);
    expect(within(grid).queryByRole('button', { name: /October|December/ })).toBeNull();
  });

  it('labels each day in full: weekday, date, today, how many, and how many are not watched', async () => {
    renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    expect(await day('Wednesday 25 November, today, 2 episodes, 1 not watched')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wednesday 18 November, 1 episode' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Thursday 26 November, nothing airing' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Friday 27 November, 1 episode$/ })).toBeTruthy();
  });

  it('opens on today, and lists the day in the week board rows with a +1 on an aired one', async () => {
    const app = renderApp({
      route: MONTH_ROUTE,
      handler: serving(NOVEMBER, () => json(200, { data: detail(8), suggestComplete: false })),
    });
    const today = await day(/^Wednesday 25 November/);
    expect(today.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('heading', { level: 3, name: 'Wednesday 25 Nov' })).toBeTruthy();
    expect(screen.getByText('Today', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('2 episodes today · 1 not watched')).toBeTruthy();

    const table = screen.getByRole('table', { name: /Episodes airing on Wednesday 25 November/ });
    const rows = within(table).getAllByRole('row');
    const first = rows.find((row) => within(row).queryByText('11:00') !== null)!;
    expect(within(first).getByRole('link', { name: 'Show 1' }).getAttribute('href')).toBe(
      `/title/${TITLE}`,
    );
    expect(within(first).getByText('EP 08', { selector: 'td' })).toBeTruthy();
    expect(within(first).getByText('Aired')).toBeTruthy();
    const later = rows.find((row) => within(row).queryByText('20:00') !== null)!;
    expect(within(later).getByText('in 8 h 0 m')).toBeTruthy();
    expect(within(later).queryByRole('button', { name: /\+1/ })).toBeNull();

    await app.user.click(within(first).getByRole('button', { name: '+1 episode of Show 1' }));
    await waitFor(() => {
      expect(within(first).getByText('Watched')).toBeTruthy();
    });
    expect(app.to('/progress').filter((call) => call.method === 'POST')).toHaveLength(1);
    // The day's cell counts it too.
    expect(
      screen.getByRole('button', { name: 'Wednesday 25 November, today, 2 episodes' }),
    ).toBeTruthy();
  });

  it('a past day says Aired and a future day says Scheduled', async () => {
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await app.user.click(await day(/^Wednesday 18 November/));
    expect(screen.getByText('Aired', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('1 episode aired · all watched')).toBeTruthy();
    const past = screen.getByRole('table', { name: /Episodes airing on Wednesday 18 November/ });
    expect(within(past).getByText('Watched')).toBeTruthy();
    expect(within(past).queryByRole('button', { name: /\+1/ })).toBeNull();

    await app.user.click(screen.getByRole('button', { name: /^Friday 27 November/ }));
    expect(screen.getByText('Scheduled', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('1 episode scheduled')).toBeTruthy();
    const future = screen.getByRole('table', { name: /Episodes airing on Friday 27 November/ });
    expect(within(future).getByText('Upcoming')).toBeTruthy();
  });

  it('a quiet day says so and links to the next day that airs; the last one says nothing else airs', async () => {
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await app.user.click(await day(/^Thursday 26 November/));
    expect(screen.getByText('A quiet day.')).toBeTruthy();
    expect(screen.getByText('Nothing you follow airs on Thursday 26.')).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Next: Friday 27, 1 episode →' }));
    expect(screen.getByRole('heading', { level: 3, name: 'Friday 27 Nov' })).toBeTruthy();
    // The link is gone with the quiet day: focus moves to the day it opened.
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /^Friday 27 November/ }),
    );
    expect(
      screen.getByRole('button', { name: /^Friday 27 November/ }).getAttribute('aria-pressed'),
    ).toBe('true');
    await app.user.click(screen.getByRole('button', { name: /^Saturday 28 November/ }));
    expect(screen.getByText('Nothing else airs this month.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Next:/ })).toBeNull();
  });

  it('arrow keys move between days (a week with up and down) and stop at the edges of the month', async () => {
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    const today = await day(/^Wednesday 25 November/);
    today.focus();
    await app.user.keyboard('{ArrowRight}');
    const thursday = screen.getByRole('button', { name: /^Thursday 26 November/ });
    expect(thursday.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(thursday);
    await app.user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /^Thursday 19 November/ }),
    );
    await app.user.keyboard('{ArrowDown}{ArrowDown}');
    // 26 + 7 is December: nothing to move to, focus stays on the 26th.
    expect(document.activeElement).toBe(thursday);
    // Only the chosen day is in the tab order.
    expect(thursday.tabIndex).toBe(0);
    expect(screen.getByRole('button', { name: /^Friday 27 November/ }).tabIndex).toBe(-1);
  });

  it('reads the day in the account time zone: 01:30 Tokyo on the 26th airs the evening of the 25th', async () => {
    // 2026-11-25T16:30Z is 01:30 on the 26th in Tokyo: the late night of Wednesday the 25th (25:30).
    renderApp({
      route: MONTH_ROUTE,
      handler: serving([slot('2026-11-25T16:30:00.000Z', 8)], undefined, 'Asia/Tokyo'),
    });
    expect(await day(/^Wednesday 25 November, today, 1 episode/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Thursday 26 November, nothing airing' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('table', { name: /Episodes airing on Wednesday 25 November/ }),
    ).toBeTruthy();
    expect(screen.getByText('25:30')).toBeTruthy();
    expect(
      screen.getByText(/Broadcast times in Asia\/Tokyo: 25:00 is 1 am the next morning/),
    ).toBeTruthy();
  });

  it('a month with nothing in it that has passed says what it was', async () => {
    const app = renderApp({ route: '/on-air?view=month&m=2026-09', handler: serving(NOVEMBER) });
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Nothing aired in September' }),
    ).toBeTruthy();
    expect(screen.getByText(/or you had not added them yet/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    await app.user.click(screen.getByRole('button', { name: 'Back to this month' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'November 2026' })).toBeTruthy();
  });

  it('a month ahead with nothing announced says it is not scheduled yet', async () => {
    renderApp({ route: '/on-air?view=month&m=2027-02', handler: serving(NOVEMBER) });
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Nothing scheduled for February yet' }),
    ).toBeTruthy();
    expect(screen.getByText(/Broadcast calendars usually appear a few weeks before/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Find more shows →' }).getAttribute('href')).toBe(
      '/shelf?lens=find',
    );
    expect(screen.getByRole('button', { name: 'Back to this month' })).toBeTruthy();
  });

  it('shows the error and a retry when the month cannot load', async () => {
    const app = renderApp({
      route: MONTH_ROUTE,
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
    const app = renderApp({ route: MONTH_ROUTE, handler: serving(NOVEMBER) });
    await screen.findByRole('table', { name: /Episodes airing on Wednesday 25 November/ });
    expect(await violations(app.container)).toEqual([]);
  });
});

describe('On air: a quiet day on the week board', () => {
  it('prints the date in the heading and points at the next day that airs', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: serving([
        slot('2026-11-27T10:00:00.000Z', 10),
        slot('2026-11-27T12:00:00.000Z', 11),
      ]),
    });
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' }),
    ).toBeTruthy();
    expect(screen.getByText('Nothing you follow airs on Wednesday.')).toBeTruthy();
    await app.user.click(screen.getByRole('button', { name: 'Next: Friday 27, 2 episodes →' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Friday 27 Nov' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^FRI/ }).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^FRI/ }));
    expect(screen.queryByText(/Nothing you follow airs on/)).toBeNull();
  });

  it('says plainly, with no link, that nothing else airs this week', async () => {
    const app = renderApp({
      route: '/on-air',
      handler: serving([slot('2026-11-24T10:00:00.000Z', 7)]),
    });
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Today · Wed 25 Nov' }),
    ).toBeTruthy();
    expect(screen.getByText('Nothing else airs this week.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Next:/ })).toBeNull();
    await app.user.click(screen.getByRole('button', { name: /^THU/ }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Tomorrow · Thu 26 Nov' }),
    ).toBeTruthy();
  });

  it('keeps the plain heading on a day that has episodes', async () => {
    renderApp({ route: '/on-air', handler: serving([slot('2026-11-25T11:00:00.000Z', 8)]) });
    expect(await screen.findByRole('heading', { level: 2, name: 'Today' })).toBeTruthy();
    expect(screen.queryByText(/^Next:/)).toBeNull();
  });
});

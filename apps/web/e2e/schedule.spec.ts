import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SHOW, api, runJob, setAiringEpisode, setAniList, signedIn, watchTheShow } from './helpers';

/**
 * The week board on the On air page (/on-air, which took over Schedule; doc 08 §1) in a real
 * browser: an episode "airs" through the real airing-sync job against the mock AniList (one
 * episode, aired an hour ago), then the account's week shows it in broadcast time, `+1` stamps it,
 * and it is the same slot on Home's week strip.
 */

// Episode numbers far from the inbox spec's (100-900): an episode is announced once, ever.
let nextEpisode = 5000 + (Date.now() % 4000);

test.beforeEach(async () => {
  await setAniList('ok');
  nextEpisode += 1;
  await setAiringEpisode(nextEpisode);
});

interface Slot {
  episode: number;
  airsAt: string;
}

/** A fresh account that is Watching the airing show, with progress one episode short of the aired one. */
async function watchingAnAiredEpisode(page: Page, label: string): Promise<string> {
  const email = await signedIn(page, label);
  await watchTheShow(page);
  runJob('airing-sync');
  const server = await api(email);
  const list = await server.get('/v1/library');
  const entryId = ((await list.json()) as { data: { id: string }[] }).data[0]?.id;
  expect(entryId).toBeDefined();
  // The show's known total is far below this episode number; the user's own override lifts it.
  const total = await server.put(`/v1/library/${entryId}/episodes-total`, { total: nextEpisode });
  expect(total.ok()).toBe(true);
  const progress = await server.post(`/v1/library/${entryId}/progress`, {
    set: nextEpisode - 1,
  });
  expect(progress.ok()).toBe(true);
  await server.close();
  return email;
}

/** The slot of this test's episode as the server reports it (a wide window around now). */
async function airedSlot(email: string): Promise<Slot> {
  const server = await api(email);
  const from = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const to = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const response = await server.get(`/v1/library/schedule?from=${from}&to=${to}`);
  expect(response.ok()).toBe(true);
  const slots = ((await response.json()) as { data: Slot[] }).data;
  await server.close();
  const slot = slots.find((candidate) => candidate.episode === nextEpisode);
  expect(slot, 'the synced episode is on the schedule').toBeDefined();
  return slot!;
}

const board = (page: Page) => page.getByRole('table', { name: /^Episodes airing on / });
const days = (page: Page) => page.getByRole('group', { name: 'Day' });

/** The board row of this test's episode (the table of the day that is showing). */
const slotRow = (page: Page) =>
  board(page)
    .getByRole('row')
    .filter({ hasText: `EP ${nextEpisode}` });

/** Wait for the board to have loaded its week (the ghost board is gone and a table is drawn). */
async function boardLoaded(page: Page): Promise<void> {
  await expect(board(page)).toBeVisible();
  await expect(page.getByRole('status', { name: 'Loading the schedule' })).toHaveCount(0);
}

/**
 * Show the day that holds this test's episode. The board opens on today, but the episode aired an
 * hour ago: after midnight but before 6 am that is still yesterday's broadcast day, and in the first
 * hour of Monday it is last week's Sunday. So look through the days that have something airing and,
 * if this week does not hold it, step back a week.
 */
async function showTheAiredSlot(page: Page): Promise<void> {
  await boardLoaded(page);
  for (let week = 0; week < 2; week += 1) {
    const buttons = days(page).getByRole('button');
    for (let index = 0; index < 7; index += 1) {
      const day = buttons.nth(index);
      if (((await day.textContent()) ?? '').includes('none airing')) continue;
      await day.click();
      if ((await slotRow(page).count()) > 0) return;
    }
    const loaded = page.waitForResponse((response) => response.url().includes('/library/schedule'));
    await page.getByRole('button', { name: 'Previous week' }).click();
    await loaded;
    await boardLoaded(page);
  }
  await expect(slotRow(page), 'the synced episode is on the board').toBeVisible();
}

const mainNav = (page: Page, name: string | RegExp) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });

test('an aired episode waits on your week, +1 stamps it, and Home shows the same slot', async ({
  page,
}) => {
  await watchingAnAiredEpisode(page, 'schedule');

  // Home's one line of this week lists the aired episode before it is watched.
  await page.goto('/');
  const bar = page.getByRole('region', { name: 'Airing for you this week' });
  await expect(bar.getByRole('listitem').filter({ hasText: SHOW }).first()).toContainText('Aired');
  await bar.getByRole('link', { name: 'On air →' }).click();
  await expect(page).toHaveURL(/\/on-air$/);

  await expect(page.getByRole('heading', { level: 1, name: 'On air' })).toBeVisible();
  // The episode waits for you in the list above the board, and on the board as Aired.
  await expect(
    page
      .getByRole('list', { name: 'Waiting episodes' })
      .getByRole('listitem')
      .filter({ hasText: `Episode ${nextEpisode} · aired` }),
  ).toBeVisible();
  await showTheAiredSlot(page);
  await expect(slotRow(page).getByText('Aired', { exact: true })).toBeVisible();
  await expect(slotRow(page).getByRole('link', { name: SHOW, exact: true })).toBeVisible();
  await expect(slotRow(page).locator('td').first()).toHaveText(/^\d{1,2}:\d{2}$/);

  const logged = page.waitForResponse(
    (response) => response.url().includes('/progress') && response.request().method() === 'POST',
  );
  await slotRow(page)
    .getByRole('button', { name: `+1 episode of ${SHOW}` })
    .click();
  expect((await logged).ok()).toBe(true);
  await expect(slotRow(page).getByText('Watched', { exact: true })).toBeVisible();
  await expect(slotRow(page).getByRole('button', { name: /^\+1 episode/ })).toHaveCount(0);

  // It is saved: a reload keeps the slot watched.
  await page.reload();
  await showTheAiredSlot(page);
  await expect(slotRow(page).getByText('Watched', { exact: true })).toBeVisible();

  // Home's line no longer offers the episode that was just watched.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Continue watching/ })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Airing for you this week' })
      .getByRole('listitem')
      .filter({ hasText: SHOW })
      // Other aired episodes of the show (left by earlier runs) may still wait; this one must not.
      .filter({ hasText: new RegExp(`Ep ${nextEpisode} · Aired`) }),
  ).toHaveCount(0);
});

test('the week is in the account time zone, and 1-6 am is written past 24', async ({ page }) => {
  const email = await watchingAnAiredEpisode(page, 'schedule-zone');
  await page.goto('/settings');
  await page.getByLabel('Time zone').selectOption('Asia/Tokyo');
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  // What the page must say, worked out here from the server's own air time.
  const { airsAt } = await airedSlot(email);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo',
    hourCycle: 'h23',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(airsAt));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(part('hour'));
  const late = hour < 6;
  const weekday = part('weekday').toUpperCase();
  const dayNames = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  const day = late ? dayNames[(dayNames.indexOf(weekday) + 6) % 7] : weekday;
  const clock = `${late ? hour + 24 : hour}:${part('minute').padStart(2, '0')}`;

  await page.goto('/on-air');
  await expect(page.getByText(/Broadcast times in Asia\/Tokyo: 25:00 is 1 am/)).toBeVisible();
  // Tokyo is nine hours ahead; the aired hour may belong to either neighbouring week.
  await showTheAiredSlot(page);
  await expect(slotRow(page).locator('td').first()).toHaveText(clock);
  await expect(days(page).getByRole('button', { pressed: true })).toContainText(day!);
  await expect(slotRow(page).getByText('Aired', { exact: true })).toBeVisible();
});

test('steps through weeks without a limit and back, and says so when nothing airs', async ({
  page,
}) => {
  await signedIn(page, 'schedule-empty');
  await mainNav(page, /^On air/).click();
  await expect(page.getByRole('heading', { level: 1, name: 'On air' })).toBeVisible();
  await expect(page.getByText('Nothing you follow airs this week.').first()).toBeVisible();
  await expect(page.getByText(/All caught up/)).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Today · / })).toBeVisible();

  const range = page.getByText(/^[A-Z][a-z]{2} \d+ – /);
  const thisWeek = await range.textContent();
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(range).not.toHaveText(thisWeek!);
  for (let i = 0; i < 8; i += 1) await page.getByRole('button', { name: 'Next week' }).click();
  await expect(page.getByRole('button', { name: 'Next week' })).toBeEnabled();
  await page.getByRole('button', { name: 'Previous week' }).click();
  await expect(range).not.toHaveText(thisWeek!);
  // "Today" brings you back to this week and its day.
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(range).toHaveText(thisWeek!);
  await expect(page.getByRole('heading', { level: 2, name: /^Today · / })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveCount(0);

  // Arrow keys move a day (on into the next week at the end of this one), T returns to today.
  const heading = page.locator('#board-heading');
  await page.keyboard.press('ArrowRight');
  await expect(heading).toHaveText(/^Tomorrow · /);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(heading).toHaveText(/^Yesterday · /);
  await page.keyboard.press('t');
  await expect(heading).toHaveText(/^Today · /);
});

test('the day buttons count what airs, and the arrow keys move between days', async ({ page }) => {
  await watchingAnAiredEpisode(page, 'schedule-days');
  await page.goto('/on-air');
  await showTheAiredSlot(page);
  // The day that holds the episode is the pressed one, and its name says how many air on it.
  const pressed = days(page).getByRole('button', { pressed: true });
  await expect(pressed).toHaveAccessibleName(/, \d+ airing/);
  const heading = page.locator('#board-heading');
  const title = await heading.textContent();
  await page.keyboard.press('ArrowRight');
  await expect(heading).not.toHaveText(title!);
  await page.keyboard.press('ArrowLeft');
  await expect(heading).toHaveText(title!);
  await expect(slotRow(page)).toBeVisible();
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): On air with an aired and a watched slot, on a phone, and next week`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await watchingAnAiredEpisode(page, `axe-schedule-${scheme}`);
    const check = async (label: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations.map(
          (v) =>
            `${label}: ${v.id} ${v.help} (${v.nodes.length}): ` +
            v.nodes
              .map(
                (node) =>
                  `${node.target.join(' ')} [${node.any[0]?.message ?? node.none[0]?.message ?? ''}] ${node.html.slice(0, 140)}`,
              )
              .join(' | '),
        ),
      ).toEqual([]);
    };

    await page.goto('/on-air');
    await expect(page.getByRole('list', { name: 'Waiting episodes' })).toBeVisible();
    await showTheAiredSlot(page);
    await check('/on-air, an aired slot and a waiting episode');

    await page.getByRole('checkbox', { name: 'Show read' }).check();
    await check('/on-air, with read episodes shown');
    await page.getByRole('checkbox', { name: 'Show read' }).uncheck();

    await slotRow(page)
      .getByRole('button', { name: `+1 episode of ${SHOW}` })
      .click();
    await expect(slotRow(page).getByText('Watched', { exact: true })).toBeVisible();
    await check('/on-air, a watched slot');

    // The same page on a phone.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(days(page)).toBeVisible();
    await check('/on-air on a phone');
    await page.setViewportSize({ width: 1280, height: 720 });

    // Next week is an empty board, or one with the carried-forward weekly slot.
    await page.getByRole('button', { name: 'Next week' }).click();
    await expect(page.getByRole('button', { name: 'Today', exact: true })).toBeVisible();
    await boardLoaded(page);
    await check('/on-air, next week');
  });
}

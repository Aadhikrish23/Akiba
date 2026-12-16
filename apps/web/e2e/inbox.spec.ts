import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  SHOW,
  api,
  catchUpOnEverything,
  logIn,
  runJob,
  setAiringEpisode,
  setAniList,
  signUp,
  unique,
  watchTheShow,
} from './helpers';

/**
 * T24 journey 6 of doc 11 §4: an episode airs → the badge → read, now "Waiting for you" on the On
 * air page (/on-air took over /inbox). The episode "airs" through the
 * real airing-sync and inbox-fanout jobs (the API's own command, `jobs:run`) against the mock
 * AniList, which reports one episode aired an hour ago for every title it is asked about.
 * FR-NOTE-001…005.
 */

let nextEpisode = 100 + Math.floor(Math.random() * 4000);

test.beforeEach(async () => {
  await setAniList('ok');
  // Each test gets an episode of its own: an episode is announced once, ever.
  nextEpisode += 1;
  await setAiringEpisode(nextEpisode);
});

/** A signed-in account (verification is not needed for the inbox). */
async function account(page: Page, label: string): Promise<string> {
  const email = unique(label);
  await signUp(page, email);
  await logIn(page, email);
  await expect(page.getByRole('heading', { name: 'Welcome, Hana' })).toBeVisible();
  return email;
}

/** Coming back to the tab asks the server for the count again. */
const backToTab = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));
const onAirLink = (page: Page, name: string | RegExp = 'On air', exact = true) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact });
const waitingRows = (page: Page) =>
  page.getByRole('list', { name: 'Waiting episodes' }).getByRole('listitem');
const waitingHeading = (page: Page) =>
  page.getByRole('heading', { level: 2, name: /^Waiting for you/ });

test('journey 6: an episode airs → the badge appears → mark read → it stays read', async ({
  page,
}) => {
  const email = await account(page, 'inbox');
  await watchTheShow(page);
  await expect(onAirLink(page)).toBeVisible(); // nothing yet, no badge

  runJob('airing-sync');
  await catchUpOnEverything(email);
  await backToTab(page);
  await expect(onAirLink(page, 'On air 1 unread')).toBeVisible();

  await onAirLink(page, 'On air 1 unread').click();
  await expect(page.getByRole('heading', { level: 1, name: 'On air' })).toBeVisible();
  await expect(waitingHeading(page)).toBeVisible();
  const row = waitingRows(page);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(SHOW);
  await expect(row).toContainText(`Episode ${nextEpisode} · aired`);
  await expect(row.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await expect(row.getByText('Read', { exact: true })).toHaveCount(0);

  await row
    .getByRole('button', { name: `Mark as read: episode ${nextEpisode} of ${SHOW}` })
    .click();
  // Unread episodes only are listed, so it leaves the list and the badge goes.
  await expect(row).toHaveCount(0);
  await expect(onAirLink(page)).toBeVisible();
  await expect(page.getByText(/All caught up/)).toBeVisible();

  // It is saved, not just shown: a reload keeps it read, and the fan-out never repeats itself.
  runJob('airing-sync');
  runJob('inbox-fanout');
  await page.reload();
  await expect(page.getByText(/All caught up/)).toBeVisible();
  await expect(onAirLink(page)).toBeVisible();

  // "Show read" brings it back, marked Read and with nothing left to mark.
  await page.getByRole('checkbox', { name: 'Show read' }).check();
  await expect(row).toHaveCount(1);
  await expect(row.getByText('Read', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: /^Mark as read/ })).toHaveCount(0);

  // Opening the title from the list is one click away.
  await row.getByRole('link', { name: SHOW }).click();
  await expect(page.getByRole('heading', { level: 1, name: SHOW })).toBeVisible();
});

test('mark all as read, show read, and delete (FR-NOTE-003)', async ({ page }) => {
  const email = await account(page, 'inbox-bulk');
  await watchTheShow(page);
  runJob('airing-sync');
  // A second episode, so there is more than one to mark (the button shows for two or more).
  nextEpisode += 20_000;
  await setAiringEpisode(nextEpisode);
  runJob('airing-sync');
  await catchUpOnEverything(email);
  await page.goto('/on-air');
  await expect(waitingRows(page)).toHaveCount(2);
  await expect(waitingHeading(page)).toContainText('2');

  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByText(/All caught up/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);
  await expect(onAirLink(page)).toBeVisible();

  const rows = waitingRows(page);
  await page.getByRole('checkbox', { name: 'Show read' }).check();
  await expect(rows).toHaveCount(2);
  await expect(rows.getByText('Read', { exact: true })).toHaveCount(2);
  await rows
    .first()
    .getByRole('button', { name: new RegExp(`^Remove episode \\d+ of ${SHOW} from Waiting$`) })
    .click();
  await expect(rows).toHaveCount(1);
  await rows
    .first()
    .getByRole('button', { name: new RegExp(`^Remove episode \\d+ of ${SHOW} from Waiting$`) })
    .click();
  await expect(page.getByText(/Nothing yet\. When a new episode/)).toBeVisible();
  await page.reload();
  await page.getByRole('checkbox', { name: 'Show read' }).check();
  await expect(page.getByText(/Nothing yet\. When a new episode/)).toBeVisible();
});

test('alerts: off for the account means no notification, and a title can override it (FR-NOTE-004)', async ({
  page,
  browser,
}) => {
  // Quiet: the account's alerts are off.
  const quiet = await account(page, 'inbox-quiet');
  await page.goto('/settings');
  await page.getByRole('switch', { name: 'New episode alerts' }).uncheck();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await watchTheShow(page);

  // Override: the account's alerts are off, but this title's are on.
  const other = await browser.newContext();
  const second = await other.newPage();
  const override = await account(second, 'inbox-override');
  await second.goto('/settings');
  await second.getByRole('switch', { name: 'New episode alerts' }).uncheck();
  await expect(second.getByText('Saved.', { exact: true })).toBeVisible();
  await watchTheShow(second);
  await second.getByRole('button', { name: /^More/ }).click();
  await second.getByLabel('Episode alerts for this title').selectOption('On');
  await expect(second.getByLabel('Episode alerts for this title')).toHaveValue('on');

  runJob('airing-sync');
  await catchUpOnEverything(quiet);
  await catchUpOnEverything(override);

  await backToTab(page);
  await page.goto('/on-air');
  await expect(page.getByText(/All caught up/)).toBeVisible();
  await expect(page.getByText('Episode alerts are off for your account.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Turn them on in Settings' })).toBeVisible();
  await expect(waitingRows(page)).toHaveCount(0);
  await expect(onAirLink(page)).toBeVisible();

  await second.goto('/on-air');
  await expect(waitingRows(second)).toHaveCount(1);
  await other.close();
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): Waiting for you with unread and read items, empty, and the alert setting`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const email = await account(page, `axe-inbox-${scheme}`);
    await watchTheShow(page);
    // Earlier tests left aired episodes on the schedule, which a Watching show would list: the user
    // is up to date with them (the very first test has none yet, and needs nothing).
    await catchUpOnEverything(email).catch(() => undefined);
    const check = async (label: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations.map((v) => `${label}: ${v.id} ${v.help} (${v.nodes.length})`),
      ).toEqual([]);
    };
    await page.getByRole('button', { name: /^More/ }).click();
    await expect(page.getByLabel('Episode alerts for this title')).toBeVisible();
    await check('title page with the alert setting');

    await page.goto('/on-air');
    await expect(page.getByText(/All caught up/)).toBeVisible();
    await check('on air, nothing waiting');

    runJob('airing-sync');
    await catchUpOnEverything(email);
    await page.reload();
    await expect(onAirLink(page, 'On air 1 unread')).toBeVisible();
    await expect(waitingRows(page)).toHaveCount(1);
    await check('on air, one waiting (badge and Mark as read)');

    await page.getByRole('button', { name: /^Mark as read/ }).click();
    await expect(page.getByText(/All caught up/)).toBeVisible();
    await check('on air, all read');
    await page.getByRole('checkbox', { name: 'Show read' }).check();
    await expect(page.getByText('Read', { exact: true })).toBeVisible();
    await check('on air, a read episode shown');
  });
}

test('clearing a card that came from the schedule is saved on the account: a second device sees it, and Restore brings it back', async ({
  page,
  browser,
}) => {
  const email = await account(page, 'twodevices');
  await watchTheShow(page);
  runJob('airing-sync'); // the episode is on the schedule and aired; the fan-out is NOT run: no notification
  // Earlier tests left older episodes on the schedule: the user is up to date on all but this one.
  const server = await api(email);
  const entryId = ((await (await server.get('/v1/library')).json()) as { data: { id: string }[] })
    .data[0]?.id;
  expect(
    (await server.put(`/v1/library/${entryId}/episodes-total`, { total: nextEpisode })).ok(),
  ).toBe(true);
  expect(
    (await server.post(`/v1/library/${entryId}/progress`, { set: nextEpisode - 1 })).ok(),
  ).toBe(true);
  await server.close();
  // Other tests leave their own episodes on this schedule: this one looks at its episode only.
  const mine = (p: Page) =>
    p
      .getByRole('list', { name: 'Waiting episodes' })
      .getByRole('listitem')
      .filter({ hasText: new RegExp(`Episode ${nextEpisode} ·`) });
  const wait = { timeout: 15_000 };
  await page.goto('/on-air');
  await expect(mine(page)).toHaveCount(1, wait);

  // A second device: its own browser context, same account.
  const other = await browser.newContext();
  const second = await other.newPage();
  await logIn(second, email);
  // Leaving the page before this would cancel the login request.
  await expect(second.getByRole('heading', { name: /^Welcome back, Hana/ })).toBeVisible();
  await second.goto('/on-air');
  await expect(mine(second)).toHaveCount(1, wait);

  // Clear it on the first device: the account records it.
  await mine(page)
    .getByRole('button', {
      name: new RegExp(`^Remove episode ${nextEpisode} of ${SHOW} from Waiting$`),
    })
    .click();
  await expect(mine(page)).toHaveCount(0, wait);

  // The second device sees it cleared, with no shared browser storage.
  await second.reload();
  await expect(second.getByRole('heading', { level: 2, name: /^Waiting for you/ })).toBeVisible(
    wait,
  );
  await expect(mine(second)).toHaveCount(0, wait);
  await second.getByRole('checkbox', { name: 'Show read' }).check();
  await expect(mine(second)).toHaveCount(1, wait);
  await expect(mine(second).getByText('Read', { exact: true })).toBeVisible(wait);

  // Restore on the second device brings it back on the first.
  await mine(second)
    .getByRole('button', { name: new RegExp(`^Restore: episode ${nextEpisode} of ${SHOW}$`) })
    .click();
  await expect(mine(second).getByText('Read', { exact: true })).toHaveCount(0, wait);
  await page.reload();
  await expect(mine(page)).toHaveCount(1, wait);
  await other.close();
});

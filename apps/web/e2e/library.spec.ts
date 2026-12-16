import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  expectCount,
  findPath,
  openPicker,
  openResult,
  rate,
  ratingBox,
  setAniList,
  signedIn,
} from './helpers';

/**
 * T18 journeys 1–3 of doc 11 §4, in real Chrome against the built app, the built API, a real
 * database and the mock AniList: add → +1 ×3 → rate; rewatch; episode-count override.
 */

test.beforeEach(async () => {
  await setAniList('ok');
});

async function openAttackOnTitan(page: Page): Promise<void> {
  await page.goto('/shelf?lens=find&q=attack%20on%20titan');
  await openResult(page, 'Shingeki no Kyojin');
  await expect(page.getByRole('heading', { level: 1, name: 'Shingeki no Kyojin' })).toBeVisible();
}

async function addAs(page: Page, status: string): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Add to your shelf' })).toBeVisible();
  await page.getByLabel('Status').selectOption(status);
  await page.getByRole('button', { name: 'Add to shelf' }).click();
  await expect(page.getByRole('heading', { name: 'On your shelf' })).toBeVisible();
}

const mainNav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });

const plusOne = (page: Page) =>
  page.getByRole('button', { name: '+1 episode of Shingeki no Kyojin' });

test('journey 1: search, add to Watching, +1 three times, rate, see it kept', async ({ page }) => {
  await signedIn(page, 'lib1');
  await openAttackOnTitan(page);
  await addAs(page, 'watching');

  await expectCount(page, '0 / 25');
  for (let i = 1; i <= 3; i += 1) {
    await plusOne(page).click();
    await expectCount(page, `${i} / 25`);
  }
  await rate(page, 9);

  // The numbers survive a reload: they are on the server, not just on screen.
  await page.reload();
  await expectCount(page, '3 / 25');

  await expect(ratingBox(page)).toHaveText('9 / 10');

  // It is on the shelf (under Now watching, with its progress and rating) and on Home.
  await mainNav(page, 'Shelf').click();
  // Wait for the Shelf itself first: until then the title page is still showing.
  await expect(page.getByRole('heading', { level: 1, name: 'Shelf' })).toBeVisible();
  await expect(
    page
      .getByRole('list', { name: 'Now watching' })
      .getByRole('link', { name: 'Shingeki no Kyojin, Watching, 3 of 25 watched, rated 9' }),
  ).toBeVisible();
  await mainNav(page, 'Home').click();
  await expect(page.getByRole('heading', { name: /Continue watching/ })).toBeVisible();
  const watched = page.getByRole('spinbutton', { name: 'Episodes watched of Shingeki no Kyojin' });
  await expect(watched).toHaveAttribute('aria-valuenow', '3');
  await page.getByRole('button', { name: '+1 episode of Shingeki no Kyojin' }).click();
  await expect(watched).toHaveAttribute('aria-valuenow', '4');
});

test('catching up: press the count, pick or type the episode you are on, and it is saved', async ({
  page,
}) => {
  await signedIn(page, 'lib-catchup');
  await openAttackOnTitan(page);
  await addAs(page, 'watching');
  await expectCount(page, '0 / 25');

  // Type it and press Enter.
  let picker = await openPicker(page);
  await picker.getByRole('textbox').fill('18');
  await picker.getByRole('textbox').press('Enter');
  await expectCount(page, '18 / 25');
  await page.reload();
  await expectCount(page, '18 / 25');

  // Past the total: explained, not saved, and the picker stays open.
  picker = await openPicker(page);
  await picker.getByRole('textbox').fill('26');
  await picker.getByRole('textbox').press('Enter');
  await expect(picker.getByRole('alert')).toHaveText('This show has 25 episodes.');
  // Escape closes it without asking the server.
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expectCount(page, '18 / 25');
  await page.reload();
  await expectCount(page, '18 / 25');

  // Or pick the episode from the grid.
  picker = await openPicker(page);
  await picker.getByRole('button', { name: 'Episode 5' }).click();
  await expectCount(page, '5 / 25');

  // Picking the last episode ends the show: the page offers to mark it completed.
  picker = await openPicker(page);
  await picker.getByRole('button', { name: 'Episode 25' }).click();
  await expect(page.getByText('That was the last episode. Mark completed?')).toBeVisible();
});

test('journey 2: rewatch a completed title and see both viewings', async ({ page }) => {
  await signedIn(page, 'lib2');
  await openAttackOnTitan(page);
  await addAs(page, 'completed');
  // The status field is the only "Completed" word; the line under it says when and how far.
  await expect(page.getByText(/^Finished \d{1,2} \w{3} \d{4} · 25 of 25 episodes$/)).toBeVisible();

  await page.getByRole('button', { name: 'Rewatch' }).click();
  await page.getByRole('button', { name: /^More/ }).click();
  const viewings = page.getByRole('list', { name: 'Viewings' });
  await expect(viewings.getByRole('listitem')).toHaveCount(2);
  await expect(viewings.getByText(/Run 2: .*in progress/)).toBeVisible();
  await expect(viewings.getByText(/Run 1: .*finished/)).toBeVisible();
  await expectCount(page, '0 / 25');
});

test('journey 3: override the episode count, see it marked Edited, reset it', async ({ page }) => {
  await signedIn(page, 'lib3');
  await openAttackOnTitan(page);
  await addAs(page, 'watching');
  await expectCount(page, '0 / 25');

  await page.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('button', { name: 'Edit episode count' }).click();
  await page.getByLabel('Number of episodes').fill('30');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Edited', { exact: true })).toBeVisible();
  await expectCount(page, '0 / 30');

  await page.getByRole('button', { name: /^Reset to 25/ }).click();
  await expect(page.getByText('Edited', { exact: true })).toHaveCount(0);
  await expectCount(page, '0 / 25');
});

test('on a phone the shelf keeps status, rating and +1 in view and folds the rest behind More', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedIn(page, 'lib-phone');
  await openAttackOnTitan(page);
  await addAs(page, 'watching');
  await expectCount(page, '0 / 25');

  // Always in view: status, rating, favourite, +1.
  await expect(page.getByLabel('Status')).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Your rating' })).toBeVisible();
  await expect(page.getByLabel('Favorite')).toBeVisible();
  await expect(plusOne(page)).toBeVisible();
  // Folded away: review, alerts, episode count, remove.
  const more = page.getByRole('button', { name: /^More/ });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Your review (private)')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Edit episode count' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Remove from shelf' })).toBeHidden();

  // From the keyboard too.
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByLabel('Your review (private)')).toBeVisible();
  await expect(page.getByLabel('Episode alerts for this title')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit episode count' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove from shelf' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Your review (private)')).toBeHidden();
});

test('journey: the shelf has one shelf per status, +1 from a tape, and filters that can be cleared', async ({
  page,
}) => {
  await signedIn(page, 'lib-shelf');
  // An empty shelf says so, and the one action opens Find more.
  await mainNav(page, 'Shelf').click();
  await expect(page.getByText('Your shelf is empty.')).toBeVisible();
  await page.getByRole('link', { name: 'Find something to watch' }).click();
  await expect(page).toHaveURL(/lens=find/);

  await openAttackOnTitan(page);
  await addAs(page, 'watching');
  await page.getByLabel('Favorite').click();
  await expect(page.getByLabel('Favorite')).toBeChecked();
  await page.goto(findPath());
  await openResult(page, 'Dandadan');
  await addAs(page, 'planned');

  await mainNav(page, 'Shelf').click();
  await expect(
    page.getByRole('tab', { name: 'My shelf', exact: true, selected: true }),
  ).toBeVisible();
  // One shelf per status; the quiet ones are not drawn.
  const now = page.getByRole('list', { name: 'Now watching' });
  await expect(page.getByRole('heading', { name: 'Now watching' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Up next' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Favourites' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'On hold' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Left behind' })).toHaveCount(0);
  await expect(
    page.getByRole('list', { name: 'Up next' }).getByRole('link', { name: /^Dandadan, Planned/ }),
  ).toBeVisible();

  // +1 from the tape (it shows when the tape is hovered or focused) is saved.
  const tape = now.getByRole('listitem').first();
  await tape.hover();
  await tape.getByRole('button', { name: '+1 episode of Shingeki no Kyojin' }).click();
  await expect(
    now.getByRole('link', { name: 'Shingeki no Kyojin, Watching, 1 of 25 watched' }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page
      .getByRole('list', { name: 'Now watching' })
      .getByRole('link', { name: 'Shingeki no Kyojin, Watching, 1 of 25 watched' }),
  ).toBeVisible();

  // Filters are in the address and go to every shelf; nothing matching says so.
  await page.getByRole('combobox', { name: 'Format' }).click();
  await page.getByRole('option', { name: 'Movie', exact: true }).click();
  await expect(page).toHaveURL(/format=movie/);
  await expect(page.getByText('Nothing here with these filters.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page).not.toHaveURL(/format=/);
  await expect(page.getByRole('list', { name: 'Now watching' })).toBeVisible();

  // A tape opens its title page.
  await page
    .getByRole('list', { name: 'Now watching' })
    .getByRole('link', { name: /^Shingeki no Kyojin, Watching/ })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Shingeki no Kyojin' })).toBeVisible();
});

test('the old addresses lead to their new pages and keep their filters', async ({ page }) => {
  await signedIn(page, 'lib-moved');
  await page.goto('/library');
  await expect(page).toHaveURL(/\/shelf$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Shelf' })).toBeVisible();

  await page.goto('/discover?format=tv&view=browse');
  await expect(page).toHaveURL(/\/shelf\?(?=.*lens=find)(?=.*format=tv)/);
  await expect(page).not.toHaveURL(/view=/);
  await expect(page.getByRole('tab', { name: 'Find more', selected: true })).toBeVisible();

  for (const old of ['/schedule', '/inbox']) {
    await page.goto(old);
    await expect(page).toHaveURL(/\/on-air$/);
    await expect(page.getByRole('heading', { level: 1, name: 'On air' })).toBeVisible();
  }
});

test('keyboard only: add and log an episode without a mouse', async ({ page }) => {
  await signedIn(page, 'lib5');
  await openAttackOnTitan(page);
  await addAs(page, 'watching');
  await plusOne(page).focus();
  await page.keyboard.press('Enter');
  await expectCount(page, '1 / 25');
  await page.keyboard.press('Space');
  await expectCount(page, '2 / 25');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): Home, the Shelf wall and the title page's shelf panel`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signedIn(page, `axe-lib-${scheme}`);
    await openAttackOnTitan(page);
    await addAs(page, 'watching');
    await plusOne(page).click();
    await rate(page, 8);

    const check = async (label: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        // Name the elements and what axe measured, so a failure that only happens on another
        // machine (CI) can be fixed from its log.
        results.violations.map(
          (v) =>
            `${label}: ${v.id} ${v.help} (${v.nodes.length}): ` +
            v.nodes
              .map((node) => `${node.target.join(' ')} [${node.any[0]?.message ?? ''}]`)
              .join(' | '),
        ),
      ).toEqual([]);
    };
    await check('/title (shelf)');
    await page.getByRole('button', { name: /^More/ }).click();
    await check('/title (shelf, More open)');
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible();
    await expect(page.getByTestId('episode-count')).toBeVisible();
    await check('/ (home)');
    await page.goto('/shelf');
    await expect(page.getByRole('list', { name: 'Now watching' })).toBeVisible();
    await check('/shelf');
    await page.getByRole('combobox', { name: 'Genre' }).click();
    await expect(page.getByRole('listbox', { name: 'Genre' })).toBeVisible();
    await check('/shelf (genre list open)');
    await page.keyboard.press('Escape');
  });
}

test('the Shelf never scrolls sideways, only its rows do (desktop and phone, both lenses)', async ({
  page,
}) => {
  await signedIn(page, 'shelfwidth');
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    for (const path of ['/shelf', '/shelf?lens=find']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: 'Shelf' })).toBeVisible();
      const widths = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.clientWidth,
      ]);
      expect(widths[0], `${path} at ${size.width}`).toBe(widths[1]);
    }
  }
});

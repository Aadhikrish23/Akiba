import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { setAniList, signedIn } from './helpers';

/**
 * The search in the top bar (a dialog opened by its button, `/` or Ctrl+K): your own shows first,
 * then the catalogue with Plan and Watch, then genres. Real Chrome against the built app, the built
 * API, a real database and the mock AniList (e2e/mock-sources.mjs).
 */

test.beforeEach(async () => {
  await setAniList('ok');
});

const opener = (page: Page) => page.getByRole('button', { name: /Search shows and genres/ });
const dialog = (page: Page) => page.getByRole('dialog');
const box = (page: Page) => page.getByRole('searchbox', { name: 'Search shows and genres' });

/** Open the search with `/` and type words into it; the dialog has them in its box. */
async function searchFor(page: Page, words: string): Promise<void> {
  await page.keyboard.press('/');
  await expect(dialog(page)).toBeVisible();
  await expect(box(page)).toBeFocused();
  await box(page).pressSequentially(words);
}

test('journey: press /, type, open a result', async ({ page }) => {
  await signedIn(page, 'search-open');
  await expect(opener(page)).toBeVisible();

  await searchFor(page, 'attack on titan');
  const catalogue = dialog(page).getByRole('region', { name: 'In the catalogue' });
  await expect(catalogue).toBeVisible();
  await catalogue.getByRole('link', { name: 'Shingeki no Kyojin', exact: true }).click();

  // The dialog closes and the title's page opens.
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/title\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Shingeki no Kyojin' })).toBeVisible();
});

test('it opens from the button and from Ctrl+K, closes with Escape and gives the focus back', async ({
  page,
}) => {
  await signedIn(page, 'search-keys');
  await opener(page).click();
  await expect(dialog(page)).toBeVisible();
  await expect(box(page)).toBeFocused();
  await expect(opener(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();

  await page.keyboard.press('Control+k');
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Esc' }).click();
  await expect(dialog(page)).toHaveCount(0);

  // "/" is not taken from a field: typed in a text box it is just a slash.
  await page.goto('/settings');
  const field = page.getByLabel('Name').first();
  await field.focus();
  await page.keyboard.press('/');
  await expect(dialog(page)).toHaveCount(0);
});

/** A hit's link: found by its address, because the typed words are wrapped in <mark> in its name. */
const hit = (region: Locator, text: string) =>
  region.locator('a[data-hit]').filter({ hasText: text });

test('Plan and Watch put catalogue shows on the shelf; a watched show has +1 in the results', async ({
  page,
}) => {
  await signedIn(page, 'search-add');
  await searchFor(page, 'attack on titan');
  const catalogue = dialog(page).getByRole('region', { name: 'In the catalogue' });
  await expect(
    catalogue.getByRole('link', { name: 'Shingeki no Kyojin', exact: true }),
  ).toBeVisible();

  await catalogue.getByRole('button', { name: 'Watch Shingeki no Kyojin', exact: true }).click();
  // The show moves to "On your shelf" with its status, and the focus stays in the dialog.
  const shelf = dialog(page).getByRole('region', { name: 'Results on your shelf' });
  await expect(shelf.getByText('Watching', { exact: true })).toBeVisible();
  await expect(
    dialog(page).getByRole('button', { name: 'Watch Shingeki no Kyojin', exact: true }),
  ).toHaveCount(0);
  await expect(shelf.getByRole('button', { name: /^\+1 episode of Shingeki/ })).toBeFocused();
  await catalogue
    .getByRole('button', { name: 'Plan Shingeki no Kyojin Season 2', exact: true })
    .click();
  await expect(shelf.getByText('Planned', { exact: true })).toBeVisible();
  // Escape still closes it, and reopening starts with an empty box.
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.keyboard.press('/');
  await expect(box(page)).toHaveValue('');

  // Search again: both are now your own shows, listed first; the watched one has a +1.
  await box(page).fill('');
  await box(page).pressSequentially('shingeki');
  const mine = dialog(page).getByRole('region', { name: 'Results on your shelf' });
  await expect(hit(mine, 'Shingeki no Kyojin')).toHaveCount(2);
  await expect(mine).toContainText('0 of 25 watched');
  await mine.getByRole('button', { name: '+1 episode of Shingeki no Kyojin', exact: true }).click();
  await expect(mine).toContainText('1 of 25 watched');

  // Both are on the shelf, each under its own status, and the +1 was saved.
  await page.keyboard.press('Escape');
  await page.goto('/shelf');
  await expect(
    page
      .getByRole('list', { name: 'Now watching' })
      .getByRole('link', { name: 'Shingeki no Kyojin, Watching, 1 of 25 watched' }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('list', { name: 'Up next' })
      .getByRole('link', { name: /^Shingeki no Kyojin Season 2, Planned/ }),
  ).toBeVisible();
});

test('scopes narrow the results: My shelf, Not on my shelf, Everything', async ({ page }) => {
  await signedIn(page, 'search-scope');
  await searchFor(page, 'attack on titan');
  await dialog(page)
    .getByRole('button', { name: 'Plan Shingeki no Kyojin Season 2', exact: true })
    .click();
  await expect(dialog(page).getByText('Planned', { exact: true })).toBeVisible();
  await box(page).fill('');
  await box(page).pressSequentially('attack on titan');

  const group = dialog(page).getByRole('radiogroup', { name: 'Search in' });
  const mine = dialog(page).getByRole('region', { name: 'Results on your shelf' });
  const catalogue = dialog(page).getByRole('region', { name: 'In the catalogue' });
  await expect(group.getByRole('radio')).toHaveText(['Everything', 'My shelf', 'Not on my shelf']);
  await expect(group.getByRole('radio', { name: 'Everything', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(mine).toBeVisible();
  await expect(catalogue).toBeVisible();

  await group.getByRole('radio', { name: 'Not on my shelf' }).click();
  await expect(mine).toHaveCount(0);
  await expect(catalogue).toBeVisible();
  await group.getByRole('radio', { name: 'My shelf', exact: true }).click();
  await expect(mine).toBeVisible();
  await expect(catalogue).toHaveCount(0);
  await expect(dialog(page).getByRole('region', { name: 'Genre matches' })).toHaveCount(0);
  await group.getByRole('radio', { name: 'Everything', exact: true }).click();
  await expect(mine).toBeVisible();
  await expect(catalogue).toBeVisible();
});

test('"See every result" opens Find more with the words, and a genre opens it filtered', async ({
  page,
}) => {
  await signedIn(page, 'search-all');
  await searchFor(page, 'attack on titan');
  await dialog(page)
    .getByRole('link', { name: /^See every result/ })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/shelf\?lens=find&q=attack(\+|%20)on(\+|%20)titan$/);
  await expect(page.getByRole('heading', { name: 'Results for “attack on titan”' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Find more', selected: true })).toBeVisible();

  // A genre is a link to the catalogue filtered by it (found by its address: the typed letters
  // are marked inside it).
  await searchFor(page, 'rom');
  await dialog(page)
    .getByRole('region', { name: 'Genre matches' })
    .locator('a[href="/shelf?lens=find&genre=Romance"]')
    .click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/lens=find&genre=Romance/);
  await expect(page.getByRole('button', { name: 'Remove filter Romance' })).toBeVisible();

  // Nothing matching is said plainly, with no "See every result".
  await searchFor(page, 'qqqqzzzz');
  await expect(dialog(page).getByText(/Nothing matches “qqqqzzzz”/)).toBeVisible();
  await expect(dialog(page).getByRole('link', { name: /^See every result/ })).toHaveCount(0);
});

test('the arrow keys go from the box into the results and back', async ({ page }) => {
  await signedIn(page, 'search-arrows');
  await searchFor(page, 'attack on titan');
  const first = dialog(page).getByRole('link', { name: 'Shingeki no Kyojin', exact: true });
  await expect(first).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(dialog(page).locator('[data-hit]').first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): the search dialog, empty and with results`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signedIn(page, `axe-search-${scheme}`);
    const check = async (label: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])

        .analyze();
      expect(
        results.violations.map(
          (v) =>
            `${label}: ${v.id} ${v.help} (${v.nodes.length}): ` +
            v.nodes
              .map((node) => `${node.target.join(' ')} [${node.any[0]?.message ?? ''}]`)
              .join(' | '),
        ),
      ).toEqual([]);
    };

    await opener(page).click();
    await expect(dialog(page)).toBeVisible();
    await check('search dialog, empty');

    await box(page).pressSequentially('attack on titan');
    const catalogue = dialog(page).getByRole('region', { name: 'In the catalogue' });
    await expect(catalogue).toBeVisible();
    await check('search dialog, catalogue results');

    // With one of your own shows (and its +1) and a genre on the list as well.
    await catalogue.getByRole('button', { name: 'Watch Shingeki no Kyojin', exact: true }).click();
    // The row moves to "On your shelf" with its status.
    await expect(
      dialog(page)
        .getByRole('region', { name: 'Results on your shelf' })
        .getByText('Watching', { exact: true }),
    ).toBeVisible();
    await box(page).fill('');
    await box(page).pressSequentially('an');
    await expect(dialog(page).getByRole('region', { name: 'Results on your shelf' })).toBeVisible();
    await expect(dialog(page).getByRole('region', { name: 'Genre matches' })).toBeVisible();
    await check('search dialog, shelf, catalogue and genres');

    await box(page).fill('');
    await box(page).pressSequentially('qqqqzzzz');
    await expect(dialog(page).getByText(/Nothing matches/)).toBeVisible();
    await check('search dialog, nothing found');
  });
}

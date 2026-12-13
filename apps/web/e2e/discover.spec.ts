import AxeBuilder from '@axe-core/playwright';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import { findPath, openResult, rate, setAniList, showResult, signedIn } from './helpers';

/**
 * T13/T14 journeys: finding titles ("Find more" on the Shelf, /shelf?lens=find) in real Chrome against the built web app, the built API, a real
 * database and a mock of AniList that replays recorded responses (e2e/mock-sources.mjs).
 * Requirement IDs: FR-DISC-001…010; NFR-PERF-002 (see the timing check below).
 */

/**
 * The API paces its calls to AniList (a burst of ten, then one every two seconds), and this file
 * makes enough of them to use the burst up: a list or title page can then take longer than the
 * default five seconds. The speed budget has its own check below, on the clock.
 */
const expect = baseExpect.configure({ timeout: 20_000 });

test.beforeEach(async () => {
  await setAniList('ok');
});
test.afterAll(async () => {
  await setAniList('ok');
});

const grid = (page: Page, name = 'Titles') => page.getByRole('list', { name }).getByRole('article');

/** Choose one entry of a single-choice filter (Format, Status, Sort by). */
async function chooseFilter(page: Page, filter: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: filter }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
/**
 * The mock catalogue holds only the fall 2024 chart, so the real current season is empty and the
 * "This season" shelf (and its link to the chart) stays hidden. Answer "the current season" with
 * that chart, from the same API, so the shelf is drawn.
 */
async function currentSeasonIsFall2024(page: Page): Promise<void> {
  await page.route('**/v1/seasons/current*', async (route) => {
    const url = route.request().url().replace('/seasons/current', '/seasons/2024/fall');
    await route.fulfill({ response: await route.fetch({ url }) });
  });
}
const genreButton = (page: Page) => page.getByRole('button', { name: /^Genre/ });
const genreOption = (page: Page, name: string) =>
  page.getByRole('listbox', { name: 'Genre' }).getByRole('option', { name, exact: true });

test('journey: find a title from the Shelf, open it, follow a related title (FR-DISC-001, -004, -005, -008)', async ({
  page,
}) => {
  await signedIn(page, 'search');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Shelf' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Shelf' })).toBeVisible();
  await page.getByRole('tab', { name: 'Find more' }).click();
  await expect(page).toHaveURL(/lens=find/);
  await expect(page.getByRole('heading', { name: 'The whole catalogue' })).toBeVisible();

  // Searching is the top bar's job now; its "See every result" lands on this lens with q= set.
  await page.goto(findPath('attack on titan'));
  await expect(page.getByRole('heading', { name: 'Results for “attack on titan”' })).toBeVisible();
  await expect(grid(page, 'Search results').first()).toBeVisible();

  // The whole card is one link, through the name.
  await openResult(page, 'Shingeki no Kyojin');
  await expect(page).toHaveURL(/\/title\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Shingeki no Kyojin' })).toBeVisible();
  await expect(page.getByText('Attack on Titan', { exact: true })).toBeVisible();
  await expect(page.getByText('Wit Studio')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Genres' }).getByText('Action')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Synopsis' })).toBeVisible();
  // No markup from the source reaches the page.
  await expect(page.locator('body')).not.toContainText('<br>');

  // Related titles are grouped and each opens a page of its own.
  await page.getByRole('tab', { name: /^Related titles/ }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'After this' })).toBeVisible();
  const sequel = page.getByRole('link', { name: 'Shingeki no Kyojin Season 2' });
  await sequel.click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Shingeki no Kyojin Season 2' }),
  ).toBeVisible();
});

test('journey: filters combine and narrow the list (FR-DISC-002, FR-DISC-011)', async ({
  page,
}) => {
  await signedIn(page, 'filters');
  await page.goto(findPath());
  await expect(grid(page)).toHaveCount(4);
  await expect(page.getByText('4 titles', { exact: true })).toBeVisible();

  // Genre is a checklist: it stays open while ticking, and a find box narrows its list.
  await genreButton(page).click();
  await page.getByRole('combobox', { name: 'Find a genre' }).fill('rom');
  await expect(page.getByRole('listbox', { name: 'Genre' }).getByRole('option')).toHaveCount(1);
  await genreOption(page, 'Romance').click();
  await expect(grid(page)).toHaveCount(3);
  await page.getByRole('combobox', { name: 'Find a genre' }).fill('act');
  await genreOption(page, 'Action').click();
  // All ticked genres must match: Romance and Action.
  await expect(grid(page)).toHaveCount(2);
  await expect(page.getByRole('listbox', { name: 'Genre' })).toBeVisible(); // still open
  await expect(page.getByText('2 selected · all must match')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(genreButton(page)).toBeFocused();
  await expect(genreButton(page)).toHaveText('Romance, Action');

  await chooseFilter(page, 'Format', 'TV');
  await expect(grid(page)).toHaveCount(2);
  await expect(
    page.getByRole('list', { name: 'Titles' }).getByRole('link', { name: 'Dandadan' }),
  ).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Titles' }).getByRole('link', { name: 'Ao no Hako' }),
  ).toHaveCount(0);
  // The active filters are shown as chips, and This season (an unfiltered shelf) steps aside.
  await expect(page.getByRole('heading', { name: 'This season' })).toHaveCount(0);
  await expect(
    page
      .getByRole('list', { name: 'Active filters' })
      .getByRole('button', { name: /^Remove filter/ }),
  ).toHaveText(['TV', 'Romance', 'Action']);

  // The state is in the address, so it survives a reload and can be shared.
  await expect(page).toHaveURL(/genre=Romance&genre=Action/);
  await expect(page).toHaveURL(/format=tv/);
  await page.reload();
  await expect(grid(page)).toHaveCount(2);
  await expect(genreButton(page)).toHaveText('Romance, Action');

  // A chip removes its filter; "Clear all" removes the rest.
  await page.getByRole('button', { name: 'Remove filter Action' }).click();
  await expect(grid(page)).toHaveCount(2);
  await genreButton(page).click();
  await genreOption(page, 'Sports').click();
  await expect(grid(page)).toHaveCount(0);
  await expect(
    page.getByText('No titles match these filters. Remove one to see more.'),
  ).toBeVisible();
  // A fresh account has no taste yet, so only the results offer to clear the filters.
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(grid(page)).toHaveCount(4);
  await expect(page.getByRole('list', { name: 'Active filters' })).toHaveCount(0);
  // "Clear all" on the chips does the same in one step.
  await chooseFilter(page, 'Format', 'Movie');
  await expect(page.getByRole('list', { name: 'Active filters' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByRole('list', { name: 'Active filters' })).toHaveCount(0);
  await expect(grid(page)).toHaveCount(4);
});

test('the genre checklist stops at five genres and works from the keyboard', async ({ page }) => {
  await signedIn(page, 'genre-keys');
  await page.goto(findPath());
  await expect(grid(page)).toHaveCount(4);
  await genreButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('combobox', { name: 'Find a genre' })).toBeFocused();
  await expect(genreOption(page, 'Action')).toBeVisible(); // the list of genres has arrived
  // Down moves, Space ticks (Action, then Adventure, Comedy).
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(page.getByText('3 selected · all must match')).toBeVisible();
  await expect(grid(page)).toHaveCount(0); // nothing is Action, Adventure and Comedy at once
  for (const name of ['Drama', 'Fantasy']) await genreOption(page, name).click();
  await genreOption(page, 'Horror').click();
  await expect(
    page.getByText('You can pick up to 5 genres. Untick one to add another.'),
  ).toBeVisible();
  await expect(page.getByText('5 selected · all must match')).toBeVisible();
  await expect(genreButton(page)).toHaveText('Action +4');
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.getByText('0 selected · all must match')).toBeVisible();
  await expect(grid(page)).toHaveCount(4);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('listbox', { name: 'Genre' })).toHaveCount(0);
});

test('journey: Picked for you follows the same filters (FR-AI-022)', async ({ page }) => {
  await signedIn(page, 'for-you');
  // Nothing on the list yet: the rail says what to do.
  await page.goto(findPath());
  const rail = page.getByRole('region', { name: 'Picked for you' });
  await expect(rail.getByText(/Add or rate a few shows/)).toBeVisible();

  // Rate Dandadan, so there is a taste to go on.
  await openResult(page, 'Dandadan');
  // "Status" also matches the list's "Airing status" filter until the title page is up.
  await expect(page.getByRole('heading', { level: 1, name: 'Dandadan' })).toBeVisible();
  await page.getByLabel('Status').selectOption('completed');
  await page.getByRole('button', { name: 'Add to shelf' }).click();
  await expect(page.getByRole('heading', { name: 'On your shelf' })).toBeVisible();
  await rate(page, 9);

  await page.goto(findPath());
  const picks = rail.getByRole('list', { name: 'Picks for you' });
  await expect(picks.getByRole('listitem')).not.toHaveCount(0);

  // The same filters narrow the picks, each pick keeps its reason.
  await genreButton(page).click();
  await genreOption(page, 'Sports').click();
  await page.keyboard.press('Escape');
  await expect(picks.getByRole('listitem').getByRole('link')).toHaveText([
    'Blue Lock VS. U-20 JAPAN',
    'Ao no Hako',
  ]);
  await expect(picks.getByText(/Because you rated Dandadan 9/).first()).toBeVisible();
  await genreButton(page).click();
  await genreOption(page, 'Romance').click();
  await page.keyboard.press('Escape');
  await expect(picks.getByRole('listitem').getByRole('link')).toHaveText(['Ao no Hako']);
  // Filters that leave nothing say so, and offer to loosen them.
  await chooseFilter(page, 'Format', 'Movie');
  await expect(rail.getByText(/None of your picks match these filters/)).toBeVisible();
  await rail.getByRole('button', { name: 'Clear filters' }).click();
  await expect(picks.getByRole('listitem')).not.toHaveCount(0);

  // The catalogue below follows the same filters.
  await genreButton(page).click();
  await genreOption(page, 'Sports').click();
  await page.keyboard.press('Escape');
  await expect(grid(page)).toHaveCount(2);
});

test('a search shows as a chip: it turns the other filters off, and removing it returns to the catalogue', async ({
  page,
}) => {
  await signedIn(page, 'clear');
  await page.goto(findPath('attack on titan'));
  await expect(page.getByRole('heading', { name: 'Results for “attack on titan”' })).toBeVisible();
  // Neither the picks nor This season show while a search does.
  await expect(page.getByRole('region', { name: 'Picked for you' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'This season' })).toHaveCount(0);
  // Status, genre and sort do not apply to a search, and the page says so.
  await expect(page.getByRole('combobox', { name: 'Airing status' })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toBeDisabled();
  await expect(genreButton(page)).toBeDisabled();
  await expect(page.getByText(/apply when browsing/)).toBeVisible();

  const chip = page.getByRole('button', { name: 'Remove filter “attack on titan”' });
  await chip.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'The whole catalogue' })).toBeVisible();
  await expect(page).not.toHaveURL(/q=/);
  await expect(grid(page)).toHaveCount(4);
  await expect(page.getByRole('list', { name: 'Active filters' })).toHaveCount(0);
});

test('journey: the seasonal chart and its neighbours (FR-DISC-003)', async ({ page }) => {
  await signedIn(page, 'season');
  await currentSeasonIsFall2024(page);
  await page.goto(findPath());
  // The This season shelf has a visible way into the chart.
  await expect(page.getByRole('list', { name: 'This season' })).toBeVisible();
  await page.getByRole('link', { name: /^Seasonal chart/ }).click();
  await expect(page).toHaveURL(/\/discover\/season\/\d{4}\/(winter|spring|summer|fall)$/);
  await expect(page.getByRole('navigation', { name: 'Seasons' })).toBeVisible();

  await page.goto('/discover/season/2024/fall');
  await expect(page.getByRole('heading', { level: 1, name: 'Fall 2024' })).toBeVisible();
  await expect(grid(page, 'Fall 2024 titles')).toHaveCount(4);
  await page.getByRole('link', { name: '← Summer 2024' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Summer 2024' })).toBeVisible();
  await expect(page.getByText('No titles are listed for this season yet.')).toBeVisible();
});

test('journey: an AniList outage is labelled and never loses what is stored (FR-DISC-010, NFR-REL-001)', async ({
  page,
}) => {
  await signedIn(page, 'outage');
  // Warm the catalog while the source works.
  await page.goto(findPath('shingeki'));
  await expect(grid(page, 'Search results').first()).toBeVisible();

  await setAniList('down');
  // A search nobody has made yet cannot come from the reuse cache: it falls back to what is stored.
  await page.goto(findPath('kyojin'));
  // The gateway retries with backoff and paces its requests before giving up on a source.
  await expect(page.getByText(/Showing saved results/)).toBeVisible({ timeout: 25_000 });
  await showResult(page, 'Shingeki no Kyojin');

  // And a search with nothing stored says the catalog is unavailable, with a way to retry.
  await page.goto(findPath('nothing-stored-matches-this'));
  await expect(page.getByRole('alert')).toContainText('temporarily unavailable', {
    timeout: 25_000,
  });
  await setAniList('ok');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(/Nothing matches/)).toBeVisible();
});

test('keyboard: a card is reachable and opens with Enter, with a visible focus ring on the card (doc 08 §6)', async ({
  page,
}) => {
  await signedIn(page, 'keyboard');
  await page.goto(findPath());
  await expect(grid(page)).toHaveCount(4);
  const first = page.getByRole('list', { name: 'Titles' }).getByRole('link', { name: 'Dandadan' });
  await first.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(first).toBeFocused();
  const outline = await first.evaluate(
    (link) => getComputedStyle(link.closest('article')!).outlineStyle,
  );
  expect(outline).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await expect(page.getByRole('heading', { level: 1, name: 'Dandadan' })).toBeVisible();
});

test('responsive: 375 px wide, nothing scrolls sideways on the new pages and the cards reflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signedIn(page, 'mobile-discover');
  const noSideScroll = async (path: string) => {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(0);
  };
  await page.goto(findPath());
  await expect(grid(page)).toHaveCount(4);
  await noSideScroll('find more');
  await page.goto('/shelf');
  await expect(page.getByText('Your shelf is empty.')).toBeVisible();
  await noSideScroll('shelf');
  await page.goto('/discover/season/2024/fall');
  await expect(grid(page, 'Fall 2024 titles')).toHaveCount(4);
  await noSideScroll('season chart');
  // 375 − 2 × 16 px gutters leaves room for two 150 px columns.
  const columns = await page.evaluate(
    () =>
      getComputedStyle(
        document.querySelector('ul[aria-label="Fall 2024 titles"]')!,
      ).gridTemplateColumns.split(' ').length,
  );
  expect(columns).toBe(2);
});

test('responsive: 375 px wide, On air does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signedIn(page, 'mobile-onair');
  await page.goto('/on-air');
  await expect(page.getByRole('heading', { level: 1, name: 'On air' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('performance: a list of 24 cards is on screen quickly (NFR-PERF-002 budget, on fixture data)', async ({
  page,
}) => {
  await signedIn(page, 'perf');
  const started = Date.now();
  await page.goto(findPath());
  await expect(grid(page)).toHaveCount(4);
  const elapsed = Date.now() - started;
  // Doc 03 budget for search/browse is 2 s at p95. This measures one cold navigation against local
  // services; it is a regression tripwire, not a load test.
  expect(elapsed).toBeLessThan(2000);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): Find more, season chart and title page`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signedIn(page, `axe-discover-${scheme}`);

    const check = async (label: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations.map((v) => `${label}: ${v.id} ${v.help} (${v.nodes.length})`),
      ).toEqual([]);
    };

    await currentSeasonIsFall2024(page);
    await page.goto(findPath());
    await expect(grid(page)).toHaveCount(4);
    await expect(page.getByRole('list', { name: 'This season' })).toBeVisible();
    await check('/shelf?lens=find');

    // The genre menu open, and with a few genres ticked (chips on show).
    await genreButton(page).click();
    await genreOption(page, 'Action').click();
    await genreOption(page, 'Drama').click();
    await expect(page.getByRole('listbox', { name: 'Genre' })).toBeVisible();
    await check('/shelf?lens=find (genre menu open)');
    await page.keyboard.press('Escape');
    await check('/shelf?lens=find (chips)');

    // Picked for you, with nothing to go on yet.
    await page.goto(findPath());
    await expect(page.getByText(/Add or rate a few shows/)).toBeVisible();
    await check('/shelf?lens=find (picks, no taste yet)');

    await page.goto(findPath('attack'));
    await expect(grid(page, 'Search results').first()).toBeVisible();
    await check('/shelf?lens=find (search)');

    await page.goto('/discover/season/2024/fall');
    await expect(grid(page, 'Fall 2024 titles')).toHaveCount(4);
    await check('/discover/season');

    await page.goto(findPath('attack'));
    await openResult(page, 'Shingeki no Kyojin');
    await page.getByRole('tab', { name: /^Related titles/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'After this' })).toBeVisible();
    await check('/title/:id');
  });
}

test('seasons of one show are one tile; its page lists them and adds them', async ({ page }) => {
  await signedIn(page, 'tile');
  await page.goto(findPath('hero academia'));

  // Four titles of one franchise: three seasons and a movie. One tile, not four cards.
  const summary = 'Franchise My Hero Academia 3 seasons · 1 movie, special or spin-off';
  const tile = page.getByRole('link', { name: summary });
  await expect(tile).toBeVisible();
  await expect(page.getByRole('link', { name: 'My Hero Academia 2', exact: true })).toHaveCount(0);

  // The tile opens the show's page: numbered seasons, and the movie after them.
  await tile.click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Hero Academia' })).toBeVisible();
  const seasons = page.getByRole('region', { name: /^Seasons/ }).getByRole('article');
  await expect(seasons).toHaveCount(3);
  await expect(page.getByText('Season 3', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: /^Movies, specials and spin-offs/ }).getByRole('link', {
      name: 'My Hero Academia: The Movie',
    }),
  ).toBeVisible();

  // Add all three seasons in one go.
  await page.getByRole('button', { name: '+ Add all 3 seasons' }).click();
  await expect(page.getByRole('status')).toContainText('3 of 3 seasons on your shelf');

  // Open a season: its episodes, each opening on Crunchyroll in a new tab.
  await page.getByRole('button', { name: 'Episodes of My Hero Academia', exact: true }).click();
  const episodes = page.getByRole('list', { name: 'Episodes of My Hero Academia' });
  await expect(episodes.getByRole('listitem')).toHaveCount(13);
  // The mock lists no episode links, so no episode has a Watch button, and no show page of any
  // service is offered in its place.
  await expect(episodes.getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Netflix|YouTube/ })).toHaveCount(0);

  // Mark where I am: everything up to episode 3 counts as watched.
  await episodes.getByRole('button', { name: 'Mark up to episode 3 as watched' }).click();
  await expect(
    episodes.getByRole('button', { name: 'Watched up to episode 3: undo' }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Episodes of My Hero Academia', exact: true }).click();
  await expect(
    page
      .getByRole('list', { name: 'Episodes of My Hero Academia' })
      .getByRole('button', { name: 'Watched up to episode 3: undo' }),
  ).toBeVisible();

  // The shelf does not group them: each season is a tape of its own, with its status.
  await page.goto('/shelf');
  await expect(page.getByRole('heading', { name: 'Up next' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^My Hero Academia( 2| 3)?, [A-Z]/ })).toHaveCount(3);
});

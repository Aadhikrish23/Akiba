import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openResult, rate, setAniList, showResult, signedIn } from './helpers';

/**
 * T13/T14 journeys: discovery in real Chrome against the built web app, the built API, a real
 * database and a mock of AniList that replays recorded responses (e2e/mock-sources.mjs).
 * Requirement IDs: FR-DISC-001…010; NFR-PERF-002 (see the timing check below).
 */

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
const genreButton = (page: Page) => page.getByRole('button', { name: /^Genre/ });
const genreOption = (page: Page, name: string) =>
  page.getByRole('listbox', { name: 'Genre' }).getByRole('option', { name, exact: true });

test('journey: search for a title, open it, follow a related title (FR-DISC-001, -004, -005, -008)', async ({
  page,
}) => {
  await signedIn(page, 'search');
  await page.getByRole('link', { name: 'Discover' }).click();
  await expect(page.getByRole('heading', { name: 'Discover' })).toBeVisible();

  // No button press and no Enter: the search runs once typing pauses.
  await page.getByLabel('Search by name').pressSequentially('attack on titan');
  await expect(page.getByRole('heading', { name: 'Results for “attack on titan”' })).toBeVisible();
  await expect(grid(page, 'Search results').first()).toBeVisible();
  await expect(page).toHaveURL(/q=attack\+on\+titan/);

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

test('journey: filters combine and narrow the list, and the results are on screen at once (FR-DISC-002, FR-DISC-011)', async ({
  page,
}) => {
  await signedIn(page, 'filters');
  await page.goto('/discover');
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
  await expect(page.getByRole('link', { name: 'Dandadan' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ao no Hako' })).toHaveCount(0);
  // The results come first: the first card is in the window without scrolling, with no For you
  // block in front of it, and the active filters are shown as chips.
  await expect(grid(page).first()).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'For you' })).toHaveCount(0);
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
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(grid(page)).toHaveCount(4);
  await expect(page.getByRole('list', { name: 'Active filters' })).toHaveCount(0);
});

test('the genre checklist stops at five genres and works from the keyboard', async ({ page }) => {
  await signedIn(page, 'genre-keys');
  await page.goto('/discover');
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

test('journey: For you is a tab that follows the same filters, and is remembered (FR-AI-022)', async ({
  page,
}) => {
  await signedIn(page, 'for-you');
  // Nothing on the list yet: the tab says what to do.
  await page.goto('/discover');
  await page.getByRole('tab', { name: 'For you' }).click();
  await expect(page).toHaveURL(/view=for-you/);
  await expect(page.getByText(/Add or rate a few shows/)).toBeVisible();

  // Rate Dandadan, so there is a taste to go on.
  await page.goto('/discover');
  await page.getByRole('tab', { name: 'Browse' }).click();
  await openResult(page, 'Dandadan');
  await page.getByLabel('Status').selectOption('completed');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page.getByRole('heading', { name: 'On your shelf' })).toBeVisible();
  await rate(page, 9);

  await page.goto('/discover');
  // The tab you used last is where you land when the address does not say.
  await expect(page.getByRole('tab', { name: 'Browse', selected: true })).toBeVisible();
  await page.getByRole('tab', { name: 'For you' }).click();
  const picks = page.getByRole('list', { name: 'Picks for you' });
  await expect(picks.getByRole('listitem')).not.toHaveCount(0);
  await page.goto('/discover');
  await expect(page.getByRole('tab', { name: 'For you', selected: true })).toBeVisible();
  await expect(picks).toBeVisible();

  // The same filters narrow the picks, each pick keeps its reason.
  await genreButton(page).click();
  await genreOption(page, 'Sports').click();
  await page.keyboard.press('Escape');
  await expect(picks.getByRole('listitem').getByRole('link')).toHaveText([
    'Blue Lock VS. U-20 JAPAN',
    'Ao no Hako',
  ]);
  await expect(picks.getByText(/Because you rated Dandadan 9/).first()).toBeVisible();
  // Best match is the sort of this tab; Browse does not offer it.
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toHaveText('Best match');
  await genreButton(page).click();
  await genreOption(page, 'Romance').click();
  await page.keyboard.press('Escape');
  await expect(picks.getByRole('listitem').getByRole('link')).toHaveText(['Ao no Hako']);
  // Filters that leave nothing say so, and offer to loosen them.
  await chooseFilter(page, 'Format', 'Movie');
  await expect(page.getByText(/None of your picks match these filters/)).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(picks.getByRole('listitem')).not.toHaveCount(0);

  // Back to Browse: the same filters are still on, and the choice is remembered.
  await genreButton(page).click();
  await genreOption(page, 'Sports').click();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Browse' }).click();
  await expect(page).toHaveURL(/view=browse/);
  await expect(grid(page)).toHaveCount(2);
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toHaveText('Most popular');
});

test('the search box has one clear button, reachable by keyboard, and focus returns to the box', async ({
  page,
}) => {
  await signedIn(page, 'clear');
  await page.goto('/discover');
  const box = page.getByLabel('Search by name');
  const clear = page.getByRole('button', { name: 'Clear search' });
  await expect(clear).toHaveCount(0);
  await box.pressSequentially('attack on titan');
  await expect(page.getByRole('heading', { name: 'Results for “attack on titan”' })).toBeVisible();
  // One visible control only: the stylesheet switches the browser's own cancel icon off (Chrome
  // does not report its pseudo-element through getComputedStyle, so read the rule itself).
  const nativeHidden = await page.evaluate(() => {
    const walk = (rules: CSSRuleList): boolean =>
      [...rules].some(
        (rule) =>
          (rule.cssText.includes('-webkit-search-cancel-button') &&
            /display:\s*none/.test(rule.cssText)) ||
          ('cssRules' in rule && walk((rule as CSSGroupingRule).cssRules)),
      );
    return [...document.styleSheets].some((sheet) => walk(sheet.cssRules));
  });
  expect(nativeHidden).toBe(true);
  await page.keyboard.press('Tab');
  await expect(clear).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Browse' })).toBeVisible();
  await expect(clear).toHaveCount(0);
});

test('journey: the seasonal chart and its neighbours (FR-DISC-003)', async ({ page }) => {
  await signedIn(page, 'season');
  await page.goto('/discover');
  await page.getByRole('link', { name: 'Seasonal chart' }).click();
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
  await page.goto('/discover?q=shingeki');
  await expect(grid(page, 'Search results').first()).toBeVisible();

  await setAniList('down');
  // A search nobody has made yet cannot come from the reuse cache: it falls back to what is stored.
  await page.goto('/discover?q=kyojin');
  // The gateway retries with backoff and paces its requests before giving up on a source.
  await expect(page.getByText(/Showing saved results/)).toBeVisible({ timeout: 25_000 });
  await showResult(page, 'Shingeki no Kyojin');

  // And a search with nothing stored says the catalog is unavailable, with a way to retry.
  await page.goto('/discover?q=nothing-stored-matches-this');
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
  await page.goto('/discover');
  await expect(grid(page)).toHaveCount(4);
  const first = page.getByRole('link', { name: 'Dandadan' });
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

test('responsive: 375 px wide, nothing scrolls sideways and the cards reflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signedIn(page, 'mobile-discover');
  for (const path of ['/discover', '/discover/season/2024/fall']) {
    await page.goto(path);
    await expect(grid(page, path === '/discover' ? 'Titles' : 'Fall 2024 titles')).toHaveCount(4);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  // 375 − 2 × 16 px gutters leaves room for two 150 px columns.
  const columns = await page.evaluate(
    () =>
      getComputedStyle(
        document.querySelector('ul[aria-label="Fall 2024 titles"]')!,
      ).gridTemplateColumns.split(' ').length,
  );
  expect(columns).toBe(2);
});

test('performance: a list of 24 cards is on screen quickly (NFR-PERF-002 budget, on fixture data)', async ({
  page,
}) => {
  await signedIn(page, 'perf');
  const started = Date.now();
  await page.goto('/discover');
  await expect(grid(page)).toHaveCount(4);
  const elapsed = Date.now() - started;
  // Doc 03 budget for search/browse is 2 s at p95. This measures one cold navigation against local
  // services; it is a regression tripwire, not a load test.
  expect(elapsed).toBeLessThan(2000);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): Discover, season chart and title page`, async ({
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

    await page.goto('/discover');
    await expect(grid(page)).toHaveCount(4);
    await check('/discover');

    // The genre menu open, and with a few genres ticked (chips on show).
    await genreButton(page).click();
    await genreOption(page, 'Action').click();
    await genreOption(page, 'Drama').click();
    await expect(page.getByRole('listbox', { name: 'Genre' })).toBeVisible();
    await check('/discover (genre menu open)');
    await page.keyboard.press('Escape');
    await check('/discover (chips)');

    await page.goto('/discover?view=for-you');
    await expect(page.getByRole('tab', { name: 'For you', selected: true })).toBeVisible();
    await expect(page.getByText(/Add or rate a few shows/)).toBeVisible();
    await check('/discover (for you)');

    await page.goto('/discover?view=browse');
    await expect(grid(page)).toHaveCount(4);

    await page.goto('/discover?q=attack');
    await expect(grid(page, 'Search results').first()).toBeVisible();
    await check('/discover (search)');

    await page.goto('/discover/season/2024/fall');
    await expect(grid(page, 'Fall 2024 titles')).toHaveCount(4);
    await check('/discover/season');

    await page.goto('/discover?q=attack');
    await openResult(page, 'Shingeki no Kyojin');
    await page.getByRole('tab', { name: /^Related titles/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'After this' })).toBeVisible();
    await check('/title/:id');
  });
}

test('seasons of one show are one tile; its page lists them and adds them', async ({ page }) => {
  await signedIn(page, 'tile');
  await page.goto('/discover');
  await page.getByLabel('Search by name').pressSequentially('hero academia');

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
  await expect(page.getByRole('status')).toContainText('3 of 3 seasons in your library');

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

  // The library shows the same show as one tile, which opens the same page.
  await page.goto('/library');
  const owned = page.getByRole('link', { name: `${summary} 3 in your library` });
  await expect(owned).toBeVisible();
  await owned.click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Hero Academia' })).toBeVisible();
});

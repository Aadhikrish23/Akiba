import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, setAniList, signedIn } from './helpers';

/**
 * Home's cinema board, in real Chrome against the built app, the built API and a real database:
 * choosing the big ticket from the rail by mouse or keyboard, the wheel scrolling the rail sideways,
 * dragging a number on the ticket, and that all of it is the account's, not the page's.
 */

test.use({ viewport: { width: 1280, height: 1000 } });

test.beforeEach(async () => {
  await setAniList('ok');
});

/** A fresh account Watching `count` shows from the mock catalog; the last one added is the most recent. */
async function watching(page: Page, label: string, count: number): Promise<string[]> {
  const email = await signedIn(page, label);
  const server = await api(email);
  const browse = await server.get('/v1/titles/browse?limit=24');
  expect(browse.ok()).toBe(true);
  const titles = ((await browse.json()) as { data: { id: string; titleRomaji: string }[] }).data;
  const names: string[] = [];
  for (const title of titles.slice(0, count)) {
    const added = await server.post('/v1/library', { titleId: title.id, status: 'watching' });
    expect(added.ok(), `adding ${title.titleRomaji}`).toBe(true);
    names.push(title.titleRomaji);
  }
  await server.close();
  // Most recently added first: that is Home's order until something is pinned.
  return names.reverse();
}

/** The titles on Home in board order: the rail, whose first ticket is the big one. */
const board = (page: Page) => page.locator('.cine-rail .mini__name');
const titles = async (page: Page): Promise<string[]> =>
  (await board(page).allTextContents()).map((text) => text.trim());
const featured = (page: Page) => page.locator('article[aria-label^="Now showing:"] h3');
const mini = (page: Page, name: string) =>
  page.locator('.cine-rail li', { has: page.locator('.mini__name', { hasText: name }) });

const centre = async (page: Page, locator: ReturnType<Page['locator']>) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
};

const orderRequests = (page: Page) => {
  const seen: { method: string; body: { entryIds: string[] } }[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/v1/library/home-order')) {
      seen.push({
        method: request.method(),
        body: request.postDataJSON() as { entryIds: string[] },
      });
    }
  });
  return seen;
};

test('clicking a small ticket makes it the big ticket, and the account remembers', async ({
  page,
}) => {
  const names = await watching(page, 'home-click', 4);
  const requests = orderRequests(page);
  await page.goto('/');
  await expect(board(page)).toHaveCount(4);
  expect(await titles(page)).toEqual(names);
  const [first, second, third, fourth] = names as [string, string, string, string];

  await mini(page, fourth).locator('[data-mini]').click();

  await expect(featured(page)).toHaveText(fourth);
  await expect.poll(() => titles(page)).toEqual([fourth, first, second, third]);
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.method).toBe('PUT');
  await page.reload();
  await expect(board(page)).toHaveCount(4);
  expect(await titles(page)).toEqual([fourth, first, second, third]);
});

test('the mouse wheel over the rail scrolls it sideways, not the page', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 1000 });
  await watching(page, 'home-wheel', 4);
  await page.goto('/');
  await expect(board(page)).toHaveCount(4);
  const rail = page.locator('.cine-rail');
  // The rail starts low on the first screen, under the tab bar: bring it to the middle first.
  await rail.evaluate((el) => {
    el.scrollIntoView({ block: 'center' });
  });
  const at = await centre(page, rail);
  await page.mouse.move(at.x, at.y);
  const pageBefore = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageBefore);
  // No drag grips, and the rail does not move by itself.
  await expect(page.getByRole('button', { name: /^Drag / })).toHaveCount(0);
});

test('pressing a small ticket from the keyboard makes it the big one, says so and is remembered', async ({
  page,
}) => {
  const names = await watching(page, 'home-keys', 3);
  const requests = orderRequests(page);
  await page.goto('/');
  await expect(board(page)).toHaveCount(3);
  const [first, second, third] = names as [string, string, string];

  await page.getByRole('button', { name: `Make featured: ${third}` }).focus();
  await page.keyboard.press('Enter');

  await expect.poll(() => titles(page)).toEqual([third, first, second]);
  await expect(featured(page)).toHaveText(third);
  await expect(page.getByRole('status').filter({ hasText: 'featured ticket' }).last()).toHaveText(
    `${third} is now the featured ticket.`,
  );
  // The keyboard user's place is kept: focus stays on that small ticket, now the one showing.
  await expect(
    page.getByRole('button', { name: new RegExp(`${third}\\s*, now showing`) }),
  ).toBeFocused();

  await expect.poll(() => requests.length).toBe(1);
  await expect
    .poll(async () => {
      await page.reload();
      await expect(board(page)).toHaveCount(3);
      return titles(page);
    })
    .toEqual([third, first, second]);
});

test('dragging the Watched number up sets the count in one save, and it stays', async ({
  page,
}) => {
  const names = await watching(page, 'home-dial', 1);
  const saves: unknown[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/progress')) saves.push(request.postDataJSON());
  });
  await page.goto('/');
  const dial = page.getByRole('spinbutton', { name: `Episodes watched of ${names[0]!}` });
  await expect(dial).toHaveAttribute('aria-valuenow', '0');
  const at = await centre(page, dial);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  // Three steps of 14 px up.
  await page.mouse.move(at.x, at.y - 44, { steps: 12 });
  await page.mouse.up();
  await expect(dial).toHaveAttribute('aria-valuenow', '3');
  await expect.poll(() => saves).toEqual([{ set: 3 }]);
  await page.reload();
  await expect(
    page.getByRole('spinbutton', { name: `Episodes watched of ${names[0]!}` }),
  ).toHaveAttribute('aria-valuenow', '3');
});

test('an arrangement that cannot be saved springs back with a calm message', async ({ page }) => {
  const names = await watching(page, 'home-fail', 3);
  await page.route('**/v1/library/home-order', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'about:blank',
        title: 'Internal error',
        status: 500,
        code: 'INTERNAL_ERROR',
        detail: 'x',
        requestId: 'r',
      }),
    }),
  );
  await page.goto('/');
  await expect(board(page)).toHaveCount(3);
  await page.getByRole('button', { name: `Make featured: ${names[2]!}` }).click();
  await expect(page.getByRole('alert')).toContainText('could not save that arrangement');
  expect(await titles(page)).toEqual(names);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibility (WCAG 2.2 AA, ${scheme}): Home, and the account panel`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await watching(page, `home-axe-${scheme}`, 3);
    await page.goto('/');
    await expect(board(page)).toHaveCount(3);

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
    await check('/ (home)');

    await page.getByRole('button', { name: /^Account: / }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await check('/ (home, account panel open)');
  });
}

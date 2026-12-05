import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, setAniList, signedIn } from './helpers';

/**
 * Home's arrangeable tickets, in real Chrome against the built app, the built API and a real
 * database: a drag with the pointer (the part jsdom cannot do), "Make featured" from the keyboard,
 * and that the arrangement is the account's, not the page's.
 */

// Tall enough for the big ticket and the small ones at once: the pointer must reach both.
test.use({ viewport: { width: 1280, height: 1500 } });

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

/** The titles on Home in board order. */
const board = (page: Page) => page.locator('article h3');
const titles = async (page: Page): Promise<string[]> =>
  (await board(page).allTextContents()).map((text) => text.trim());

const grip = (page: Page, name: string) =>
  page.getByRole('button', { name: `Drag ${name} to rearrange` });

/** Drag by the grip with a real pointer, in steps so the sensors and collisions see a drag. */
async function drag(
  page: Page,
  from: string,
  to: { x: number; y: number },
  options: { hold?: () => Promise<void> } = {},
): Promise<void> {
  await grip(page, from).scrollIntoViewIfNeeded();
  const box = await grip(page, from).boundingBox();
  expect(box, `the grip of ${from} is on screen`).not.toBeNull();
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y - 12, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 18 });
  if (options.hold !== undefined) await options.hold();
  await page.mouse.up();
}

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

test('dragging a small ticket onto the big one makes it the featured ticket, and the account remembers', async ({
  page,
}) => {
  const names = await watching(page, 'home-drag', 4);
  const requests = orderRequests(page);
  await page.goto('/');
  await expect(board(page)).toHaveCount(4);
  expect(await titles(page)).toEqual(names);
  const [first, second, , fourth] = names as [string, string, string, string];

  const hero = page.locator('[data-featured="true"]');
  await drag(page, fourth, await centre(page, hero), {
    hold: async () => {
      // Over the featured spot the dashed target says what dropping does.
      await expect(page.getByTestId('feature-drop')).toBeVisible();
      await expect(page.getByTestId('feature-drop')).toHaveText(
        'Drop here to make it the featured ticket',
      );
    },
  });

  await expect(page.locator('[data-featured="true"] h3')).toHaveText(fourth);
  // The old featured one takes the first small spot.
  expect(await titles(page)).toEqual([fourth, first, second, names[2]!]);
  await expect(
    page.getByRole('status').filter({ hasText: 'is now the featured ticket' }),
  ).toHaveText(`${fourth} is now the featured ticket.`);
  await expect(page.getByTestId('feature-drop')).toHaveCount(0);

  // One request for the whole drag, and it is on the server: another visit shows the same board.
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.method).toBe('PUT');
  expect(requests[0]?.body.entryIds).toHaveLength(4);
  await page.reload();
  await expect(board(page)).toHaveCount(4);
  expect(await titles(page)).toEqual([fourth, first, second, names[2]!]);
  expect(requests).toHaveLength(1);
});

test('dragging among the small tickets reorders them and leaves the featured one alone', async ({
  page,
}) => {
  const names = await watching(page, 'home-reorder', 4);
  const requests = orderRequests(page);
  await page.goto('/');
  await expect(board(page)).toHaveCount(4);
  const [first, second, third, fourth] = names as [string, string, string, string];

  // The last small ticket onto the first small one.
  const target = page.locator('article', { has: page.getByRole('heading', { name: second }) });
  await drag(page, fourth, await centre(page, target));

  await expect.poll(() => titles(page)).toEqual([first, fourth, second, third]);
  await expect(page.locator('[data-featured="true"] h3')).toHaveText(first);
  await expect.poll(() => requests.length).toBe(1);
  await page.reload();
  await expect.poll(() => titles(page)).toEqual([first, fourth, second, third]);
});

test('Make featured works from the keyboard alone, announces itself and is remembered', async ({
  page,
}) => {
  const names = await watching(page, 'home-keys', 3);
  const requests = orderRequests(page);
  await page.goto('/');
  await expect(board(page)).toHaveCount(3);
  const [first, second, third] = names as [string, string, string];

  const button = page.getByRole('button', { name: `Make featured: ${third}` });
  await button.focus();
  await page.keyboard.press('Enter');

  await expect.poll(() => titles(page)).toEqual([third, first, second]);
  await expect(page.getByRole('status').filter({ hasText: 'featured ticket' }).last()).toHaveText(
    `${third} is now the featured ticket.`,
  );
  // The keyboard user's place is kept: focus is on the new big ticket's grip.
  await expect(grip(page, third)).toBeFocused();
  // It is the big ticket now, so it has no Make featured button.
  await expect(page.getByRole('button', { name: `Make featured: ${third}` })).toHaveCount(0);

  // The save goes out a moment after the change; a reload before it would lose it.
  await expect.poll(() => requests.length).toBe(1);
  await expect
    .poll(async () => {
      await page.reload();
      await expect(board(page)).toHaveCount(3);
      return titles(page);
    })
    .toEqual([third, first, second]);
});

test('a keyboard drag moves a small ticket, with a spoken position', async ({ page }) => {
  const names = await watching(page, 'home-kbd-drag', 4);
  await page.goto('/');
  await expect(board(page)).toHaveCount(4);
  const [first, second, third, fourth] = names as [string, string, string, string];

  await grip(page, third).focus();
  await page.keyboard.press('Space');
  // The keyboard sensor starts listening for the arrow keys a moment after it picks the ticket up.
  await expect(page.getByText(`Picked up ${third}`)).toBeAttached();
  await page.waitForTimeout(200);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(250);
  await page.keyboard.press('Space');

  await expect.poll(() => titles(page)).toEqual([first, third, second, fourth]);
  await expect(
    page.getByRole('status').filter({ hasText: `Moved ${third} to position 2 of 4` }),
  ).toHaveCount(1);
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
  test(`accessibility (WCAG 2.2 AA, ${scheme}): Home with the arrangement controls, and mid-drag`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const names = await watching(page, `home-axe-${scheme}`, 3);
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
    await check('/ (home, arrangeable)');

    // And in the middle of a drag, with the dashed target showing.
    const box = await grip(page, names[2]!).boundingBox();
    const hero = await centre(page, page.locator('[data-featured="true"]'));
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(hero.x, hero.y, { steps: 20 });
    await expect(page.getByTestId('feature-drop')).toBeVisible();
    await check('/ (home, dragging)');
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
}

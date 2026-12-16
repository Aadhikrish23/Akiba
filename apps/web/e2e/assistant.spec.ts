import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openResult, ratingBox, setAniList, signedIn } from './helpers';

/**
 * The assistant, end to end in real Chrome: the built app, the built API, a real database and the
 * fake model (`AI_PROVIDER=fake`, set by start-api.mjs). Turn it on, ask for a change, see that
 * typing "yes" confirms nothing, press Confirm, find the proposal again after leaving the page,
 * and undo it. The assistant is a panel on the right, opened from the Ask button over whatever page
 * the visitor is on (the old /assistant address goes Home with it open). No live model is involved.
 */

test.beforeEach(async () => {
  await setAniList('ok');
});

async function addAttackOnTitan(page: Page): Promise<void> {
  await page.goto('/shelf?lens=find&q=attack%20on%20titan');
  await openResult(page, 'Shingeki no Kyojin');
  await page.getByLabel('Status').selectOption('watching');
  await page.getByRole('button', { name: 'Add to shelf' }).click();
  await expect(page.getByRole('heading', { name: 'On your shelf' })).toBeVisible();
}

/** Open a show from the Shelf wall: its tape is one link named "<title>, <status>, ...". */
async function openTape(page: Page, title: string): Promise<void> {
  await page.getByRole('link', { name: new RegExp(`^${title}, `) }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

/** The assistant panel: a complementary landmark beside the page, not a dialog. */
const panelOf = (page: Page) => page.getByRole('complementary', { name: 'Assistant' });
const askButton = (page: Page) => page.getByRole('button', { name: 'Ask the assistant' });

async function ask(page: Page, text: string): Promise<void> {
  await panelOf(page).getByRole('textbox', { name: 'Message' }).fill(text);
  await panelOf(page).getByRole('textbox', { name: 'Message' }).press('Enter');
}

/** The assistant is turned on in its panel; the old /assistant address opens it over Home. */
async function turnOn(page: Page): Promise<void> {
  await page.goto('/assistant');
  await expect(panelOf(page)).toBeVisible();
  await panelOf(page).getByRole('button', { name: 'Turn on assistant' }).click();
  await expect(panelOf(page).getByRole('textbox', { name: 'Message' })).toBeVisible();
}

test('chat, proposal, Confirm, Undo', async ({ page }) => {
  await signedIn(page, 'assistant');
  await addAttackOnTitan(page);

  // Off until the user turns it on, in the panel: nothing in the menu.
  const status = page.waitForResponse('**/ai/status');
  await page.goto('/');
  await status;
  // With a show on the shelf, Home's h1 is "Home" (the greeting is a banner, not the heading).
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Assistant' }),
  ).toHaveCount(0);

  await turnOn(page);

  // The assistant is the round Ask button in the corner, not an entry in the menu.
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Assistant' }),
  ).toHaveCount(0);
  await page.goto('/');
  await askButton(page).click();
  await expect(panelOf(page).getByRole('heading', { level: 2, name: 'Assistant' })).toBeVisible();
  await expect(panelOf(page).getByRole('textbox', { name: 'Message' })).toBeFocused();
  const a11y = await new AxeBuilder({ page })
    .include('aside[aria-label="Assistant"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(a11y.violations.map((v) => v.id)).toEqual([]);

  await ask(page, 'Rate Shingeki no Kyojin 8');
  const proposal = panelOf(page).getByRole('region', { name: 'Proposed change' });
  await expect(proposal).toBeVisible();
  await expect(proposal.getByText('8/10')).toBeVisible();

  // Chat words never confirm anything.
  await ask(page, 'yes');
  await expect(panelOf(page).getByText(/Typing does not apply it/)).toBeVisible();
  await expect(proposal).toBeVisible();

  await proposal.getByRole('button', { name: 'Confirm' }).click();
  const applied = panelOf(page).getByRole('region', { name: 'Change applied' });
  await expect(applied).toBeVisible();
  await expect(applied.getByRole('button', { name: 'Undo' })).toBeVisible();
  // After Confirm the keyboard is in the message box, not on the card's heading.
  await expect(panelOf(page).getByRole('textbox', { name: 'Message' })).toBeFocused();

  // The rating is on the title page, on the server (checked in a second tab, so the chat stays).
  const other = await page.context().newPage();
  await other.goto('/shelf');
  await openTape(other, 'Shingeki no Kyojin');
  await expect(ratingBox(other)).toHaveText('8 / 10');
  await other.close();

  // Undo from the same chat: there is no list of earlier chats to come back to.
  await applied.getByRole('button', { name: 'Undo' }).click();
  await expect(panelOf(page).getByRole('region', { name: 'Change undone' })).toBeVisible();

  // The chat stays open while the visitor moves to another page; closing it clears the way.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Shelf' }).click();
  await expect(panelOf(page).getByRole('region', { name: 'Change undone' })).toBeVisible();
  await panelOf(page).getByRole('button', { name: 'Close assistant' }).click();
  await expect(panelOf(page)).toHaveCount(0);
  await expect(askButton(page)).toBeFocused();
  await openTape(page, 'Shingeki no Kyojin');
  await expect(ratingBox(page)).toHaveText('Not rated');
});

test('the Ask button is on every page, opens the suggested question on Home and the Shelf, and steps aside while the panel is open', async ({
  page,
}) => {
  await signedIn(page, 'ask-everywhere');
  await turnOn(page);

  const ask = askButton(page);
  for (const [path, heading] of [
    ['/', 'Welcome, Hana'],
    ['/on-air', 'On air'],
    ['/shelf?lens=find', 'Shelf'],
    ['/shelf', 'Shelf'],
    ['/settings', 'Settings'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(ask).toBeVisible();
    await expect(ask).toHaveText('Ask');
    // A fresh page load starts with the panel closed.
    await expect(panelOf(page)).toHaveCount(0);
  }

  // From the Shelf it opens with the suggested question ready; from On air it opens empty.
  await page.goto('/shelf?lens=find');
  await ask.click();
  await expect(panelOf(page)).toBeVisible();
  await expect(panelOf(page).getByText('Looking at')).toContainText('Shelf');
  const box = panelOf(page).getByRole('textbox', { name: 'Message' });
  // The suggestion is a placeholder, not text.
  await expect(box).toHaveValue('');
  await expect(box).toHaveAttribute('placeholder', 'What should I watch tonight?');
  await expect(box).toBeFocused();
  await page.keyboard.type('Show my backlog');
  await expect(box).toHaveValue('Show my backlog');
  // The button gives its corner to the panel while it is open.
  await expect(ask).toBeHidden();

  await page.goto('/on-air');
  await ask.click();
  await expect(panelOf(page).getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

test('the panel sits on the right of a wide screen, leaves the page usable, and Escape closes it', async ({
  page,
}) => {
  await signedIn(page, 'ask-panel');
  await turnOn(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/shelf');
  await askButton(page).click();
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x + box.width, 'flush with the right edge').toBeGreaterThan(1280 - 2);
  expect(box.width).toBeLessThanOrEqual(441);
  expect(box.y, 'below the top bar').toBeGreaterThanOrEqual(60);

  // Not a modal: the page behind still takes clicks.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'On air' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'On air' })).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Looking at')).toContainText('On air');

  await panel.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(askButton(page)).toBeFocused();
});

test('on a phone the panel is a full-screen sheet with no sideways scroll', async ({ page }) => {
  await signedIn(page, 'ask-sheet');
  await turnOn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/shelf');
  await askButton(page).click();
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  const sheet = (await panel.boundingBox())!;
  expect(sheet.x).toBeLessThanOrEqual(1);
  expect(sheet.width).toBeGreaterThanOrEqual(389);
  expect(sheet.height).toBeGreaterThanOrEqual(843);
  const input = (await panel.getByRole('textbox', { name: 'Message' }).boundingBox())!;
  expect(input.y + input.height, 'the message box is on screen').toBeLessThanOrEqual(844);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await panel.getByRole('button', { name: 'Close assistant' }).click();
  await expect(panel).toHaveCount(0);
});

test('the Ask button sits in the right corner, and above the tab bar on a phone', async ({
  page,
}) => {
  await signedIn(page, 'ask-corner');
  await turnOn(page);
  const ask = askButton(page);
  const nav = page.getByRole('navigation', { name: 'Main' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/shelf?lens=find');
  await expect(ask).toBeVisible();
  const phone = (await ask.boundingBox())!;
  const bar = (await nav.boundingBox())!;
  expect(phone.y + phone.height, 'clear of the tab bar').toBeLessThanOrEqual(bar.y - 4);
  expect(phone.x + phone.width, 'inside the right edge').toBeLessThanOrEqual(390);
  expect(phone.x + phone.width, 'on the right').toBeGreaterThan(390 - 40);
  // It is also off the page's own bottom edge, so scrolling to the end never hides content under it.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/shelf?lens=find');
  await expect(ask).toBeVisible();
  const wide = (await ask.boundingBox())!;
  expect(wide.x + wide.width).toBeGreaterThan(1280 - 60);
  expect(wide.y + wide.height).toBeGreaterThan(800 - 60);
  expect(wide.y + wide.height).toBeLessThanOrEqual(800);
});

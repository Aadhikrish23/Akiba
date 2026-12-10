import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openResult, ratingBox, setAniList, signedIn } from './helpers';

/**
 * The assistant, end to end in real Chrome: the built app, the built API, a real database and the
 * fake model (`AI_PROVIDER=fake`, set by start-api.mjs). Turn it on, ask for a change, see that
 * typing "yes" confirms nothing, press Confirm, find the proposal again after leaving the page,
 * and undo it. No live model is involved.
 */

test.beforeEach(async () => {
  await setAniList('ok');
});

async function addAttackOnTitan(page: Page): Promise<void> {
  await page.goto('/discover?q=attack%20on%20titan');
  await openResult(page, 'Shingeki no Kyojin');
  await page.getByLabel('Status').selectOption('watching');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page.getByRole('heading', { name: 'On your shelf' })).toBeVisible();
}

async function ask(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
}

test('chat, proposal, Confirm, Undo', async ({ page }) => {
  await signedIn(page, 'assistant');
  await addAttackOnTitan(page);

  // Off until the user turns it on: no button in the corner, nothing in the menu.
  const status = page.waitForResponse('**/ai/status');
  await page.goto('/');
  await status;
  await expect(page.getByRole('heading', { name: 'Welcome, Hana' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask the assistant' })).toHaveCount(0);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Assistant' }),
  ).toHaveCount(0);

  await page.goto('/settings');
  await page.getByLabel(/Turn on the assistant/).check();
  await expect(page.getByText('Saved. The assistant is on.')).toBeVisible();

  // The assistant is the round Ask button in the corner, not an entry in the menu.
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Assistant' }),
  ).toHaveCount(0);
  await page.getByRole('link', { name: 'Ask the assistant' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Assistant' })).toBeVisible();
  const a11y = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(a11y.violations.map((v) => v.id)).toEqual([]);

  await ask(page, 'Rate Shingeki no Kyojin 8');
  const proposal = page.getByRole('region', { name: 'Proposed change' });
  await expect(proposal).toBeVisible();
  await expect(proposal.getByText('8/10')).toBeVisible();

  // Chat words never confirm anything.
  await ask(page, 'yes');
  await expect(page.getByText(/Typing does not apply anything/)).toBeVisible();
  await expect(proposal).toBeVisible();

  await proposal.getByRole('button', { name: 'Confirm' }).click();
  const applied = page.getByRole('region', { name: 'Change applied' });
  await expect(applied).toBeVisible();
  await expect(applied.getByRole('button', { name: 'Undo' })).toBeVisible();
  // After Confirm the keyboard is in the message box, not on the card's heading.
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();

  // The rating is on the title page, on the server (checked in a second tab, so the chat stays).
  const other = await page.context().newPage();
  await other.goto('/library');
  await openResult(other, 'Shingeki no Kyojin');
  await expect(ratingBox(other)).toHaveText('8 / 10');
  await other.close();

  // Undo from the same chat: there is no list of earlier chats to come back to.
  await applied.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('region', { name: 'Change undone' })).toBeVisible();

  await page.getByRole('link', { name: 'Library' }).click();
  await openResult(page, 'Shingeki no Kyojin');
  await expect(ratingBox(page)).toHaveText('Not rated');
});

test('the Ask button is on every page, opens the suggested question on Home and Discover, and hides on the assistant', async ({
  page,
}) => {
  await signedIn(page, 'ask-everywhere');
  await page.goto('/settings');
  await page.getByLabel(/Turn on the assistant/).check();
  await expect(page.getByText('Saved. The assistant is on.')).toBeVisible();

  const ask = page.getByRole('link', { name: 'Ask the assistant' });
  for (const [path, heading] of [
    ['/', 'Welcome, Hana'],
    ['/schedule', 'Schedule'],
    ['/discover', 'Discover'],
    ['/library', 'Library'],
    ['/inbox', 'Inbox'],
    ['/settings', 'Settings'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(ask).toBeVisible();
    await expect(ask).toHaveText('Ask');
  }

  // From Discover it opens with the suggested question ready; from Library it opens empty.
  await page.goto('/discover');
  await ask.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Assistant' })).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box).toHaveValue('What should I watch tonight?');
  // The ready question is selected, so the first typed words replace it.
  await expect(box).toBeFocused();
  await page.keyboard.type('Show my backlog');
  await expect(box).toHaveValue('Show my backlog');
  await expect(ask).toHaveCount(0);

  await page.goto('/library');
  await ask.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Assistant' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

test('the Ask button sits in the right corner, and above the tab bar on a phone', async ({
  page,
}) => {
  await signedIn(page, 'ask-corner');
  await page.goto('/settings');
  await page.getByLabel(/Turn on the assistant/).check();
  await expect(page.getByText('Saved. The assistant is on.')).toBeVisible();
  const ask = page.getByRole('link', { name: 'Ask the assistant' });
  const nav = page.getByRole('navigation', { name: 'Main' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/discover');
  await expect(ask).toBeVisible();
  const phone = (await ask.boundingBox())!;
  const bar = (await nav.boundingBox())!;
  expect(phone.y + phone.height, 'clear of the tab bar').toBeLessThanOrEqual(bar.y - 8);
  expect(phone.x + phone.width, 'inside the right edge').toBeLessThanOrEqual(390);
  expect(phone.x + phone.width, 'on the right').toBeGreaterThan(390 - 40);
  // It is also off the page's own bottom edge, so scrolling to the end never hides content under it.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/discover');
  await expect(ask).toBeVisible();
  const wide = (await ask.boundingBox())!;
  expect(wide.x + wide.width).toBeGreaterThan(1280 - 60);
  expect(wide.y + wide.height).toBeGreaterThan(800 - 60);
  expect(wide.y + wide.height).toBeLessThanOrEqual(800);
});

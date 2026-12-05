import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { setAniList, signedIn } from './helpers';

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
  await page.getByRole('link', { name: 'Shingeki no Kyojin', exact: true }).click();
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

  // Off until the user turns it on: a calm link, no nav entry.
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Turn on AI features' })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Assistant' }),
  ).toHaveCount(0);

  await page.goto('/settings');
  await page.getByLabel(/Turn on the assistant/).check();
  await expect(page.getByText('Saved. The assistant is on.')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Assistant' })
    .click();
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
  await expect(
    page.getByText(/I can help with your anime list|I did not understand/),
  ).toBeVisible();
  await expect(proposal).toBeVisible();

  await proposal.getByRole('button', { name: 'Confirm' }).click();
  const applied = page.getByRole('region', { name: 'Change applied' });
  await expect(applied).toBeVisible();
  await expect(applied.getByRole('button', { name: 'Undo' })).toBeVisible();

  // The rating is on the title page, on the server.
  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('link', { name: 'Shingeki no Kyojin', exact: true }).click();
  await expect(page.getByLabel('Your rating')).toHaveValue('8');

  // The proposal is still there after leaving the page, and can be undone.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Assistant' })
    .click();
  await page.getByRole('button', { name: /^Rate Shingeki no Kyojin 8/ }).click();
  const again = page.getByRole('region', { name: 'Change applied' });
  await expect(again).toBeVisible();
  await again.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('region', { name: 'Change undone' })).toBeVisible();

  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('link', { name: 'Shingeki no Kyojin', exact: true }).click();
  await expect(page.getByLabel('Your rating')).toHaveValue('');
});

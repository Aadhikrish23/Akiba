import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { logIn, signUp, unique } from './helpers';

/**
 * Library import (doc 07 §6, doc 08 §5b) through a real browser: the file is uploaded as the raw
 * request body, previewed, imported, and the progress survives a reload. The titles in the files
 * are unknown to the catalog, so they are queued for the background lookup (which these tests do
 * not run); what is checked here is the browser-to-API path, which the unit tests cannot reach.
 */

const MAL_LIST = `<?xml version="1.0" encoding="UTF-8" ?>
<myanimelist>
  <myinfo><user_name>reader</user_name></myinfo>
  <anime>
    <series_animedb_id>9253</series_animedb_id>
    <series_title><![CDATA[Steins;Gate]]></series_title>
    <my_watched_episodes>24</my_watched_episodes>
    <my_start_date>2020-01-05</my_start_date>
    <my_finish_date>2020-02-01</my_finish_date>
    <my_score>10</my_score>
    <my_status>Completed</my_status>
  </anime>
  <anime>
    <series_animedb_id>1535</series_animedb_id>
    <series_title><![CDATA[Death Note]]></series_title>
    <my_watched_episodes>12</my_watched_episodes>
    <my_score>0</my_score>
    <my_status>Watching</my_status>
  </anime>
  <anime>
    <series_title><![CDATA[A show with no id]]></series_title>
    <my_status>Plan to Watch</my_status>
  </anime>
</myanimelist>`;

const HOSTILE = `<?xml version="1.0"?>
<!DOCTYPE myanimelist [<!ENTITY boom "boom">]>
<myanimelist><anime><series_animedb_id>1</series_animedb_id><series_title>&boom;</series_title></anime></myanimelist>`;

async function openImport(page: Page): Promise<void> {
  const email = unique('import');
  await signUp(page, email);
  await logIn(page, email);
  await expect(page.getByRole('heading', { name: 'Welcome, Hana' })).toBeVisible();
  await page.goto('/settings#data');
  await page.getByRole('button', { name: /^Import\s*AniList/ }).click();
  await expect(page.getByText('You see every change before it is saved.')).toBeVisible();
}

async function chooseFile(page: Page, name: string, text: string): Promise<void> {
  await page.getByText('MyAnimeList', { exact: true }).click();
  await page
    .getByLabel(/File to import/)
    .setInputFiles({ name, mimeType: 'text/xml', buffer: Buffer.from(text) });
}

test('previews a MyAnimeList file, imports it, and picks the progress up again after a reload', async ({
  page,
}) => {
  await openImport(page);
  await chooseFile(page, 'animelist.xml', MAL_LIST);
  await page.getByRole('button', { name: 'See what would happen' }).click();

  // Two titles with an ID are put on the shelf (and looked up); the one without is not found.
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview).toBeVisible();
  await expect(preview.getByText('Will add').locator('xpath=preceding-sibling::dd')).toHaveText(
    '2',
  );
  await expect(preview.getByText('Not found').locator('xpath=preceding-sibling::dd')).toHaveText(
    '1',
  );
  expect(
    (
      await new AxeBuilder({ page })
        .include('main')
        .disableRules(['color-contrast', 'region'])
        .analyze()
    ).violations,
  ).toEqual([]);

  await preview.getByRole('button', { name: 'Import 2 titles' }).click();
  const bar = page.getByRole('progressbar', { name: 'Import progress' });
  await expect(bar).toBeVisible();
  await expect(page.getByText(/You can leave this page/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download unmatched titles' })).toBeVisible();

  // Leaving does not stop it: the import is picked up again.
  await page.reload();
  await expect(page.getByRole('progressbar', { name: 'Import progress' })).toBeVisible();
  await expect(page.getByText(/You can leave this page/)).toBeVisible();
});

test('refuses a file with a DOCTYPE, in plain words, and offers nothing to import', async ({
  page,
}) => {
  await openImport(page);
  await chooseFile(page, 'evil.xml', HOSTILE);
  await page.getByRole('button', { name: 'See what would happen' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /DOCTYPE|entit/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);
});

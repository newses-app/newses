import { expect, type Page, test } from '@playwright/test';
import { signIn } from './login.ts';

/**
 * An address the server refuses to read (a private one, unless the deployment allows private
 * networks), so the page is saved titled with its address, with no request leaving the server.
 */
const pageUrl = (name: string) => `http://127.0.0.1:9/newses-e2e/${name}-${String(Date.now())}`;

async function removeFromSaved(page: Page, url: string) {
  await page.goto('/saved');
  await page
    .getByRole('list', { name: 'Articles' })
    .getByRole('link')
    .filter({ hasText: url })
    .click();
  await page.locator('article').getByRole('button', { name: 'Remove from Saved' }).click();
  await expect(
    page.locator('article').getByRole('button', { name: 'Remove from Saved' }),
  ).toBeHidden();
}

test.describe('saved pages', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('saves a page from the Add menu, lists it under Saved, and removes it', async ({ page }) => {
    const url = pageUrl('menu');
    await page.getByRole('button', { name: 'Add' }).click();
    await page.getByRole('menuitem', { name: 'Save a page' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Page address').fill(url);
    await dialog.getByLabel('Note').fill('Read on the train');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });

    await page.goto('/saved');
    const headline = page
      .getByRole('list', { name: 'Articles' })
      .getByRole('link')
      .filter({ hasText: url });
    await expect(headline).toBeVisible();
    await headline.click();
    await expect(page.locator('article')).toContainText('Read on the train');
    await removeFromSaved(page, url);
    await page.goto('/saved');
    await expect(
      page.getByRole('list', { name: 'Articles' }).getByRole('link').filter({ hasText: url }),
    ).toHaveCount(0);
  });

  test('offers a pasted address to save, filled in', async ({ page }) => {
    const url = pageUrl('paste');
    await page.goto('/all');
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      document.body.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, url);
    const shared = page.getByRole('dialog');
    await expect(shared).toContainText(url);
    await shared.getByRole('button', { name: 'Save to read later' }).click();
    const save = page.getByRole('dialog').filter({ has: page.getByLabel('Page address') });
    await expect(save.getByLabel('Page address')).toHaveValue(url);
    await save.getByRole('button', { name: 'Cancel' }).click();
    await expect(save).toBeHidden();
  });

  test('opens the save dialog from its address, as the bookmarklet does', async ({ page }) => {
    const url = pageUrl('link');
    await page.goto(`/save?url=${encodeURIComponent(url)}&title=Linked&text=A%20quote`);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Page address')).toHaveValue(url);
    await expect(dialog.getByLabel('Title')).toHaveValue('Linked');
    await expect(dialog.getByLabel('Note')).toHaveValue('A quote');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });
});

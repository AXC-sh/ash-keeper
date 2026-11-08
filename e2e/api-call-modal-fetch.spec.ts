import { expect, test } from '@playwright/test';

// Read-only (#247): list rows no longer carry the bodies; the popup must fetch them.
test('API call popup loads the request body from the api-call route', async ({ page }) => {
  await page.goto('/history');
  const pill = page.getByTitle('Click to inspect the Firefly API call').first();
  await pill.waitFor();
  const [res] = await Promise.all([
    page.waitForResponse((r) => /\/api\/messages\/\d+\/api-call$/.test(r.url())),
    pill.click(),
  ]);
  expect(res.status()).toBe(200);
  await expect(page.locator('pre').filter({ hasText: '"transactions"' }).first()).toBeVisible();
});

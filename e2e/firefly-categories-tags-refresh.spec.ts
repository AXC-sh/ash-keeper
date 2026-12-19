import { expect, test, type Page } from '@playwright/test';
import { freshFetch, HISTORY_ROWS, reviewRowsFor } from './review-rows';

// #268 — a category/tag typed and saved in one Edit popup is offered in the next popup without a
// reload. Read-only: Firefly's category/tag lists, the account list and the edit routes are stubbed
// (the stubbed lists never contain the new values, so only the page-session memory can offer them).
const HYDRATE = { timeout: 15_000 };
const CATEGORY = 'Placeholder Category 268';
const TAG = 'placeholder-tag-268';

// History only: Review's save path calls the same one-line remember helper (made-up Review rows
// for e2e live in review-rows.ts since #269, if this test ever needs a /review variant).
for (const [path, name, menuLabel, editRoute, saveLabel] of [
  ['/history', 'history', 'Edit the posted transaction', 'edit-posted', /\bResync$/],
] as const) {
  test(`${name}: a saved new category and tag are offered in the next Edit popup`, async ({ page }) => {
    await page.route('**/api/firefly-categories', (r) => r.fulfill({ json: ['Existing Category'] }));
    await page.route('**/api/firefly-tags', (r) => r.fulfill({ json: ['existing-tag'] }));
    await page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [] }));
    await page.route(`**/api/messages/*/${editRoute}`, (r) => r.fulfill({ json: { status: 'approved' } }));
    // The refetch after Save: made-up approved rows, so the next row still offers Edit whatever the live queue holds.
    await page.route('**/api/messages?status=*', (r) => r.fulfill({ json: reviewRowsFor(r.request().url(), HISTORY_ROWS) }));
    if (path === '/history') {
      await page.route(`**${path}`, async (route) => {
        const res = await freshFetch(route);
        await route.fulfill({ response: res, body: (await res.text()).replace(/&quot;status&quot;:\[0,&quot;\w+&quot;\]/g, '&quot;status&quot;:[0,&quot;approved&quot;]') });
      });
    }
    await page.goto(path);
    const more = page.locator('.ant-btn:has(.anticon-more)');
    await expect(more.nth(1)).toBeVisible(HYDRATE);

    const openEdit = async (n: number) => {
      await more.nth(n).click();
      await page.getByText(menuLabel).locator('visible=true').first().click();
      const dialog = page.getByRole('dialog').filter({ has: page.locator('.ant-select.ak-ellipsis-input') }).filter({ visible: true }).first();
      await expect(dialog).toBeVisible();
      return dialog;
    };

    const a = await openEdit(0);
    await a.locator('.ant-select.ak-ellipsis-input input').first().fill(CATEGORY);
    const tags = a.locator('.ant-select-multiple input').first();
    await tags.fill(TAG);
    await tags.press('Enter');
    await a.locator('.ant-modal-title, .ant-drawer-title').first().click(); // closes the open dropdown
    await a.getByRole('button', { name: saveLabel }).click();
    await expect(a).toBeHidden();

    const b = await openEdit(1);
    await b.locator('.ant-select.ak-ellipsis-input input').first().click();
    await expect(page.locator('.ant-select-item-option', { hasText: CATEGORY })).toBeVisible();
    await b.locator('.ant-modal-title, .ant-drawer-title').first().click(); // closes it: on a phone it covers the tags field
    await b.locator('.ant-select-multiple input').first().click();
    await expect(page.locator('.ant-select-item-option', { hasText: TAG })).toBeVisible();
  });
}

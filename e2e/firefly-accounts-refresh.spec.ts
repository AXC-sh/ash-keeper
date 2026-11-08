import { expect, test, type Page } from '@playwright/test';
import { HISTORY_ROWS, REVIEW_ROWS, reviewRowsFor, servePage } from './review-rows';

// #267 — the From/To kind label follows a freshly created account without a reload, and
// same-name twins (expense id vs liability id) each show their own kind. Read-only: the Firefly
// account list, the create and edit routes and the row refetch are stubbed; nothing reaches Firefly or the DB.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const NAME = 'Placeholder Lender';
const BANK = { id: '1', name: 'Placeholder Bank', type: 'asset', currencyCode: 'JOD' };
const CURRENCIES = ['JOD', 'USD'].map((code) => ({ code, name: code, symbol: code, decimalPlaces: 2 }));

// SSR rewrite: `from(n)` gives the nth row's [resolvedFrom, resolvedFromId]; History rows become approved (Edit offered).
async function ssr(page: Page, path: string, from: (n: number) => [string, number | null]) {
  await servePage(page, path, (html) => {
    let a = 0, b = 0;
    html = html.replace(/&quot;resolvedFrom&quot;:\[0,[^\]]*\]/g, () => `&quot;resolvedFrom&quot;:[0,&quot;${from(a++)[0]}&quot;]`);
    html = html.replace(/&quot;resolvedFromId&quot;:\[0,[^\]]*\]/g, () => `&quot;resolvedFromId&quot;:[0,${from(b++)[1]}]`);
    if (path === '/history') html = html.replace(/&quot;status&quot;:\[0,&quot;\w+&quot;\]/g, '&quot;status&quot;:[0,&quot;approved&quot;]');
    return html;
  });
}

// #271: a row refetch can still be in flight when a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const fromLabels = (page: Page) => page.locator('.ak-account-cell').evaluateAll((cells) =>
  cells.map((c) => (c.firstElementChild as HTMLElement).children[1]?.textContent ?? '').filter(Boolean));

for (const [path, name, menuLabel, editRoute, saveLabel] of [
  ['/review', 'review', 'Edit extracted fields', 'edit', /\bSave$/],
  ['/history', 'history', 'Edit the posted transaction', 'edit-posted', /\bResync$/],
] as const) {
  test(`${name}: twins of one name show their own kind label`, async ({ page }, info) => {
    await ssr(page, path, (n) => [NAME, n === 0 ? 11 : n === 1 ? 12 : null]);
    await page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [
      { id: '11', name: NAME, type: 'expense' }, { id: '12', name: NAME, type: 'liabilities' },
    ] }));
    await page.goto(path);
    await expect(page.locator('.ak-account-cell').first()).toBeVisible(HYDRATE);
    await expect.poll(async () => (await fromLabels(page)).slice(0, 2)).toEqual(['Expense account', 'Liability account']);
    await page.screenshot({ path: `${SHOTS}/267-${name}-twins-${info.project.name}.png` });
  });

  test(`${name}: creating a liability in Edit updates the row's label without a reload`, async ({ page }, info) => {
    let accounts: object[] = [BANK];
    await ssr(page, path, () => [NAME, null]);
    // The row refetch after Save: every row now carries the created account's id.
    await page.route('**/api/messages?status=*', async (route) => {
      const rows = reviewRowsFor(route.request().url(), path === '/review' ? REVIEW_ROWS : HISTORY_ROWS);
      await route.fulfill({ json: rows.map((m) => ({ ...m, resolvedFrom: NAME, resolvedFromId: 9 })) });
    });
    await page.route('**/api/firefly-accounts', async (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: accounts });
      accounts = [BANK, { id: '9', name: NAME, type: 'liabilities', currencyCode: 'USD' }];
      await route.fulfill({ status: 201, json: { created: true, account: { id: '9', name: NAME, type: 'liabilities' } } });
    });
    await page.route('**/api/firefly-currencies', (r) => r.fulfill({ json: CURRENCIES }));
    await page.route(`**/api/messages/*/${editRoute}`, (r) => r.fulfill({ json: { status: 'approved' } }));

    await page.goto(path);
    await expect(page.locator('.ak-account-cell').first()).toBeVisible(HYDRATE);
    expect(await fromLabels(page), 'no kind label before the account exists').not.toContain('Liability account');
    await page.screenshot({ path: `${SHOTS}/267-${name}-before-${info.project.name}.png` });

    await page.locator('.ant-btn:has(.anticon-more)').first().click(HYDRATE);
    await page.getByText(menuLabel).first().click();
    const dialog = page.getByRole('dialog').filter({ has: page.locator('.ak-account-select-trigger') }).first();
    const trigger = dialog.locator('.ak-account-select-trigger').first();
    await expect(trigger).toBeVisible();
    await expect.poll(() => trigger.evaluate((el) => Math.round(el.getBoundingClientRect().width) === (el as HTMLElement).offsetWidth)).toBe(true);
    await trigger.click();
    await page.getByPlaceholder('Search or type a new account name…').fill(NAME);
    await page.getByRole('option', { name: `＋ Create liability "${NAME}"` }).click();
    await page.getByTestId('account-create-form').getByRole('button', { name: 'Create' }).click();
    await dialog.getByRole('button', { name: saveLabel }).click();

    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await fromLabels(page)).includes('Liability account')).toBe(true);
    await page.screenshot({ path: `${SHOTS}/267-${name}-after-${info.project.name}.png` });
  });
}
